import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");

it("分支只由用户归档，按编号或范围收回派工都不能误伤用户会话", async () => {
  const root = await mkdtemp(join(tmpdir(), "dashbear-archive-"));
  const host = new Host(join(root, "ui"), () => {});
  clearTimeout(host.warmTimer);
  host.listProvidersCached = vi.fn().mockResolvedValue([{ provider: "codex", available: true }]);
  try {
    const topicId = "top_archive";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const parent = host.j.session({ topicId, sessionId: bot.homeChatId });
    const turnId = randomUUID();
    host.j.message(parent, { type: "user", text: "问题", turnId });
    const answer = host.j.message(parent, { type: "assistant", text: "回答", turnId });
    const { sessionId } = await host.call("branchSession", {
      topicId, sessionId: parent.sessionId, mode: "public", messageId: answer.id, clientOperationId: randomUUID(),
    }, root);
    const branch = host.j.session({ topicId, sessionId });
    const worker = host.j.create(topicId, root, "旧派工", { parentSessionId: parent.sessionId, reportToParent: true });
    const owned = host.j.create(topicId, root, "用户接管", {
      parentSessionId: parent.sessionId, reportToParent: true, userOwned: true,
    });
    const { candidates } = host.pageCollaboration(parent, { action: "lookup" });
    expect(candidates).toContainEqual(expect.objectContaining({ targetId: sessionId, ownedByMe: false }));
    await expect(host.steerWorker(parent, { sessionId, message: "续派" })).rejects.toThrow("仅可向当前会话派发");
    const calls = vi.spyOn(host, "call");
    branch.status = "replying";
    branch.turnId = randomUUID();
    await expect(host.steerWorker(parent, { mode: "archive", sessionId })).rejects.toThrow("仅可归档");
    expect(calls).not.toHaveBeenCalled();
    branch.status = "idle";
    await expect(host.steerWorker(parent, {
      mode: "archive", sessionIds: [worker.sessionId, sessionId],
    })).rejects.toThrow("仅可归档");
    expect(worker.archived).toBe(false);
    const result = await host.steerWorker(parent, { mode: "archive", scope: "idle" });
    expect(result.archived.map((s: { sessionId: string }) => s.sessionId)).toEqual([worker.sessionId]);
    expect(owned.archived).toBe(false);
    expect(branch.archived).toBe(false);
    await host.call("archiveSession", { topicId, sessionId }, root);
    expect(branch.archived).toBe(true);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
