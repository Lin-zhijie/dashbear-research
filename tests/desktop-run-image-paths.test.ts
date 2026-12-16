import { describe, expect, it } from "vitest";
import {
  classifyImageSource,
  resolveRunRelativeImagePath,
} from "../desktop/renderer-src/run-image-paths.js";

describe("报告图片路径解析", () => {
  it("相对当前文档目录解析，并保持在 Run 目录内", () => {
    expect(resolveRunRelativeImagePath("README.md", "evidence/a.png")).toBe("evidence/a.png");
    expect(resolveRunRelativeImagePath("docs/report.md", "img/a.png")).toBe("docs/img/a.png");
    expect(resolveRunRelativeImagePath("docs/report.md", "./img/a.png")).toBe("docs/img/a.png");
    expect(resolveRunRelativeImagePath("docs/report.md", "../evidence/a.png")).toBe("evidence/a.png");
    expect(resolveRunRelativeImagePath("docs/report.md", "img\\a.png")).toBe("docs/img/a.png");
    expect(resolveRunRelativeImagePath("docs/report.md", "img/a%20b.png")).toBe("docs/img/a b.png");
    expect(resolveRunRelativeImagePath("docs/report.md", "img/a.png#frag")).toBe("docs/img/a.png");
  });

  it("越过 Run 根目录的相对路径被拒绝", () => {
    expect(resolveRunRelativeImagePath("README.md", "../a.png")).toBeNull();
    expect(resolveRunRelativeImagePath("docs/report.md", "../../a.png")).toBeNull();
    expect(resolveRunRelativeImagePath("docs/report.md", "../../../a.png")).toBeNull();
  });

  it("分类：data 与 Run 内相对路径可加载，外部与越界来源不加载", () => {
    expect(classifyImageSource("README.md", "data:image/png;base64,AAAA")).toEqual({
      kind: "data",
      url: "data:image/png;base64,AAAA",
    });
    expect(classifyImageSource("docs/report.md", "../evidence/a.png")).toEqual({
      kind: "run-relative",
      path: "evidence/a.png",
    });
    expect(classifyImageSource("README.md", "https://example.com/a.png")).toEqual({
      kind: "external",
      url: "https://example.com/a.png",
    });
    expect(classifyImageSource("README.md", "file:///D:/a.png").kind).toBe("unsupported");
    expect(classifyImageSource("README.md", "D:\\a.png").kind).toBe("unsupported");
    expect(classifyImageSource("README.md", "/etc/a.png").kind).toBe("unsupported");
    expect(classifyImageSource("README.md", "\\\\host\\share\\a.png").kind).toBe("unsupported");
    expect(classifyImageSource("docs/report.md", "../../a.png")).toEqual({
      kind: "unsupported",
      reason: "图片路径超出任务目录",
    });
  });
});
