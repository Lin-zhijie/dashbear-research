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
  extractClipboardImages,
  noteImageDisplayName,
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
        await expect(host.call(action, { ...submit, sessionId: child.sessionId }, dir)).rejects.toThrow("主聊天");
        await expect(host.call(action, { ...submit, confirmedReading: "无效" }, dir)).rejects.toThrow("核对");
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

  it("阅读批注支持附带粘贴图片，正确生成附图说明并兼容折叠解析", () => {
    const img = {
      id: "img-1",
      name: "image.png",
      mime: "image/png",
      bytes: new Uint8Array([137, 80, 78, 71]),
    };
    expect(noteImageDisplayName(0, 0, img)).toBe("批注1-截图1.png");
    const withCommentAndImg = composeMessage("请结合截图修改", [{ ...note, images: [img] }]);
    expect(withCommentAndImg).toContain("我的批注：解释图表\n附图：批注1-截图1.png");
    const parsed1 = parseAnnotations(withCommentAndImg);
    expect(parsed1?.notes).toHaveLength(1);
    expect(parsed1?.notes[0]?.comment).toBe("解释图表\n附图：批注1-截图1.png");
    expect(parsed1?.body).toBe("请结合截图修改");

    const imageOnly = composeMessage("", [{ ...note, comment: "", images: [img] }]);
    expect(imageOnly).toContain("我的批注：附图：批注1-截图1.png");
    const parsed2 = parseAnnotations(imageOnly);
    expect(parsed2?.notes[0]?.comment).toBe("附图：批注1-截图1.png");

    const fakeImg = new File([new Uint8Array([1, 2])], "clip.png", { type: "image/png" });
    const fakeTxt = new File(["abc"], "note.txt", { type: "text/plain" });
    const fromItems = extractClipboardImages({
      items: [
        { kind: "file", type: "image/png", getAsFile: () => fakeImg },
        { kind: "string", type: "text/plain", getAsFile: () => null },
      ],
      files: [],
    } as unknown as DataTransfer);
    expect(fromItems).toEqual([fakeImg]);

    const fromFiles = extractClipboardImages({
      items: [],
      files: [fakeTxt, fakeImg],
    } as unknown as DataTransfer);
    expect(fromFiles).toEqual([fakeImg]);
  });

  it("带批注附图发送后清空原文字草稿，且运行中支持携带阅读批注打断或排队发送", async () => {
    const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");
    const dir = mkdtempSync(join(tmpdir(), "dashbear-reading-draft-"));
    const received: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const host = new Host(
      dir,
      () => {},
      () => ({
        canSteer: () => false,
        async prepare() {},
        send(text: string) {
          received.push(text);
          if (received.length === 1) {
            return new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return Promise.resolve();
        },
        async interruptTurn() {
          releaseFirst?.();
          return true;
        },
        async cancel() {},
        async close() {},
      }),
    );
    try {
      const { bot } = await host.call("listBotSessions", "t", dir);
      const scope = { topicId: "t", sessionId: bot.homeChatId };
      // 1. 先保存纯正文草稿，再携带额外上传的批注附图发出 -> 服务端草稿必须被彻底清空
      await host.call("saveDraft", { ...scope, text: "请参考批注修改", attachmentIds: [] }, dir);
      const img = await host.call(
        "uploadAttachment",
        { ...scope, name: "批注1-截图1.png", mime: "image/png", bytes: new Uint8Array([1, 2, 3]) },
        dir,
      );
      const reading = composeMessage("", [note]);
      const first = await host.call(
        "sendMessage",
        {
          ...scope,
          text: "请参考批注修改",
          attachmentIds: [img.id],
          confirmedReading: reading,
          clientOperationId: randomUUID(),
        },
        dir,
      );
      const snap1 = await host.call("getSnapshot", scope, dir);
      expect(snap1.draft.text).toBe("");
      expect(snap1.draft.attachmentIds).toEqual([]);

      // 2. 第一轮仍在运行时，直接携带阅读批注排队 + 打断发送均应成功，不再报「批注只能随普通消息发送」
      await host.call(
        "queueMessage",
        {
          ...scope,
          action: "add",
          turnId: first.turnId,
          version: 0,
          text: "排队补充",
          confirmedReading: reading,
          clientOperationId: randomUUID(),
        },
        dir,
      );
      const snap2 = await host.call("getSnapshot", scope, dir);
      expect(snap2.draft.outbox?.items).toHaveLength(1);

      await host.call(
        "steerMessage",
        {
          ...scope,
          turnId: first.turnId,
          version: snap2.draft.outbox.version,
          text: "立即打断补充",
          confirmedReading: reading,
          fallbackInterrupt: true,
          clientOperationId: randomUUID(),
        },
        dir,
      );
      expect(received.at(-1)).toContain("立即打断补充");
      expect(received.at(-1)).toContain(reading);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
