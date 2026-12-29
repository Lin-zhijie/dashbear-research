import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");

// 用可控的接收端核对真正进入 send / steer 的次数和身份，不把本机回执当作收件。
describe("运行中追加任务与旁问", () => {
  let dir: string,
    host: any,
    scope: { topicId: string; sessionId: string },
    received: any[],
    turns: any[],
    failPrepare: boolean;
  function open() {
    host = new Host(
      dir,
      () => {},
      (s: any, _: unknown, emit: Function, ask: Function) => ({
        async prepare() {
          if (failPrepare) throw Error("启动失败");
        },
        async send(text: string, files: any[]) {
          received.push({
            text,
            files: files.map((f) => readFileSync(f.path, "utf8")),
            session: s.sessionId,
            turn: s.turnId,
            permission: s.permission,
          });
          if (s.provider === "codex") emit({ type: "steerable" });
          await new Promise<void>((resolve, reject) =>
            turns.push({
              ask,
              done() {
                emit({ type: "text", final: "答 " + text });
                resolve();
              },
              reject,
            }),
          );
        },
        canSteer() {
          return s.provider === "codex";
        },
        async steer(text: string) {
          received.push({ text, turn: s.turnId, steer: true });
          if (text === "断开") throw Error("未确认");
        },
        async close() {},
      }),
    );
  }
  const call = (op: string, data: Record<string, unknown> = {}) => host.call(op, { ...scope, ...data }, dir);
  const snap = () => call("getSnapshot");
  const send = (text: string) => call("sendMessage", { text, clientOperationId: randomUUID() });
  const queue = async (action: string, d: Record<string, unknown> = {}) =>
    call("queueMessage", {
      action,
      clientOperationId: randomUUID(),
      version: (await snap()).draft.outbox?.version ?? 0,
      ...d,
    });
  const count = async (n: number) => vi.waitFor(() => expect(received).toHaveLength(n));
  const idle = async () => vi.waitFor(async () => expect((await snap()).session.status).toBe("idle"));
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "chat-outbox-"));
    received = [];
    turns = [];
    failPrepare = false;
    open();
    scope = { topicId: "a", sessionId: (await host.call("listBotSessions", "a", dir)).bot.homeChatId };
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("每轮位置送达模型，普通消息和原生插话不改用户原文，队列保留入队位置", async () => {
    const paneLocation = "文件 · test.pdf · 第 7 页";
    const { turnId } = await call("sendMessage", { text: "这里呢", paneLocation, clientOperationId: randomUUID() });
    await count(1);
    await queue("add", { turnId, text: "还是这一页", paneLocation });
    await call("steerMessage", { turnId, text: "请先看图", paneLocation: "绘图 · 变体 B", clientOperationId: randomUUID() });
    expect(received[1].text).toContain("绘图 · 变体 B");
    expect(received[1].text).not.toContain("第 7 页");
    turns[0].done();
    await count(3);
    for (const index of [0, 2]) {
      expect(received[index].text).toContain(paneLocation);
      expect(received[index].text.split("【右栏位置")).toHaveLength(2);
    }
    turns[1].done();
    await idle();
    const rows = (await snap()).messages.filter((m: any) => m.type === "user");
    expect(rows.map((m: any) => m.text)).toEqual(["这里呢", "请先看图", "还是这一页"]);
    expect(rows[2].paneLocation).toBe(paneLocation);
  });

  it("入队去重、排序、撤回和编辑，审批后离页续发，保留另写的草稿", async () => {
    const { turnId, messageId } = await send("首轮");
    const id = randomUUID(),
      data = { turnId, text: "第二", version: 0, clientOperationId: id };
    const [a, b] = await Promise.all([queue("add", data), queue("add", data)]);
    expect(a.queuedId).toBe(b.queuedId);
    await expect(queue("add", { ...data, text: "不同" })).rejects.toThrow();
    const file = await call("uploadAttachment", {
      name: "记录.csv",
      mime: "text/csv",
      bytes: new Uint8Array([65, 66]),
    });
    const c = await queue("add", {
      turnId,
      text: "第三",
      attachmentIds: [file.id],
      quote: { messageId, text: "首轮" },
    });
    await queue("move", { id: c.queuedId, to: 0 });
    await queue("edit", { id: c.queuedId, text: "修订" });
    const d = await queue("add", { turnId, text: "撤回" });
    await queue("remove", { id: d.queuedId });
    await expect(queue("remove", { id: a.queuedId, version: 0 })).rejects.toThrow();
    await call("saveDraft", { text: "新写的", attachmentIds: [] });
    const answer = turns[0].ask({ id: 3, title: "批准？", options: [{ id: "ok", label: "确认" }] });
    const req = (await snap()).pendingAnchor;
    await expect(
      call("steerMessage", { turnId, text: "不许", clientOperationId: randomUUID() }),
    ).rejects.toThrow();
    expect(received).toHaveLength(1);
    const other = (await host.call("listBotSessions", "b", dir)).bot.homeChatId;
    expect((await call("getSnapshot", { topicId: "b", sessionId: other })).draft.outbox).toBeUndefined();
    await expect(call("getSnapshot", { topicId: "b" })).rejects.toThrow();
    await call("respond", { requestId: req, optionId: "ok" });
    await answer;
    turns[0].done();
    await count(2);
    expect(received[1].text).toContain("> 首轮\n\n修订");
    expect(received[1].files).toEqual(["AB"]);
    turns[1].done();
    await count(3);
    expect(received[2].text).toBe("第二");
    turns[2].done();
    await idle();
    expect((await snap()).draft.text).toBe("新写的");
    expect((await call("getReceipt", { clientOperationId: a.queuedId })).delivery).toBe("completed");
  });
  it.each(["stop", "restart", "failure", "prepare"])(
    "%s 中断暂停，重启无自动重放，单发不触发余下各项",
    async (mode) => {
      const { turnId } = await send("开始");
      for (const text of ["甲", "乙"]) await queue("add", { text, turnId });
      if (mode === "stop") await call("stopTurn", { turnId });
      if (mode === "failure") {
        turns[0].reject(Error("异常"));
        await idle();
      }
      if (mode === "prepare") {
        failPrepare = true;
        turns[0].done();
        await vi.waitFor(async () => expect((await snap()).draft.outbox.paused).toBeTruthy());
        failPrepare = false;
      }
      await host.close();
      open();
      expect((await snap()).draft.outbox.paused).toBeTruthy();
      expect(received).toHaveLength(1);
      await queue("once");
      await count(2);
      turns[1].done();
      await idle();
      expect((await snap()).draft.outbox.paused).toBeTruthy();
      expect(received).toHaveLength(2);
      await queue("resume");
      await count(3);
      turns[2].done();
      await idle();
      expect(received.map((x) => x.text)).toEqual(["开始", "甲", "乙"]);
    },
  );

  it("插话同轮同号只接收一次，未知和过时操作不会变成下一轮", async () => {
    const { turnId } = await send("起点");
    const d = { turnId, text: "追加", clientOperationId: randomUUID() };
    await Promise.all([call("steerMessage", d), call("steerMessage", d)]);
    expect(received[1]).toMatchObject({ turn: turnId, steer: true, text: "追加" });
    await queue("add", { turnId, text: "待发" });
    const x = { ...d, text: "断开", clientOperationId: randomUUID() };
    expect((await call("steerMessage", x)).delivery).toBe("unknown");
    turns[0].done();
    await idle();
    expect((await snap()).draft.outbox.paused).toBeTruthy();
    await host.close();
    open();
    expect((await call("steerMessage", x)).delivery).toBe("unknown");
    await expect(call("steerMessage", { ...d, clientOperationId: randomUUID() })).rejects.toThrow();
    expect(received).toHaveLength(3);
  });
  it("旁问按最近完成的公开上下文独立首发，重入不重发且主稿不变", async () => {
    await send("过界内容");
    turns[0].done();
    await idle();
    await send("/clear");
    await send("主问题");
    turns[1].done();
    await idle();
    await call("saveDraft", { text: "另有草稿", attachmentIds: [] });
    const before = await snap(),
      d = {
        aside: true,
        messageId: before.messages.at(-1).id,
        mode: "public",
        question: "旁问",
        clientOperationId: randomUUID(),
      };
    const child = await call("branchSession", d);
    expect(received[2]).toMatchObject({ session: child.sessionId, permission: "readOnly" });
    expect(received[2].text).toContain("答 主问题");
    expect(received[2].text).not.toContain("过界内容");
    expect(received[2].text.endsWith("旁问")).toBe(true);
    turns[2].done();
    await host.close();
    open();
    expect((await call("branchSession", d)).sessionId).toBe(child.sessionId);
    expect(received).toHaveLength(3);
    expect((await snap()).draft.text).toBe("另有草稿");
    expect((await snap()).messages).toEqual(before.messages);
    expect((await call("getSnapshot", child)).session.source.aside).toBe(true);
    await send("后文");
    turns[3].done();
    await idle();
    await expect(call("branchSession", { ...d, clientOperationId: randomUUID() })).rejects.toThrow();
  });
  it("旁问启动失败保留子稿，只有明确重试才发送", async () => {
    await send("主问题");
    turns[0].done();
    await idle();
    failPrepare = true;
    const child = await call("branchSession", {
      aside: true,
      messageId: (await snap()).messages.at(-1).id,
      mode: "public",
      question: "旁问",
      clientOperationId: randomUUID(),
    });
    expect(child.firstFailed).toBe(true);
    await host.close();
    open();
    failPrepare = false;
    const { draft } = await call("getSnapshot", child);
    expect(draft.text).toBe("旁问");
    expect(received).toHaveLength(1);
    await call("sendMessage", { ...child, ...draft });
    expect(received).toHaveLength(2);
  });

  it("未确认轮内能力时拒绝插话，队列仍可主动撤销", async () => {
    await call("setOption", { provider: "claude" });
    const { turnId } = await send("起点");
    await expect(
      call("steerMessage", { turnId, text: "不能另开下一轮", clientOperationId: randomUUID() }),
    ).rejects.toThrow();
    await queue("add", { turnId, text: "待发" });
    await queue("clear");
    turns[0].done();
    await idle();
    expect(received).toHaveLength(1);
  });
  it("队首投递中断，未知项与余项分开持久化，重启不重入", async () => {
    const { turnId } = await send("原轮");
    const first = await queue("add", { turnId, text: "队首" });
    await queue("add", { turnId, text: "余项" });
    turns[0].done();
    await count(2);
    await host.close();
    open();
    const d = { text: "队首", clientOperationId: first.queuedId };
    expect((await call("sendMessage", d)).delivery).toBe("unknown");
    const { draft, messages } = await snap();
    expect(messages.filter((x: any) => x.text === "队首")).toHaveLength(1);
    expect(draft.outbox.items.map((x: any) => x.text)).toEqual(["余项"]);
    expect(draft.outbox.paused).toBeTruthy();
    expect(received).toHaveLength(2);
  });

  it("两项失败各自保留原因，移动、暂停、重开和撤回不把错误转移给正常项", async () => {
    const { turnId } = await send("当前轮");
    const upload = () =>
      call("uploadAttachment", { name: "记录.csv", mime: "text/csv", bytes: new Uint8Array([65, 66]) });
    const first = await upload(),
      second = await upload();
    const a = await queue("add", { turnId, text: "甲", attachmentIds: [first.id] });
    const b = await queue("add", { turnId, text: "乙", attachmentIds: [first.id, second.id] });
    const c = await queue("add", { turnId, text: "丙" });
    const box = async () => (await snap()).draft.outbox;
    writeFileSync(join(host.j.files, first.id), "XY");
    turns[0].done();
    await vi.waitFor(async () =>
      expect((await box()).items[0].failure).toEqual({ reason: "changed", attachment: 1 }),
    );
    await queue("move", { id: b.queuedId, to: 0 });
    // 让乙在第二个附件上失败。甲仍保留上次实际检测的结果，直到再次验件或撤回。
    writeFileSync(join(host.j.files, first.id), "AB");
    host.j.db.prepare("UPDATE files SET data=json_remove(data,'$.sha256') WHERE id=?").run(second.id);
    await queue("once");
    await vi.waitFor(async () =>
      expect((await box()).items[0].failure).toEqual({ reason: "unverified", attachment: 2 }),
    );
    await queue("pause");
    expect((await box()).paused).toBe("已暂停");
    await host.close();
    open();
    expect((await box()).paused).toContain("重启");
    await queue("remove", { id: a.queuedId });
    expect((await box()).items[0].failure.reason).toBe("unverified");
    await queue("remove", { id: b.queuedId });
    const rest = await box();
    expect(rest.items[0].failure).toBeUndefined();
    expect(rest.paused).toContain("重启");
    expect(received).toHaveLength(1);
    for (const op of [a, b, c])
      expect(await call("getReceipt", { clientOperationId: op.queuedId })).toBeNull();
    await queue("resume");
    await count(2);
    turns[1].done();
    await idle();
    expect(received[1].text).toBe("丙");
    expect((await call("getReceipt", { clientOperationId: c.queuedId })).delivery).toBe("completed");
  });

  it.each(["撤回", "移位", "换件"])("%s 后迟到的准备异常不能覆盖新的状态", async (action) => {
    // 宿主正常会串行控制。这里直接在调度边界注入异步拒绝，模拟事务换首或版本更新。
    const { advance } = createRequire(import.meta.url)("../desktop/lib/chat/outbox.cjs");
    const head = { clientOperationId: "a", attachmentIds: [] };
    const next = { clientOperationId: "b", attachmentIds: [] };
    const box = { items: [head, next], version: "v1", paused: "" };
    let fail!: (error: Error) => void;
    const update = vi.fn();
    const result = advance(
      {
        send: () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
        j: { update },
      },
      { status: "idle", outbox: box },
      {},
    );
    if (action === "撤回") box.items.shift();
    if (action === "移位") box.items.reverse();
    if (action === "换件") {
      box.version = "v2";
      box.items[0] = { ...head };
    }
    box.paused = "用户暂停";
    fail(Error("C:/secret/identity.csv"));
    await result;
    expect(update).not.toHaveBeenCalled();
    expect(box.paused).toBe("用户暂停");
    expect(box.items[0]).not.toHaveProperty("failure");
  });
});
