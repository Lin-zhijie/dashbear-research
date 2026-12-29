import { afterEach, expect, it, vi } from "vitest";
import {
  checkpoint, nextLivePages, searchAddress, webAddress, type WebTab,
} from "../desktop/renderer-src/views/browser/navigation.js";
import {
  _resetSessionPaneCacheForTests as restart, getSessionPaneSnapshot, patchSessionPaneSnapshot,
} from "../desktop/renderer-src/views/sessions/session-pane-bus.js";

afterEach(() => {
  restart();
  vi.unstubAllGlobals();
});

it("distinguishes addresses, local resources and explicit keyword search", () => {
  expect(webAddress(" example.org:8443/资料 ")).toBe("https://example.org:8443/%E8%B5%84%E6%96%99");
  expect(webAddress("localhost:4173")).toBe("http://localhost:4173/");
  expect(webAddress("http://[::1]:4173")).toBe("http://[::1]:4173/");
  expect(webAddress("查找 城市气候")).toBe("");
  expect(new URL(searchAddress("查找 城市气候")).searchParams.get("q")).toBe("查找 城市气候");
  for (const unsafe of ["javascript:alert(1)", "http://u:pw@host/", "file:///f", "data:text/plain,hi",
    "C:\\课题\\笔记.md", "./local", "reader@example.org", "https://missing host", "blob:abc"]) {
    expect(webAddress(unsafe)).toBe("");
    expect(searchAddress(unsafe)).toBe("");
  }
});

it("keeps at most two recent pages unless both panes or dirty forms need them", () => {
  const tabs: WebTab[] = ["a", "b", "c", "d"].map(id => ({ id: 'web:' + id as WebTab["id"], url: "", title: id }));
  const [a,b,c,d] = tabs.map(t => t.id);
  expect(nextLivePages([a,b], tabs, [a], new Set())).toEqual([b,a]);
  expect(nextLivePages([a,b], tabs, [c], new Set())).toEqual([b,c]);
  expect(nextLivePages([a,b], tabs, [c,d], new Set([a]))).toEqual([a,c,d]);
  expect(nextLivePages([a,c,d], tabs.slice(1), [], new Set([a]))).toEqual([c,d]);
  expect(nextLivePages([], tabs, ["files","board"], new Set())).toEqual([]);
});

it("retains web identities and the split across restart without persisting live tokens or loading pages", () => {
  const storage = new Map<string,string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (k:string) => storage.get(k) ?? null,
    setItem: (k:string,v:string) => storage.set(k,v),
  } });
  const url = "https://example.org/p?id=2";
  const pages: WebTab[] = [
    { id: "web:a", title: "结果 access_token=private", url: url + "&token=private" },
    { id: "web:b", title: "说明", url },
    { id: "web:c", title: "坏链接", url: "file:///private" },
    { id: "web:d", title: "来自旧记录", url: "", section: "history" },
  ];
  patchSessionPaneSnapshot("A", "session", {
    openTabs: [...pages.map(p => p.id), "web:missing", "files"], pages, tab: "web:a", bottomTab: "web:b",
  });
  expect([...storage.values()].join("")).not.toContain("private");
  restart();
  expect(getSessionPaneSnapshot("A", "session")).toMatchObject({
    tab: "web:a", bottomTab: "web:b", openTabs: ["web:a", "web:b", "web:d", "files"],
    pages: [{ id:"web:a", url, restore:true }, { id:"web:b", url, restore:true },
      { id:"web:d", section:"history", title:"历史记录", url:"" }],
  });
  expect(getSessionPaneSnapshot("B", "session").pages).toEqual([]);
  expect(getSessionPaneSnapshot("A", "other").pages).toEqual([]);
  expect(checkpoint({ id: "files", url })).toBeNull();
});
