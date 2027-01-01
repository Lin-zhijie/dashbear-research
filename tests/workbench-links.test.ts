import { referenceReader } from "../desktop/renderer-src/annotations/reveal.js";
import { describe, expect, it, vi } from "vitest";
import { clickedMarkdownHref, markdownHref, renderMarkdown } from "@dashbear/document-kit/markdown";
import { formatLink, parseLink, resolveReportTarget, resolveRunReference, type LinkTarget } from "../desktop/renderer-src/links.js";
import type { PluginDescriptor } from "../desktop/renderer-src/types.js";
import { subscribeSessionPane } from "../desktop/renderer-src/views/sessions/session-pane-bus.js";

const plugin: PluginDescriptor = {
  manifest: {
    id: "atlas", workspaceDir: "maps", displayName: "地图", standaloneName: "地图", description: "", version: "1",
    uiIcon: "map", standaloneCommand: "", layer1: { title: "", coverage: "", assetLocation: "", bootstrapTool: "", tools: [] },
    ui: { mode: "iframe", entryHtml: "index.html", distDir: "dist",
      links: [{ kind: "map", label: "图", extensions: [".svg"] }] },
  },
  runtime: [], enabled: true,
};
const request = { topicId: "source", sessionId: "current", messageId: "latest", workspaceRoot: "D:/work" };
function parse(href: string, plugins: PluginDescriptor[] = [plugin]) {
  return parseLink({ ...request, href }, plugins);
}

describe("工作台链接", () => {
  it("工具页经实际链接事件进入原会话，终端只在同课题分派显示请求", async () => {
    vi.stubGlobal("window", new EventTarget());
    vi.doMock("react", () => ({
      useCallback: (fn: Function) => fn, useEffect: (fn: Function) => fn(), useLayoutEffect: (fn: Function) => fn(),
      useRef: (current: unknown) => ({ current }), useState: () => [undefined, vi.fn()],
    }));
    const navigate = vi.fn(), remember = vi.fn(), toast = vi.fn(), pane = vi.fn();
    const unsubscribe = subscribeSessionPane(pane);
    try {
      const { useResourceNavigation } = await import("../desktop/renderer-src/resource-navigation.js");
      const topics = ["source", "next"].map(id => ({ id, title: id, goal: "", workspaceRoot: "", status: "active", version: 1 }));
      useResourceNavigation({ topicId: "source", module: "sessions", topics, plugins: [plugin], navigate, remember, toast });
      const click = async (path: string) => {
        const detail = { ...request, href: "dashbear://view/" + path };
        window.dispatchEvent(new CustomEvent("dashbear:open-link", { detail }));
        await Promise.resolve();
      };
      for (const view of ["overview", "files", "tasks", "reports", "git", "plugin:atlas"]) {
        await click(view.replace(":", "/"));
        expect(navigate).toHaveBeenLastCalledWith({ kind: "topic", topicId: "source", module: view }, "push");
        expect(remember).toHaveBeenLastCalledWith({
          kind: "topic", topicId: "source", module: "sessions", chat: { sessionId: "current", messageId: "latest" },
        });
      }
      await click("terminal");
      await click("terminal?topic=next");
      expect(pane).toHaveBeenCalledExactlyOnceWith({ topicId: "source", kind: "terminal" });
      expect(toast).toHaveBeenCalledWith(expect.stringContaining("当前课题"), true);
      expect(navigate).toHaveBeenCalledTimes(6);
      const { windows } = await import("../desktop/renderer-src/windows/manager.js");
      const detached = vi.spyOn(windows, "items").mockReturnValue([{
        key: "window1", topicId: "source", sessionId: "current", title: "主聊天", topicTitle: "源", kind: "session",
      }]);
      try {
        await click("reports");
        expect(navigate).toHaveBeenLastCalledWith({ kind: "topic", topicId: "source", module: "reports" }, "push", "current");
        await click("terminal");
        expect(pane).toHaveBeenLastCalledWith({ topicId: "source", kind: "terminal", sourceSessionId: "current" });
      } finally {
        detached.mockRestore();
      }
    } finally {
      unsubscribe();
      vi.doUnmock("react");
      vi.unstubAllGlobals();
    }
  });

  it("按一次编码往返，来源、标题与发送权限不参与定位", () => {
    const targets: LinkTarget[] = [
      { type: "plugin", pluginId: "atlas", kind: "map", available: true, topicId: "next", key: "a(甲)/%2F#?", path: "maps/a b.svg", page: 4, anchor: "图层" },
      { type: "report", topicId: "next", path: "reports/甲 (阶段一)#1.md" },
      { type: "run", topicId: "next", runId: "run_123", path: "docs/原文 #1.md", anchor: "L12" },
      { type: "session", topicId: "next", sessionId: "chat-1", messageId: "message-1" },
      { type: "file", topicId: "next", path: "maps/a# ?%.svg", anchor: "段落" },
      { type: "view", topicId: "next", view: "tasks" },
      { type: "view", topicId: "source", view: "terminal" },
      { type: "view", topicId: "next", view: "plugin:atlas" },
      { type: "web", topicId: "source", url: "https://EXAMPLE.com/a?q=%2F&x=1#intro" },
    ];
    for (const target of targets) {
      const href = formatLink(target);
      expect(parse(href)).toEqual(target);
      expect(renderMarkdown("[目标](" + href + ")")).toContain(href.replaceAll("&", "&amp;"));
    }
  });

  it("重大报告与套件入口转到阅读页，保留文件、附件和行号的原意", async () => {
    const list = vi.fn(async () => ({ items: [
      { key: "reports/甲", primaryPath: "reports/甲/README.md" },
      { key: "reports/b.pdf", primaryPath: "reports/b.pdf" },
    ] }));
    const resolve = (href: string, docPath?: string) => {
      const address = parse(href);
      if (address.type === "web") throw Error();
      return resolveReportTarget(address, { ...request, href, ...(docPath ? { docPath } : {}) }, list);
    };
    for (const href of ["reports/甲/README.md", "dashbear://report/reports/甲", "reports/b.pdf"]) {
      expect(await resolve(href)).toMatchObject({ type: "report", path: href.endsWith("pdf") ? href : "reports/甲" });
    }
    expect((await resolve("reports/甲/data.csv")).type).toBe("file");
    await expect(resolve("dashbear://report/reports/lost")).rejects.toThrow("未在该课题");
    list.mockClear();
    for (const href of ["reports/b.pdf#L4", "dashbear://file/reports/b.pdf", "other/README.md"]) {
      expect((await resolve(href)).type).toBe("file");
    }
    expect(list).not.toHaveBeenCalled();
    expect((await resolve("reports/b.pdf", "README.md")).type).toBe("report");
    const ref = { ...request, href: "../甲/README.md", docPath: "reports/乙/README.md" };
    const link = parseLink(ref, []);
    if (link.type === "web") throw Error();
    expect(await resolveReportTarget(link, ref, list)).toMatchObject({type:"report",path:"reports/甲"});
  });

  it("批注按来源区分任务或报告原文和主动打开的文件", () => {
    const path = "runs/explore/book/artifacts/a.md";
    expect(referenceReader({source:"任务",path})).toBe("tasks");
    expect(referenceReader({source:"报告",path:"reports/甲/index.md"})).toBe("reports");
    for (const source of ["报告", "文件", "旧版来源"]) expect(referenceReader({source,path})).toBe("files");
    expect(referenceReader({source:"文件",path:"reports/甲/index.md"})).toBe("files");
  });

  it("从聊天、任务正文和报告定位同一任务。旧目录名不能冒用其他登记", async () => {
    const relativeDirectory = "runs/change/book";
    const marker = { id: "run_book", topicId: request.topicId };
    const bridge = {
      getRun: vi.fn(async () => ({run:{ ...marker, relativeDirectory }})),
      readTopicFile: vi.fn(async () => ({kind:"code" as const, relativePath:"run.json", content:JSON.stringify(marker)})),
    };
    const resolve = async (href: string, docPath = "") => {
      const ref = { ...request, href, docPath };
      const link = parseLink(ref, []);
      if (link.type !== "file" && link.type !== "run") throw Error();
      return resolveRunReference(link, ref, bridge);
    };
    const path = "artifacts/第五册.md";
    for (const [href, doc] of [
      [relativeDirectory + "/" + path + "#表", ""],
      [path + "#表", relativeDirectory + "/README.md"],
      ["../" + relativeDirectory + "/" + path + "#表", "reports/总报.md"],
      ["dashbear://run/run_book?path=" + encodeURIComponent(path) + "#表", ""],
    ] as const) {
      expect(await resolve(href,doc)).toEqual({ key:marker.id,path,anchor:"表" });
    }
    expect(await resolve("../runs/change/book/", "reports/总报.md")).toEqual({key:marker.id,path:"README.md"});
    bridge.readTopicFile.mockClear();
    expect(await resolve("dashbear://file/runs/change/book/README.md")).toBeUndefined();
    expect(await resolve("other/book/README.md")).toBeUndefined();
    expect(bridge.readTopicFile).not.toHaveBeenCalled();
    await expect(resolve("runs/change/other/README.md")).rejects.toThrow("登记目录");
    bridge.readTopicFile.mockRejectedValueOnce(Error("未登记"));
    expect(await resolve("runs/change/unregistered/a.md")).toBeUndefined();
  });

  it("新插件无须注册专家，冲突、停用、旧版本和卸载按当前目录处理", () => {
    const view = "dashbear://view/plugin/atlas";
    expect(parse(view, [{ ...plugin, manifest: { ...plugin.manifest, ui: { ...plugin.manifest.ui!, links: [] } } }])).toMatchObject({
      type: "view", view: "plugin:atlas",
    });
    for (const plugins of [[], [{ ...plugin, enabled: false }], [{ ...plugin, loadError: "missing" }]]) {
      expect(() => parse(view, plugins)).toThrow("不可用");
    }
    const href = "dashbear://plugin/atlas/map/abc?path=maps%2Fa.svg";
    const path = "maps/A.SVG";
    expect(parse(path)).toEqual({ type: "plugin", topicId: "source", pluginId: "atlas", kind: "map", path, available: true });
    expect(parse("dashbear://file/maps/A.SVG").type).toBe("file");
    expect(parse("file:///D:/work/maps/A.SVG").type).toBe("file");
    expect(parse("maps-other/A.SVG").type).toBe("file");
    expect(parse(path, [plugin, { ...plugin, manifest: { ...plugin.manifest, id: "second" } }]).type).toBe("file");
    for (const plugins of [[], [{ ...plugin, enabled: false }], [{ ...plugin, loadError: "missing" }],
      [{ ...plugin, manifest: { ...plugin.manifest, ui: { ...plugin.manifest.ui!, links: [] } } }]]) {
      expect(parse(path, plugins).type).toBe("file");
      expect(parse(href, plugins)).toMatchObject({ type: "plugin", key: "abc", available: false, path: "maps/a.svg" });
    }
  });

  it("相对路径按引用文档解析，保留片段和盘符内文件", () => {
    const docPath = "runs/甲/docs/b.md";
    expect(parseLink({ ...request, docPath, href: "../a.md#%E5%9B%BE" }, [])).toMatchObject({ path: "runs/甲/a.md", anchor: "图" });
    expect(parseLink({ ...request, docPath, href: "#L3" }, [])).toMatchObject({ path: docPath, anchor: "L3" });
    expect(parse("file:///D:/work/a%23b.md")).toMatchObject({ type: "file", path: "a#b.md" });
  });

  it.each([
    "javascript:alert(1)", "data:text/html,x", "mailto:person", "//evil.test/", "https://", "https:///host", "http://user:password@host",
    "http://bad host/", "https://evil.test\\share", "https://example.com/\u0000", "../secret", "file:///D:/work2/x", "%2e%2e/a",
    "dashbear://report/notes/a.md", "dashbear://report/reports/../a", "dashbear://report/reports/a?extra=x",
    "dashbear://report/reports/a/assets/b", "dashbear://report/reports/a#L2",
    "dashbear://file/a/%2e%2e/secret", "dashbear://file/C%3A%5Csecret", "dashbear://file/%2Ftmp", "dashbear://file/%00a", "dashbear://file/%zz",
    "dashbear://plugin/atlas/map/key?page=0", "dashbear://plugin/atlas/map/key?page=1&page=2", "dashbear://plugin/atlas/map/key/extra",
    "dashbear://run/r?path=..%5Cbad", "dashbear://run/r?path=C%3Asecret", "dashbear://session/x?topic=one&topic=two",
    "dashbear://session/abc?pin=true", "dashbear://file/a?sessionId=sender", "dashbear://run/a?draft=hello",
    "dashbear://view/terminal?command=foo", "dashbear://view/files?path=file", "dashbear://view/terminal#run",
    "dashbear://view/plugin:atlas", "dashbear://view/plugin/atlas/extra", "dashbear://view/plugin/../files",
    "dashbear://view/inspector/atlas", "dashbear://view/constructor", "dashbear://view/sessions",
  ])("拒绝越界或未声明的参数 %s", href => { expect(() => parse(href)).toThrow(); });

  it("拖选、辅助键与复制不触发导航，键盘打开保留原始链接", () => {
    const href = "dashbear://file/a%20b";
    const target = {
      closest: () => ({ href: "file:///app/index.html#rel:...", dataset: { relHref: href } }),
      ownerDocument: { getSelection: () => ({ isCollapsed: false }) },
    } as unknown as HTMLElement;
    const click = { target, detail: 1, button: 0, preventDefault: vi.fn() };
    expect(markdownHref(target)).toBe(href);
    expect(clickedMarkdownHref(click)).toBeUndefined();
    expect(clickedMarkdownHref({ ...click, button: 1 })).toBeUndefined();
    expect(clickedMarkdownHref({ ...click, detail: 0 })).toBe(href);
    expect(click.preventDefault).toHaveBeenCalledTimes(3);
  });
});
