import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { composeInstructions } = load("../desktop/lib/chat/bot-context.cjs");
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");

const roots: string[] = [];
const hosts: any[] = [];
afterEach(async () => {
  while (hosts.length) {
    await hosts.pop()!.close().catch(() => {});
  }
  while (roots.length) {
    const dir = roots.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

type FakeAdapterCtrl = {
  adapter: any;
  finish: () => void;
  fail: (err: Error) => void;
  sendCalls: string[];
  steerCalls: { body: string; opId: string }[];
};

function createFakeAdapter(options: { canSteer?: boolean; autoFinish?: boolean } = {}): FakeAdapterCtrl {
  const steerCalls: { body: string; opId: string }[] = [];
  const sendCalls: string[] = [];
  let running = false;
  let resolveTurn: (() => void) | undefined;
  let rejectTurn: ((err: Error) => void) | undefined;

  const adapter = {
    canSteer: () => Boolean(options.canSteer),
    async prepare() {},
    send(prompt: string) {
      running = true;
      sendCalls.push(prompt);
      if (options.autoFinish) {
        running = false;
        return Promise.resolve({ turnId: randomUUID() });
      }
      return new Promise((resolve, reject) => {
        resolveTurn = () => {
          running = false;
          resolve({ turnId: randomUUID() });
        };
        rejectTurn = (err) => {
          running = false;
          reject(err);
        };
      });
    },
    async steer(body: string, _files: any[], opId: string) {
      steerCalls.push({ body, opId });
      return {};
    },
    async cancel() {
      resolveTurn?.();
      resolveTurn = undefined;
      rejectTurn = undefined;
    },
    async close() {
      running = false;
      resolveTurn?.();
      resolveTurn = undefined;
      rejectTurn = undefined;
    },
    active: () => running,
  };

  return {
    adapter,
    sendCalls,
    steerCalls,
    finish: () => {
      resolveTurn?.();
      resolveTurn = undefined;
      rejectTurn = undefined;
    },
    fail: (err: Error) => {
      rejectTurn?.(err);
      resolveTurn = undefined;
      rejectTurn = undefined;
    },
  };
}

async function setupHost(factory?: (s: any) => FakeAdapterCtrl) {
  const root = await mkdtemp(join(tmpdir(), "dashbear-steer-"));
  roots.push(root);
  const ctrls = new Map<string, FakeAdapterCtrl>();
  const host = new Host(
    join(root, "ui"),
    () => {},
    (s: any) => {
      const ctrl = factory ? factory(s) : createFakeAdapter();
      ctrls.set(s.sessionId, ctrl);
      return ctrl.adapter;
    },
  );
  hosts.push(host);
  const topicId = "top_steer_test";
  const { bot } = await host.call("listBotSessions", topicId, root);
  const parent = host.j.session({ topicId, sessionId: bot.homeChatId });
  const created = await host.call("createSession", { topicId, roleId: "general", title: "调研专家" }, root);
  const child = host.j.session({ topicId, sessionId: created.sessionId });
  child.parentSessionId = parent.sessionId;
  child.reportToParent = true;
  child.workerState = "running";
  host.j.update(child);
  return { root, host, topicId, bot, parent, child, ctrls };
}

describe("dashbear_steer_worker 与派工生命周期修复", () => {
  it("席位提示词引导课题 Bot 与页面常驻 Bot 使用 dashbear_steer_worker，且不暴露给普通执行者", () => {
    const core = composeInstructions({
      role: "home",
      topicId: "top_1",
      guidance: { id: "core", topicId: "top_1", topicRoot: "/tmp/t" },
    });
    expect(core.text).toContain("dashbear_steer_worker");

    const resident = composeInstructions({
      role: "subchat",
      residentPage: "plugin:literature",
      roleId: "literature",
      topicId: "top_1",
      guidance: { id: "literature", source: "文献台", topicId: "top_1", topicRoot: "/tmp/t" },
    });
    expect(resident.text).toContain("dashbear_steer_worker");

    const worker = composeInstructions({
      role: "subchat",
      roleId: "literature",
      topicId: "top_1",
      guidance: { id: "literature", source: "文献台", topicId: "top_1", topicRoot: "/tmp/t" },
    });
    expect(worker.text).not.toContain("dashbear_steer_worker");
  });

  it("roleTools 仅向拥有 onSteerWorker 的主管会话暴露工具并校验参数", async () => {
    const calls: any[] = [];
    const root = await mkdtemp(join(tmpdir(), "dashbear-steer-tools-"));
    roots.push(root);
    const supervisor = {
      role: "home",
      status: "replying",
      turnId: "turn_1",
      generation: 1,
      cwd: root,
      guidance: { id: "core", topicId: "top_1" },
      onSteerWorker: async (input: any) => {
        calls.push(input);
        return { sessionId: input.sessionId, title: "子会话 A", delivery: "steered" };
      },
    };
    const supTools = await roleTools(supervisor, { deferTransport: true });
    const workerTools = await roleTools({ ...supervisor, role: "subchat" }, { deferTransport: true });
    try {
      expect((await supTools.native()).map((t: any) => t.name)).toContain("dashbear_steer_worker");
      expect((await workerTools.native()).map((t: any) => t.name)).not.toContain("dashbear_steer_worker");

      expect((await supTools.call({ tool: "dashbear_steer_worker", arguments: { sessionId: "s1", message: "   " } })).success).toBe(false);
      expect((await supTools.call({ tool: "dashbear_steer_worker", arguments: { sessionId: "s1", message: "补充", mode: "bogus" } })).success).toBe(false);
      expect((await supTools.call({ tool: "dashbear_steer_worker", arguments: { sessionId: "s1", message: "补充", extra: 1 } })).success).toBe(false);

      const ok = await supTools.call({ tool: "dashbear_steer_worker", arguments: { sessionId: "s1", message: "  新增清单要求  " } });
      expect(ok.success).toBe(true);
      expect(calls).toEqual([{ sessionId: "s1", message: "新增清单要求", mode: "steer" }]);
      expect(ok.contentItems[0].text).toContain("已实时轮内插话");
    } finally {
      supTools.close();
      workerTools.close();
    }
  });

  it("拒绝向非当前会话派发或已归档的子会话发送指令", async () => {
    const { root, host, topicId, parent } = await setupHost();
    const strangerCreated = await host.call("createSession", { topicId, roleId: "general", title: "无关会话" }, root);
    const stranger = host.j.session({ topicId, sessionId: strangerCreated.sessionId });
    stranger.parentSessionId = "other_parent";
    host.j.update(stranger);

    await expect(host.steerWorker(parent, { sessionId: stranger.sessionId, message: "插话" })).rejects.toThrow("仅可向当前会话派发的子会话");

    const archivedCreated = await host.call("createSession", { topicId, roleId: "general", title: "已归档" }, root);
    const archived = host.j.session({ topicId, sessionId: archivedCreated.sessionId });
    archived.parentSessionId = parent.sessionId;
    archived.archived = true;
    host.j.update(archived);

    await expect(host.steerWorker(parent, { sessionId: archived.sessionId, message: "插话" })).rejects.toThrow("已归档");
    await expect(host.steerWorker(parent, { sessionId: "nonexistent", message: "插话" })).rejects.toThrow("不存在");
  });

  it("空闲子会话直接唤醒发送并保留派工归属", async () => {
    const { host, topicId, parent, child, ctrls } = await setupHost();
    const res = await host.steerWorker(parent, { sessionId: child.sessionId, message: "遇到付费墙请列出清单" });
    const ctrl = ctrls.get(child.sessionId)!;
    expect(res.delivery).toBe("sent");
    expect(ctrl.sendCalls.length).toBe(1);
    expect(ctrl.sendCalls[0]).toContain("【来自「");
    expect(ctrl.sendCalls[0]).toContain("遇到付费墙请列出清单");

    const updated = host.j.session({ topicId, sessionId: child.sessionId });
    expect(updated.userOwned).toBeFalsy();
    expect(updated.workerState).toBe("running");
  });

  it("原生支持 steer 时走轮内实时插话，不中断当前轮", async () => {
    const { host, topicId, parent, child, ctrls } = await setupHost(() => createFakeAdapter({ canSteer: true }));
    await host.call("sendMessage", { topicId, sessionId: child.sessionId, text: "开始调研", internalDispatch: true, clientOperationId: randomUUID() }, child.cwd);
    const running = host.j.session({ topicId, sessionId: child.sessionId });
    running.canSteer = true;
    host.j.update(running);

    const res = await host.steerWorker(parent, { sessionId: child.sessionId, message: "补充：顺便记录需人工下载的链接", mode: "steer" });
    const ctrl = ctrls.get(child.sessionId)!;
    expect(res.delivery).toBe("steered");
    expect(ctrl.sendCalls.length).toBe(1);
    expect(ctrl.steerCalls.length).toBe(1);
    expect(ctrl.steerCalls[0].body).toContain("补充：顺便记录需人工下载的链接");
  });

  it("不支持原生 steer 时自动安全打断重发，且保留 internalDispatch 与 workerState", async () => {
    const sendLog: string[] = [];
    const { host, topicId, parent, child } = await setupHost(() => {
      const c = createFakeAdapter({ canSteer: false });
      const origSend = c.adapter.send;
      c.adapter.send = (p: string) => {
        sendLog.push(p);
        return origSend(p);
      };
      return c;
    });
    await host.call("sendMessage", { topicId, sessionId: child.sessionId, text: "开始调研", internalDispatch: true, clientOperationId: randomUUID() }, child.cwd);

    const res = await host.steerWorker(parent, { sessionId: child.sessionId, message: "马上调整方向：优先核对附件 4", mode: "steer" });
    expect(res.delivery).toBe("interrupted");
    expect(sendLog.length).toBe(2);
    expect(sendLog[1]).toContain("马上调整方向：优先核对附件 4");

    const after = host.j.session({ topicId, sessionId: child.sessionId });
    expect(after.userOwned).toBeFalsy();
    expect(after.workerState).toBe("running");
  });

  it("mode=interrupt 即使原生支持 steer 或存在排队项，也原子打断重发并保留派工归属", async () => {
    const sendLog: string[] = [];
    const steerLog: string[] = [];
    const { host, topicId, parent, child } = await setupHost(() => {
      const c = createFakeAdapter({ canSteer: true });
      const origSend = c.adapter.send;
      c.adapter.send = (p: string) => {
        sendLog.push(p);
        return origSend(p);
      };
      c.adapter.steer = async (b: string) => {
        steerLog.push(b);
        return {};
      };
      return c;
    });
    await host.call("sendMessage", { topicId, sessionId: child.sessionId, text: "开始调研", internalDispatch: true, clientOperationId: randomUUID() }, child.cwd);
    const running = host.j.session({ topicId, sessionId: child.sessionId });
    running.canSteer = true;
    host.j.update(running);

    await host.steerWorker(parent, { sessionId: child.sessionId, message: "队列中的常规补充", mode: "queue" });
    const res = await host.steerWorker(parent, { sessionId: child.sessionId, message: "紧急打断：停掉旧检索", mode: "interrupt" });
    expect(res.delivery).toBe("interrupted");
    expect(steerLog.length).toBe(0);
    expect(sendLog.length).toBe(2);
    expect(sendLog[1]).toContain("打断指令");
    expect(sendLog[1]).toContain("紧急打断：停掉旧检索");

    const after = host.j.session({ topicId, sessionId: child.sessionId });
    expect(after.userOwned).toBeFalsy();
    expect(after.workerState).toBe("running");
    expect(after.outbox?.items.length).toBe(1);
  });

  it("mode=queue 将补充要求排入子会话队列，不中断当前轮", async () => {
    const { host, topicId, parent, child, ctrls } = await setupHost(() => createFakeAdapter({ canSteer: false }));
    await host.call("sendMessage", { topicId, sessionId: child.sessionId, text: "开始调研", internalDispatch: true, clientOperationId: randomUUID() }, child.cwd);

    const res = await host.steerWorker(parent, { sessionId: child.sessionId, message: "完成后补充一份英文摘要", mode: "queue" });
    expect(res.delivery).toBe("queued");
    expect(ctrls.get(child.sessionId)!.sendCalls.length).toBe(1);

    const after = host.j.session({ topicId, sessionId: child.sessionId });
    expect(after.outbox?.items.length).toBe(1);
    expect(after.outbox.items[0].text).toContain("完成后补充一份英文摘要");
  });

  it("手动在派工子会话发「继续」不再误标 userOwned，完工后父 Bot 仍正常收到回报（含父忙碌排队）", async () => {
    const { host, topicId, parent, child, ctrls } = await setupHost();
    child.userOwned = true;
    child.workerState = "failed";
    child.interruptedByRestart = true;
    host.j.update(child);

    // 模拟研究者手动进入子会话发消息「继续」
    await host.call("sendMessage", { topicId, sessionId: child.sessionId, text: "继续", clientOperationId: randomUUID() }, child.cwd);
    const resumed = host.j.session({ topicId, sessionId: child.sessionId });
    expect(resumed.userOwned).toBeFalsy();
    expect(resumed.interruptedByRestart).toBeFalsy();
    expect(resumed.workerState).toBe("running");

    // 模拟父 Bot 此时正在忙碌回复
    await host.call("sendMessage", { topicId, sessionId: parent.sessionId, text: "整理报告中", clientOperationId: randomUUID() }, parent.cwd);
    expect(host.j.session({ topicId, sessionId: parent.sessionId }).status).toBe("replying");

    // 子会话完成 -> 应成功排入父 Bot 队列且记录 lastReportedTurnId
    ctrls.get(child.sessionId)!.finish();
    await new Promise((r) => setTimeout(r, 80));

    const afterParent = host.j.session({ topicId, sessionId: parent.sessionId });
    expect(afterParent.outbox).toBeUndefined();
    expect(afterParent.reportQueue?.length).toBe(1);
    expect(afterParent.reportQueue[0].text).toContain("【子会话自动回报】");

    const afterChild = host.j.session({ topicId, sessionId: child.sessionId });
    expect(afterChild.lastReportedTurnId).toBe(afterChild.turnId);
  });

  it("重启恢复将运行中派工标记为 failed + interruptedByRestart，并支持一键恢复", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-restart-"));
    roots.push(root);
    const uiDir = join(root, "ui");
    const topicId = "top_restart";

    // 第一个宿主启动一个子会话，模拟崩溃/重启时仍处于 replying
    const host1 = new Host(uiDir, () => {}, () => createFakeAdapter().adapter);
    const { bot } = await host1.call("listBotSessions", topicId, root);
    const parent = host1.j.session({ topicId, sessionId: bot.homeChatId });
    const c = await host1.call("createSession", { topicId, roleId: "general", title: "被打断的调研" }, root);
    const worker = host1.j.session({ topicId, sessionId: c.sessionId });
    worker.parentSessionId = parent.sessionId;
    worker.reportToParent = true;
    worker.status = "replying";
    worker.workerState = "running";
    worker.turnId = randomUUID();
    host1.j.save(worker);
    host1.j.db.close();

    // 第二个宿主重启加载同一 SQLite
    const restartedSends: string[] = [];
    const host2 = new Host(uiDir, () => {}, () => {
      const ctrl = createFakeAdapter();
      const origSend = ctrl.adapter.send;
      ctrl.adapter.send = (p: string) => {
        restartedSends.push(p);
        return origSend(p);
      };
      return ctrl.adapter;
    });
    hosts.push(host2);

    const afterRestart = host2.j.session({ topicId, sessionId: c.sessionId });
    expect(afterRestart.status).toBe("idle");
    expect(afterRestart.workerState).toBe("failed");
    expect(afterRestart.interruptedByRestart).toBe(true);
    expect(host2.j.public(afterRestart).interruptedByRestart).toBe(true);

    // 一键恢复
    const res = await host2.call("resumeInterruptedWorkers", { topicId }, root);
    expect(res.count).toBe(1);
    expect(res.resumed[0].sessionId).toBe(c.sessionId);

    await vi.waitFor(() => expect(restartedSends).toHaveLength(1), { timeout: 5000 });
    expect(restartedSends[0]).toContain("桌面已重启恢复");

    const afterResume = host2.j.session({ topicId, sessionId: c.sessionId });
    expect(afterResume.workerState).toBe("running");
    expect(afterResume.interruptedByRestart).toBeFalsy();
  });

  it("启动时自动修复旧版遗留的 userOwned=true 且末条为 disconnect 的中断派工", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-legacy-int-"));
    roots.push(root);
    const uiDir = join(root, "ui");
    const topicId = "top_legacy";

    const host1 = new Host(uiDir, () => {}, () => createFakeAdapter().adapter);
    const { bot } = await host1.call("listBotSessions", topicId, root);
    const parent = host1.j.session({ topicId, sessionId: bot.homeChatId });
    const c = await host1.call("createSession", { topicId, roleId: "general", title: "国际产业界摸底" }, root);
    const worker = host1.j.session({ topicId, sessionId: c.sessionId });
    worker.parentSessionId = parent.sessionId;
    worker.reportToParent = true;
    worker.status = "idle";
    worker.userOwned = true;
    delete worker.workerState;
    host1.j.save(worker);
    host1.j.message(worker, { type: "notice", recovery: "disconnect", text: "连接已结束" });
    host1.j.db.close();

    const host2 = new Host(uiDir, () => {}, () => createFakeAdapter().adapter);
    hosts.push(host2);
    const repaired = host2.j.public(host2.j.session({ topicId, sessionId: c.sessionId }));
    expect(repaired.workerState).toBe("failed");
    expect(repaired.interruptedByRestart).toBe(true);
    const res = await host2.call("resumeInterruptedWorkers", { topicId }, root);
    expect(res.count).toBe(1);
    expect(res.resumed[0].sessionId).toBe(c.sessionId);
  });

  it("异步派工启动前失败会显式标记 failed、写入原因、保留在出错态并回报父 Bot", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-start-fail-"));
    roots.push(root);
    const uiDir = join(root, "ui");
    const topicId = "top_start_fail";
    const parentReceived: string[] = [];

    const host = new Host(uiDir, () => {}, (session: any) => {
      const ctrl = createFakeAdapter();
      if (session.role === "subchat") {
        ctrl.adapter.prepare = async () => {
          throw Error("插件入口或清单已更新，请重启工作台后重新核对。");
        };
      } else {
        const origSend = ctrl.adapter.send;
        ctrl.adapter.send = (prompt: string) => {
          parentReceived.push(prompt);
          return origSend(prompt);
        };
      }
      return ctrl.adapter;
    });
    hosts.push(host);

    const { bot } = await host.call("listBotSessions", topicId, root);
    const parent = host.j.session({ topicId, sessionId: bot.homeChatId });
    const dispatched = await host.dispatchWorker(parent, {
      roleId: "general",
      title: "Round 3 · 差异化重绘第1组",
      task: "重绘 6 张图",
    });
    const childScope = { topicId, sessionId: dispatched.sessionId };

    // 等待异步启动失败落地并回报父 Bot
    await vi.waitFor(() => expect(parentReceived).toHaveLength(1), { timeout: 5000 });

    const snap = await host.call("getSnapshot", childScope, root);
    expect(snap.session.status).toBe("idle");
    expect(snap.session.workerState).toBe("failed");
    expect(snap.session.unread).toBe(0);
    expect(snap.messages.some((m: any) => m.type === "notice" && m.text.includes("插件入口或清单已更新"))).toBe(true);

    // 点开查看未进入首轮的失败派工，仍保留 failed，不会退回「已完成派工」
    const selected = await host.call("selectSession", childScope, root);
    expect(selected.workerState).toBe("failed");

    expect(parentReceived.length).toBe(1);
    expect(parentReceived[0]).toContain("中断出错");
    expect(parentReceived[0]).toContain("插件入口或清单已更新");
  });

  it("启动时自动修复旧版遗留的 0 消息未启动派工，并在一键恢复时补发原任务", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-legacy-unstarted-"));
    roots.push(root);
    const uiDir = join(root, "ui");
    const topicId = "top_legacy_unstarted";

    const host1 = new Host(uiDir, () => {}, () => createFakeAdapter().adapter);
    const { bot } = await host1.call("listBotSessions", topicId, root);
    const parent = host1.j.session({ topicId, sessionId: bot.homeChatId });
    const c = await host1.call("createSession", { topicId, roleId: "general", title: "卡在草稿的派工" }, root);
    const worker = host1.j.session({ topicId, sessionId: c.sessionId });
    worker.parentSessionId = parent.sessionId;
    worker.reportToParent = true;
    worker.assignment = "原始派工任务正文 XYZ";
    worker.draft.text = "原始派工任务正文 XYZ";
    worker.status = "idle";
    worker.generation = 0;
    delete worker.workerState;
    delete worker.turnId;
    host1.j.save(worker);
    host1.j.db.close();

    const sentPrompts: string[] = [];
    const host2 = new Host(uiDir, () => {}, () => {
      const ctrl = createFakeAdapter();
      const origSend = ctrl.adapter.send;
      ctrl.adapter.send = (prompt: string) => {
        sentPrompts.push(prompt);
        return origSend(prompt);
      };
      return ctrl.adapter;
    });
    hosts.push(host2);

    const repairedSnap = await host2.call("getSnapshot", { topicId, sessionId: c.sessionId }, root);
    expect(repairedSnap.session.workerState).toBe("failed");
    expect(repairedSnap.session.interruptedByRestart).toBeFalsy();
    expect(repairedSnap.messages.some((m: any) => m.type === "notice" && m.text.includes("未能进入首轮"))).toBe(true);

    const res = await host2.call("resumeInterruptedWorkers", { topicId }, root);
    expect(res.count).toBe(1);
    expect(res.resumed[0].sessionId).toBe(c.sessionId);

    await vi.waitFor(() => expect(sentPrompts).toHaveLength(1), { timeout: 5000 });
    expect(sentPrompts[0]).toContain("原始派工任务正文 XYZ");
    expect(sentPrompts[0]).not.toContain("桌面已重启恢复");
  });

  it("重复点击一键恢复失败时：不向父 Bot 刷屏回报，且子会话不堆叠重复报错通知", async () => {
    const root = await mkdtemp(join(tmpdir(), "dashbear-resume-nospam-"));
    roots.push(root);
    const uiDir = join(root, "ui");
    const topicId = "top_resume_nospam";
    const parentReceived: string[] = [];

    const host = new Host(uiDir, () => {}, (session: any) => {
      const ctrl = createFakeAdapter();
      if (session.role === "subchat") {
        ctrl.adapter.prepare = async () => {
          throw Error("原角色已停用，请恢复对应插件。历史仍可查看。");
        };
      } else {
        const origSend = ctrl.adapter.send;
        ctrl.adapter.send = (prompt: string) => {
          parentReceived.push(prompt);
          return origSend(prompt);
        };
      }
      return ctrl.adapter;
    });
    hosts.push(host);

    const { bot } = await host.call("listBotSessions", topicId, root);
    const parent = host.j.session({ topicId, sessionId: bot.homeChatId });
    const c = await host.call("createSession", { topicId, roleId: "general", title: "恢复失败不刷屏" }, root);
    const worker = host.j.session({ topicId, sessionId: c.sessionId });
    worker.parentSessionId = parent.sessionId;
    worker.reportToParent = true;
    worker.assignment = "原任务内容";
    worker.status = "idle";
    worker.workerState = "failed";
    host.j.save(worker);

    // 连续点击两次一键恢复
    await host.call("resumeInterruptedWorkers", { topicId }, root);
    await new Promise((r) => setTimeout(r, 80));
    await host.call("resumeInterruptedWorkers", { topicId }, root);
    await new Promise((r) => setTimeout(r, 80));

    expect(parentReceived.length).toBe(0);
    const snap = await host.call("getSnapshot", { topicId, sessionId: c.sessionId }, root);
    expect(snap.session.workerState).toBe("failed");
    const errNotices = snap.messages.filter(
      (m: any) => m.type === "notice" && m.text.includes("原角色已停用"),
    );
    expect(errNotices.length).toBe(1);
  });

  it("lookup 返回复用决策元数据，空闲续派使用续派头并支持切换 runId（运行中拒绝切换）", async () => {
    const { root, host, topicId, parent, child, ctrls } = await setupHost(() => createFakeAdapter({ canSteer: true }));
    const runId = `run_${randomUUID()}`;
    const runDir = join(root, "runs", "change", "2026-12-25-01-reuse");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "run.json"),
      JSON.stringify({ id: runId, topicId, status: "active", title: "续派目标任务" }),
    );
    host.lookupRun = async (_tid: string, id: string) =>
      id === runId ? { id, topicId, status: "active", title: "续派目标任务", directoryPath: runDir } : undefined;

    child.usage = { used: 24000, limit: 100000, ratio: 0.24, estimated: false };
    host.j.save(child);

    // 1. lookup 返回 status / workerState / ownedByMe / contextUsageRatio
    const looked = host.pageCollaboration(parent, { action: "lookup" });
    const entry = looked.candidates.find((c: any) => c.targetId === child.sessionId);
    expect(entry).toBeTruthy();
    expect(entry.status).toBe("idle");
    expect(entry.ownedByMe).toBe(true);
    expect(entry.roleId).toBe("general");
    expect(entry.contextUsageRatio).toBe(0.24);

    // 2. 空闲续派时使用「续派任务」头，并可同步绑定新 runId
    const res = await host.steerWorker(parent, {
      sessionId: child.sessionId,
      message: "请基于上一轮改稿继续补齐第 3 节",
      runId,
    });
    expect(res.delivery).toBe("sent");
    const ctrl = ctrls.get(child.sessionId)!;
    expect(ctrl.sendCalls[0]).toContain("【来自「");
    expect(ctrl.sendCalls[0]).toContain("的续派任务】");
    expect(ctrl.sendCalls[0]).toContain("请基于上一轮改稿继续补齐第 3 节");
    const afterReuse = host.j.session({ topicId, sessionId: child.sessionId });
    expect(afterReuse.currentRunId).toBe(runId);

    // 3. 运行中尝试切换 runId 应被明确拒绝（轮内冻结）
    await expect(
      host.steerWorker(parent, { sessionId: child.sessionId, message: "顺便切任务", runId }),
    ).rejects.toThrow("空闲续派时支持切换");
  });

  it("归档失败子会话会自动清掉父会话积压回报，且 Bot 可通过 dashbear_steer_worker(mode=archive) 批量收回旧中断派工", async () => {
    const { root, host, topicId, parent, child } = await setupHost();
    // 准备 2 条出错子会话 + 1 条正常已完成子会话
    const f1 = child;
    f1.workerState = "failed";
    f1.status = "idle";
    host.j.save(f1);

    const c2 = await host.call("createSession", { topicId, roleId: "general", title: "出错子会话 2" }, root);
    const f2 = host.j.session({ topicId, sessionId: c2.sessionId });
    f2.parentSessionId = parent.sessionId;
    f2.reportToParent = true;
    f2.workerState = "failed";
    f2.status = "idle";
    host.j.save(f2);

    const c3 = await host.call("createSession", { topicId, roleId: "general", title: "已完成子会话 3" }, root);
    const ok3 = host.j.session({ topicId, sessionId: c3.sessionId });
    ok3.parentSessionId = parent.sessionId;
    ok3.reportToParent = true;
    ok3.workerState = "settled";
    ok3.status = "idle";
    host.j.save(ok3);

    // 模拟父会话忙碌期间收到两条失败回报（含并发重复触发）
    parent.status = "replying";
    host.j.update(parent);
    await Promise.all([
      host.notifyParentCompletion(f1, { ok: false, error: "启动失败" }),
      host.notifyParentCompletion(f1, { ok: false, error: "启动失败" }),
      host.notifyParentCompletion(f2, { ok: false, error: "启动失败" }),
    ]);
    const queuedBefore = host.j.session({ topicId, sessionId: parent.sessionId }).reportQueue || [];
    expect(queuedBefore).toHaveLength(2);

    // Bot 调用 mode="archive", scope="failed" 一键归档全部出错派工，同时清掉它们的积压旧回报，不动已完成子会话
    const res = await host.steerWorker(parent, { mode: "archive", scope: "failed" });
    expect(res.delivery).toBe("archived");
    expect(res.archived.map((x: any) => x.sessionId).sort()).toEqual([f1.sessionId, f2.sessionId].sort());
    expect(host.j.session({ topicId, sessionId: f1.sessionId }).archived).toBe(true);
    expect(host.j.session({ topicId, sessionId: f2.sessionId }).archived).toBe(true);
    expect(host.j.session({ topicId, sessionId: ok3.sessionId }).archived).toBeFalsy();
    expect(host.j.session({ topicId, sessionId: parent.sessionId }).reportQueue).toBeUndefined();
  });
});
