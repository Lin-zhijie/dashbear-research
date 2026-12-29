import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");

const roots: string[] = [];
const hosts: any[] = [];

afterEach(async () => {
  while (hosts.length) await hosts.pop()!.close().catch(() => {});
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

describe("丝滑引导切轮、无感续跑与文件附件卡片", () => {
  it("fallbackInterrupt 引导切轮不产生「已停止生成」通知、不闪现 idle，且支持 interruptTurn 复用暖连接", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-smooth-steer-"));
    roots.push(root);
    const frames: any[] = [];
    const sentPrompts: string[] = [];
    let adapterCount = 0;
    let interruptCount = 0;
    let activeReject: ((err: Error) => void) | undefined;

    const host = new Host(
      join(root, "ui"),
      (frame: any) => frames.push(frame),
      () => {
        adapterCount++;
        return {
          canSteer: () => false,
          async prepare() {},
          send(prompt: string) {
            sentPrompts.push(prompt);
            return new Promise((_resolve, reject) => {
              activeReject = reject;
            });
          },
          async interruptTurn() {
            interruptCount++;
            activeReject?.(Error("interrupted"));
            activeReject = undefined;
            return true;
          },
          async cancel() {},
          async close() {},
        };
      },
    );
    hosts.push(host);

    const topicId = "top_smooth_steer";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const scope = { topicId, sessionId: bot.homeChatId };

    const first = await host.call(
      "sendMessage",
      { ...scope, text: "第一轮长任务", clientOperationId: randomUUID() },
      root,
    );
    // 队列里放一条普通消息，确认静默切轮不会把它误暂停
    await host.call(
      "queueMessage",
      { ...scope, action: "add", turnId: first.turnId, version: 0, text: "稍后补充", clientOperationId: randomUUID() },
      root,
    );

    const beforeLen = frames.length;
    await host.call(
      "steerMessage",
      {
        ...scope,
        turnId: first.turnId,
        version: host.j.session(scope).outbox.version,
        text: "先别跑了，直接看表 2",
        fallbackInterrupt: true,
        clientOperationId: randomUUID(),
      },
      root,
    );

    const steerFrames = frames.slice(beforeLen);
    // 1. 复用了同一个暖连接，没有杀进程重建
    expect(adapterCount).toBe(1);
    expect(interruptCount).toBe(1);
    expect(sentPrompts).toHaveLength(2);
    expect(sentPrompts[1]).toContain("先别跑了，直接看表 2");

    // 2. 过渡期间从未向外广播 status: "idle"，也从未写入 recovery: "stopped" 通知
    const sawIdle = steerFrames.some((f) => f.type === "updated" && f.session?.status === "idle");
    const sawStoppedNotice = steerFrames.some(
      (f) => f.type === "appended" && f.message?.type === "notice" && f.message?.recovery === "stopped",
    );
    expect(sawIdle).toBe(false);
    expect(sawStoppedNotice).toBe(false);

    // 3. 快照历史里无「已停止」通知，且原有队列未被暂停
    const snap = await host.call("getSnapshot", scope, root);
    expect(snap.messages.some((m: any) => m.type === "notice" && m.recovery === "stopped")).toBe(false);
    expect(snap.draft.outbox?.items).toHaveLength(1);
    expect(snap.draft.outbox?.paused).toBeFalsy();
  });

  it("不支持 interruptTurn 时静默关闭重连，同样不产生「已停止生成」提示或短暂 idle", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-silent-close-"));
    roots.push(root);
    const frames: any[] = [];
    let adapterCount = 0;

    const host = new Host(
      join(root, "ui"),
      (frame: any) => frames.push(frame),
      () => {
        adapterCount++;
        return {
          canSteer: () => false,
          async prepare() {},
          send() {
            return new Promise(() => {});
          },
          async cancel() {},
          async close() {},
        };
      },
    );
    hosts.push(host);

    const topicId = "top_silent_close";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const scope = { topicId, sessionId: bot.homeChatId };
    const first = await host.call(
      "sendMessage",
      { ...scope, text: "旧任务", clientOperationId: randomUUID() },
      root,
    );

    const beforeLen = frames.length;
    await host.call(
      "steerMessage",
      {
        ...scope,
        turnId: first.turnId,
        version: 0,
        text: "改为新方向",
        fallbackInterrupt: true,
        clientOperationId: randomUUID(),
      },
      root,
    );

    expect(adapterCount).toBe(2);
    const steerFrames = frames.slice(beforeLen);
    expect(steerFrames.some((f) => f.type === "updated" && f.session?.status === "idle")).toBe(false);
    const snap = await host.call("getSnapshot", scope, root);
    expect(snap.messages.some((m: any) => m.type === "notice" && m.recovery === "stopped")).toBe(false);
  });

  it("无感续跑（resume）写入 synthetic=resume，不污染侧栏 preview 与会话搜索", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-hidden-resume-"));
    roots.push(root);
    const sentPrompts: string[] = [];

    const host = new Host(
      join(root, "ui"),
      () => {},
      () => ({
        async prepare() {},
        async send(prompt: string) {
          sentPrompts.push(prompt);
        },
        async cancel() {},
        async close() {},
      }),
    );
    hosts.push(host);

    const topicId = "top_resume";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const scope = { topicId, sessionId: bot.homeChatId };
    await host.call("sendMessage", { ...scope, text: "原始问题 A", clientOperationId: randomUUID() }, root);
    await new Promise((r) => setTimeout(r, 40));

    const previewBefore = host.j.session(scope).preview;
    await host.call(
      "sendMessage",
      { ...scope, text: "", resume: { recovery: "stopped" }, clientOperationId: randomUUID() },
      root,
    );
    await new Promise((r) => setTimeout(r, 40));

    expect(sentPrompts[1]).toContain("请核对停止前的进度，从中断位置继续。");
    const snap = await host.call("getSnapshot", scope, root);
    const resumeMsg = snap.messages.find((m: any) => m.synthetic === "resume");
    expect(resumeMsg).toBeTruthy();
    expect(resumeMsg.type).toBe("user");
    expect(host.j.session(scope).preview).toBe(previewBefore);
    const hits = await host.call("findMessages", { ...scope, query: "从中断位置继续" }, root);
    expect(hits).toEqual([]);
    const sessionHits = await host.call("searchSessions", { topicId, query: "从中断位置继续" }, root);
    expect(sessionHits).toEqual([]);
  });

  it("一键恢复重启中断派工同样走无感续跑（synthetic=resume），不产生前台用户气泡", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-worker-silent-resume-"));
    roots.push(root);
    const sentPrompts: string[] = [];

    const host = new Host(
      join(root, "ui"),
      () => {},
      (session: any) => ({
        async prepare() {},
        send(prompt: string) {
          if (session.role === "subchat") sentPrompts.push(prompt);
          return new Promise(() => {});
        },
        async cancel() {},
        async close() {},
      }),
    );
    hosts.push(host);

    const topicId = "top_worker_resume";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const c = await host.call("createSession", { topicId, roleId: "general", title: "重启中断专家" }, root);
    const worker = host.j.session({ topicId, sessionId: c.sessionId });
    worker.parentSessionId = bot.homeChatId;
    worker.reportToParent = true;
    worker.turnId = randomUUID();
    worker.status = "idle";
    worker.workerState = "failed";
    worker.interruptedByRestart = true;
    host.j.save(worker);

    const res = await host.call("resumeInterruptedWorkers", { topicId }, root);
    expect(res.count).toBe(1);
    await new Promise((r) => setTimeout(r, 60));

    expect(sentPrompts).toHaveLength(1);
    expect(sentPrompts[0]).toContain("桌面已重启恢复");
    const snap = await host.call("getSnapshot", { topicId, sessionId: c.sessionId }, root);
    const userMsgs = snap.messages.filter((m: any) => m.type === "user");
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0].synthetic).toBe("resume");
    expect(await host.call("searchSessions", { topicId, query: "桌面已重启恢复" }, root)).toEqual([]);
  });

  it("非图片附件卡片完整展示真实文件名、文件类型缩略图与体积元信息", async () => {
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = { dashbear: { chat: {} } };
    try {
      const { FileChip } = await import("../desktop/renderer-src/views/sessions/Timeline.js");
      const longName = "1-s2.0-S1389128621005193-main.pdf";
      const html = renderToStaticMarkup(
        React.createElement(FileChip, {
          scope: { topicId: "t", sessionId: "s" },
          file: { id: "f1", name: longName, mime: "application/pdf", size: 1_520_000 },
          remove: () => {},
        }),
      );
      expect(html).toContain('class="bc-file-card"');
      expect(html).toContain('data-file-kind="pdf"');
      expect(html).toContain(`class="bc-file-name">${longName}<`);
      expect(html).toContain('class="bc-file-thumb-ext">PDF<');
      expect(html).toContain("PDF 文档 · 1.4 MB");
      expect(html).toContain('class="bc-file-remove"');
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });

  it("插件版本升级或重构建瞬态不可用不强杀运行中专家；插件被彻底移除时标 failed 并自动回报父 Bot", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dashbear-plugin-sync-"));
    const root = await mkdtemp(join(tmpdir(), "dashbear-topic-sync-"));
    roots.push(dir, root);
    const pluginDir = join(dir, "mock-plugin");
    const fs = await import("node:fs");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(join(pluginDir, "lit.md"), "# 文献专家指导\n保持准确。");
    const makeSource = (version: string, ready: boolean) => ({
      pluginDir,
      ready,
      manifest: {
        id: "literature",
        displayName: "文献台",
        version,
        description: "文献插件",
        workspaceDir: "literature",
        entry: "./dist/entry.js",
        layer1: { bootstrapTool: 'literature_get_guidance(category="bootstrap")' },
        expert: { name: "文献专家", description: "检索与精读", instructions: "lit.md", icon: "missing.png" },
      },
    });
    const stubAdapter = () => {
      let pendingReject: ((e: Error) => void) | null = null;
      return {
        active: false,
        canSteer: () => false,
        async prepare() {},
        send() {
          this.active = true;
          return new Promise<void>((_resolve, reject) => {
            pendingReject = reject;
          });
        },
        async cancel() {
          this.active = false;
          pendingReject?.(Error("cancelled"));
        },
        async close() {
          this.active = false;
          pendingReject?.(Error("closed"));
        },
      };
    };
    const host = new Host(dir, () => {}, () => stubAdapter());
    hosts.push(host);
    await host.syncRoles({ revision: 1, sources: [makeSource("0.1.4", true)] });
    const topicId = "top_plugin_sync";
    const { bot } = await host.call("listBotSessions", { topicId }, root);
    const created = await host.call(
      "createSession",
      { topicId, title: "文献专家任务", roleId: "literature", parentSessionId: bot.homeChatId, reportToParent: true },
      root,
    );
    await host.call(
      "sendMessage",
      { topicId, sessionId: created.sessionId, text: "深度精读五篇论文", clientOperationId: "op-lit-1" },
      root,
    );
    const live = host.live.get(created.sessionId);
    expect(live?.active()).toBe(true);

    // 1. 仅升级版本号（0.1.4 -> 0.1.5）且构建中短暂 ready=false：绝不强杀运行中专家，仅标记下轮重连。
    await host.syncRoles({ revision: 2, sources: [makeSource("0.1.5", false)] });
    expect(host.live.get(created.sessionId)).toBe(live);
    expect(live.active()).toBe(true);
    expect(live.reconnect).toBe(true);

    // 2. 插件被彻底卸载移除：强停并标记为 failed + interruptedByRestart，同时向父 Bot 自动投递回报。
    await host.syncRoles({ revision: 3, sources: [] });
    await new Promise((r) => setTimeout(r, 80));
    const childSnap = await host.call("getSnapshot", { topicId, sessionId: created.sessionId }, root);
    expect(childSnap.session.status).toBe("idle");
    expect(childSnap.session.workerState).toBe("failed");
    expect(childSnap.session.interruptedByRestart).toBe(true);
    const parentSnap = await host.call("getSnapshot", { topicId, sessionId: bot.homeChatId }, root);
    expect(
      parentSnap.messages.some(
        (m: any) =>
          m.type === "user" &&
          String(m.text || "").includes("【子会话自动回报】") &&
          String(m.text || "").includes("文献专家任务"),
      ),
    ).toBe(true);
  });

  it("启动扫描自动自愈历史被插件变更误标为 settled 的受管子会话，使其可一键恢复", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dashbear-journal-heal-"));
    const root = await mkdtemp(join(tmpdir(), "dashbear-topic-heal-"));
    roots.push(dir, root);
    const dummyAdapter = () => ({
      canSteer: () => false,
      async prepare() {},
      async send() {},
      async cancel() {},
      async close() {},
    });
    const host1 = new Host(dir, () => {}, () => dummyAdapter());
    const topicId = "top_heal";
    const { bot } = await host1.call("listBotSessions", { topicId }, root);
    const created = await host1.call(
      "createSession",
      { topicId, title: "误杀文献专家", parentSessionId: bot.homeChatId, reportToParent: true },
      root,
    );
    const child = host1.j.session({ topicId, sessionId: created.sessionId });
    child.status = "idle";
    child.workerState = "settled";
    delete child.interruptedByRestart;
    host1.j.message(child, { type: "notice", text: "专家已停用或版本已变化，已停止当前连接。" });
    host1.j.message(child, { type: "notice", recovery: "stopped", text: "本轮已停止。已执行的操作不会撤销。" });
    host1.j.update(child);
    await host1.close();

    // 重启后新 Host 应自动将它纠正为 failed + interruptedByRestart，可供一键恢复。
    const host2 = new Host(dir, () => {}, () => dummyAdapter());
    hosts.push(host2);
    const snap = await host2.call("getSnapshot", { topicId, sessionId: created.sessionId }, root);
    expect(snap.session.workerState).toBe("failed");
    expect(snap.session.interruptedByRestart).toBe(true);
  });

  it("ACP 适配器 interruptTurn 发送 session/cancel 并复用热连接；乐观气泡与真实消息共享稳定 turn.key", async () => {
    const { RpcAdapter } = await import("../desktop/lib/chat/rpc-adapter.cjs");
    const notifications: any[] = [];
    let finishPrompt!: (v: any) => void;
    const rpc = {
      call: (method: string) => {
        if (method === "session/prompt") {
          return new Promise((resolve) => {
            finishPrompt = resolve;
          });
        }
        return Promise.resolve({});
      },
      notify: (method: string, params: any) => {
        notifications.push({ method, params });
        if (method === "session/cancel") finishPrompt?.({ stopReason: "cancelled" });
      },
      close: () => Promise.resolve(),
    };
    const adapter = new RpcAdapter(
      { provider: "agy", cwd: process.cwd() },
      process.cwd(),
      () => {},
      () => Promise.reject(Error("no")),
      () => rpc,
    );
    adapter.rpc = rpc;
    adapter.id = "acp-sess-1";
    adapter.caps = {};
    const sendPromise = adapter.send("原任务", []).catch(() => {});
    const reused = await adapter.interruptTurn();
    await sendPromise;
    expect(reused).toBe(true);
    expect(notifications.some((n) => n.method === "session/cancel" && n.params?.sessionId === "acp-sess-1")).toBe(true);

    const { conversationTurns } = await import("../desktop/renderer-src/views/conversation/work.js");
    const opId = "op-stable-1";
    const [optTurn] = conversationTurns([
      {
        id: "opt-" + opId,
        turnId: "opt-" + opId,
        type: "user",
        text: "你好",
        clientOperationId: opId,
        delivery: "stored",
        createdAt: 1,
      },
    ]);
    const [realTurn] = conversationTurns([
      {
        id: "real-msg-uuid",
        turnId: "real-turn-uuid",
        type: "user",
        text: "你好",
        clientOperationId: opId,
        delivery: "dispatching",
        createdAt: 2,
      },
    ]);
    expect(optTurn.key).toBe(realTurn.key);
  });

  it("一键恢复中断同时恢复主干 Bot 与派工子会话，且 listTurnOutline 返回全会话轻量目录", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-home-resume-outline-"));
    roots.push(root);
    const resumedRoles: string[] = [];

    const host = new Host(
      join(root, "ui"),
      () => {},
      (session: any) => ({
        async prepare() {},
        send(prompt: string) {
          if (prompt.includes("桌面已重启恢复")) resumedRoles.push(session.role);
          return new Promise(() => {});
        },
        async cancel() {},
        async close() {},
      }),
    );
    hosts.push(host);

    const topicId = "top_home_and_worker";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const homeScope = { topicId, sessionId: bot.homeChatId };
    const homeSess = host.j.session(homeScope);
    // 写入多条历史消息，含真实用户消息、助手回复、隐形 resume 和子会话自动回执
    host.j.message(homeSess, { type: "user", text: "第一轮提问" });
    host.j.message(homeSess, { type: "assistant", text: "第一轮回答" });
    host.j.message(homeSess, { type: "user", text: "继续", synthetic: "resume" });
    host.j.message(homeSess, { type: "user", text: "【子会话自动回报】执行者「文献专家」已完成本轮执行。" });
    host.j.message(homeSess, { type: "user", text: "第二轮提问" });
    homeSess.turnId = randomUUID();
    homeSess.status = "idle";
    homeSess.interruptedByRestart = true;
    host.j.save(homeSess);

    // 验证 listTurnOutline 仅返回真实用户消息
    const outline = await host.call("listTurnOutline", homeScope, root);
    expect(outline.map((x: any) => x.text)).toEqual(["第一轮提问", "第二轮提问"]);

    // 同时放一个重启中断的派工子会话
    const c = await host.call("createSession", { topicId, roleId: "general", title: "中断派工" }, root);
    const worker = host.j.session({ topicId, sessionId: c.sessionId });
    worker.parentSessionId = bot.homeChatId;
    worker.reportToParent = true;
    worker.turnId = randomUUID();
    worker.status = "idle";
    worker.workerState = "failed";
    worker.interruptedByRestart = true;
    host.j.save(worker);

    // listTopicActivity 跨课题上报中断的主干与派工，供右上角全局按钮展示
    const activity = await host.call("listTopicActivity", undefined, root);
    const activityIds = activity.map((x: any) => x.sessionId);
    expect(activityIds).toContain(bot.homeChatId);
    expect(activityIds).toContain(c.sessionId);

    // 全局一键恢复中断（不传 topicId）：主干 + 派工同时无感恢复
    const res = await host.call("resumeInterruptedWorkers", {}, root);
    expect(res.count).toBe(2);
    expect(res.resumed.map((r: any) => r.sessionId).sort()).toEqual([bot.homeChatId, c.sessionId].sort());
    await new Promise((r) => setTimeout(r, 60));
    expect(resumedRoles.sort()).toEqual(["home", "subchat"]);
    expect(host.j.session(homeScope).interruptedByRestart).toBeUndefined();
  });

  it("待用户决策支持推送选项、用户自由回复自动作废、点选收敛为 answered，且 selectSession/saveDraft 不被慢 sendMessage 阻塞", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-ask-user-decision-"));
    roots.push(root);
    let releasePrepare: (() => void) | undefined;

    const host = new Host(
      join(root, "ui"),
      () => {},
      () => ({
        async prepare() {
          if (releasePrepare) return;
          await new Promise<void>((resolve) => {
            releasePrepare = resolve;
          });
        },
        async send() {},
        async cancel() {},
        async close() {},
      }),
    );
    hosts.push(host);

    const topicId = "top_decision";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const scope = { topicId, sessionId: bot.homeChatId };
    const homeSess = host.j.session(scope);

    // 1. 推送第一个待决策，再推送第二个时旧的自动作废
    const d1 = host.askUserDecision(homeSess, {
      title: "旧问题",
      question: "先做 A 还是 B？",
      options: [{ id: "opt-1", label: "选 A" }],
    });
    const d2 = host.askUserDecision(homeSess, {
      title: "路线拍板",
      question: "下一阶段主攻路线 1 还是路线 2？",
      options: [
        { id: "opt-1", label: "路线 1", recommended: true },
        { id: "opt-2", label: "路线 2" },
      ],
    });
    expect(host.j.session(scope).pendingDecision?.decisionId).toBe(d2.decisionId);
    const snap1 = await host.call("getSnapshot", scope, root);
    const m1 = snap1.messages.find((m: any) => m.id === d1.messageId);
    expect(m1?.decision?.state).toBe("superseded");

    // 2. 启动一条卡在 prepare() 的慢 sendMessage，同时验证 selectSession 与 saveDraft 毫秒级直出不阻塞
    const slowSend = host.call(
      "sendMessage",
      { ...scope, text: "我直接文字回复：先走路线 1 并补裸机测试", clientOperationId: randomUUID() },
      root,
    );
    await new Promise((r) => setTimeout(r, 25));
    const t0 = Date.now();
    await host.call("selectSession", scope, root);
    await host.call("saveDraft", { ...scope, text: "临时草稿", attachmentIds: [] }, root);
    expect(Date.now() - t0).toBeLessThan(300);

    // 放行 prepare()，用户直接文字回复未点选卡片 -> 待决策自动作废（superseded）
    releasePrepare?.();
    await slowSend;
    await new Promise((r) => setTimeout(r, 30));
    expect(host.j.session(scope).pendingDecision).toBeUndefined();
    const snap2 = await host.call("getSnapshot", scope, root);
    const m2 = snap2.messages.find((m: any) => m.id === d2.messageId);
    expect(m2?.decision?.state).toBe("superseded");

    // 3. 推送新决策并通过 decisionAnswer 点选 -> 状态收敛为 answered
    const d3 = host.askUserDecision(homeSess, {
      title: "是否继续",
      question: "是否启动 2026 补检？",
      options: [{ id: "opt-1", label: "立即启动" }],
    });
    await host.call(
      "sendMessage",
      {
        ...scope,
        text: "关于「是否继续」，我选择：立即启动",
        clientOperationId: randomUUID(),
        decisionAnswer: { decisionId: d3.decisionId, optionId: "opt-1", selectedLabel: "立即启动" },
      },
      root,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(host.j.session(scope).pendingDecision).toBeUndefined();
    const snap3 = await host.call("getSnapshot", scope, root);
    const m3 = snap3.messages.find((m: any) => m.id === d3.messageId);
    expect(m3?.decision?.state).toBe("answered");
    expect(m3?.decision?.selectedLabel).toBe("立即启动");

    // 4. Codex active writer 冲突：短暂重试一次后仍冲突时给出清晰中文指引
    const { connectHome } = require("../desktop/lib/chat/codex-recovery.cjs");
    let attempts = 0;
    await expect(
      connectHome({
        home: undefined,
        id: "thread-x",
        resume: async () => {
          attempts++;
          throw Error("thread thread-x already has an active writer");
        },
        start: async () => ({ thread: { id: "new" } }),
      }),
    ).rejects.toThrow(/already has an active writer.*关闭占用该线程的 Codex 窗口/);
    expect(attempts).toBe(2);
  });

  it("热连接在插件目录同步改变 roles.signature 后复用，仍可正常发起派工；且子会话 API 报错收束至主 Bot 不泄露到用户层恢复中断", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-warm-dispatch-apierr-"));
    roots.push(root);
    const parentReports: string[] = [];
    let homeTurn = 0;

    const host = new Host(
      join(root, "ui"),
      () => {},
      (s: any, _cwd: string, emit: (e: any) => void) => ({
        async send(text: string) {
          if (s.role === "home") {
            homeTurn++;
            if (text.includes("【子会话自动回报】")) {
              parentReports.push(text);
              emit({ type: "text", final: "已收到子会话 API 报错，改派其他线路" });
              return;
            }
            if (homeTurn === 2) {
              // 在热连接复用后的第 2 轮调用 onProposeExpert（此时 roles.signature 已发生变化）
              const live = host.live.get(s.sessionId);
              const receipt = await live.connection.onProposeExpert({
                roleId: "general",
                title: "API报错子任务",
                task: "触发远端 API 报错",
              });
              expect(receipt?.dispatched?.sessionId).toBeTruthy();
            }
            emit({ type: "text", final: `主干第 ${homeTurn} 轮完成` });
          } else {
            // 派工子会话触发普通 API 报错（不带重启中断特征）
            throw Error("API Error: 503 upstream provider unavailable");
          }
        },
        async cancel() {},
        async close() {},
      }),
    );
    hosts.push(host);
    host.policy.dispatch.autoStart = true;

    const topicId = "top_warm_apierr";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const homeScope = { topicId, sessionId: bot.homeChatId };

    // 第 1 轮建立热连接
    await host.call("sendMessage", { ...homeScope, text: "第一轮预热", clientOperationId: randomUUID() }, root);
    await new Promise((r) => setTimeout(r, 60));
    expect(host.live.get(bot.homeChatId)).toBeTruthy();

    // 模拟后台插件同步刷新 roles.signature（不强杀核心热连接）
    host.roles.signature = "sig-after-plugin-upgrade";

    // 第 2 轮复用同一条热连接并在轮内调用 onProposeExpert，绝不因旧 signature 报「当前轮次不能发起协作」
    await host.call("sendMessage", { ...homeScope, text: "第二轮派工", clientOperationId: randomUUID() }, root);
    // 回报通过异步派工队列投递。等待实际回报，避免并行测试下误判。
    await vi.waitFor(() => expect(parentReports.length).toBeGreaterThanOrEqual(1), { timeout: 3000 });
    expect(parentReports[0]).toContain("API Error: 503 upstream provider unavailable");

    // 核对出错子会话：workerState === "failed"，但绝不标记 interruptedByRestart，也不泄露到 listActivity / resumeInterruptedWorkers
    const { sessions } = await host.call("listBotSessions", topicId, root);
    const failedChild = sessions.find((item: any) => item.title === "API报错子任务");
    expect(failedChild).toBeTruthy();
    expect(failedChild.workerState).toBe("failed");
    expect(failedChild.interruptedByRestart).toBeUndefined();

    const activity = await host.call("listTopicActivity");
    expect(activity.some((row: any) => row.sessionId === failedChild.sessionId)).toBe(false);

    const resumeRes = await host.call("resumeInterruptedWorkers", {}, root);
    expect(resumeRes.count).toBe(0);

    // 验证前端 topic-activity 聚合也绝不会把普通 API failed 子会话计入全局「恢复中断」
    const { applySessionActivity, listInterruptedSessions } = await import("../desktop/renderer-src/topic-activity.js");
    const map = applySessionActivity({}, [failedChild]);
    expect(listInterruptedSessions(map)).toHaveLength(0);
  });

  it("未回复前被连续打断时，前序消息标为 superseded+mergedIntoNext 而非 unknown，且正文与附图链式并入新发送请求", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-carryover-steer-"));
    roots.push(root);
    const dispatches: Array<{ prompt: string; fileNames: string[] }> = [];
    const host = new Host(
      join(root, "ui"),
      () => {},
      () => ({
        canSteer: () => false,
        async prepare() {},
        send(prompt: string, files: any[]) {
          dispatches.push({ prompt, fileNames: files.map((f) => f.name) });
          return new Promise(() => {});
        },
        async interruptTurn() {
          return true;
        },
        async cancel() {},
        async close() {},
      }),
    );
    hosts.push(host);

    const topicId = "top_carryover";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const scope = { topicId, sessionId: bot.homeChatId };
    const img = await host.call(
      "uploadAttachment",
      { ...scope, name: "nav.png", mime: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) },
      root,
    );

    const first = await host.call(
      "sendMessage",
      { ...scope, text: "导航不对，尽快处理一下", attachmentIds: [img.id], clientOperationId: randomUUID() },
      root,
    );
    const second = await host.call(
      "steerMessage",
      {
        ...scope,
        turnId: first.turnId,
        version: 0,
        text: "包括导出的pdf也要有导航",
        fallbackInterrupt: true,
        clientOperationId: randomUUID(),
      },
      root,
    );
    await host.call(
      "steerMessage",
      {
        ...scope,
        turnId: second.turnId,
        version: 0,
        text: "另外字体也统一一下",
        fallbackInterrupt: true,
        clientOperationId: randomUUID(),
      },
      root,
    );

    expect(dispatches).toHaveLength(3);
    // 第 2 次打断：自动携带第 1 条正文与截图
    expect(dispatches[1]!.prompt).toContain("导航不对，尽快处理一下");
    expect(dispatches[1]!.prompt).toContain("包括导出的pdf也要有导航");
    expect(dispatches[1]!.fileNames).toContain("nav.png");
    // 第 3 次连续打断：链式保留第 1、2 条正文、截图与第 3 条补充
    expect(dispatches[2]!.prompt).toContain("导航不对，尽快处理一下");
    expect(dispatches[2]!.prompt).toContain("包括导出的pdf也要有导航");
    expect(dispatches[2]!.prompt).toContain("另外字体也统一一下");
    expect(dispatches[2]!.fileNames).toContain("nav.png");

    // 历史消息里前两条是 superseded + mergedIntoNext，绝不是吓人的 unknown（发送未确认）
    const snap = await host.call("getSnapshot", scope, root);
    const users = snap.messages.filter((m: any) => m.type === "user");
    expect(users).toHaveLength(3);
    expect(users[0]).toMatchObject({ delivery: "superseded", mergedIntoNext: true });
    expect(users[1]).toMatchObject({ delivery: "superseded", mergedIntoNext: true });
    expect(users.some((m: any) => m.delivery === "unknown")).toBe(false);
  });
});
