import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { ReportQueue } from "../desktop/renderer-src/views/sessions/DraftTools.js";
import { extractTurnAnchors, mergeTurnAnchors } from "../desktop/renderer-src/views/sessions/MessageTurnRail.js";
import type { ChatMessage, QueuedReport } from "../desktop/renderer-src/chat-types.js";

const require = createRequire(import.meta.url);
const outbox = require("../desktop/lib/chat/outbox.cjs");
const { Journal } = require("../desktop/lib/chat/journal.cjs");

describe("系统回报队列与用户待发队列隔离", () => {
  it("enqueueReport 写入独立 reportQueue，不影响用户 outbox 且支持去重与出队", () => {
    const s: any = {
      sessionId: "home",
      topicId: "t1",
      role: "home",
      status: "replying",
      outbox: {
        version: "v1",
        paused: "已暂停",
        items: [{ clientOperationId: "u1", text: "用户消息", attachmentIds: [], attachments: [] }],
      },
    };
    const update = vi.fn();
    const host = {
      j: {
        transaction: (fn: () => any) => fn(),
        update,
      },
    };

    expect(
      outbox.enqueueReport(host, s, {
        id: "r1",
        kind: "report",
        title: "调研论文范例",
        preview: "已精选 6 张图",
        text: "【子会话自动回报】完整正文",
      }),
    ).toBe(true);
    // 同 id 去重
    expect(
      outbox.enqueueReport(host, s, {
        id: "r1",
        kind: "report",
        title: "重复",
        text: "重复正文",
      }),
    ).toBe(false);
    expect(s.reportQueue).toHaveLength(1);
    expect(s.outbox.items).toHaveLength(1);
    expect(s.outbox.items[0].clientOperationId).toBe("u1");

    // journal.public 只暴露轻量摘要（不含正文 text），也不计入用户 queuedCount
    const pub = Journal.prototype.public.call({ icons: new Map() }, s);
    expect(pub.queuedCount).toBe(1);
    expect(pub.reportQueue).toEqual([
      {
        id: "r1",
        kind: "report",
        title: "调研论文范例",
        preview: "已精选 6 张图",
        createdAt: expect.any(Number),
      },
    ]);
    expect("text" in pub.reportQueue[0]).toBe(false);

    // 清空用户队列不会影响回报队列
    s.outbox = undefined;
    expect(s.reportQueue).toHaveLength(1);

    // 主会话变回 idle 后，即使没有用户队列也会自动投递回报队首
    s.status = "idle";
    const send = vi.fn(async (_s: any, d: any, _bot: any, queued: boolean, fromReportQueue: boolean) => {
      expect(queued).toBe(false);
      expect(fromReportQueue).toBe(true);
      expect(d.internalDispatch).toBe(true);
      expect(d.bypassOutbox).toBe(true);
      outbox.takeReport(s, d.clientOperationId);
    });
    return outbox.advance({ send }, s, undefined).then(() => {
      expect(send).toHaveBeenCalledTimes(1);
      expect(s.reportQueue).toBeUndefined();
    });
  });

  it("outbox 暂停时不阻塞系统回报队列自动交接", async () => {
    const s: any = {
      sessionId: "home",
      status: "idle",
      outbox: {
        version: "v1",
        paused: "已暂停",
        items: [{ clientOperationId: "u1", text: "用户暂停的消息", attachmentIds: [], attachments: [] }],
      },
      reportQueue: [
        { id: "r2", kind: "approval", title: "审批请求子会话", text: "【子会话审批请求】...", createdAt: 1 },
      ],
    };
    const send = vi.fn(async (_s: any, d: any) => {
      outbox.takeReport(s, d.clientOperationId);
    });
    await outbox.advance({ send }, s, undefined);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].clientOperationId).toBe("r2");
    expect(s.outbox.items).toHaveLength(1);
    expect(s.outbox.paused).toBe("已暂停");
  });

  it("派工条接管有来源的回报、代审与代答，旧队列默认折叠且只读", () => {
    expect(renderToStaticMarkup(React.createElement(ReportQueue, { items: [], needsYou: false }))).toBe("");
    const items: QueuedReport[] = [
      { id: "r1", kind: "report", title: "从21篇顶会论文PDF中精选范例", preview: "已完成", createdAt: 1 },
      { id: "r2", kind: "approval", title: "联网调研最佳实践", preview: "待审命令", createdAt: 2 },
    ];
    const linked: QueuedReport[] = [
      { ...items[0]!, id: "r3", dispatchId: "d" },
      { ...items[1]!, id: "r4", dispatchId: "d" },
      { ...items[1]!, id: "r5", dispatchId: "d", kind: "question" },
    ];
    expect(renderToStaticMarkup(React.createElement(ReportQueue, { items: linked, needsYou: true }))).toBe("");
    const html = renderToStaticMarkup(React.createElement(ReportQueue, { items: [...linked, ...items], needsYou: false }));
    expect(html).toContain("bc-report-queue");
    expect(html).toContain("回报队列 · 2");
    expect(html).toContain("本轮结束后自动交接 · 只读");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/bc-report-item|另有|精选范例|待审命令/);
    expect(html).not.toMatch(/引导|编辑|暂停|清空|删除|draggable/);

    const waitingHtml = renderToStaticMarkup(React.createElement(ReportQueue, { items, needsYou: true }));
    expect(waitingHtml).toContain("等待审批或回答后自动交接");
  });

  it("跨页目录和本页发言轨都保留真人粘贴的回报，排除内部消息和旧回执", () => {
    const messages: ChatMessage[] = [
      { text: "人工输入" },
      { text: "派工正文", internalDispatch: true },
      { text: "【子会话提问】执行者「专家」需要你回答" },
      { text: "【子会话批量回报（共 2 条）】摘要" },
      { text: "【子会话审批请求】执行者「专家」" },
      { text: "【子会话自动回报】执行者「专家」", internalDispatch: false },
      { text: "【子会话提问格式】如何解析？" },
    ].map((row, i) => ({ ...row, id: String(i), turnId: String(i), type: "user", createdAt: i }));
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE messages (id TEXT, session TEXT, data TEXT)");
      const insert = db.prepare("INSERT INTO messages VALUES (?, 'home', ?)");
      for (const message of messages) insert.run(message.id, JSON.stringify(message));
      const outline = Journal.prototype.turnOutline.call({ db }, { sessionId: "home" });
      const anchors = extractTurnAnchors(messages);
      expect(anchors.map((a) => a.id)).toEqual(["0", "5", "6"]);
      expect(mergeTurnAnchors(outline, [])).toEqual(anchors);
      const optimistic = { ...messages[5]!, id: "opt-7" };
      delete optimistic.internalDispatch;
      expect(extractTurnAnchors([optimistic])).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("同子会话重复回报去重替换，多条排队回报合并为单次批量交接并自动剔除已归档子会话", async () => {
    const s: any = {
      sessionId: "home",
      topicId: "t1",
      role: "home",
      status: "replying",
    };
    const workers: Record<string, any> = {
      "11111111-1111-4111-8111-111111111111": { sessionId: "11111111-1111-4111-8111-111111111111", archived: false },
      "22222222-2222-4222-8222-222222222222": { sessionId: "22222222-2222-4222-8222-222222222222", archived: false },
      "33333333-3333-4333-8333-333333333333": { sessionId: "33333333-3333-4333-8333-333333333333", archived: true },
    };
    const host: any = {
      j: {
        transaction: (fn: () => any) => fn(),
        update: vi.fn(),
        session: ({ sessionId }: { sessionId: string }) => workers[sessionId],
      },
    };

    // 1. 同一子会话发两条失败回报，只保留最新一条，不堆叠重复
    outbox.enqueueReport(host, s, {
      id: "r1a",
      kind: "report",
      sourceSessionId: "11111111-1111-4111-8111-111111111111",
      title: "任务 A",
      preview: "旧错",
      text: "【子会话自动回报】执行者「任务 A」（sessionId: 11111111-1111-4111-8111-111111111111）已中断出错。\n\n旧错",
    });
    outbox.enqueueReport(host, s, {
      id: "r1b",
      kind: "report",
      sourceSessionId: "11111111-1111-4111-8111-111111111111",
      title: "任务 A",
      preview: "新错",
      text: "【子会话自动回报】执行者「任务 A」（sessionId: 11111111-1111-4111-8111-111111111111）已中断出错。\n\n新错",
    });
    outbox.enqueueReport(host, s, {
      id: "r2",
      kind: "report",
      sourceSessionId: "22222222-2222-4222-8222-222222222222",
      title: "任务 B",
      preview: "已完成",
      text: "【子会话自动回报】执行者「任务 B」（sessionId: 22222222-2222-4222-8222-222222222222）已完成本轮执行。\n\n交付完成",
    });
    outbox.enqueueReport(host, s, {
      id: "r3",
      kind: "report",
      sourceSessionId: "33333333-3333-4333-8333-333333333333",
      title: "已归档任务 C",
      preview: "过期错",
      text: "【子会话自动回报】执行者「已归档任务 C」（sessionId: 33333333-3333-4333-8333-333333333333）已中断出错。\n\n过期错",
    });
    expect(s.reportQueue).toHaveLength(3);
    expect(s.reportQueue[0].id).toBe("r1b");

    // 2. 主会话变回 idle：已归档的 C 自动剔除，剩下 A 和 B 合并为单次批量唤醒
    s.status = "idle";
    const send = vi.fn(async (_s: any, d: any) => {
      expect(d.text).toContain("【子会话批量回报（共 2 条）】");
      expect(d.text).toContain("任务 A");
      expect(d.text).toContain("新错");
      expect(d.text).toContain("任务 B");
      expect(d.text).not.toContain("已归档任务 C");
      expect(d.reportIds).toEqual(["r1b", "r2"]);
      outbox.takeReport(s, d.reportIds);
    });
    await outbox.advance({ ...host, send }, s, undefined);
    expect(send).toHaveBeenCalledTimes(1);
    expect(s.reportQueue).toBeUndefined();
  });
});
