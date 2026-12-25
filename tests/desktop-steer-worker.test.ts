import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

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
    expect(afterParent.outbox?.items.length).toBe(1);
    expect(afterParent.outbox.items[0].text).toContain("【子会话自动回报】");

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

    await new Promise((r) => setTimeout(r, 80));
    expect(restartedSends.length).toBe(1);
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
});
