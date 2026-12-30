/// <reference types="vite/client" />
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");

it("翻阅已归档的长会话不改变选中项、归档状态和双方草稿", async () => {
  const root = await mkdtemp(join(tmpdir(), "dashbear-archive-reader-"));
  const host = new Host(join(root, "ui"), () => {});
  clearTimeout(host.warmTimer);
  host.listProvidersCached = vi.fn().mockResolvedValue([{ provider: "codex", available: true }]);
  try {
    const topicId = "top_reader";
    const { bot } = await host.call("listBotSessions", topicId, root);
    const active = { topicId, sessionId: bot.homeChatId };
    const session = host.j.create(topicId, root, "档案", {});
    const archive = { topicId, sessionId: session.sessionId };
    for (let i = 0; i < 125; i++) host.j.message(session, { type: "user", text: String(i) });
    await host.call("saveDraft", { ...active, text: "未发送", attachmentIds: [] }, root);
    await host.call("saveDraft", { ...archive, text: "旧草稿", attachmentIds: [] }, root);
    await host.call("archiveSession", archive, root);
    const seq = session.seq;
    const tail = await host.call("readHistory", archive, root);
    expect(tail.earlier).toBe(true);
    const first = await host.call("readHistory", { ...archive, before: tail.messages[0].id }, root);
    expect(first.messages[0].text).toBe("0");
    expect(first.later).toBe(true);
    const back = await host.call("readHistory", { ...archive, after: first.messages.at(-1).id }, root);
    expect(back).toEqual(tail);
    expect(host.j.bot(topicId, root).selectedSessionId).toBe(active.sessionId);
    expect(host.j.session(active).draft.text).toBe("未发送");
    expect(host.j.session(archive)).toMatchObject({ seq, archived: true, draft: { text: "旧草稿" } });
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("归档正文保留问答与请求记录，不挂载输入框或可交互审批", async () => {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const dir = "../desktop/renderer-src/views/sessions/";
    const { ArchiveReader } = await import(dir + "ArchivedConversation.js");
    const messages = [
      { id: "u", type: "user", text: "用户问题" },
      { id: "a", type: "assistant", text: "历史回答" },
      { id: "r", type: "notice", text: "", request: {
        kind: "approval", state: "pending", title: "历史请求", options: [{ id: "yes", label: "允许执行" }],
      } },
    ];
    const html = renderToStaticMarkup(React.createElement(ArchiveReader, {
      tail: { messages, seq: 3, earlier: false, later: false },
      session: { topicId: "topic", sessionId: "archive", archived: true },
    }));
    expect(html).toContain("用户问题");
    // Markdown 挂载后才填充正文。静态渲染只检查回复容器和来源。
    expect(html).toContain('data-history="a"><div class="bc-md"');
    expect(html).toContain("历史请求");
    expect(html).not.toMatch(/允许执行|<textarea|<input|bc-actions|bc-compose/);
  } finally {
    vi.unstubAllGlobals();
  }
});
