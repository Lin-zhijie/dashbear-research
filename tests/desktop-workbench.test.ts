import { installTools, installing, watchInstallation, type Installation } from "../desktop/renderer-src/views/tool-install.js";
import { createRequire } from "node:module";
import { composeMessage, parseAnnotations } from "../desktop/renderer-src/annotations/model.js";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../desktop/renderer-src/markdown.js";
import { messageIssue, terminalIssue } from "../desktop/renderer-src/views/agent-issue.js";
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
const { makeProviders, validate, render } = require("../desktop/lib/workbench-providers.cjs");
const { renameThread } = require("../desktop/lib/session-title.cjs");
const { createHost, describe: sessions, sessionName, screenInfo } = require("../desktop/lib/herdr.cjs");
const { decode, chatMessages, paneMessages, transcript } = require("../desktop/lib/workbench-transcript.cjs");
const { groupActivity } = require("../desktop/lib/workbench-activity.cjs");
const { permissionMenu, sessionPermissions } = require("../desktop/lib/workbench-permissions.cjs");

describe("workbench CLI permissions", () => {
  it("requests full access only for the new agent and keeps native Codex scrollback", async () => {
    const expected: Record<string, string[]> = {
      codex: ["--", "--no-alt-screen", "--dangerously-bypass-approvals-and-sandbox"],
      claude: ["--", "--dangerously-skip-permissions"],
      gemini: ["--", "--approval-mode=yolo", "--sandbox=false"],
      copilot: ["--", "--allow-all"],
      kimi: ["--", "--yolo"],
      qwen: ["--", "--approval-mode", "yolo"],
      opencode: [],
      shell: [],
    };
    const calls: string[][] = [];
    const host = createHost({
      binary: "herdr", topic: { id: "T", workspaceRoot: os.tmpdir() },
      execute: async (_: string, args: string[]) => {
        calls.push(args.slice(2));
        return { stdout: JSON.stringify({ result: { snapshot: { panes: [] }, root_pane: { pane_id: "p", terminal_id: "t" } } }) };
      },
    });
    for (const [kind, flags] of Object.entries(expected)) {
      calls.length = 0;
      const events: unknown[] = [];
      const result = await host.create(kind, path.join(os.tmpdir(), kind), undefined, (session: unknown) => {
        events.push(session, calls.map(command => command[0]));
      });
      expect(result.session).toMatchObject({id:"t",kind});
      if (kind === "claude" || kind === "codex") {
        expect(events[0]).toEqual(result.session);
        expect(events[1]).toContain("workspace");
        expect(events[1]).not.toContain("agent");
      } else expect(events).toEqual([]);
      const creation = calls.find((c) => c[0] === "workspace")!;
      expect(creation.filter((arg) => arg.startsWith("OPENCODE_PERMISSION="))).toEqual(
        kind === "opencode" ? ['OPENCODE_PERMISSION={"*":"allow"}'] : [],
      );
      const starts = calls.filter((c) => c[0] === "agent");
      expect(starts).toHaveLength(kind === "shell" ? 0 : 1);
      const [start] = starts;
      if (start) expect(start.slice(start.indexOf("6500") + 1)).toEqual(flags);
    }
  });
  const prompt = "› Ask Codex to do anything\n  ← for agents · ? for shortcuts";
  const menu = "Update Model Permissions\n› 1. Full Access (current)  Use with caution\n  2. Read Only   Read files\n  enter select · esc back";
  const s = { kind: "codex", id: "T", pane: "P", label: "db-codex-000000000001", ready: true };
  it("recognizes only an unambiguous native menu and never treats a selection notice as chat", () => {
    expect(permissionMenu(menu)).toMatchObject({ current: "Full Access", modes: ["Full Access", "Read Only"] });
    expect(permissionMenu(menu.replace("Read Only", "Unknown"))).toBeUndefined();
    expect(permissionMenu(menu.replace("Read Only", "Read Only (current)"))).toBeUndefined();
    expect(permissionMenu(menu + "\n" + prompt)).toBeUndefined();
    const text = ">_ OpenAI Codex (v0.177.4)\npermissions: YOLO mode\n• Permission selection requested: Read Only\n" + prompt;
    expect(sessionPermissions(vi.fn(), vi.fn()).badge(s, text)).toBeUndefined();
    expect(paneMessages(text, "codex")).toEqual([]);
  });
  it("does not write into terminal drafts, active controls or blocked sessions", async () => {
    const call = vi.fn();
    let text = prompt;
    const info = { blocked: false };
    const op = sessionPermissions(async () => ({ s, text, info }), call);
    await expect(op.change("T", undefined, undefined, () => false)).rejects.toThrow();
    info.blocked = true;
    await expect(op.change("T", undefined, undefined, () => true)).rejects.toThrow();
    info.blocked = false;
    text = prompt.replace("Ask Codex to do anything", "my draft");
    await expect(op.change("T", undefined, undefined, () => true)).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
  it("reads the intact native menu while hiding its controls from chat after a turn", async () => {
    let visible = prompt;
    const label = s.label;
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P" }],
      agents: [{ agent: "codex", terminal_id: "T", name: label, agent_status: "done", interactive_ready: true }],
    };
    const host = createHost({
      binary: "herdr", topic: { id: "T", workspaceRoot: os.tmpdir() },
      execute: async (_: string, args: string[]) => {
        if (args[2] === "pane") return { stdout: "• Ready.\n" + visible };
        if (args.at(-1) === "/permissions") visible = menu;
        if (args.at(-1) === "esc") visible = prompt;
        return { stdout: JSON.stringify({ result: { snapshot } }) };
      },
    });
    expect(await host.permission("T")).toEqual({ current: "Full Access", modes: ["Full Access", "Read Only"] });
    expect(visible).toBe(prompt);
    expect((await host.view("T")).permission).toBe("Full Access");
    visible = "Enable full access?\n› Ask Codex to do anyth  When Codex runs with full access\nenter select · esc back";
    const view = await host.view("T");
    expect(view.blocked).toBe(true);
    expect(JSON.stringify(view.messages)).not.toContain("Ask Codex");
  });
  it("rechecks current mode and cursor, and leaves a native confirmation untouched", async () => {
    let text = prompt;
    const sent: string[] = [];
    const op = sessionPermissions(async () => ({ s, text, info: screenInfo(s, text) }), async (args: string[]) => {
      const key = args.at(-1)!;
      sent.push(key);
      if (key === "/permissions") text = menu;
      if (key === "esc") text = prompt;
      if (key === "down") text = menu.replace("› 1", "  1").replace("  2", "› 2");
      if (key === "enter") text = "Set up the Codex agent sandbox\nenter select · esc back";
    });
    await expect(op.change("T", "Read Only", "Read Only", () => true)).rejects.toThrow();
    expect(sent).toEqual(["/permissions", "esc"]);
    sent.length = 0;
    expect(await op.change("T", "Read Only", "Full Access", () => true)).toEqual({ terminal: true });
    expect(sent).toEqual(["/permissions", "down", "enter"]);
    expect(screenInfo(s, text).blocked).toBe(true);
  });
  it("cycles Claude exactly once and reports the observed mode", async () => {
    let text = "❯\n────\n ⏵⏵ bypass permissions on (shift+tab to cycle)";
    const call = vi.fn(async () => { text = "❯\n────\n ⏸ manual mode on · ? for shortcuts"; });
    const op = sessionPermissions(async () => ({ s: { ...s, kind: "claude" }, text, info: {} }), call);
    expect(await op.change("T", "next", "bypass permissions", () => true)).toEqual({ current: "manual mode" });
    expect(call).toHaveBeenCalledWith(["pane", "send-text", "P", "\x1b[Z"], true);
    await expect(op.change("T", "next", "bypass permissions", () => true)).rejects.toThrow();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
const {
  makeTools,
  wingetProgress,
  wingetLatest,
  updateRoute,
  compareUpdate,
  makeUpdateChecker,
  npmFailure,
} = require("../desktop/lib/workbench-tools.cjs");
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-workbench-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
describe("WinGet installation progress", () => {
  it("reads split, localized size reports without forwarding raw installer output", () => {
    const report = vi.fn();
    const read = wingetProgress(report);
    read("正在下载 https://example.invalid/file\r\n\u001b[32m 512 KB / ");
    read("2 MB\u001b[0m\r512 KB / 2 MB\r1,5 MB / 2 MB\r");
    read("已成功验证安装程序哈希\n100 KB / 1 MB\n");
    expect(report.mock.calls.map(([value]) => value)).toEqual([
      { stage: "download" }, { stage: "download", percent: 25 },
      { stage: "download", percent: 75 }, { stage: "install" },
    ]);
  });

  it("accepts download percentages but ignores unrelated source progress", () => {
    const report = vi.fn();
    wingetProgress(report)("Updating source 90%\rDownloading package\r 15%\r 15%\r 45%\r");
    expect(report.mock.calls.map(([value]) => value.percent)).toEqual([undefined, 15, 45]);
  });

  it("keeps unknown download sizes indeterminate and never infers completion", () => {
    const report = vi.fn();
    const read = wingetProgress(report);
    read("Downloading package\n1 MB / 0 B\nStarting package install...\nSuccessfully installed\n");
    expect(report.mock.calls.map(([value]) => value)).toEqual([{ stage: "download" }, { stage: "install" }]);
  });
});

describe("component installation", () => {
  it("resumes a batch after navigation, ignores unrelated events and keeps verified components on failure", async () => {
    const off = vi.fn();
    let send: (id: string, data: Installation["progress"]) => void = () => {};
    let next!: () => void;
    const herdr = { id: "herdr", selected: "herdr.exe", version: "0.9", candidates: [] };
    const desk = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { next = () => resolve([herdr]); }))
      .mockRejectedValueOnce(Error("offline"));
    vi.stubGlobal("window", { dashbear: {
      desk, onInstallProgress: (fn: typeof send) => { send = fn; return off; },
    } });
    const states: Installation[] = [];
    const stop = watchInstallation((job) => states.push(job));
    const task = installTools(["herdr", "codex"], []);
    await installTools(["herdr"], []);
    send("claude", { stage: "verify" });
    stop();
    send("herdr", { stage: "download", percent: 49 });
    const stopAgain = watchInstallation((job) => states.push(job));
    next();
    await task;
    stopAgain();
    expect(desk.mock.calls.map(([, data]) => data.id)).toEqual(["herdr", "codex"]);
    expect(states.map((job) => job.progress.stage)).toEqual(["prepare", "download", "prepare", "verify"]);
    expect(states[1]?.progress.percent).toBe(49);
    expect(states.at(-1)).toMatchObject({ result: "failed", index: 1, rows: [herdr] });
    expect(installing()).toBe(false);
    expect(off).toHaveBeenCalledOnce();
  });
});

const draft = {
  agent: "codex",
  name: "本机测试",
  key: "fake-key",
  model: "test",
  url: "https://example.invalid/v1/",
};
const fixture = '# before\r\nmodel = "old" # preserve\r\n[mcp_servers.keep]\r\nurl="unchanged"\r\n';
describe("agent management", () => {
  it("allows a slow WinGet source refresh and reads stable versions from localized output", async () => {
    const run = vi.fn(async () => ({ stdout: "已找到 herdr [Herdr.Herdr]\r\n版本\r\n---\r\n0.9.5\r\n\x1b[32m0.10.0\x1b[0m\r\n1.0.0-rc.1" }));
    expect(await wingetLatest("winget.exe", "herdr", run)).toBe("0.10.0");
    expect(run).toHaveBeenCalledWith("winget.exe",
      ["show", "--id", "Herdr.Herdr", "--exact", "--versions", "--source", "winget", "--disable-interactivity"],
      { windowsHide: true, timeout: 60000 });
  });
  it("distinguishes timeout, missing WinGet, command errors and unparseable versions", async () => {
    const check = (error: object) => wingetLatest("winget.exe", "herdr", () => Promise.reject(error));
    await expect(check({ killed: true })).rejects.toThrow("超时");
    await expect(check({ code: "ENOENT" })).rejects.toThrow("找不到 WinGet");
    await expect(check({ code: -1, stderr: "hidden" })).rejects.toThrow("0xFFFFFFFF");
    await expect(wingetLatest("winget.exe", "herdr", async () => ({ stdout: "0.9.5-beta" })))
      .rejects.toThrow("稳定版本");
  });
  it.each([
    ["codex-cli 0.177.4", "0.177.4", false],
    ["codex-cli 0.177.4", "0.177.10", true],
    ["2.1.347 (Claude Code)", "2.1.346", false],
    ["herdr 0.9.5", "v0.10.0", true],
  ])("compares the local %s against %s without assuming an update", (version, target, available) => {
    expect(compareUpdate(version, target).available).toBe(available);
  });
  it("does not claim that an unknown or preview version is current", () => {
    expect(() => compareUpdate("codex-cli 0.177.4", "unavailable")).toThrow();
    expect(() => compareUpdate("codex-cli 0.177.4-alpha", "0.177.4")).toThrow();
  });
  it("coalesces overlapping version checks and rechecks after completion or failure", async () => {
    const probe = vi
      .fn()
      .mockResolvedValueOnce("0.177.4")
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValue("0.177.5");
    const check = makeUpdateChecker(probe);
    const tool = { id: "codex", version: "codex-cli 0.177.4", selected: "codex.cmd", updateVia: "npm" };
    const first = check(tool);
    expect(check(tool)).toBe(first);
    expect((await first).available).toBe(false);
    await expect(check(tool)).rejects.toThrow("offline");
    expect((await check(tool)).available).toBe(true);
    expect(probe).toHaveBeenCalledTimes(3);
  });
  it("identifies the npm Windows copyfile lock without exposing the raw log", () => {
    const err = npmFailure({
      code: -4082,
      stderr: "npm error code EBUSY\nnpm error syscall copyfile\nnpm error private detail",
    });
    expect(err.message).toContain("文件被占用");
    expect(err.message).not.toContain("private detail");
    expect(npmFailure({ stderr: "npm error code ENOTFOUND" }).message).toContain("ENOTFOUND");
  });
  it("surfaces ongoing retries in both views without treating questions or old errors as outages", () => {
    const reason = "Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)";
    const screen = "❯ 你好\n✻ " + reason + " · retrying in 38s · attempt 9/10\n──────\n❯\n──────";
    const pane = paneMessages(screen, "claude");
    expect(pane.map((m: any) => m.role)).toEqual(["user", "error"]);
    const issue = terminalIssue(screen);
    expect(issue).toMatchObject({ title: "无法连接模型服务", retry: "第 9 / 10 次尝试" });
    expect(messageIssue(pane.at(-1))).toEqual(issue);
    expect(messageIssue({ role: "assistant", text: "API Error: " + reason })?.title).toBe(issue?.title);
    expect(messageIssue({ role: "user", text: "API Error: " + reason })).toBeUndefined();
    expect(messageIssue({ role: "assistant", text: "下面介绍如何处理 " + reason })).toBeUndefined();
    expect(terminalIssue(screen + "\n❯ 再试一次")).toBeUndefined();
    expect(terminalIssue(screen + "\n● 已恢复")).toBeUndefined();
  });
  it.each([
    ["■ Your access token could not be refreshed. Please sign in again.", "模型服务认证失败"],
    ["■ unexpected status 429 Too Many Requests", "模型请求受到限流"],
    ["● API Error: 404 model_not_found", "当前模型不可用"],
    ["There's an issue with the selected model (example). It may not exist.", "当前模型不可用"],
    ["● API Error: 401 unauthorized", "模型服务认证失败"],
    ["● API Error: 429 insufficient_quota", "模型额度不足"],
  ])("recognizes %s", (screen, title) => {
    expect(terminalIssue(screen)?.title).toBe(title);
    expect(
      messageIssue(paneMessages(screen, screen.startsWith("■") ? "codex" : "claude").at(-1))?.title,
    ).toBe(title);
  });
  it("distinguishes supported Windows update channels from unknown installs", () => {
    expect(updateRoute("herdr", "C:\\WinGet\\Packages\\Herdr.Herdr_source\\herdr.exe", false)).toBe("WinGet");
    expect(updateRoute("claude", "C:\\user\\.local\\bin\\claude.exe", false, "C:\\user")).toBe(
      "Claude 原生安装",
    );
    expect(updateRoute("codex", "C:\\npm\\codex.cmd", false)).toBe("npm");
    expect(updateRoute("codex", "C:\\bin\\codex.exe", false)).toBe("");
    expect(updateRoute("gemini", "C:\\npm\\gemini.cmd", false)).toBe("");
  });
  it.each(["claude", "codex"])(
    "rejects standalone %s model writes but still restores legacy backups with fresh approval",
    async (agent) => {
      const file = path.join(root, agent === "claude" ? "settings.json" : "config.toml");
      const before =
        agent === "claude"
          ? '{\n// preserve\n"model":"old","env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:3425/private?key=hidden","ANTHROPIC_AUTH_TOKEN":"fake-secret"}}'
          : fixture + '[other]\nsecret="fake-secret"\n';
      await fs.writeFile(file, before);
      let running = false;
      const op = makeProviders(
        root,
        {
          isEncryptionAvailable: () => true,
          encryptString: (v: string) => Buffer.from(v),
          decryptString: (v: Buffer) => v.toString(),
        },
        async () => running,
        () => file,
      );
      const d = { agent, id: "model", model: "new-model" };
      const config = await op("settings", { agent });
      expect(config.model).toBe("old");
      expect(JSON.stringify(config)).not.toMatch(/fake-secret|hidden|private\?/);
      if (agent === "claude") expect(config.endpoint).toBe("http://127.0.0.1:3425");
      await expect(op("preview", d)).rejects.toThrow("供应商不存在");
      await expect(op("apply", { ...d, consent: true })).rejects.toThrow("供应商不存在");
      expect(await fs.readFile(file, "utf8")).toBe(before);
      // A prior version may have backed up a standalone model edit.
      const legacy = before.replace('"old"', '"new-model"');
      await fs.writeFile(file, legacy);
      const record = {
        id: "model",
        path: file,
        hash: createHash("sha256").update(JSON.stringify(legacy)).digest("hex"),
        backup: Buffer.from(JSON.stringify(before)).toString("base64"),
      };
      await fs.writeFile(
        path.join(root, "providers.json"),
        JSON.stringify({ items: [], active: { [agent]: record } }),
      );
      const restore = { agent, id: "restore" };
      const ticket = (await op("preview", restore)).ticket;
      running = true;
      await expect(op("apply", { ...restore, ticket, consent: true })).rejects.toThrow();
      expect(await fs.readFile(file, "utf8")).toBe(legacy);
      running = false;
      await op("apply", { ...restore, ticket: (await op("preview", restore)).ticket, consent: true });
      expect(await fs.readFile(file, "utf8")).toBe(before);
    },
  );
});
describe("multi-model providers", () => {
  const urls = { codex: "https://api.deepseek.com", claude: "https://api.deepseek.com/anthropic" };
  const fakeStore = {
    isEncryptionAvailable: () => true,
    encryptString: (v: string) => Buffer.from(v),
    decryptString: (v: Buffer) => v.toString(),
  };
  it("exposes domestic MiniMax Responses on exact legacy endpoints only, without rewriting profiles",async()=>{
    const file=path.join(root,"providers.json");
    const urls={claude:"https://api.minimaxi.com/anthropic"};
    const codex="https://api.minimaxi.com/v1";
    const p=validate({...draft,agent:"claude",models:["MiniMax-M4"],urls});
    const custom={...urls,codex:"https://api.minimaxi.com/custom"};
    const proxy={claude:"https://api.minimaxi.com.example.org/anthropic"};
    const raw=JSON.stringify({items:[p,{...p,urls:custom},{...p,urls:proxy}],active:{}});
    await fs.writeFile(file,raw);
    const data=await makeProviders(root,fakeStore)("list",{});
    expect(data.presets).toContainEqual({name:"MiniMax（国内）",...urls,codex});
    expect(data.items.map((v:{urls:unknown})=>v.urls)).toEqual([{...urls,codex},custom,proxy]);
    expect(await fs.readFile(file,"utf8")).toEqual(raw);
  });
  it("retrieves only deduplicated IDs via the correct catalog, without persisting drafts", async () => {
    const http = vi.fn(async () =>
      Response.json({
        data: [{ id: "a" }, { id: "b" }, { id: "a" }, { id: "bad model" }, { id: draft.key }],
      }),
    );
    vi.stubGlobal("fetch", http);
    const op = makeProviders(root, fakeStore);
    expect(await op("models", { urls, key: draft.key })).toEqual(["a", "b"]);
    expect(http).toHaveBeenCalledWith(
      "https://api.deepseek.com/models",
      expect.objectContaining({ headers: { Authorization: "Bearer " + draft.key }, redirect: "error" }),
    );
    await op("models", { urls: { claude: "https://api.anthropic.com" }, key: draft.key });
    expect(http).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models",
      expect.objectContaining({ headers: expect.objectContaining({ "x-api-key": draft.key }) }),
    );
    await expect(
      op("models", { urls: { ...urls, claude: "https://other.invalid" }, key: draft.key }),
    ).rejects.toThrow();
    expect(http).toHaveBeenCalledTimes(2);
    expect(await fs.readdir(root)).toEqual([]);
  });
  it("returns actionable errors without echoing provider error bodies", async () => {
    vi.stubGlobal("fetch", async () => new Response(draft.key, { status: 401 }));
    const op = makeProviders(root, fakeStore);
    await expect(op("models", { urls, key: draft.key })).rejects.toThrow(/HTTP 401/);
    vi.stubGlobal("fetch", async () => Response.json({ data: [] }));
    await expect(op("models", { urls, key: draft.key })).rejects.toThrow(/手动添加/);
  });
  it("preserves legacy profiles and scopes their endpoint to the original protocol", async () => {
    const p = validate(draft);
    const file = path.join(root, "providers.json");
    const raw = JSON.stringify({
      items: [{ id: p.id, agent: p.agent, url: p.url, model: p.model, name: p.name }],
      active: {},
    });
    await fs.writeFile(file, raw);
    const op = makeProviders(root, fakeStore);
    expect((await op("list", {})).items[0]).toMatchObject({ models: [p.model], urls: { codex: p.url } });
    await expect(op("preview", { agent: "claude", id: p.id, model: p.model })).rejects.toThrow();
    expect(await fs.readFile(file, "utf8")).toBe(raw);
  });
  it.runIf(process.platform === "win32")(
    "shares one profile across protocols, binds approval to the model and preserves original routing",
    async () => {
      for (const k of Object.keys(process.env))
        if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(k)) vi.stubEnv(k, undefined);
      const file = (agent: string) => path.join(root, agent + ".txt");
      const original =
        '{"env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:3425","ANTHROPIC_AUTH_TOKEN":"original-token","ANTHROPIC_MODEL":"old","KEEP":"value"},"model":"old","hooks":{"keep":true}}';
      await fs.writeFile(file("claude"), original);
      await fs.writeFile(file("codex"), fixture);
      const seal = vi.fn(async () => {});
      const op = makeProviders(root, fakeStore, async () => false, file, seal);
      const p = await op("save", { ...draft, urls, models: ["one", "two", "two"] });
      expect(p.models).toEqual(["one", "two"]);
      expect(seal).toHaveBeenCalledTimes(1);
      const preview = async (agent: string, id: string, model = "") => {
        const d = { id, agent, model };
        return { ...d, ticket: (await op("preview", d)).ticket, consent: true };
      };
      const switchTo = async (a: string, id: string, m = "") => op("apply", await preview(a, id, m));
      await expect(op("apply", { ...(await preview("codex", p.id, "one")), model: "two" })).rejects.toThrow();
      await expect(preview("codex", p.id, "three")).rejects.toThrow();
      await switchTo("codex", p.id, "two");
      await switchTo("claude", p.id, "one");
      expect(await fs.readFile(file("codex"), "utf8")).toContain('model = "two"');
      const cc = await fs.readFile(file("claude"), "utf8");
      expect(JSON.parse(cc)).toMatchObject({
        env: { ANTHROPIC_BASE_URL: urls.claude, KEEP: "value" },
        model: "one",
        hooks: { keep: true },
      });
      expect(cc).not.toMatch(/original-token|fake-key|ANTHROPIC_MODEL/);
      await expect(op("edit", { id: p.id, name: "p", models: ["two"] })).rejects.toThrow();
      await switchTo("claude", p.id, "two");
      await op("edit", { id: p.id, name: "p", models: ["two", "three"] });
      await switchTo("codex", "official");
      expect(await fs.readFile(file("codex"), "utf8")).toBe(fixture);
      await expect(op("delete", { id: p.id, agent: "codex" })).rejects.toThrow();
      await switchTo("claude", "official");
      expect(JSON.parse(await fs.readFile(file("claude"), "utf8"))).toEqual({
        env: { KEEP: "value" },
        hooks: { keep: true },
      });
      await switchTo("claude", "restore");
      expect(await fs.readFile(file("claude"), "utf8")).toBe(original);
    },
  );
  it.each([false, true])(
    "preserves unrelated Claude changes on switch and restore (legacy: %s)",
    async (legacy) => {
      for (const k of Object.keys(process.env))
        if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(k)) vi.stubEnv(k, undefined);
      const file = path.join(root, "settings.json");
      const registry = path.join(root, "providers.json");
      const p = validate({ ...draft, agent: "claude", urls, models: ["one", "two"] });
      const original = {
        model: "original",
        env: {
          KEEP: "old",
          ANTHROPIC_AUTH_TOKEN: "previous",
          ANTHROPIC_BASE_URL: "https://original.invalid",
        },
        hooks: { obsolete: true },
      };
      await fs.writeFile(file, JSON.stringify(original));
      await fs.writeFile(registry, JSON.stringify({ items: [p], active: {} }));
      const op = makeProviders(
        root,
        fakeStore,
        async () => false,
        () => file,
      );
      const agent = "claude";
      const preview = async (id: string, model = "") => {
        const d = { agent, id, model };
        return { ...d, consent: true, ticket: (await op("preview", d)).ticket };
      };
      await op("apply", await preview(p.id, "one"));
      if (legacy) {
        const saved = JSON.parse(await fs.readFile(registry, "utf8"));
        delete saved.active.claude.routeHash;
        await fs.writeFile(registry, JSON.stringify(saved));
      }
      const settings = async () => JSON.parse(await fs.readFile(file, "utf8"));
      const live = await settings();
      live.theme = "dark";
      live.env.KEEP = "updated";
      live.hooks = { newHook: true };
      const modified = JSON.stringify(live, null, 2) + "\n";
      await fs.writeFile(file, modified);
      expect((await op("settings", { agent })).changed).toBe(false);
      const stale = await preview(p.id, "two");
      expect(await fs.readFile(file, "utf8")).toBe(modified);
      await fs.appendFile(file, "\n");
      await expect(op("apply", stale)).rejects.toThrow("重新预览");
      for (const altered of [
        { ...live, model: "unknown" },
        { ...live, apiKeyHelper: "other" },
        { ...live, env: { ...live.env, ANTHROPIC_BASE_URL: "https://other.invalid" } },
        { ...live, env: { ...live.env, ANTHROPIC_API_KEY: "other" } },
      ]) {
        await fs.writeFile(file, JSON.stringify(altered));
        expect((await op("settings", { agent })).changed).toBe(true);
        await expect(preview(p.id, "two")).rejects.toThrow("外部修改");
        expect(await settings()).toEqual(altered);
      }
      await fs.writeFile(file, modified);
      await op("apply", await preview(p.id, "two"));
      expect(await settings()).toEqual({ ...live, model: "two" });
      await op("apply", await preview("official"));
      const official = await settings();
      expect(official).toEqual({ env: { KEEP: "updated" }, hooks: live.hooks, theme: "dark" });
      await fs.writeFile(file, JSON.stringify({ ...official, theme: "light" }));
      await op("apply", await preview("restore"));
      expect(await settings()).toEqual({
        ...original,
        env: { ...original.env, KEEP: "updated" },
        hooks: live.hooks,
        theme: "light",
      });
      expect((await op("list", {})).active).toEqual({});
    },
  );
  it("separates a true Codex official route from restore of a preexisting custom one", async () => {
    const file = path.join(root, "custom.toml");
    const raw =
      'model_provider="relay"\nmodel="original"\n[model_providers.relay]\nbase_url="https://example.invalid/v1"\n';
    await fs.writeFile(file, raw);
    const op = makeProviders(
      root,
      fakeStore,
      async () => false,
      () => file,
    );
    for (const id of ["official", "restore"]) {
      const d = { agent: "codex", id };
      await op("apply", { ...d, consent: true, ticket: (await op("preview", d)).ticket });
      expect((await op("settings", d)).custom).toBe(id === "restore");
    }
    expect(await fs.readFile(file, "utf8")).toBe(raw);
  });
});
describe("shared configuration", () => {
  it("rejects credential-bearing endpoints and invalid profiles", () => {
    for (const url of [
      "http://example.com",
      "https://user:pass@example.com",
      "https://example.com/?key=secret",
    ])
      expect(() => validate({ ...draft, url })).toThrow();
    expect(() => validate({ ...draft, agent: "other" })).toThrow();
    expect(validate(draft)).not.toHaveProperty("key");
  });
  it("updates only the Codex provider and model, retaining TOML comments and MCP", () => {
    const next = render(fixture, validate(draft));
    expect(next).toContain('model = "test" # preserve');
    expect(next).toContain('[mcp_servers.keep]\r\nurl="unchanged"');
    expect(next).not.toContain("fake-key");
    expect(next).toContain('base_url = "https://example.invalid/v1"');
    expect(() => render("[bad", validate(draft))).toThrow();
  });
  it("keeps Claude hooks and unrelated settings and refuses conflicting keys", () => {
    const p = validate({ ...draft, agent: "claude" });
    expect(() => render('{"env":{"ANTHROPIC_API_KEY":"placeholder"}}', p)).toThrow();
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return;
    const next = JSON.parse(render('{"hooks":{"test":true},"env":{"X":"Y"}}', p));
    expect(next.hooks.test).toBe(true);
    expect(next.env).toEqual({ X: "Y", ANTHROPIC_BASE_URL: "https://example.invalid/v1" });
    expect(next.apiKeyHelper).toBeTruthy();
  });
  it.runIf(process.platform === "win32")(
    "requires a fresh ticket, consent, process recheck and matching preimage, then restores exactly",
    async () => {
      let running = false,
        unknown = false;
      const file = path.join(root, "config.toml");
      await fs.writeFile(file, fixture);
      const store = {
        isEncryptionAvailable: () => true,
        encryptString: (v: string) => Buffer.from(v),
        decryptString: (v: Buffer) => v.toString(),
      };
      const op = makeProviders(
        root,
        store,
        async () => {
          if (unknown) throw Error();
          return running;
        },
        () => file,
        async () => {},
      );
      const p = await op("save", draft);
      const d = { agent: p.agent, id: p.id };
      const apply = async (ticket: string, consent = true) => op("apply", { ...d, ticket, consent });
      expect(await fs.readFile(path.join(root, "providers.json"), "utf8")).not.toContain(draft.key);
      await expect(apply("missing")).rejects.toThrow();
      running = true;
      const blocked = await op("preview", d);
      expect(blocked.warning).toContain("仍在运行");
      await expect(apply(blocked.ticket)).rejects.toThrow();
      running = false;
      unknown = true;
      expect((await op("preview", d)).warning).toContain("无法确认");
      unknown = false;
      await expect(apply((await op("preview", d)).ticket, false)).rejects.toThrow();
      const stale = await op("preview", d);
      running = true;
      await expect(apply(stale.ticket)).rejects.toThrow();
      expect(await fs.readFile(file, "utf8")).toBe(fixture);
      running = false;
      const drift = await op("preview", d);
      await fs.appendFile(file, "# edited\n");
      await expect(apply(drift.ticket)).rejects.toThrow();
      const before = await fs.readFile(file, "utf8");
      const { ticket } = await op("preview", d);
      await apply(ticket);
      await expect(apply(ticket)).rejects.toThrow();
      expect(await fs.readFile(file, "utf8")).toContain("dashbear_");
      const restore = { ...d, id: "restore" };
      await expect(op("apply", restore)).rejects.toThrow();
      await op("apply", { ...restore, ticket: (await op("preview", restore)).ticket, consent: true });
      expect(await fs.readFile(file, "utf8")).toBe(before);
    },
  );
});
describe("topic session navigation", () => {
  const live = [
    { id: "a", label: "db-codex-aaa", kind: "codex", status: "working", native: "private" },
    { id: "b", label: "db-shell-bbb", kind: "shell", status: "shell" },
    { id: "c", label: "db-claude-ccc", kind: "claude", status: "idle" },
  ];
  it("follows stripped titles from the matching agent only and drops the repeated directory", () => {
    const label = "db-codex-123456789abc";
    const agent = { agent: "codex", name: label, terminal_id: "a", terminal_title_stripped: "复核结论 | Topic" };
    const snapshot = {
      panes: [{ terminal_id: "a", workspace_id: 1 }],
      workspaces: [{ workspace_id: 1, label }], agents: [agent],
    };
    const title = () => sessions(snapshot, "D:/work/Topic")[0].nativeTitle;
    expect(title()).toBe("复核结论");
    agent.terminal_title_stripped = "Codex CLI | Topic";
    expect(title()).toBeUndefined();
    agent.terminal_title_stripped = "草稿 | 其他";
    expect(title()).toBe("草稿 | 其他");
    agent.name = "other";
    expect(title()).toBeUndefined();
  });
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
  it("revalidates the thread and current pane before writing a Codex name, without starting a turn", async () => {
    const root = os.tmpdir();
    const threadId = "019b76da-a800-7000-8000-000000000001";
    const thread = { id: threadId, cwd: root };
    const calls: { method: string; params: unknown }[] = [];
    function start() {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(), exitCode: null,
      });
      child.stdin.on("data", (line) => {
        const request = JSON.parse(line.toString());
        calls.push(request);
        if (request.id == null) return;
        const result = request.method === "thread/read" ? { thread } : {};
        queueMicrotask(() => child.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
      });
      return child;
    }
    const attempt = (same = true, title = "阅读笔记") =>
      renameThread(process.execPath, root, threadId, title, async () => same, start);
    expect(await attempt(true, "非法\n标题")).toBe(false);
    expect(calls).toEqual([]);
    expect(await attempt(false)).toBe(false);
    thread.cwd = path.join(root, "other");
    expect(await attempt()).toBe(false);
    thread.cwd = root;
    thread.id = "other";
    expect(await attempt()).toBe(false);
    expect(calls.some(c => c.method === "thread/name/set")).toBe(false);
    thread.id = threadId;
    calls.length = 0;
    expect(await attempt()).toBe(true);
    expect(calls.map(r => r.method)).toEqual(["initialize", "initialized", "thread/read", "thread/name/set"]);
    expect(calls.at(-1)?.params).toEqual({ threadId, name: "阅读笔记" });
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

describe("Herdr", () => {
  const pinned = "查找并汇报最近的10个run";
  const paragraph = "当前最值得继续推进的任务。";
  const listItem = "Windows 本地课题会话与 Shell 终端。";
  const scrolled =
    "› " +
    pinned +
    "\n\n  " +
    paragraph +
    "\n\n  • " +
    listItem +
    "\n\n  ### 2. 其他\n──────\n› Ask Codex to do anything\n──────";
  const body = "# 报告\n\n开头已经滚出窗格\n\n" + paragraph + "\n\n- " + listItem + "\n\n### 2. 其他";
  it("separates a pinned prompt from a clipped reply even without records", () => {
    expect(chatMessages([], scrolled, "codex")).toEqual([
      { role: "user", text: pinned },
      { role: "assistant", text: paragraph + "\n\n• " + listItem + "\n\n### 2. 其他", partial: true },
    ]);
    expect(paneMessages("› 第一行\n  第二行\n\n• 答复", "codex")[0].text).toBe("第一行\n第二行");
  });
  it("keeps echoed annotations in one user turn before and after a failed model request", async () => {
    const label = "db-codex-112233445566";
    const snapshot = {
      workspaces:[{workspace_id:1,label}], panes:[{workspace_id:1,terminal_id:"T",pane_id:"P",scroll:{viewport_rows:48}}],
      agents:[{agent:"codex",terminal_id:"T",name:label,agent_status:"idle",interactive_ready:true}],
    };
    const note = {id:"a", source:"报告.md", quote:"一段\n\n第二段", comment:"", included:true};
    const title = "请重新梳理研究方向";
    const payload = composeMessage(title,[note]);
    const echo = "› " + payload.replaceAll("\n","\n  ");
    const failed = echo + "\n\n■ Your access token could not be refreshed because you have since logged out or signed in to another account.";
    let frame = echo.split("\n")[0]!;
    const host = createHost({binary:"herdr",topic:{id:"fixture",workspaceRoot:root},
      execute:async (_:string,args:string[]) => ({stdout:args[2] === "api" ? JSON.stringify({result:{snapshot}}) : frame})});
    await host.view("T");
    for (frame of [echo, failed, failed]) {
      const view = await host.view("T");
      expect(view.messages.map((m:{role:string}) => m.role)).toEqual(frame === echo ? ["user"] : ["user","error"]);
      expect(view.messages[0].text).toBe(payload);
      expect(parseAnnotations(view.messages[0].text)).toMatchObject({body:title,notes:[{quote:note.quote}]});
      expect(view.more).toBe(false);
    }
    const batch = composeMessage("继续",[note,{...note,id:"b",comment:"第一段\n\n第二段"}]);
    const wrapped = "› " + batch.replaceAll("\n","\n  ").replace("仅作资料", "仅作\n  资料");
    expect(paneMessages(wrapped,"codex")).toEqual([{role:"user",text:batch}]);
    const answered = paneMessages(wrapped + "\n\n• 真正的回复\n  ## 批注 1", "codex");
    expect(answered).toEqual([{role:"user",text:batch},{role:"assistant",text:"真正的回复\n## 批注 1"}]);
  });
  it("recovers a clipped Codex table immediately after the pinned prompt", () => {
    const rule = "  ────── ──────────────── ────────── ────── ────────";
    const text = [
      "› 下一步做什么", "  ## 一、文献调研", "",
      "  编号   调研方向         核心问题   优先级 目标篇数",
      rule.replaceAll("─", "━"),
      "  A      HBF Architecture 物理结构   P0     15–20",
      rule,
      "  B      VLA              计算特征   P1     10–15",
      "", "  预计初筛 55–80 篇论文。", "──────", "› Ask Codex to do anything",
    ].join("\n");
    const messages = paneMessages(text, "codex");
    expect(messages[0]).toEqual({ role: "user", text: "下一步做什么" });
    expect(messages[1]).toMatchObject({ role: "assistant", partial: true });
    const html = renderMarkdown(messages[1].text, { passive: true });
    expect(html).toContain("<h2>一、文献调研</h2>");
    expect(html).toContain("<td>HBF Architecture</td><td>物理结构</td><td>P0</td><td>15–20</td>");
    expect(html).toContain("<td>计算特征</td><td>P1</td><td>10–15</td>");
    expect(html).not.toMatch(/[─━]/);
    expect(paneMessages("› 多行\n  ## 这是提问\n\n• 回答", "codex")[0].text).toBe("多行\n## 这是提问");
    const code = "```\n字段  数量\n──── ────\n示例  123\n```";
    expect(paneMessages("• " + code.replaceAll("\n", "\n  "), "codex")[0].text).toBe(code);
  });
  it("scrolls the attached Herdr viewport without reading text, typing arrows or switching streams", async () => {
    const scroll = { viewport_rows: 25, max_offset_from_bottom: 600 };
    const snapshot = {
      workspaces: [{ workspace_id: 1, label: "db-shell-000000000001" }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P", scroll }],
      agents: [],
    };
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: 0,
    });
    const commands: unknown[] = [];
    proc.stdin.on("data", (data) => commands.push(JSON.parse(data.toString())));
    const execute = vi.fn(async () => ({ stdout: JSON.stringify({ result: { snapshot } }) }));
    const spawnProcess = vi.fn(() => proc);
    const host = createHost({
      topic: { id: "topic", workspaceRoot: root }, binary: "herdr", execute, spawnProcess,
    });
    const stream = await host.attach("T", 100, 25, vi.fn());
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
    stream.write({ scroll: -2 });
    stream.write({ scroll: -4 });
    await tick();
    stream.write({ scroll: 3 });
    expect(commands).toEqual([
      { type: "terminal.scroll", direction: "up", lines: 6 },
      { type: "terminal.scroll", direction: "down", lines: 3 },
    ]);
    expect(execute).toHaveBeenCalledTimes(2); // attach and one check for the whole burst
    expect(spawnProcess).toHaveBeenCalledTimes(1);
    stream.write({ text: "a" });
    scroll.max_offset_from_bottom = 0;
    stream.write({ scroll: -4 });
    await tick();
    expect(commands.slice(2)).toEqual([{ type: "terminal.input", text: "a" }]);
    stream.write({ cols: 90, rows: 30 });
    scroll.max_offset_from_bottom = 400;
    stream.write({ scroll: -12 });
    stream.stop();
    await tick();
    expect(commands.slice(3)).toEqual([
      { type: "terminal.resize", cols: 90, rows: 30 },
      { type: "terminal.release" },
    ]);
  });
  it("hands only styled output rows from chat to the same full-screen terminal", async () => {
    const label = "db-codex-000000000077";
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P",
        scroll: { viewport_rows: 30, max_offset_from_bottom: 0 } }],
      agents: [{ agent: "codex", name: label, terminal_id: "T", agent_status: "idle" }],
    };
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), exitCode: 0,
    });
    const styled = "› 问题\r\n• \x1b[1;32m绿色\x1b[0m";
    let output = styled + "\r\n──────\r\n› 未发送的草稿\r\n  第二行\r\n  ? for shortcuts";
    const execute = vi.fn(async (_: string, args: string[]) => {
      if (args[2] !== "pane") return { stdout: JSON.stringify({ result: { snapshot } }) };
      expect(args).toContain("ansi");
      return { stdout: output };
    });
    const host = createHost({
      topic: { id: "topic", workspaceRoot: root }, binary: "herdr", execute, spawnProcess: () => proc,
    });
    const view = await host.view("T");
    expect(view.messages.at(-1).text).toBe("绿色");
    expect(view.screen).toBeUndefined();
    await host.view("T");
    output = "\x1b[6n" + output;
    await host.view("T");
    const emit = vi.fn();
    const stream = await host.attach("T", 100, 30, emit);
    expect(emit.mock.calls[0]![0].capture.screens).toEqual([styled.replace("\r\n", "\n") + "\n──────"]);
    expect(execute).toHaveBeenCalledTimes(7);
    stream.stop();
  });
  it("requests older chat turns only on demand", async () => {
    const label = "db-codex-000000000001";
    const scroll = { viewport_rows: 40, max_offset_from_bottom: 0 };
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P", scroll }],
      agents: [{ agent: "codex", terminal_id: "T", name: label, agent_status: "done" }],
    };
    const calls: string[][] = [];
    let output = "› 第一问\n• 第一答";
    const host = createHost({
      topic: { id: "topic", workspaceRoot: root }, binary: "herdr",
      execute: async (_: string, args: string[]) => {
        calls.push(args.slice(2));
        return { stdout: args[2] === "pane" ? output : JSON.stringify({ result: { snapshot } }) };
      },
    });
    await host.view("T");
    output = "› 第二问\n• 第二答";
    expect((await host.view("T")).messages).toHaveLength(4);
    expect((await host.history("T")).messages[0].text).toBe("第一问");
    output = "› 第一问\n• 新答案";
    expect((await host.view("T")).messages).toHaveLength(6);
    expect((await host.view("T")).messages).toHaveLength(6);
    expect(calls.flat()).not.toContain("4000");
    scroll.max_offset_from_bottom = 520;
    output = Array.from({ length: 120 }, (_, i) => "› 问题" + i + "\n• 回复" + i).join("\n");
    expect((await host.view("T")).messages).toHaveLength(100);
    expect((await host.history("T")).messages).toHaveLength(240);
    expect(calls.at(-1)).toContain("4000");
    expect(calls.every((args) => ["snapshot", "read"].includes(args[1]!))).toBe(true);
    await expect(host.history("other")).rejects.toThrow("终端已变化");
  });
  it("keeps a bounded live tail while loading older native turns on demand", async () => {
    vi.stubEnv("CODEX_HOME", root);
    const native = "019b76da-a800-7000-8000-000000000002";
    const date = new Date(parseInt(native.replaceAll("-", "").slice(0, 12), 16)).toISOString().slice(0, 10);
    const dir = path.join(root, "sessions", ...date.split("-"));
    await fs.mkdir(dir, { recursive: true });
    const rows = Array.from({ length: 180 }, (_, i) => JSON.stringify({
      type: "event_msg",
      payload: { type: i % 2 ? "agent_message" : "user_message", message: "消息" + i },
    }));
    rows.splice(20, 0, JSON.stringify({ type: "response_item", payload: {
      type: "function_call_output", output: "X".repeat(4 * 1024 * 1024),
    }}));
    await fs.writeFile(path.join(dir, "rollout-" + date + "T12-00-00-" + native + ".jsonl"), rows.join("\n"));
    const s = { id: "term", kind: "codex", native };
    expect(await transcript(root, s)).toHaveLength(100);
    const expanded = await transcript(root, s, [], true);
    expect(expanded).toHaveLength(180);
    expect(expanded[0]).toEqual({ role: "user", text: "消息0" });
    expect(await transcript(root, s)).toHaveLength(100);
  });
  it("renders assistant tables and headings without injecting active links, images, anchors or raw HTML", () => {
    const html = renderMarkdown(
      "# 报告\n\n| 名称 | 数量 |\n| --- | --- |\n| Run | 10 |\n\n- **要点**\n\n[跳转](https://example.org)\n![图](file:///local)\n<script>bad()</script>",
      { passive: true },
    );
    expect(html).toContain("<h1>报告</h1>");
    expect(html).toContain("<td>10</td>");
    expect(html).toContain("<li><strong>要点</strong></li>");
    expect(html).not.toMatch(/<a |<img|<script| id=/);
  });
  it("recovers the complete native turn only for a unique prompt, same cwd and matching reply", async () => {
    vi.stubEnv("CODEX_HOME", root);
    const id = "019b76da-a800-7000-8000-000000000001";
    const date = new Date(parseInt(id.replaceAll("-", "").slice(0, 12), 16)).toISOString().slice(0, 10);
    const dir = path.join(root, "sessions", ...date.split("-"));
    await fs.mkdir(dir, { recursive: true });
    const index = path.join(root, "history.jsonl");
    const entry = JSON.stringify({ session_id: id, text: pinned });
    await fs.writeFile(index, entry + "\n");
    const item = (type: string, text: string, phase?: string) => ({
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type, phase, content: [{ type: type === "AgentMessage" ? "Text" : "text", text }] },
      },
    });
    const log = [
      { type: "session_meta", payload: { cwd: root, originator: "codex-tui", id } },
      item("UserMessage", "你好"),
      item("AgentMessage", "你好！", "final_answer"),
      item("UserMessage", pinned),
      item("AgentMessage", "工作说明", "commentary"),
      { type: "response_item", payload: { role: "user", content: "injected instructions" } },
      {
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: { type: "Reasoning", content: [{ type: "Text", text: "internal" }] },
        },
      },
      { type: "response_item", payload: { type: "custom_tool_call_output", output: "X".repeat(600000) } },
      item("AgentMessage", body, "final_answer"),
      { type: "response_item", payload: { role: "assistant", content: body } },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n");
    await fs.writeFile(path.join(dir, "rollout-" + date + "T12-00-00-" + id + ".jsonl"), log);
    const s = { id: "term", kind: "codex" };
    const visible = paneMessages(scrolled, "codex");
    const checked = vi.fn();
    const record = await transcript(root, s, visible, false, checked);
    expect(checked).toHaveBeenCalledWith(id);
    expect(chatMessages(record, scrolled, "codex")).toEqual([
      { role: "user", text: "你好" },
      { role: "assistant", text: "你好！" },
      { role: "user", text: pinned },
      { role: "progress", text: "", finished: true, steps: [{ role: "assistant", text: "工作说明" }] },
      { role: "assistant", text: body },
    ]);
    const label = "db-codex-000000000008";
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "term", pane_id: "P",
        scroll: { viewport_rows: 54, max_offset_from_bottom: 0 } }],
      agents: [{ agent: "codex", terminal_id: "term", name: label, agent_status: "done" }],
    };
    let current = scrolled;
    const host = createHost({
      topic: { id: "t", workspaceRoot: root }, binary: "herdr",
      execute: async (_: string, args: string[]) => ({
        stdout: args[2] === "pane" ? current : JSON.stringify({ result: { snapshot } }),
      }),
    });
    const visibleChat = await host.view("term");
    expect(visibleChat.messages.at(-1).text).toBe(body);
    expect(JSON.stringify(visibleChat.messages)).not.toMatch(/internal|injected instructions/);
    current = scrolled.replace(paragraph, "与本次会话完全不相符的另一段内容");
    expect((await host.view("term")).messages.at(-1).text).not.toContain("开头已经滚出窗格");
    expect(await transcript(root, s, [visible[0], { role: "assistant", text: "不同会话的回复" }])).toEqual(
      [],
    );
    expect(await transcript(path.join(root, "other"), s, visible)).toEqual([]);
    await fs.appendFile(index, entry.replace("000000000001", "000000000002") + "\n");
    expect(await transcript(root, s, visible)).toEqual([]);
  });
  it("keeps live public events in order across steering, with one measured duration and one final answer", () => {
    const rows: string[] = [];
    const event = (payload: object) => rows.push(JSON.stringify({ type: "event_msg", payload: { turn_id: "t", ...payload } }));
    const item = (type: string, text: string, phase?: string) =>
      event({ type: "item_completed", item: { type, content: [{ type: "Text", text }], phase } });
    event({ type: "task_started", started_at: 100 });
    item("UserMessage", "检查版本");
    item("AgentMessage", "先核对本机版本。", "commentary");
    item("Reasoning", "private");
    const command = { type: "CommandExecution", id: "c", command: "private command", aggregated_output: "private" };
    event({ type: "item_started", item: command });
    const read = () => decode(rows.join("\n"), "codex", true);
    expect(read().at(-1).steps[1].text).toContain("执行中");
    expect(groupActivity(read(), false)[1].finished).toBe(false);
    event({ type: "item_completed", item: command });
    item("UserMessage", "也看一下更新");
    event({ type: "item_completed", item: {
      type: "McpToolCall", server: "dashbear", tool: "list", arguments: "private", result: "private",
    } });
    item("AgentMessage", "**正在核对**", "commentary");
    const live = groupActivity(read(), true);
    expect(live.map((m: any) => m.role)).toEqual(["user", "progress", "user", "progress"]);
    expect(live[1].steps).toEqual([
      { role: "assistant", text: "先核对本机版本。" }, { role: "tool", text: "运行命令" },
    ]);
    expect(live[1].continues).toBe(true);
    expect(groupActivity(read(), false).filter((m: any) => m.steps).every((m: any) => !m.finished)).toBe(true);
    expect(live[3].startedAt).toBe(100000);
    expect(live[3].steps[0].text).toBe("dashbear · list");
    expect(JSON.stringify(live)).not.toContain("private");
    item("AgentMessage", "版本已是最新。", "final_answer");
    const withFinal = groupActivity(read(), true);
    expect(withFinal[1].finished).toBe(true);
    expect(withFinal[3].finished).toBe(true);
    expect(withFinal[4].text).toBe("版本已是最新。");
    event({ type: "task_complete", duration_ms: 425000 });
    const done = groupActivity(read(), false);
    expect(done[1].finished).toBe(true);
    expect(done[1].durationMs).toBeUndefined();
    expect(done[3]).toMatchObject({ finished: true, durationMs: 425000 });
    expect(done[4]).toEqual({ role: "assistant", text: "版本已是最新。" });
  });
  it("keeps a clipped leading table rule out of the question and hides command arguments", () => {
    const pane = paneMessages("› 看看最新的run\n  ─────  ──────\n  类型   change\n  ─────  ──────\n  状态   完成", "codex");
    expect(pane[0].text).toBe("看看最新的run");
    expect(pane[1].partial).toBe(true);
    const steps = groupActivity(paneMessages("› 问题\n• Ran echo secret\n• 正文", "codex"), false);
    expect(steps[1].steps).toEqual([{ role: "tool", text: "运行命令" }]);
    expect(steps[2].text).toBe("正文");
  });
  const divider = "─".repeat(80);
  const answer = "你好！👋 今天想一起做点什么？";
  const greeting = [
    { role: "user", text: "你好" },
    { role: "assistant", text: answer },
  ];
  const timedGreeting = [greeting[0], { ...greeting[1], durationMs: 17000 }];
  it("keeps commentary and tool-only snapshots open through idle and consumes the Codex clock", () => {
    const pane = "› 你好\n• 先检查一下。\n• Ran example\n";
    const timing: { startedAt?: number } = {};
    const live = paneMessages(pane + "Working (1m 7s • esc to interrupt)", "codex", 100, timing);
    expect(Date.now() - timing.startedAt!).toBeCloseTo(67000, -2);
    expect(groupActivity(live, false)[1].finished).toBe(false);
    const interim = paneMessages(pane + "• 第一条进展", "codex");
    expect(groupActivity(interim, false, { waitForFinal: true })[1].finished).toBe(false);
    const steered = pane + "› 也看看日志\n• Ran example\n";
    const groups = (extra: string) => groupActivity(paneMessages(steered + extra, "codex"), false, { waitForFinal: true });
    expect(groups("")[1]).toMatchObject({ continues: true, finished: false });
    const complete = groups("• 核对完毕\n  Worked for 13s • 14:37");
    expect(complete[1].finished).toBe(true);
    expect(complete[2]).toEqual({ role: "user", text: "也看看日志" });
    expect(complete[3]).toMatchObject({ finished: true, durationMs: 13000 });
    for (const [clock, ms] of [["13s", 13000], ["7m 5s", 425000], ["1h 2m 3s", 3723000], ["<1s", 0]]) {
      const shown = paneMessages(pane + "• 你好！\n\n  Worked for " + clock + " • 14:37", "codex");
      const result = groupActivity(shown, true);
      expect(result[1]).toMatchObject({ role: "progress", durationMs: ms, finished: true });
      expect(result[2]).toEqual({ role: "assistant", text: "你好！" });
      expect(JSON.stringify(result)).not.toContain("Worked for");
    }
  });
  const screen = [
    "  >_ OpenAI Codex (v0.177.4)",
    "     D:\\work",
    "",
    "› 你好   ",
    "",
    "",
    "▸ Worked for 17s • 17:05",
    "",
    "• " + answer,
    "\n".repeat(30),
    divider,
    "› Ask Codex to do anything",
    divider,
    "  GPT-6.3-Astra high · D:\\work · 回应问候",
    "  ← for agents · ? for shortcuts    ⚠ 3 warnings · f2 to view",
  ].join("\r\n");
  it("translates the 078b1 viewport without an agent_session or raw terminal furniture", () => {
    expect(chatMessages([], screen, "codex")).toEqual(timedGreeting);
    expect(chatMessages([], screen.replace("Ask Codex to do anything", "未发送\n  草稿"), "codex")).toEqual(
      timedGreeting,
    );
    expect(chatMessages([], screen, "shell")).toEqual([]);
    expect(chatMessages([], screen, "claude")).toEqual([]);
    expect(paneMessages("› Ask Codex to do anything\n  ? for shortcuts", "codex")).toEqual([]);
  });
  it("reads one bounded pane, strips ANSI, and only responds to the same visible menu", async () => {
    const label = "db-codex-0000000078b1";
    const agent = {
      agent: "codex",
      terminal_id: "T",
      name: label,
      agent_status: "idle",
      interactive_ready: true,
    };
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [
        {
          workspace_id: 1,
          terminal_id: "T",
          pane_id: "P",
          scroll: { viewport_rows: 48, max_offset_from_bottom: 100 },
        },
      ],
      agents: [agent],
    };
    const calls: string[][] = [];
    let stdout =
      "Sign in with ChatGPT\n" + "\n".repeat(50) + screen.replace("› 你好", "\x1b[1m› \x1b[0m你好");
    const host = createHost({
      topic: { id: "topic", workspaceRoot: root },
      binary: "herdr",
      execute: async (_: string, args: string[]) => {
        calls.push(args.slice(2));
        if (args[2] === "pane" && args[3] === "read") return { stdout };
        if (args[2] === "pane" && args[3] === "close")
          return { stdout: JSON.stringify({ result: { closed: true } }) };
        return { stdout: JSON.stringify({ result: { snapshot } }) };
      },
    });
    const view = await host.view("T");
    expect(view).toMatchObject({ messages: greeting, ready: true, blocked: false, more: true });
    expect(view).not.toHaveProperty("text");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.slice(0, 7)).toEqual([
      "pane",
      "read",
      "P",
      "--source",
      "recent-unwrapped",
      "--lines",
      "400",
    ]);
    stdout = "  >_ OpenAI Codex (v0.177.4)\n  Tip: Try a task.\n› Ask Codex to do anything\n  ? for shortcuts";
    expect(await host.view("T")).toMatchObject({ scrollback: true, messages: [], more: false });
    agent.agent_status = "blocked";
    stdout = "Which one?\n› 1. A\n  2. B";
    const menu = await host.view("T");
    expect(menu.choices).toHaveLength(2);
    expect(calls.at(-1)).toContain("visible");
    stdout = "Which one?\n› 1. A\n  2. C";
    await expect(host.send("T", "", menu.stamp, 1)).rejects.toThrow("问题已变化");
    expect(calls.flat()).not.toContain("send-keys");
    await expect(host.close("T", "stale-label")).rejects.toThrow("会话已变化");
    expect(calls.flat()).not.toContain("close");
    await host.close("T", label);
    expect(calls.at(-1)).toEqual(["pane", "close", "P"]);
  });
  it("keeps repeated turns, lists, paragraph and code indentation while excluding activity", () => {
    const text =
      "› 你好\n• 好\n\n› 你好\n  第二行\n• Working (2s • esc to interrupt)\n• Ran echo test\n  └ test\n• 步骤\n  1. 一\n  2. 二\n\n  ```js\n    x()\n  ```";
    expect(paneMessages(text, "codex")).toEqual([
      { role: "user", text: "你好" },
      { role: "assistant", text: "好" },
      { role: "user", text: "你好\n第二行" },
      { role: "tool", text: "Ran echo test" },
      { role: "assistant", text: "步骤\n1. 一\n2. 二\n\n```js\n  x()\n```" },
    ]);
    expect(paneMessages("❯ 你好\n● 好\n  第二段\n" + divider + "\n❯ 草稿\n" + divider, "claude")).toEqual([
      { role: "user", text: "你好" },
      { role: "assistant", text: "好\n第二段" },
    ]);
  });
  it("does not turn menu cursors into user messages or suppress a CLI error", () => {
    const form = "• 哪一个？\n› 1. 苹果\n  2. 梨";
    expect(paneMessages(form, "codex")).toEqual([{ role: "assistant", text: "哪一个？" }]);
    expect(screenInfo({ status: "blocked" }, form)).toMatchObject({
      question: "哪一个？",
      choices: ["1. 苹果", "2. 梨"],
    });
    expect(paneMessages("› 你好\n■ Login failed\n  Please sign in again.", "codex")).toEqual([
      { role: "user", text: "你好" },
      { role: "error", text: "Login failed\nPlease sign in again." },
    ]);
  });
  it("uses public events without duplicate context and fills a missing streamed reply", () => {
    const log = [
      { type: "response_item", payload: { role: "user", content: "hidden context" } },
      { type: "event_msg", payload: { type: "user_message", message: "你好" } },
      { type: "event_msg", payload: { type: "agent_message", message: answer } },
      { type: "response_item", payload: { role: "assistant", content: answer } },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n");
    expect(decode(log, "codex")).toEqual(greeting);
    expect(chatMessages(greeting, screen, "codex")).toEqual(timedGreeting);
    expect(chatMessages(greeting.slice(0, 1), screen, "codex")).toEqual(timedGreeting);
    expect(chatMessages(greeting, "› 你好\n• " + answer + "\n› 你好\n• 第二次", "codex")).toEqual([
      ...greeting,
      { role: "user", text: "你好" },
      { role: "assistant", text: "第二次" },
    ]);
    expect(chatMessages(greeting, "› 你好\n• " + answer + "\n› 再见\n• 明天见", "codex")).toEqual([
      ...greeting,
      { role: "user", text: "再见" },
      { role: "assistant", text: "明天见" },
    ]);
  });
  const s = { id: "term", seq: 1, status: "blocked" };
  it("separates topics even with the same directory", () => {
    expect(sessionName({ id: "A", workspaceRoot: root })).not.toBe(
      sessionName({ id: "B", workspaceRoot: root }),
    );
  });
  it("does not route to an occupant that replaced a named agent", () => {
    const label = "db-codex-0123456789ab";
    const x = {
      panes: [{ terminal_id: "term", workspace_id: "w1" }],
      agents: [
        { terminal_id: "term", agent: "codex", name: label, interactive_ready: true, agent_status: "idle" },
      ],
      workspaces: [{ workspace_id: "w1", label }],
    };
    expect(sessions(x)[0].ready).toBe(true);
    x.agents[0]!.name = "replacement";
    expect(sessions(x)[0].ready).toBe(false);
    x.agents = [];
    expect(sessions(x)[0].ready).toBe(false);
  });
  it("never maps sign-in or authorization menus to ordinary answers", () => {
    const q = "Which one?\n> 1. A\n  2. B";
    expect(screenInfo(s, q).choices).toHaveLength(2);
    expect(screenInfo({ ...s, seq: 2 }, q).stamp).not.toBe(screenInfo(s, q).stamp);
    expect(screenInfo(s, "Allow? " + q).choices).toEqual([]);
    expect(screenInfo({ ...s, status: "idle" }, "Sign in with ChatGPT").blocked).toBe(true);
  });
  it("separates a Codex MCP form from chat and only submits an explicit, unchanged decision", async () => {
    const label = "db-codex-000000000011";
    const agent = { agent: "codex", terminal_id: "T", name: label, agent_status: "blocked", state_change_seq: 4 };
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P" }],
      agents: [agent],
    };
    const form = [
      "› 整理文献", "• 我会逐篇核对。",
      "  ▸ 4 tool calls · Calling dashbear-research.literature_download",
      "  Field 1/1", '  Allow the dashbear-research MCP server to run tool "literature_download"?',
      "  engine: http", '  expect: {\"arxivId\": \"2609.09800\"}', "  outputPath: D:/example/paper.pdf",
      "  › 1. Allow   Run the tool and continue", "    2. Cancel  Cancel this tool call",
      "  enter to submit | esc to cancel",
    ].join("\n");
    let current = form;
    let changed = false;
    const keys: string[] = [];
    const execute = async (_: string, args: string[]) => {
      if (args[2] === "pane") {
        expect(args).toContain("visible");
        return { stdout: current };
      }
      if (args[2] === "agent") {
        expect(args.slice(3, 5)).toEqual(["send-keys", label]);
        keys.push(args[5]!);
        if (args[5] === "down") {
          current = current.replace("Field 1/1", "Field 1/1 (1 required unanswered)")
            .replace("› 1.", "  1.").replace("  2.", "› 2.");
          if (changed) current = current.replace("paper.pdf", "changed.pdf");
        }
      }
      return { stdout: JSON.stringify({ result: { snapshot } }) };
    };
    const options = { binary: "herdr", topic: { id: "topic", workspaceRoot: root }, execute };
    const host = createHost({ ...options, codexVersion: "codex-cli 0.177.4" });
    const view = await host.view("T");
    expect(view.approval).toMatchObject({
      interactive: true, server: "dashbear-research", tool: "literature_download", cursor: 0,
    });
    expect(view.approval.parameters).toContain("outputPath: D:/example/paper.pdf");
    expect(view.choices).toEqual([]);
    expect(view.messages.at(-1).steps).toEqual([{ role: "assistant", text: "我会逐篇核对。" }]);
    expect(JSON.stringify(view.messages)).not.toMatch(/Field|outputPath|Calling|Allow/);
    await expect(host.send("T", "", view.stamp, 0)).rejects.toThrow("问题已变化");
    await expect(host.decideTool("T", view.stamp, "allowOnce", () => false)).rejects.toThrow();
    current = form.replace("paper.pdf", "other.pdf");
    await expect(host.decideTool("T", view.stamp, "allowOnce")).rejects.toThrow();
    current = form;
    expect((await createHost(options).view("T")).approval.interactive).toBe(false);
    for (const bad of [
      form.replace("1/1", "1/2"), form.replace("1. Allow", "1. Always allow"),
      form.replace("2. Cancel", "2. Proceed"), form.replace("paper.pdf", "paper…"),
      form.replace("Calling dashbear-research", "Calling other"), form.split("\n").slice(0, -1).join("\n"),
    ]) {
      current = bad;
      expect((await host.view("T")).approval.interactive).toBe(false);
    }
    expect(keys).toEqual([]);
    current = form;
    changed = true;
    await expect(host.decideTool("T", view.stamp, "cancel")).rejects.toThrow("未提交");
    expect(keys).toEqual(["down"]);
    current = form;
    changed = false;
    const first = host.decideTool("T", view.stamp, "cancel");
    await expect(host.decideTool("T", view.stamp, "allowOnce")).rejects.toThrow("正在提交");
    await first;
    expect(keys).toEqual(["down", "down", "enter"]);
    await expect(host.decideTool("T", (await host.view("T")).stamp, "cancel")).rejects.toThrow("已处理");
    agent.state_change_seq++;
    current = form.replace("  ▸ 4 tool calls · Calling", "• Calling");
    const single = await host.view("T");
    expect(single.approval.interactive).toBe(true);
    await host.decideTool("T", single.stamp, "allowOnce");
    expect(keys).toEqual(["down", "down", "enter", "enter"]);
  });
  it("omits Claude API request copies without folding repeated user messages", () => {
    const turn = [
      { type: "user", message: { role: "user", content: "你好" } },
      { type: "api-request-blob", message: { role: "user", content: [{ type: "text", text: "你好" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "好" }] } },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n");
    const pane = "❯ 你好\n\n  Thought for 1s\n\n● 好\n\n✻ Churned for 1s · done 11:43";
    const expected = [
      { role: "user", text: "你好" },
      { role: "assistant", text: "好" },
    ];
    expect(paneMessages(pane, "claude")).toEqual(expected);
    expect(chatMessages(decode(turn, "claude"), pane, "claude")).toEqual(expected);
    expect(decode(turn + "\n" + turn, "claude")).toEqual([...expected, ...expected]);
  });
  it("recognizes the rate limit overlay independently from scrollback and confirms the actual cursor", async () => {
    const label = "db-codex-000000000056";
    const s = {kind:"codex",status:"blocked"};
    const snapshot = {
      workspaces:[{workspace_id:1,label}], panes:[{workspace_id:1,terminal_id:"T",pane_id:"P"}],
      agents:[{agent:"codex",terminal_id:"T",name:label,agent_status:"blocked"}],
    };
    const pane = (index=0, model="gpt-6-luna") => [
      "• 1. earlier question", "  2. permission", "  3. no", "",
      " Approaching rate limits", " Switch to " + model + " for lower credit usage?", "",
      ...["1. Switch to " + model + "                    Fast and affordable model for easier tasks",
          "2. Keep current model",
          "3. Keep current model (never show again)    Hide future rate limit reminders about this model"]
        .map((v,i) => (i===index ? "› " : "  ")+v),
      "", "  enter select · esc back",
    ].join("\n");
    const result = screenInfo(s,pane());
    expect(result.rate.labels).toEqual(["切换到 gpt-6-luna","继续使用当前模型","继续使用当前模型，以后不再提醒"]);
    expect(result.choices).toHaveLength(3);
    expect(screenInfo({...s,status:"idle"},pane()).rate.cursor).toBe(0);
    expect(screenInfo(s,"Update Model Permissions\n" + pane()).rate.cursor).toBe(0);
    expect(screenInfo({...s,scrolled:true},pane()).choices).toEqual([]);
    expect(screenInfo(s,pane().replace("Keep current model","Trust this folder")).choices).toEqual([]);
    expect(screenInfo(s,pane()+"\nAllow?").rate).toBeUndefined();
    const keys:string[] = [];
    let text = pane(), altered = true;
    const host = createHost({topic:{id:"topic",workspaceRoot:root},binary:"herdr",
      execute: async (_:string,args:string[]) => {
        if (args[2] === "pane") return {stdout:text};
        if (args[3] === "send-keys") {
          keys.push(...args.slice(5));
          if (args[5] === "down") text = pane(args.length-5,altered?"another-model":undefined);
        }
        return {stdout:JSON.stringify({result:{snapshot}})};
      },
    });
    const view = await host.view("T");
    await expect(host.send("T","",view.stamp,1)).rejects.toThrow("变化");
    expect(keys.splice(0)).toEqual(["down"]);
    text = pane(); altered = false;
    await host.send("T","",view.stamp,2);
    expect(keys).toEqual(["down","down","enter"]);
    await expect(host.send("T","",(await host.view("T")).stamp,2)).rejects.toThrow("已提交");
  });
  it.each(["idle", "blocked"])("keeps the turn above the live rate prompt (%s) without binding keys to scrollback", async (status) => {
    const label = "db-codex-000000000057";
    const agent = {agent:"codex", terminal_id:"T", name:label, agent_status:status, interactive_ready:true};
    const snapshot = {
      workspaces:[{workspace_id:1,label}],
      panes:[{workspace_id:1,terminal_id:"T",pane_id:"P",scroll:{viewport_rows:14,max_offset_from_bottom:300}}],
      agents:[agent],
    };
    const menu = [
      "  Worked for 2m 7s • 19:52", " ", " ",
      "  Approaching rate limits", "  Switch to gpt-6-luna for lower credit usage?", " ", " ",
      "› 1. Switch to gpt-6-luna                   Fast and affordable model for easier tasks.      ",
      "  2. Keep current model",
      "  3. Keep current model (never show again)  Hide future rate limit reminders about switching models",
      " ", "  enter select · esc back     ",
    ].join("\n");
    const viewport = "  这是回复末尾。\n\n" + menu;
    const body = "› 复核报告\n\n• 实验结论如下。\n" + "  当前报告的分析。\n".repeat(25) + viewport;
    const reads: string[] = [];
    let visible = viewport;
    const host = createHost({topic:{id:"topic",workspaceRoot:root},binary:"herdr",
      execute: async (_:string,args:string[]) => {
        if (args[2] === "api") return {stdout:JSON.stringify({result:{snapshot}})};
        reads.push(args[6]!);
        return {stdout:args[6] === "visible" ? visible : body};
      },
    });
    const view = await host.view("T");
    expect(view).toMatchObject({blocked:true,ready:false,rate:{model:"gpt-6-luna",cursor:0}});
    expect(view.choices).toHaveLength(3);
    expect(view.stamp).toBe(screenInfo(sessions(snapshot)[0],viewport).stamp);
    expect(view.messages.map((m:{role:string})=>m.role)).toEqual(["user","assistant"]);
    expect(view.messages.at(-1)).toMatchObject({durationMs:127000, text:expect.stringContaining("实验结论如下")});
    expect(view.messages.at(-1).text).toContain("这是回复末尾。");
    expect(JSON.stringify(view.messages)).not.toMatch(/Approaching rate limits|Keep current model/);
    expect(reads.sort()).toEqual(["recent-unwrapped","visible"]);
    const history = await host.history("T");
    expect(history.messages).toEqual(view.messages);
    visible = "› Ask Codex to do anything";
    const closed = await host.view("T");
    expect(closed.rate).toBeUndefined();
    expect(closed.choices).toEqual([]);
    await expect(host.send("T","",view.stamp,1)).rejects.toThrow("变化");
    expect(reads.every(x => x === "visible" || x === "recent-unwrapped")).toBe(true);
  });
  it("projects public commands, selected MCP fields and timings without raw results or reasoning", () => {
    const event = (item:object) => JSON.stringify({type:"event_msg",payload:{type:"item_completed",item,turn_id:"t"}});
    const rows = [
      event({type:"UserMessage",content:[{type:"Text",text:"检查"}]}),
      event({type:"CommandExecution",id:"one",command:["pwsh","-Command","git status"],exit_code:0,
        aggregated_output:"hidden",duration:{secs:0,nanos:21000000}}),
      event({type:"Reasoning",text:"hidden"}),
      event({type:"McpToolCall",id:"two",server:"context-mode",tool:"ctx_execute",
        arguments:{intent:"核对版本",language:"javascript",code:"console.log(version)",password:"hidden"},result:"hidden"}),
      event({type:"CommandExecution",id:"three",command:["curl","Authorization: Bearer hidden"]}),
      event({type:"AgentMessage",phase:"final_answer",content:[{type:"Text",text:"完成"}]}),
    ];
    const out = groupActivity(decode(rows.join("\n"),"codex",true),false);
    expect(out[1].steps[0].detail).toContain("git status\n退出码 0\n用时 21 ms");
    expect(out[1].steps[1]).toMatchObject({summary:"核对版本",detail:expect.stringContaining("console.log(version)")});
    expect(out[1].finished).toBe(true);
    expect(JSON.stringify(out)).not.toContain("hidden");
  });
  it("translates only a verified Codex update screen and rechecks the version before Enter", async () => {
    const label = "db-codex-000000000047";
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P" }],
      agents: [{ agent: "codex", terminal_id: "T", name: label, agent_status: "blocked" }],
    };
    const options = [
      "1. Update now (runs `npm install -g @openai/codex`)", "2. Skip", "3. Skip until next version",
    ];
    const menu = (cursor = 0, version = "0.178.0") => [
      "  Update available · 0.177.4 → " + version,
      "  Release notes: https://github.com/openai/codex/releases/latest", "",
      ...options.map((option, i) => (i === cursor ? "› " : "  ") + option),
      "", "  enter continue · esc skip",
    ].join("\n");
    let text = menu(), changed = false;
    const keys: string[] = [];
    const host = createHost({
      topic: { id: "topic", workspaceRoot: root }, binary: "herdr",
      execute: async (_: string, args: string[]) => {
        if (args[2] === "pane") return { stdout: text };
        if (args[3] === "send-keys") {
          keys.push(...args.slice(5));
          if (args[5] === "down") text = menu(args.length - 5, changed ? "0.179.0" : undefined);
        }
        return { stdout: JSON.stringify({ result: { snapshot } }) };
      },
    });
    const start = await host.view("T");
    expect(start).toMatchObject({
      blocked: true, messages: [], choices: options,
      startup: { kind: "update", version: "0.177.4 → 0.178.0", labels: ["更新并重启", "本次跳过", "跳过此版本"] },
    });
    expect(start.more).toBeFalsy();
    expect(keys).toEqual([]);
    for (text of [menu().replace("npm install", "npm run"), menu() + "\nOther dialog", "• example\n" + menu()]) {
      expect((await host.view("T")).startup).toBeUndefined();
      await expect(host.send("T", "", start.stamp, 0)).rejects.toThrow();
    }
    text = menu();
    await expect(host.send("T", "", start.stamp, 0, () => false)).rejects.toThrow();
    expect(keys).toEqual([]);
    changed = true;
    await expect(host.send("T", "", start.stamp, 1)).rejects.toThrow();
    expect(keys.splice(0)).toEqual(["down"]);
    changed = false;
    for (const index of [2, 1, 0]) {
      text = menu();
      await host.send("T", "", start.stamp, index);
      expect(keys.splice(0)).toEqual([...Array(index).fill("down"), "enter"]);
      await expect(host.send("T", "", (await host.view("T")).stamp, index)).rejects.toThrow();
      expect(keys).toEqual([]);
    }
  });
  it("holds chat during npm, restarts only the confirmed Codex pane once and keeps the same workspace", async () => {
    const label = "db-codex-000000000048";
    const agent = { agent: "codex", terminal_id: "T", name: label, agent_status: "blocked", interactive_ready: true };
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P" }],
      agents: [agent],
    };
    let stdout = [
      "Update available · 0.177.4 → 0.178.0",
      "Release notes: https://github.com/openai/codex/releases/latest",
      "› 1. Update now (runs `npm install -g @openai/codex`)", "2. Skip", "3. Skip until next version",
      "enter continue · esc skip",
    ].join("\n");
    const updating = "Updating Codex via `npm install -g @openai/codex`...\nnpm warn cleanup EPERM";
    const success = updating + "\nchanged 2 packages in 30s\n🎉 Update ran successfully! Please restart Codex.\nPS " + root + ">";
    const starts: string[][] = [];
    let foreground = "pwsh.exe";
    const host = createHost({
      binary: "herdr", topic: { id: "A", workspaceRoot: root },
      execute: async (_: string, args: string[]) => {
        if (args[3] === "read") return { stdout };
        if (args[3] === "process-info") return { stdout: JSON.stringify({ result: {
          process_info: { foreground_processes: [{ argv0: foreground }] },
        } }) };
        if (args[3] === "start") {
          starts.push(args.slice(2));
          stdout = success + " codex\n>_ OpenAI Codex (v0.178.0)\n› Ask Codex to do anything";
          snapshot.agents.push(agent);
        }
        if (args[3] === "prompt") throw Error("unexpected prompt");
        return { stdout: JSON.stringify({ result: { snapshot } }) };
      },
    });
    await host.send("T", "", (await host.view("T")).stamp, 0);
    agent.agent_status = "idle";
    stdout = "PS " + root + "> Start-Process -FilePath codex -Wait\n|";
    expect((await host.view("T")).update).toBe("installing");
    stdout = updating;
    expect(await host.view("T")).toMatchObject({ ready: false, blocked: true, update: "installing", messages: [] });
    await expect(host.send("T", "draft")).rejects.toThrow("不能发送");
    stdout = success;
    expect((await host.view("T")).ready).toBe(false);
    snapshot.agents.length = 0;
    const screen = await host.view("T");
    expect(screen).toMatchObject({ ready: false, autoRestart: true, update: "restart" });
    expect(starts).toHaveLength(0);
    await expect(host.restartCodex("T", "old", true)).rejects.toThrow();
    await expect(host.restartCodex("T", screen.stamp, true, () => false)).rejects.toThrow();
    const restart = host.restartCodex("T", screen.stamp, true);
    await expect(host.restartCodex("T", screen.stamp, true)).rejects.toThrow();
    await restart;
    expect(starts).toEqual([["agent", "start", label, "--kind", "codex", "--pane", "P", "--timeout", "6500",
      "--", "--no-alt-screen", "--dangerously-bypass-approvals-and-sandbox"]]);
    expect(await host.view("T")).toMatchObject({ id: "T", ready: true, blocked: false });
    snapshot.agents.length = 0;
    stdout = success;
    const old = await host.view("T");
    expect(old.autoRestart).toBe(false);
    await expect(host.restartCodex("T", old.stamp, true)).rejects.toThrow();
    foreground = "node.exe";
    await expect(host.restartCodex("T", old.stamp, false)).rejects.toThrow("PowerShell");
    stdout += " git status";
    await expect(host.restartCodex("T", old.stamp, false)).rejects.toThrow();
    stdout = updating + "\nnpm error code EPERM\nPS " + root + ">";
    expect(await host.view("T")).toMatchObject({ update: "failed", ready: false });
    expect(starts).toHaveLength(1);
  });
  it("binds Claude trust choices to the actual workspace, scope and current cursor", async () => {
    const label = "db-claude-000000000001";
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P" }],
      agents: [{ agent: "claude", name: label, terminal_id: "T", agent_status: "blocked" }],
    };
    const trust = (repo = "", yes = false) =>
      [
        "Accessing workspace:",
        root,
        "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source",
        "project, or work from your team). If not, take a moment to review what's in this folder first.",
        "Claude Code'll be able to read, edit, and execute files here.",
        "Files here can run code and change settings without asking. Security guide",
        ...(repo
          ? [
              "This folder is part of the repository at:",
              repo,
              "Saying yes trusts that whole repository, including anything added there later, and its settings can run commands.",
            ]
          : []),
        (yes ? "  " : "❯ ") + "No, exit",
        (yes ? "❯ " : "  ") + "Yes, I trust this folder" + (repo ? " and its repository" : ""),
        "enter to confirm · esc to cancel",
      ].join("\n");
    let stdout = trust(),
      move = false;
    const keys: string[] = [];
    const host = createHost({
      topic: { id: "topic", workspaceRoot: root },
      binary: "herdr",
      execute: async (_: string, args: string[]) => {
        if (args[2] === "pane") return { stdout };
        if (args[3] === "send-keys") {
          keys.push(...args.slice(5));
          if (move && args[5] === "down") stdout = trust("", true);
        }
        return { stdout: JSON.stringify({ result: { snapshot } }) };
      },
    });
    const first = await host.view("T");
    expect(first).toMatchObject({
      blocked: true,
      messages: [],
      startup: { folder: root, cursor: 0, labels: ["不信任，退出", "信任此文件夹"] },
    });
    await expect(host.send("T", "你好")).rejects.toThrow("不能发送");
    stdout = trust(path.dirname(root));
    expect((await host.view("T")).startup.repository).toBe(path.dirname(root));
    await expect(host.send("T", "", first.stamp, 1)).rejects.toThrow("问题已变化");
    for (stdout of [
      trust().replace(root, root + "2"),
      trust(root + "2"),
      trust() + "\nOther question?",
      trust().replace("Security guide", "new warning"),
    ]) {
      expect((await host.view("T")).choices).toEqual([]);
    }
    expect(keys).toEqual([]);
    stdout = trust();
    await expect(host.send("T", "", first.stamp, 1)).rejects.toThrow("重新核对");
    expect(keys).toEqual(["down"]);
    move = true;
    await host.send("T", "", first.stamp, 1);
    expect(keys).toEqual(["down", "down", "enter"]);
    await expect(host.send("T", "", first.stamp, 1)).rejects.toThrow("问题已变化");
    await expect(host.send("T", "", (await host.view("T")).stamp, 1)).rejects.toThrow("已提交");
    expect(keys).toHaveLength(3);
  });
  it("blocks normal messages during the Claude theme picker even if Herdr reports idle", () => {
    const text = [
      "Welcome to Claude Code v2.1.347",
      "Let's get started.",
      "Choose the text style that looks best with your terminal",
      "To change this later, run /theme",
      "❯ ✔ Auto (match terminal)",
      "Dark mode",
      "Light mode",
      "Dark mode (colorblind-friendly)",
      "Light mode (colorblind-friendly)",
      "Dark mode (ANSI colors only)",
      "Light mode (ANSI colors only)",
    ].join("\n");
    const agent = { kind: "claude", status: "idle", ready: true };
    expect(screenInfo(agent, text, root)).toMatchObject({
      blocked: true,
      startup: { kind: "theme", cursor: 0 },
    });
    expect(screenInfo({ ...agent, native: "session" }, text, root).choices).toEqual([]);
    expect(screenInfo(agent, text.replace("Dark mode", "New option"), root)).toMatchObject({
      blocked: true,
      choices: [],
    });
    const notes = [
      "Welcome to Claude Code v2.1.347",
      "Security notes:",
      "1. Claude can make mistakes. You're responsible for Claude's actions and should always review them, especially when running code.",
      "2. Due to prompt injection risks, only use it with code you trust",
      "Learn more: https://example.test/docs",
      "Press Enter to continue",
    ].join("\n");
    expect(screenInfo(agent, notes, root)).toMatchObject({
      blocked: true,
      startup: { kind: "notes" },
      choices: ["Press Enter to continue"],
    });
    expect(screenInfo(agent, notes + "\nAllow?", root).choices).toEqual([]);
    expect(screenInfo(agent, "Select login method:", root)).toMatchObject({
      blocked: true,
      login: true,
      choices: [],
    });
  });
  it("ignores hidden and partial records", () => {
    expect(
      decode(
        'bad\n{"type":"response_item","payload":{"role":"assistant","content":[{"text":"hello"}]}}\n{',
        "codex",
      ),
    ).toEqual([{ role: "assistant", text: "hello" }]);
    expect(
      decode(
        '{"message":{"role":"assistant","content":[{"type":"thinking","thinking":"hidden"},{"type":"tool_use","name":"Read"}]}}',
        "claude",
      ),
    ).toEqual([{ role: "tool", text: "Read" }]);
  });
  it("rejects unregistered install commands", async () => {
    await expect(makeTools(root).change("unknown", "install")).rejects.toThrow();
  });
});
