/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatMessage } from "../desktop/renderer-src/chat-types.js";
import { ConversationFeed } from "../desktop/renderer-src/views/conversation/ConversationFeed.js";
import { interactiveBlocks } from "../desktop/renderer-src/views/conversation/interactiveBlocks.js";

vi.mock("../desktop/renderer-src/views/interactive/InlinePreview.js", () => ({
  InlinePreview: ({ topicId, sessionId, messageId, index, manual }: Record<string, unknown>) =>
    React.createElement("output", null, [topicId, sessionId, messageId, index, manual].join("/")),
}));

const example = "```dashbear-html 曲线 对比\n<button>运行</button>\n```";

it("保留前后 Markdown、其它语言与原始 HTML，普通 HTML 只给手动入口", () => {
  const before = "## 小结\n\n```js\nlet a = 3;\n```";
  const middle = "**比较** [原文](a.md)";
  const message = [before, example, middle, "~~~html\n<script>1</script>\n~~~~", "结论"].join("\n");
  expect(interactiveBlocks(message.replaceAll("\n", "\r\n"), false)).toEqual([
    before, { title: "曲线 对比", html: "<button>运行</button>", manual: false, index: 0 },
    middle, { html: "<script>1</script>", manual: true, index: 1 }, "结论",
  ]);
});

it("未闭合、嵌套、注释、公式与空块都保留为原文", () => {
  for (const input of [
    "````md\n" + example + "\n````", "~~~\n" + example + "\n~~~",
    "````dashbear-html\nx\n```", "```dashbear-html\nx\n~~~", "```dashbear-html\nx\n```js",
    "<!--\n" + example + "\n-->", "$$\n" + example + "\n$$",
    "```dashbear-html\n \n```", "引用 " + example, example.replace("html", "html-extra"),
    example.split("\n").map(line => "> " + line).join("\n"),
    "<details>\n" + example + "\n</details>",
    "1. 示例\n" + example.split("\n").map(line => "   " + line).join("\n"),
  ]) expect(interactiveBlocks(input, false)).toEqual([input]);
});

it("流式尾行未定时不提前启动，后续增量不改变已闭合块的序号", () => {
  for (let i = 0; i <= example.length; i++) {
    const prefix = example.slice(0, i);
    expect(interactiveBlocks(prefix, true)).toEqual([prefix]);
  }
  const next = "~~~dashbear-html\n<script>";
  const complete = interactiveBlocks(example, false);
  expect(interactiveBlocks(example + "\n" + next, true)).toEqual([...complete, next]);
  expect(interactiveBlocks(example + "\n" + next + "\n~~~", false)[1]).toMatchObject({ index: 1 });
});

function feed(type: ChatMessage["type"], topicLinksOnly: boolean) {
  const message: ChatMessage = { id: "msg", type, turnId: "turn", createdAt: 1, text: example };
  return renderToStaticMarkup(React.createElement(ConversationFeed, {
    messages: [message],
    scope: () => ({ topicId: "topic", sessionId: "member" }),
    active: () => false,
    topicLinksOnly,
    decorate: (_m, _i, body) => body,
  }));
}

it("主会话与页面讨论都用真实来源身份，只接受助手正文", () => {
  for (const topicOnly of [true, false]) {
    const html = feed("assistant", topicOnly);
    expect(html).toContain("<output>topic/member/msg/0/false</output>");
    expect(html).not.toContain("<button>运行");
    for (const role of ["user", "tool", "thinking", "notice", "error"] as const)
      expect(feed(role, topicOnly)).not.toContain("<output>");
  }
});
