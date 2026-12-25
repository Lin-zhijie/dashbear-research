import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ChatWorkspace,
  Markdown,
  resolveChatImage,
} from "../desktop/renderer-src/views/page-chat/MessageContent.js";
import { Messages } from "../desktop/renderer-src/views/page-chat/Messages.js";
import type { PageState } from "../desktop/renderer-src/page-chat-types.js";

const root = "D:/work/grant-topic";
const topicId = "topic-grant";

describe("聊天 Markdown 图片解析", () => {
  it("放行 data:image 内联图，外链降级为可点击链接", () => {
    expect(resolveChatImage("data:image/png;base64,AAAA", topicId, root)).toEqual({
      kind: "ready",
      url: "data:image/png;base64,AAAA",
    });
    expect(resolveChatImage("https://example.com/fig.png", topicId, root)).toEqual({
      kind: "unavailable",
      reason: "外部图片",
      externalHref: "https://example.com/fig.png",
    });
  });

  it("解析课题内相对路径、带空格路径和课题内绝对路径", () => {
    const rel = resolveChatImage("figures/arch.png", topicId, root);
    expect(rel).toEqual({
      kind: "workspace",
      relativePath: "figures/arch.png",
      url: `dashbear-plugin://workspace/${topicId}/figures/arch.png?workspace-image=1`,
    });

    const spaced = resolveChatImage("figures/图 1.png", topicId, root);
    expect(spaced.kind).toBe("workspace");
    if (spaced.kind === "workspace") {
      expect(spaced.relativePath).toBe("figures/图 1.png");
      expect(spaced.url).toContain("%E5%9B%BE%201.png?workspace-image=1");
    }

    const abs = resolveChatImage("D:\\work\\grant-topic\\runs\\fig\\plot.webp", topicId, root);
    expect(abs).toEqual({
      kind: "workspace",
      relativePath: "runs/fig/plot.webp",
      url: `dashbear-plugin://workspace/${topicId}/runs/fig/plot.webp?workspace-image=1`,
    });

    const fileUrl = resolveChatImage("file:///D:/work/grant-topic/out/a.jpg", topicId, root);
    expect(fileUrl).toEqual({
      kind: "workspace",
      relativePath: "out/a.jpg",
      url: `dashbear-plugin://workspace/${topicId}/out/a.jpg?workspace-image=1`,
    });
  });

  it("支持同课题 dashbear://file 图片，拒绝越界路径和跨课题图片", () => {
    expect(resolveChatImage("dashbear://file/figures/roadmap.png", topicId, root)).toEqual({
      kind: "workspace",
      relativePath: "figures/roadmap.png",
      url: `dashbear-plugin://workspace/${topicId}/figures/roadmap.png?workspace-image=1`,
    });

    const otherTopic = resolveChatImage(`dashbear://file/figures/a.png?topic=other`, topicId, root);
    expect(otherTopic.kind).toBe("unavailable");

    const traverse = resolveChatImage("../secret/a.png", topicId, root);
    expect(traverse.kind).toBe("unavailable");

    const outside = resolveChatImage("D:/other/a.png", topicId, root);
    expect(outside.kind).toBe("unavailable");

    const noTopic = resolveChatImage("figures/a.png", undefined, root);
    expect(noTopic.kind).toBe("unavailable");

    const noRoot = resolveChatImage("figures/a.png", topicId, undefined);
    expect(noRoot.kind).toBe("unavailable");
  });

  it("Markdown 组件和 PageChat media 消息在 SSR 下安全渲染", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ChatWorkspace.Provider,
        { value: root },
        React.createElement(Markdown, {
          text: "![架构](figures/arch.png)",
          origin: { topicId },
        }),
      ),
    );
    expect(html).toContain('class="bc-md"');

    const state: PageState = {
      discussionId: "d1",
      version: 1,
      activeId: "s1",
      defaultName: "写作助手",
      members: [
        {
          topicId,
          sessionId: "s1",
          title: "写作助手",
          provider: "agy",
          role: "subchat",
          archived: false,
          status: "idle",
          preview: "",
          unread: 0,
          updatedAt: 1,
          seq: 1,
          generation: 0,
        },
      ],
      candidates: [],
      related: [],
      messages: [
        {
          id: "m1",
          sessionId: "s1",
          author: "写作助手",
          type: "media",
          text: "助手图片.png",
          createdAt: 1,
          turnId: "t1",
          attachments: [
            { id: "att1", name: "助手图片.png", mime: "image/png", size: 1024, sha256: "abc" },
          ],
        },
      ],
    };
    const pageHtml = renderToStaticMarkup(
      React.createElement(Messages, {
        topicId,
        state,
        busy: false,
        act: () => {},
      }),
    );
    expect(pageHtml).toContain("bc-media-grid");
    expect(pageHtml).toContain("bc-img-tile");
    expect(pageHtml).toContain('data-file-id="att1"');
  });
});
