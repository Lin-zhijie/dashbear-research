import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");

it("仅浏览模型时直接用当前连接，刷新仍会探测，能力查询不依赖模型快照", async () => {
  const root = await mkdtemp(join(tmpdir(), "chat-models-"));
  const discover = vi.fn(async () => ({ models: [{ id: "updated" }], workModes: [] }));
  const host = new Host(root, () => {}, () => ({ discover, async close() {} }));
  try {
    const topicId = "models";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const scope = { topicId, sessionId: bot.homeChatId };
    host.live.set(scope.sessionId, { adapter: { catalog: { models: [{ id: "live" }] } }, async close() {} });
    const menu = { ...scope, modelsOnly: true };
    expect((await host.call("getOptions", menu, root)).models[0].id).toBe("live");
    expect(discover).not.toHaveBeenCalled();
    expect((await host.call("getOptions", scope, root)).modeStatus).toBe("known");
    expect(discover).toHaveBeenCalledTimes(1);
    expect((await host.call("getOptions", { ...menu, refresh: true }, root)).models[0].id).toBe("updated");
    expect(discover).toHaveBeenCalledTimes(2);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("切换只保存阅读位置，空闲会话按序号核对尾页，草稿、待答和变化始终重读", async () => {
  const root = await mkdtemp(join(tmpdir(), "chat-revisit-"));
  const publish = vi.fn();
  const host = new Host(root, publish, () => { throw Error("浏览不应启动助手"); });
  try {
    const topicId = "switch";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const home = { topicId, sessionId: bot.homeChatId };
    const child = await host.call("createSession", { topicId, title: "对照" });
    const session = host.j.session(home);
    for (let i = 0; i < 300; i++) host.j.message(session, { type: "assistant", text: "材料 " + i });
    const history = vi.spyOn(host.j, "history");
    const first = await host.call("getSnapshot", home);
    expect(first.messages).toHaveLength(120);
    expect(first.earlier).toBe(true);
    const historySeq = first.session.seq;
    publish.mockClear();
    for (let i = 0; i < 10; i++) {
      await host.call("selectSession", child);
      await host.call("selectSession", home);
      const snapshot = await host.call("getSnapshot", { ...home, historySeq });
      expect(snapshot).toMatchObject({ historyUnchanged: true, session: { seq: historySeq }, messages: [] });
    }
    expect(history).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    expect((await host.call("listBotSessions", topicId, root)).bot.selectedSessionId).toBe(home.sessionId);
    await host.call("saveDraft", { ...home, text: "未发", attachmentIds: [] });
    const fresh = await host.call("getSnapshot", { ...home, historySeq });
    expect(fresh.draft.text).toBe("未发");
    expect(fresh.messages.at(-1).text).toBe("材料 299");
    expect(fresh.historyUnchanged).toBeUndefined();
    session.pendingCount = 1;
    expect((await host.call("getSnapshot", { ...home, historySeq: session.seq })).messages).toHaveLength(120);
    session.pendingCount = 0;
    session.status = "replying";
    expect((await host.call("getSnapshot", { ...home, historySeq: session.seq })).messages).toHaveLength(120);
    session.status = "idle";
    await expect(host.call("getSnapshot", { ...home, topicId: "other", historySeq })).rejects.toThrow();
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
