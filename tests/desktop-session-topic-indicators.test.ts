/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ChatNavigation } from "../desktop/renderer-src/views/sessions/ChatNavigation.js";
import {
  isCompletedNoticeSession,
  isWorkingSession,
  sessionDisplayState,
} from "../desktop/renderer-src/views/sessions/logic.js";
import {
  applySessionActivity,
  createTopicActivitySync,
  pruneTopicActivity,
  summarizeTopicActivity,
  topicTabTooltip,
  type TopicActivityMap,
} from "../desktop/renderer-src/topic-activity.js";
import type { ChatSession } from "../desktop/renderer-src/chat-types.js";

const require = createRequire(import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");

const baseHome: ChatSession = {
  role: "home",
  sessionId: "home-a",
  topicId: "top_a",
  title: "课题 Bot",
  provider: "codex",
  status: "idle",
  preview: "",
  archived: false,
  seq: 1,
  generation: 0,
  updatedAt: 100,
  unread: 0,
};

function makeSession(id: string, patch: Partial<ChatSession> = {}): ChatSession {
  return {
    ...baseHome,
    role: "subchat",
    sessionId: id,
    title: id,
    ...patch,
  };
}

function renderNav(rows: ChatSession[], current?: string) {
  const noop = () => {};
  const bot = {
    topicId: "top_a",
    title: "课题助手",
    homeChatId: "home-a",
    provider: "codex" as const,
    selectedSessionId: current || "home-a",
  };
  return renderToStaticMarkup(
    React.createElement(ChatNavigation, {
      bot,
      rows,
      current,
      legacy: false,
      annotations: 0,
      create: noop,
      home: noop,
      archive: noop,
      open: noop,
      fail: noop,
    }),
  );
}

describe("会话与课题标签：工作中 vs 工作完成双态提示", () => {
  it("离开课题后会话结束，反复切回、乱序快照和延迟已读前的列表都不能复活角标", async () => {
    let map: TopicActivityMap = {};
    const publish = vi.fn((next: TopicActivityMap) => { map = next; });
    const sync = createTopicActivitySync(publish);
    const running = { ...baseHome, status: "replying" as const };
    const complete = { ...baseHome, unread: 1, seq: 2 };
    const idle = { ...baseHome, seq: 3 };
    const read = vi.fn(async () => [running]);
    const pending = sync.refresh(read);
    sync.update([running]);
    sync.update([complete]);
    sync.update([idle]);
    await pending;
    for (let i = 0; i < 50; i++) {
      sync.update([running, complete, idle]);
    }
    expect(map).toEqual({});
    expect(read).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(3);
    sync.update([{ ...running, seq: 4 }]);
    expect(summarizeTopicActivity(map, baseHome.topicId).workingCount).toBe(1);
    sync.update([{ ...running, seq: 5, archived: true }, { ...running, seq: 4 }]);
    expect(map).toEqual({});
  });

  it("全量空快照清除漏收的终态，保留请求中开始的工作，过期或失败的快照无副作用", async () => {
    let map: TopicActivityMap = {};
    const sync = createTopicActivitySync((next) => { map = next; });
    const old = makeSession("old", { status: "replying" });
    const next = makeSession("new", { topicId: "top_b", status: "replying", residentPage: "plugin:x" });
    await sync.refresh(async () => [old]);
    const stale = sync.refresh(async () => [{ ...old, seq: 10 }]);
    const empty = sync.refresh(async () => []);
    sync.update([next]);
    await Promise.all([empty, stale]);
    expect(map.top_a).toBeUndefined();
    expect(summarizeTopicActivity(map, "top_b").workingResidentPages).toEqual(["plugin:x"]);
    await expect(sync.refresh(async () => { throw Error("offline"); })).rejects.toThrow("offline");
    expect(summarizeTopicActivity(map, "top_b").workingCount).toBe(1);
    const deleted = sync.refresh(async () => [{ ...next, seq: 5 }]);
    sync.prune("top_b");
    await deleted;
    expect(map).toEqual({});
    for (const workerState of ["running", "asking_bot"] as const) {
      const idle = makeSession("w", { workerState, status: "idle", reportToParent: true });
      expect(isWorkingSession(idle)).toBe(false);
      expect(sessionDisplayState(idle).kind).toBe("idle");
    }
  });

  it("聊天宿主退出时撤销工作中和待审批，保留已完成，不接受退出前尚未返回的查询", async () => {
    let map: TopicActivityMap = {};
    const sync = createTopicActivitySync((next) => { map = next; });
    const working = makeSession("active", { status: "replying" });
    sync.update([working, { ...baseHome, unread: 1 }, makeSession("ask", { status: "needs_you", pendingCount: 1 })]);
    const late = sync.refresh(async () => [{ ...working, seq: 2 }]);
    expect(sync.offline()).toBe(true);
    expect(sync.offline()).toBe(false);
    await late;
    expect(summarizeTopicActivity(map, baseHome.topicId)).toMatchObject({
      workingCount: 0, completedCount: 1, pendingCount: 0,
    });
  });

  it("Antigravity 把 400 拆成正文后正常结束时，保留工具结果，失败只提示一次并允许手动继续", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-agy-400-"));
    const error = "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.";
    let map: TopicActivityMap = {};
    const sync = createTopicActivitySync((next) => { map = next; });
    const send = vi.fn();
    const h = new Host(dir, (frame: any) => {
      if (frame.type === "updated") sync.update([frame.session]);
    }, (_s: any, _dir: string, emit: (e: any) => void) => ({
      async send(text: string) {
        send(text);
        if (send.mock.calls.length > 1) {
          emit({ type: "text", delta: "报错示例如下\n" + error });
          return;
        }
        emit({ type: "tool", id: "read", name: "读取", status: "completed" });
        emit({ type: "text", delta: "\n" + error.slice(0, 10) });
        emit({ type: "text", delta: error.slice(10) + "\n" });
      },
      async close() {},
    }));
    try {
      const topicId = "top_agy";
      const { bot } = await h.call("listBotSessions", topicId, dir);
      const scope = { topicId, sessionId: bot.homeChatId };
      const home = h.j.session(scope);
      home.provider = "agy";
      h.j.update(home);
      await h.call("sendMessage", { ...scope, text: "核对", clientOperationId: randomUUID() }, dir);
      await vi.waitFor(() => expect(home.status).toBe("idle"));
      expect(send).toHaveBeenCalledTimes(1);
      const snapshot = await h.call("getSnapshot", scope, dir);
      expect(snapshot.messages.filter((m: any) => m.type === "error")).toMatchObject([
        { text: error, turnDurationMs: expect.any(Number) },
      ]);
      expect(snapshot.messages.some((m: any) => m.type === "assistant")).toBe(false);
      expect(snapshot.messages.some((m: any) => m.tool?.status === "completed")).toBe(true);
      expect(snapshot.messages.at(-1)).toMatchObject({ type: "notice", recovery: "invalid_request" });
      expect(snapshot.session.interruptedByRestart).toBeUndefined();
      expect(sessionDisplayState(snapshot.session).kind).toBe("failed");
      expect(summarizeTopicActivity(map, topicId)).toMatchObject({
        workingCount: 0, completedCount: 0, failedSessionId: scope.sessionId,
      });
      await h.call("markRead", { ...scope, seq: home.seq }, dir);
      expect(map).toEqual({});
      await h.call("sendMessage", {
        ...scope, text: "", resume: { recovery: "invalid_request" }, clientOperationId: randomUUID(),
      }, dir);
      await vi.waitFor(() => expect(home.status).toBe("idle"));
      expect(send).toHaveBeenCalledTimes(2);
      expect(summarizeTopicActivity(map, topicId).completedCount).toBe(1);
      expect(home.lastTurnFailed).toBeUndefined();
      // 同样的错误发生在派工时，仅向父会话回报失败，不制造第二份未读或可恢复的重启记录。
      const report = vi.spyOn(h, "notifyParentCompletion").mockResolvedValue(undefined);
      const child = h.j.create(topicId, dir, "派工", {
        provider: "agy", parentSessionId: scope.sessionId, reportToParent: true,
      });
      send.mockClear();
      await h.call("sendMessage", {
        topicId, sessionId: child.sessionId, text: "执行子任务", clientOperationId: randomUUID(),
      }, dir);
      await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
      expect(report).toHaveBeenCalledWith(child, { ok: false, error });
      expect(child).toMatchObject({ status: "idle", workerState: "failed", unread: 0 });
      expect(child.interruptedByRestart).toBeUndefined();
      expect(summarizeTopicActivity(map, topicId).workingCount).toBe(0);
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("状态投影准确区分工作中与工作完成，并严格排除所有派工子 Agent 的完成提示", () => {
    const homeWorking = makeSession("home-a", { role: "home", status: "replying" });
    expect(isWorkingSession(homeWorking)).toBe(true);
    expect(isCompletedNoticeSession(homeWorking)).toBe(false);
    expect(sessionDisplayState(homeWorking)).toMatchObject({
      kind: "running",
      label: "工作中",
      cls: "is-live",
    });

    const personalDone = makeSession("sub-1", { status: "idle", unread: 1 });
    expect(isWorkingSession(personalDone)).toBe(false);
    expect(isCompletedNoticeSession(personalDone)).toBe(true);
    expect(sessionDisplayState(personalDone)).toMatchObject({
      kind: "completed",
      label: "已完成",
      dotState: "completed",
      cls: "is-done",
    });

    // 派工子 Agent（无论 reportToParent / assignment / proposalId 哪种标记）在工作中计入工作态，完工后绝不提示完成
    const workerRunning = makeSession("w-1", {
      parentSessionId: "home-a",
      reportToParent: true,
      assignment: "跑回归",
      status: "replying",
    });
    expect(isWorkingSession(workerRunning)).toBe(true);
    expect(isCompletedNoticeSession(workerRunning)).toBe(false);

    const workerAsking = makeSession("w-ask", {
      parentSessionId: "home-a",
      reportToParent: true,
      workerState: "asking_bot",
      status: "needs_you",
      pendingCount: 1,
    });
    expect(isWorkingSession(workerAsking)).toBe(true);
    expect(isCompletedNoticeSession(workerAsking)).toBe(false);

    const workerDoneWithStaleUnread = makeSession("w-2", {
      parentSessionId: "home-a",
      assignment: "整理表格",
      status: "idle",
      unread: 3,
    });
    expect(isWorkingSession(workerDoneWithStaleUnread)).toBe(false);
    expect(isCompletedNoticeSession(workerDoneWithStaleUnread)).toBe(false);
    expect(sessionDisplayState(workerDoneWithStaleUnread).kind).toBe("idle");

    // 插件常驻专家工作时计入工作态，空闲时不在普通会话通道触发完成提示
    const residentWorking = makeSession("res-lit", {
      residentPage: "plugin:literature",
      roleName: "文献专家",
      status: "replying",
    });
    expect(isWorkingSession(residentWorking)).toBe(true);
    expect(isCompletedNoticeSession(residentWorking)).toBe(false);

    const residentIdleUnread = makeSession("res-lit", {
      residentPage: "plugin:literature",
      roleName: "文献专家",
      status: "idle",
      unread: 2,
    });
    expect(isCompletedNoticeSession(residentIdleUnread)).toBe(false);
  });

  it("跨课题活动聚合严格收敛：进行中/待决策不与已完成并存，进行中与待决策可并存，最后一条待决策优先于进行中", () => {
    let map: TopicActivityMap = {};
    const homeDone = makeSession("home-a", {
      role: "home",
      title: "主聊天",
      status: "idle",
      unread: 1,
      seq: 5,
      updatedAt: 200,
    });
    const subDone = makeSession("sub-done", {
      title: "架构方案讨论",
      status: "idle",
      unread: 1,
      seq: 3,
      updatedAt: 350,
    });
    const workerRunning = makeSession("w-run", {
      title: "实现双态提示",
      parentSessionId: "home-a",
      reportToParent: true,
      status: "replying",
      seq: 4,
      updatedAt: 300,
    });
    const residentRunning = makeSession("res-diag", {
      title: "绘图台助手",
      roleName: "绘图专家",
      residentPage: "plugin:diagram",
      status: "replying",
      seq: 2,
      updatedAt: 400,
    });
    const workerDoneUnread = makeSession("w-done", {
      title: "派工已完工",
      parentSessionId: "home-a",
      assignment: "验证",
      status: "idle",
      unread: 2,
      seq: 6,
      updatedAt: 500,
    });
    const creatorTemp = makeSession("creator-1", {
      topicId: "__topic_creator__:tmp",
      status: "replying",
      seq: 1,
    });

    // 1. 有派工/常驻在工作中时：只提示「工作中」，绝不同时提示「已完成」
    map = applySessionActivity(map, [
      homeDone,
      subDone,
      workerRunning,
      residentRunning,
      workerDoneUnread,
      creatorTemp,
    ]);
    const runningSummary = summarizeTopicActivity(map, "top_a");
    expect(runningSummary.workingCount).toBe(2);
    expect(runningSummary.workingSessions.map((s) => s.sessionId)).toEqual(["res-diag", "w-run"]);
    expect(runningSummary.workingResidentPages).toEqual(["plugin:diagram"]);
    expect(runningSummary.completedCount).toBe(0);
    expect(runningSummary.decisionCount).toBe(0);

    // 2. 主 Bot 推送待决策（即使同轮尚未完全回 idle）+ 后台仍有派工在跑：待决策与进行中并存，且不提示已完成
    const homeWithDecision = {
      ...homeDone,
      status: "replying" as const,
      seq: 6,
      pendingDecision: {
        decisionId: "dec-1",
        messageId: "msg-dec-1",
        title: "主攻路线拍板",
        question: "选路线 1 还是路线 2？",
        createdAt: 600,
      },
    };
    expect(sessionDisplayState(homeWithDecision)).toMatchObject({
      kind: "needs_you",
      label: "待决策",
      cls: "is-warn",
    });
    expect(isWorkingSession(homeWithDecision)).toBe(false);
    map = applySessionActivity(map, [homeWithDecision]);
    const decisionAndWork = summarizeTopicActivity(map, "top_a");
    expect(decisionAndWork.decisionCount).toBe(1);
    expect(decisionAndWork.workingCount).toBe(2);
    expect(decisionAndWork.completedCount).toBe(0);
    const tip = topicTabTooltip("科研课题甲", decisionAndWork);
    expect(tip).toContain("1 项待决策（主攻路线拍板）");
    expect(tip).toContain("2 个 AI 工作中");
    expect(tip).not.toContain("已完成");

    // 3. 后台全停但仍挂待决策：只显示待决策，绝不显示进行中或已完成
    map = applySessionActivity(map, [
      { ...workerRunning, seq: 5, status: "idle", unread: 0 },
      { ...residentRunning, seq: 3, status: "idle", unread: 1 },
      { ...homeWithDecision, seq: 7, status: "idle", unread: 1 },
    ]);
    const onlyDecision = summarizeTopicActivity(map, "top_a");
    expect(onlyDecision.decisionCount).toBe(1);
    expect(onlyDecision.workingCount).toBe(0);
    expect(onlyDecision.completedCount).toBe(0);

    // 4. 决策已解决 + 全部会话结束 + 主 Bot 向用户回报最终轮：此时才提示「已完成」
    map = applySessionActivity(map, [
      { ...homeDone, seq: 8, status: "idle", unread: 1, pendingDecision: undefined },
    ]);
    const finished = summarizeTopicActivity(map, "top_a");
    expect(finished.workingCount).toBe(0);
    expect(finished.decisionCount).toBe(0);
    expect(finished.completedCount).toBe(1);
    expect(finished.completedSessions.map((s) => s.sessionId)).toEqual(["home-a"]);

    // 过期旧 seq 帧不得覆盖新状态
    const sameRef = applySessionActivity(map, [{ ...homeDone, seq: 2, unread: 0 }]);
    expect(sameRef).toBe(map);

    // 查看并已读后自动消退完成提示
    map = applySessionActivity(map, [
      { ...subDone, seq: 4, unread: 0 },
      { ...homeDone, seq: 9, unread: 0 },
    ]);
    expect(summarizeTopicActivity(map, "top_a")).toMatchObject({
      workingCount: 0,
      completedCount: 0,
      decisionCount: 0,
      pendingCount: 0,
      workingResidentPages: [],
    });
    expect(Object.keys(map)).toHaveLength(0);

    // 删除课题时清理残留状态
    map = applySessionActivity(map, [homeDone]);
    map = pruneTopicActivity(map, "top_a");
    expect(summarizeTopicActivity(map, "top_a").completedCount).toBe(0);
  });

  it("ChatNavigation 渲染高辨识度「已完成」与动态「工作中」胶囊，派工完工不亮完成标", () => {
    const html = renderNav(
      [
        { ...baseHome, unread: 1 },
        makeSession("sub-working", { title: "实验分析", status: "replying" }),
        makeSession("sub-done", { title: "论文润色", status: "idle", unread: 2 }),
        makeSession("w-working", {
          title: "后台跑单测",
          parentSessionId: "home-a",
          reportToParent: true,
          status: "replying",
        }),
        makeSession("w-done", {
          title: "后台已完成派工",
          parentSessionId: "home-a",
          assignment: "归集数据",
          status: "idle",
          unread: 3,
        }),
      ],
      "sub-working",
    );

    expect(html).toContain('data-activity="completed"');
    expect(html).toContain("bc-status-pill is-completed");
    expect(html).toContain("已完成");
    expect(html).not.toContain("未读");

    expect(html).toContain('data-activity="working"');
    expect(html).toContain("bc-status-pill is-working");
    expect(html).toContain("工作中");

    // 派工已完成仍归入折叠区，不产生完成提示
    expect(html).toContain("当前派工");
    expect(html.replace(/<[^>]*>/g, "")).toContain("已完成派工1");
    expect(html).not.toContain("后台已完成派工");
  });

  it("后端 listTopicActivity 跨课题轻查询返回活跃与未读完成会话，且 stopTurn 主动停止不误增未读", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-activity-"));
    let releaseSlow: (() => void) | null = null;
    const h = new Host(dir, () => {}, (s: any) => ({
      async send(text: string) {
        if (text.includes("慢任务")) {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve;
          });
        }
      },
      close: vi.fn(),
    }));

    try {
      const { bot: botA } = await h.call("listBotSessions", "top_alpha", dir);
      await h.call("configureBot", { topicId: "top_alpha", title: "量子研究助手" }, dir);
      const { bot: botB } = await h.call("listBotSessions", "top_beta", dir);

      // 课题 A 主聊天正常完成一轮 -> 出现在 listTopicActivity，且带 Bot 展示名
      await h.call(
        "sendMessage",
        {
          topicId: "top_alpha",
          sessionId: botA.homeChatId,
          text: "快速整理",
          clientOperationId: randomUUID(),
        },
        dir,
      );
      await vi.waitFor(() => {
        expect(h.j.session({ topicId: "top_alpha", sessionId: botA.homeChatId }).status).toBe("idle");
      });

      // 课题 B 主聊天开启一轮并手动停止 -> 不应记未读，也不出现在 listTopicActivity
      const slowTurn = await h.call(
        "sendMessage",
        {
          topicId: "top_beta",
          sessionId: botB.homeChatId,
          text: "慢任务",
          clientOperationId: randomUUID(),
        },
        dir,
      );
      await vi.waitFor(() => expect(releaseSlow).not.toBeNull());

      // 运行期间，课题 B 出现在 listTopicActivity 中（status === replying）
      const midActivity = await h.call("listTopicActivity", undefined, dir);
      expect(midActivity).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            topicId: "top_alpha",
            sessionId: botA.homeChatId,
            title: "量子研究助手",
            status: "idle",
            unread: 1,
          }),
          expect.objectContaining({
            topicId: "top_beta",
            sessionId: botB.homeChatId,
            status: "replying",
          }),
        ]),
      );

      // 主动停止课题 B
      await h.call(
        "stopTurn",
        { topicId: "top_beta", sessionId: botB.homeChatId, turnId: slowTurn.turnId },
        dir,
      );
      releaseSlow?.();

      const afterStop = await h.call("listTopicActivity", undefined, dir);
      expect(afterStop.some((s: any) => s.topicId === "top_beta")).toBe(false);
      expect(h.j.session({ topicId: "top_beta", sessionId: botB.homeChatId }).unread).toBe(0);

      // 已读课题 A 后，listTopicActivity 恢复为空
      const alphaSnap = await h.call(
        "getSnapshot",
        { topicId: "top_alpha", sessionId: botA.homeChatId },
        dir,
      );
      await h.call(
        "markRead",
        { topicId: "top_alpha", sessionId: botA.homeChatId, seq: alphaSnap.session.seq },
        dir,
      );
      expect(await h.call("listTopicActivity", undefined, dir)).toEqual([]);
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("课题存在重启中断或出错会话时，页签不再放出主聊天旧的「已完成」徽章", () => {
    let map: TopicActivityMap = {};
    map = applySessionActivity(map, [
      { ...baseHome, unread: 1, seq: 2 },
      makeSession("w-int", {
        parentSessionId: "home-a",
        reportToParent: true,
        status: "idle",
        workerState: "failed",
        interruptedByRestart: true,
        seq: 2,
      }),
    ]);
    expect(summarizeTopicActivity(map, baseHome.topicId)).toMatchObject({
      workingCount: 0,
      completedCount: 0,
    });

    let errMap: TopicActivityMap = {};
    errMap = applySessionActivity(errMap, [
      { ...baseHome, status: "idle", unread: 1, lastTurnFailed: true, seq: 3 },
      makeSession("par-done", {
        role: "parallel",
        status: "idle",
        unread: 1,
        seq: 3,
      }),
    ]);
    expect(summarizeTopicActivity(errMap, baseHome.topicId)).toMatchObject({
      completedCount: 0,
      failedSessionId: baseHome.sessionId,
    });
  });

  it("重启恢复不会制造假的「已完成」未读，且一键恢复清中断标记时不闪烁完成态", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-restart-completed-"));
    const { rejectedAgyThread } = require("../desktop/lib/chat/agy-recovery.cjs");
    const h1 = new Host(dir, () => {}, () => ({
      async send() {
        await new Promise(() => {});
      },
      async close() {},
    }));
    const { bot } = await h1.call("listBotSessions", "top_rst", dir);
    const home = h1.j.session({ topicId: "top_rst", sessionId: bot.homeChatId });
    home.status = "replying";
    home.turnId = "turn-home";
    h1.j.update(home);

    const storedHome = h1.j.create("top_rst", dir, "并行未发", { provider: "codex" });
    storedHome.role = "parallel";
    storedHome.status = "replying";
    storedHome.turnId = "turn-stored";
    storedHome.deliveryOp = "op-stored";
    h1.j.db
      .prepare("INSERT INTO messages VALUES(?,?,?)")
      .run(storedHome.sessionId, "msg-stored", JSON.stringify({
        id: "msg-stored",
        type: "user",
        text: "尚未发送",
        turnId: "turn-stored",
        clientOperationId: "op-stored",
        delivery: "stored",
        createdAt: Date.now(),
      }));
    h1.j.db
      .prepare("INSERT INTO operations VALUES(?,?,?,?)")
      .run(storedHome.sessionId, "op-stored", "h", JSON.stringify({
        messageId: "msg-stored",
        turnId: "turn-stored",
        delivery: "stored",
      }));
    h1.j.update(storedHome);

    const personal = h1.j.create("top_rst", dir, "自建会话", { provider: "codex" });
    personal.status = "replying";
    personal.turnId = "turn-sub";
    h1.j.update(personal);
    h1.j.db.close();

    // 模拟崩溃重启恢复
    const h = new Host(dir, () => {}, () => ({
      async send() {
        await new Promise(() => {});
      },
      async close() {},
    }));
    try {
      const recoveredHome = h.j.session({ topicId: "top_rst", sessionId: bot.homeChatId });
      expect(recoveredHome.status).toBe("idle");
      expect(recoveredHome.interruptedByRestart).toBe(true);
      expect(recoveredHome.unread).toBe(0);
      expect(sessionDisplayState(recoveredHome).kind).toBe("failed");

      const recoveredStored = h.j.session({ topicId: "top_rst", sessionId: storedHome.sessionId });
      expect(recoveredStored.status).toBe("idle");
      expect(recoveredStored.interruptedByRestart).toBeUndefined();
      expect(recoveredStored.lastTurnFailed).toBe(true);
      expect(isCompletedNoticeSession(recoveredStored)).toBe(false);

      const recoveredPersonal = h.j.session({ topicId: "top_rst", sessionId: personal.sessionId });
      expect(recoveredPersonal.status).toBe("idle");
      expect(recoveredPersonal.lastTurnFailed).toBe(true);
      expect(isCompletedNoticeSession(recoveredPersonal)).toBe(false);

      // 模拟旧数据库里已带 unread:1 + interruptedByRestart:true，点击一键恢复也不闪出 completed
      recoveredHome.unread = 1;
      delete recoveredHome.lastTurnFailed;
      h.j.update(recoveredHome);
      const frames: any[] = [];
      const origPublish = h.j.publish;
      h.j.publish = (f: any) => {
        if (f.type === "updated" && f.session.sessionId === recoveredHome.sessionId) {
          frames.push(f.session);
        }
        origPublish(f);
      };
      await h.call("resumeInterruptedWorkers", { topicId: "top_rst" }, dir);
      expect(frames.length).toBeGreaterThan(0);
      expect(frames[0].interruptedByRestart).toBeUndefined();
      expect(frames[0].unread).toBe(0);
      expect(isCompletedNoticeSession(frames[0])).toBe(false);
      expect(rejectedAgyThread(h.j, recoveredHome)).toBeUndefined();
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Antigravity 非 400 单行服务错误以 end_turn 收尾时判为失败且不触发线程重建，普通多行示例不受影响", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-agy-429-"));
    const errText = "⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded for metric.";
    const { rejectedAgyThread } = require("../desktop/lib/chat/agy-recovery.cjs");
    let turn = 0;
    const h = new Host(dir, () => {}, (_s: any, _dir: string, emit: (e: any) => void) => ({
      async send() {
        turn++;
        if (turn === 1) {
          emit({ type: "text", delta: errText });
        } else {
          emit({ type: "text", delta: "参考报错如下：\n" + errText });
        }
      },
      async close() {},
    }));
    try {
      const topicId = "top_agy_429";
      const { bot } = await h.call("listBotSessions", topicId, dir);
      const scope = { topicId, sessionId: bot.homeChatId };
      const home = h.j.session(scope);
      home.provider = "agy";
      home.nativeId = "agy-thread";
      h.j.update(home);

      await h.call("sendMessage", { ...scope, text: "第一轮", clientOperationId: randomUUID() }, dir);
      await vi.waitFor(() => expect(home.status).toBe("idle"));
      expect(home.lastTurnFailed).toBe(true);
      expect(isCompletedNoticeSession(home)).toBe(false);
      expect(rejectedAgyThread(h.j, home)).toBeUndefined();
      const snap1 = await h.call("getSnapshot", scope, dir);
      expect(snap1.messages.at(-1)).toMatchObject({ type: "notice", recovery: "quota" });

      await h.call("sendMessage", { ...scope, text: "第二轮", clientOperationId: randomUUID() }, dir);
      await vi.waitFor(() => expect(home.status).toBe("idle"));
      expect(home.lastTurnFailed).toBeUndefined();
      expect(isCompletedNoticeSession(home)).toBe(true);
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
