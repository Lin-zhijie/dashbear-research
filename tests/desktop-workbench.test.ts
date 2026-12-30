import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  byTool,
  latestOpen,
  visitPage,
  readPages,
  pageIndex,
  reconcilePages,
  selectionAfterRemoval,
} from "../desktop/renderer-src/views/session-pages.js";
const require = createRequire(import.meta.url);
describe("topic session navigation", () => {
  const live = [
    { id: "a", label: "db-codex-aaa", kind: "codex", status: "working", native: "private" },
    { id: "b", label: "db-shell-bbb", kind: "shell", status: "shell" },
    { id: "c", label: "db-claude-ccc", kind: "claude", status: "idle" },
  ];
  it("migrates numbered rows, keeps aliases, and groups without reordering peers", () => {
    const original = reconcilePages([], live);
    original[1]!.title = "本地名称";
    original[2]!.localTitle = true;
    const saved = readPages(pageIndex(original));
    const update = live.map(p => ({ ...p, nativeTitle: "实验" }));
    const rows = reconcilePages(saved, [...update, { ...live[0]!, id: "d", label: "other" }]);
    expect(rows.map(r => r.title)).toEqual(["实验", "本地名称", "会话 3", "会话 2"]);
    expect(byTool(rows).map(([key, items]) => [key, items.map(i => i.id)]))
      .toEqual([["codex", ["a", "d"]], ["claude", ["c"]], ["shell", ["b"]]]);
    const again = reconcilePages(readPages(pageIndex(rows)), [{ ...live[0]!, nativeTitle: "新标题" }]);
    expect(again[0]!.title).toBe("新标题");
  });
  it("keeps tools fixed, tracks actual visits within each tool and resists reordered snapshots", () => {
    const frames = [...live,{...live[0]!,id:"d",label:"new"},{...live[2]!,id:"e",label:"newer"}];
    const order = (rows:ReturnType<typeof reconcilePages>)=>byTool(rows).map(([k,items])=>[k,...items.map(x=>x.id)]);
    const start = reconcilePages([],frames);
    const used = visitPage(visitPage(start,"d","new",22),"e","newer",22);
    const reloaded = reconcilePages(readPages(pageIndex(used)),[...frames].reverse());
    expect(order(reloaded)).toEqual([["codex","d","a"],["claude","e","c"],["shell","b"]]);
    expect(latestOpen(reloaded)?.id).toBe("e");
    const changed = visitPage(reloaded,"a",live[0]!.label,23);
    expect(order(changed)).toEqual([["codex","a","d"],["claude","e","c"],["shell","b"]]);
    expect(selectionAfterRemoval(changed,"a")?.id).toBe("d");
    expect(visitPage(changed,"a","wrong",88)).toBe(changed);
    changed.find(p=>p.id==="a")!.archived=true;
    expect(latestOpen(changed)?.id).toBe("e");
    expect(visitPage(changed,"a",live[0]!.label,90)).toBe(changed);
  });
  it("persists only display data and keeps names and archives independent of list order", () => {
    const pages = reconcilePages([], live);
    pages[0]!.title = "课题总结";
    pages[1]!.archived = true;
    const stored = pageIndex(pages);
    expect(stored).not.toMatch(/working|private|status/);
    const restored = reconcilePages(readPages(stored), [...live].reverse());
    expect(restored.map((p) => p.title)).toEqual(["会话 3", "会话 2", "课题总结"]);
    expect(restored[1]!.archived).toBe(true);
    expect(restored[2]!.status).toBe("working");
    expect(readPages("bad data")).toEqual([]);
    const switched = reconcilePages(restored, [{ ...live[1]!, label: "different" }]);
    expect(switched[0]!.archived).toBe(false);
    expect(switched[0]!.title).not.toBe("会话 2");
  });
  it("selects a neighboring open page without restoring an archive", () => {
    const pages = reconcilePages([], live);
    pages[1]!.archived = true;
    expect(selectionAfterRemoval(pages, "a")?.id).toBe("c");
    expect(selectionAfterRemoval(pages, "c")?.id).toBe("a");
    pages[0]!.archived = true;
    expect(selectionAfterRemoval(pages, "c")).toBeUndefined();
  });
});

const { createShells } = require("../desktop/lib/workbench-shell.cjs");
const { registerWorkbench } = require("../desktop/lib/workbench.cjs");

function fixture() {
  let output: (text:string) => void;
  let exit: (status:{exitCode:number}) => void;
  const pty = {
    kill:vi.fn(), resize:vi.fn(), write:vi.fn(),
    onData: (fn: typeof output) => { output = fn; },
    onExit: (fn: typeof exit) => { exit = fn; },
  };
  const spawn = vi.fn(() => pty);
  const shells = createShells(spawn);
  const topic = { id:"topic", workspaceRoot:"/work" };
  const shell = shells.create(topic);
  return { shells, topic, shell, pty, spawn, request:{topic:topic.id, id:shell.id, cols:80, rows:24},
    output:(text:string) => output(text), exit:() => exit({exitCode:0}) };
}

describe("topic shell", () => {
  it("uses the registered root and isolates routing even for topics sharing a directory", () => {
    const {shells, topic, shell, spawn, request} = fixture();
    expect(spawn).toHaveBeenCalledWith(topic.workspaceRoot);
    expect(shells.list(topic)).toEqual([shell]);
    expect(shells.list({...topic, id:"other"})).toEqual([]);
    expect(shells.list({...topic, workspaceRoot:"/new"})).toEqual([]);
    expect(() => shells.attach({...request, topic:"other"}, vi.fn())).toThrow();
    expect(() => shells.close({...request, topic:"other"})).toThrow();
  });
  it("detaches without closing, bounds replay, forwards input and resize, and removes exited shells", () => {
    const {shells, topic, pty, request, output, exit} = fixture();
    const first = vi.fn(), second = vi.fn();
    const channel = shells.attach(request, first);
    expect(pty.resize).toHaveBeenCalledWith(80,24);
    channel.write({text:"hello"});
    expect(pty.write).toHaveBeenCalledWith("hello");
    channel.stop();
    channel.write({text:"detached"});
    expect(pty.write).toHaveBeenCalledTimes(1);
    output("x".repeat(300000)+"last");
    expect(first).not.toHaveBeenCalled();
    expect(pty.kill).not.toHaveBeenCalled();
    shells.attach(request, second);
    expect(second.mock.calls[0]![0].text.length).toBeLessThanOrEqual(256*1024);
    expect(second.mock.calls[0]![0].text.endsWith("last")).toBe(true);
    exit();
    expect(second).toHaveBeenLastCalledWith({error:expect.stringContaining("退出")});
    expect(shells.list(topic)).toEqual([]);
    expect(() => shells.attach(request, first)).toThrow();
  });
  it("closes a shell only once and cleans up all active processes on quit", () => {
    const {shells, topic, pty, request} = fixture();
    shells.create(topic);
    shells.close(request);
    expect(pty.kill).toHaveBeenCalledTimes(1);
    shells.dispose();
    expect(pty.kill).toHaveBeenCalledTimes(2);
    expect(shells.list(topic)).toEqual([]);
  });
  it("rejects old agent operations and non-main frames before touching the topic", async () => {
    const wc = { isDestroyed:()=>false, mainFrame:{} };
    const event = { sender:wc, senderFrame:wc.mainFrame };
    const handle = vi.fn(), lookup = vi.fn();
    registerWorkbench({app:{on:vi.fn()}, ipcMain:{on:vi.fn(), handle}}, () => ({webContents:wc}), lookup);
    const request = handle.mock.calls[0]![1];
    await expect(request(event,"create",{kind:"codex"})).rejects.toThrow();
    await expect(request(event,"resume",{})).rejects.toThrow();
    await expect(request({...event, senderFrame:{}},"list")).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
});
