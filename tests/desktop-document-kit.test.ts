import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DocumentModes, MarkdownReader, imageLoader, prepareMarkdown, renderMarkdown, resolveRunRelativeImagePath,
} from "@dashbear/document-kit";

describe("shared document components", () => {
  it("renders outline and image placeholders once, without fetching on render", () => {
    const loadImage = vi.fn(() => "/never");
    const path = "reports/intro.md";
    const prepared = prepareMarkdown("# 标题\n![图](../assets/a%20b.png)\n\n![远程](https://example.org/a.png)\n\n结论", path);
    expect(prepared.toc[0]?.text).toBe("标题");
    const html = renderToStaticMarkup(React.createElement(MarkdownReader, { path, prepared, loadImage }));
    expect(html).toContain("db-md-image-pending");
    expect(html).toContain("打开外部链接");
    expect(html).toContain("结论");
    expect(html).not.toContain("<img");
    expect(loadImage).not.toHaveBeenCalled();
    expect(renderMarkdown("![图](local.png)", { passive: true })).toBe("<p>图</p>");
  });

  it("decodes file names once and rejects encoded escapes, schemes and absolute paths", () => {
    expect(resolveRunRelativeImagePath("docs/a.md", "./中%20文%23.png?x=2")).toBe("docs/中 文#.png");
    for (const value of ["%2e%2e/%2e%2e/a", "%2Fsecret", "%5Csecret", "file%3A///a", "D:/x", "%00png"]) {
      expect(resolveRunRelativeImagePath("docs/a.md", value)).toBeNull();
    }
  });

  it("shares pending reads, retries failures, bounds storage and isolates scopes", async () => {
    const load = vi.fn(async (key: string) => "A/" + key);
    const read = imageLoader(load);
    expect(await Promise.all([read("a"), read("a")])).toEqual(["A/a", "A/a"]);
    expect(await read("a")).toBe("A/a");
    expect(load).toHaveBeenCalledTimes(1);
    expect(await imageLoader(key => "B/" + key)("a")).toBe("B/a");
    for (let i = 0; i < 40; i++) await read(String(i));
    await read("a");
    expect(load).toHaveBeenCalledTimes(42);
    load.mockRejectedValueOnce(Error("retry"));
    await expect(read("new")).rejects.toThrow("retry");
    expect(await read("new")).toBe("A/new");
  });

  it("keeps overview controls distinct from the file editor in retained tabs", () => {
    const modes = (prefix?: string) => renderToStaticMarkup(React.createElement(DocumentModes, {
      mode: "preview", change: () => {}, ...(prefix ? { prefix } : {}),
    }));
    expect(modes()).toContain('data-file-mode="split"');
    expect(modes("topic-agents")).toContain('data-testid="topic-agents-mode-split"');
    expect(modes("topic-agents")).not.toContain("data-file-mode");
  });
});
