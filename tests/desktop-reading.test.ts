import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AnnotationBox } from "../desktop/renderer-src/annotations/ReadingControls.js";
import {
  acceptSelection,
  composeMessage,
  parseAnnotations,
  type Note,
} from "../desktop/renderer-src/annotations/model.js";
import { Shelf } from "../desktop/renderer-src/annotations/store.js";

const note: Note = {
  id: "n",
  source: "报告",
  quote: "选文\n下一行",
  comment: "解释图表",
  included: true,
  path: "runs/change/a/paper.pdf",
  page: 3,
  endPage: 4,
};

describe("课题阅读批注", () => {
  it("只投递到主聊天，连接失败后可安全重试，重开后仍保留原文", async () => {
    const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");
    const dir = mkdtempSync(join(tmpdir(), "reading-"));
    const received: string[] = [];
    let ready = false;
    const open = () =>
      new Host(
        dir,
        () => {},
        () => ({
          async prepare() {
            if (!ready) throw Error("连接失败");
          },
          async send(text: string) {
            received.push(text);
          },
          async close() {},
        }),
      );
    let host = open();
    try {
      const { bot } = await host.call("listBotSessions", "test", dir);
      const scope = { topicId: bot.topicId, sessionId: bot.homeChatId };
      const child = await host.call("createSession", { topicId: bot.topicId }, dir);
      const submit = {
        ...scope,
        clientOperationId: randomUUID(),
        text: "请解释",
        confirmedReading: composeMessage("", [note]),
      };
      const send = (change = {}) => host.call("sendMessage", { ...submit, ...change }, dir);
      const snapshot = () => host.call("getSnapshot", scope, dir);
      await expect(send({ sessionId: child.sessionId })).rejects.toThrow("主聊天");
      await expect(send({ text: " /new" })).rejects.toThrow("普通消息");
      for (const action of ["queueMessage", "steerMessage"]) {
        await expect(host.call(action, submit, dir)).rejects.toThrow("普通消息");
      }
      await expect(send({ confirmedReading: "无效" })).rejects.toThrow("核对");
      await host.call("saveDraft", { ...scope, text: submit.text, attachmentIds: [] }, dir);
      await expect(send()).rejects.toThrow("连接失败");
      expect(received).toEqual([]);
      expect((await snapshot()).draft.text).toBe(submit.text);
      ready = true;
      await send();
      await send();
      await expect(
        send({ confirmedReading: composeMessage("", [{ ...note, comment: "更改" }]) }),
      ).rejects.toThrow();
      expect(received).toEqual([composeMessage(submit.text, [note])]);
      expect((await snapshot()).draft.text).toBe("");
      // 在 SQLite 提交与进入 CLI 调用之间中断。只允许原号、原内容恢复。
      const only = { clientOperationId: randomUUID(), text: "" };
      host.j.delivery = () => { throw Error("投递前中断"); };
      await expect(send(only)).rejects.toThrow("投递前中断");
      await host.close();
      host = open();
      expect(received).toHaveLength(1);
      expect((await host.call("getReceipt", { ...scope, ...only }, dir)).delivery).toBe("stored");
      await host.call("saveDraft", { ...scope, text: "新草稿", attachmentIds: [] }, dir);
      await send(only);
      expect(received[1]).toBe(submit.confirmedReading);
      expect((await snapshot()).draft.text).toBe("新草稿");
      const { messages } = await snapshot();
      expect(messages.filter((m: { type: string }) => m.type === "user")).toMatchObject([
        { text: submit.text, reading: submit.confirmedReading },
        { text: "", reading: submit.confirmedReading },
      ]);
      expect((await host.call("getSnapshot", child, dir)).messages).toHaveLength(0);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("引用保留来源、页码和多行原文，普通会话和补充问题不改写", () => {
    expect(composeMessage("普通消息", [])).toBe("普通消息");
    const { page, endPage, ...plain } = note;
    const text = composeMessage("总结", [note, { ...plain, id: "m", path: "docs/报告.md", heading: "讨论" }]);
    expect(text).toContain("runs/change/a/paper.pdf · 第 3–4 页");
    expect(text).toContain("> 选文\n> 下一行");
    expect(text).toContain("docs/报告.md · 讨论");
    expect(text).toContain("我的批注：解释图表");
    expect(text.endsWith("总结")).toBe(true);
  });
  it("已发批注按数量折叠，保留多段评论、引用和补充消息，非完整信封原样显示", () => {
    const batch = [note, { ...note, comment: "首段\n\n第二段" }];
    const text = composeMessage("再看图 1\n\n比较两组", batch);
    const result = parseAnnotations(text.replace(/\n/g, "\r\n"));
    expect(result?.notes).toHaveLength(2);
    expect(result?.notes[0]?.quote).toBe(note.quote);
    expect(result?.notes[1]?.comment).toBe("首段\n\n第二段");
    expect(result?.body).toBe("再看图 1\n\n比较两组");
    expect(parseAnnotations(composeMessage("", [note]))?.body).toBe("");
    expect(parseAnnotations(text.split("> ")[0]!)).toBeUndefined();
    expect(parseAnnotations("## 批注 1\n\n正文")).toBeUndefined();
  });
  it("拒绝跨根路径、空选区和无效坐标", () => {
    const selection = { quote: "正文", x: 1, y: 2, path: "literature/papers/a/paper.pdf", page: 3 };
    expect(acceptSelection(selection)).toBe(true);
    for (const invalid of [
      { path: "../x" },
      { path: "D:\\x" },
      { path: "a/../b" },
      { x: NaN },
      { page: -1 },
      { quote: " " },
    ]) {
      expect(acceptSelection({ ...selection, ...invalid })).toBe(false);
    }
  });
  it("失败、发送途中新增或编辑、各课题的批注均被保留", () => {
    const first = new Shelf("a"),
      second = new Shelf("b");
    first.put(note);
    second.put(note);
    first.start();
    expect(() => first.start()).toThrow();
    first.finish([]);
    expect(first.get().notes).toEqual([note]);
    first.start();
    const revision = { ...note, comment: "补充说明" };
    first.put(revision);
    first.put({ ...note, id: "new" });
    first.finish([note]);
    expect(first.get().notes).toHaveLength(2);
    first.start();
    first.finish([revision]);
    expect(first.get().notes.map((n) => n.id)).toEqual(["new"]);
    expect(second.get().notes).toEqual([note]);
    expect(first.get().pending).toBe(false);
  });
  it("批注框采用 DashBear 卡片结构（含编号、引用摘要、快捷键提示与加入/保存按钮，无 Codex 悬浮蓝标）", () => {
    const htmlNew = renderToStaticMarkup(
      React.createElement(AnnotationBox, {
        note: { ...note, comment: "" },
        anchor: { x: 200, top: 200, right: 320, bottom: 224 },
        number: 1,
        existing: false,
        change: () => {},
        save: () => {},
        cancel: () => {},
      }),
    );
    expect(htmlNew).toContain('class="ld-editor"');
    expect(htmlNew).toContain('class="ld-ed-badge">批注 1<');
    expect(htmlNew).toContain('class="ld-ed-quote-btn"');
    expect(htmlNew).toContain("选文 下一行");
    expect(htmlNew).toContain("<kbd>Enter</kbd> 加入");
    expect(htmlNew).toContain("<span>加入</span>");
    expect(htmlNew).not.toContain("ld-pin");

    const htmlEdit = renderToStaticMarkup(
      React.createElement(AnnotationBox, {
        note,
        anchor: undefined,
        number: 2,
        existing: true,
        change: () => {},
        save: () => {},
        cancel: () => {},
      }),
    );
    expect(htmlEdit).toContain('class="ld-ed-badge">批注 2<');
    expect(htmlEdit).toContain("<span>保存</span>");

    const css = readFileSync(
      join(import.meta.dirname, "../desktop/renderer-src/annotations/annotations.css"),
      "utf8",
    );
    expect(css).not.toContain("#087eff");
    expect(css).not.toContain("border-radius: 23px");
  });
});
