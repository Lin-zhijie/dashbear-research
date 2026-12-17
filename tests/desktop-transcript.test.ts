import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../desktop/renderer-src/markdown.js";

const require = createRequire(import.meta.url);
const { paneMessages, chatMessages, transcript } = require("../desktop/lib/workbench-transcript.cjs");
const { createHost } = require("../desktop/lib/herdr.cjs");

const first = "你觉得下一步应该做些什么";
const second = "下一步应该做什么";
const table = [
  "  日期       研究任务",
  "  ━━━━━━━━━━ ━━━━━━━━━━━━━━━━━━━━",
  "  12 月 16日 文献检索",
  "  ────────── ────────────────────",
  "  12 月 19日 核心论文精读",
  "  ────────── ────────────────────",
  "  12 月 25日 汇总研究空白",
];
const ending = "当前最优先的是建立 Run 02，开展系统性的调研。";
const today = "我建议今天（12 月 17 日）正式启动 Run 02。";
const frame = (skip: number, answer = today, seconds = 36) => [
  "› " + first, ...table.slice(skip), "", "  " + ending, "  Worked for " + seconds + "s • 14:37",
  "› " + second, "• " + answer,
].join("\n");

describe("Codex pane redraws", () => {
  it.each(["• ", "  "])("keeps the diagram, table and conclusion in a reply starting with %j", (prefix) => {
    const diagram = [
      "      本地管理中心",
      "            │",
      "        云端内核",
      "     ┌──────┴──────┐",
      "  模型调度      工具调度",
      "     └──────┬──────┘",
      "          项目",
    ].join("\n");
    const screen = [
      "› 请分析架构", prefix + "## 五、架构建议", "", ...diagram.split("\n").map(line => "  " + line),
      "", "  职责如下。", "", ...table, "", "  最后建议统一管理。", "  Worked for 3m 40s • 15:36",
      "──────────", "› 未发送的草稿", "──────────",
    ].join("\n");
    const messages = paneMessages(screen, "codex");
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ role: "assistant", durationMs: 220000 });
    const html = renderMarkdown(messages[1].text, { passive: true });
    expect(html).toContain("<pre><code>" + diagram + "</code></pre>");
    expect(html).toContain("<p>职责如下。</p>");
    expect(html).toContain("<td>汇总研究空白</td>");
    expect(html).toMatch(/<p>最后建议统一管理。<\/p>$/);
  });

  it("separates a diagram scrolled up to the pinned question from the question itself", () => {
    const screen = "› 架构\n        管理中心\n           │\n        云端内核\n  结论\n  Worked for 3s • 15:01";
    expect(paneMessages(screen, "codex")).toEqual([
      { role: "user", text: "架构" },
      { role: "assistant", partial: true, durationMs: 3000, text: "```\n      管理中心\n         │\n      云端内核\n```\n结论" },
    ]);
  });

  it("preserves fenced trees without including tool details or swallowing the next turn", () => {
    const tree = "```text\n├─ src\n│  └─ a.ts\n└─ tests\n```";
    const screen = [
      "› 目录", "• Ran tree", "  └ private", "  │ hidden", "• " + tree.replaceAll("\n", "\n  "),
      "  说明", "› 继续", "• 好",
    ].join("\n");
    expect(paneMessages(screen, "codex").map((m: any) => m.text)).toEqual([
      "目录", "Ran tree", tree + "\n说明", "继续", "好",
    ]);
  });

  it("keeps Codex quota footers out of the current prompt and the preceding reply", () => {
    const warning = " ".repeat(120) + "⚠ weekly limit: 25% left · resets at 12:30 on 01 Jan · /status";
    const footer = "\n" + warning + "\n─────────\n› Ask Codex to do anything\n─────────\n";
    const ask = "› " + first;
    expect(paneMessages(ask + footer, "codex")).toEqual([{ role: "user", text: first }]);
    expect(paneMessages(ask + "\n• " + today + footer, "codex")).toEqual([
      { role: "user", text: first }, { role: "assistant", text: today },
    ]);
    expect(paneMessages("› " + warning.trim() + "\n• 好", "codex")[0].text).toBe(warning.trim());
    expect(paneMessages("› 解释这段话\n  ⚠ weekly limit: 25% left\n• 好", "codex")[0].text).toContain("25%");
  });
  it("separates a clipped table even when there is a later explicit reply", () => {
    const messages = paneMessages(frame(0), "codex");
    expect(messages[0]).toEqual({ role: "user", text: first });
    expect(messages[1]).toMatchObject({ role: "assistant", partial: true, durationMs: 36000 });
    expect(messages[1].text).toContain("| 日期 | 研究任务 |");
    expect(messages[1].text).toContain(ending);
    expect(messages[1].text).not.toMatch(/[─━]/);
    expect(messages[2].text).toBe(second);
    expect(messages[3].text).toBe(today);
  });

  it("keeps a user's own table with the question when a reply marker follows", () => {
    const pasted = ["› 整理这张表", ...table, "• 收到", "› 继续", "• 好"].join("\n");
    expect(paneMessages(pasted, "codex")[0].text).toContain("研究任务");
  });

  it("merges successive clipped copies before applying the pane limit", () => {
    const scrollback = [frame(0, today.slice(0, 15)), frame(1), frame(2), frame(6), frame(7)].join("\n");
    const messages = paneMessages("› 更早\n• 开头\n" + scrollback, "codex", 6);
    expect(messages.map((m: any) => m.text)).toEqual([
      "更早", "开头", first, expect.stringContaining("研究任务"), second, today,
    ]);
  });

  it("preserves real repeats, differing answers, timings and native turns", () => {
    const repeated = "› 同一个问题\n• 同一个回答\n› 同一个问题\n• 同一个回答";
    expect(paneMessages(repeated, "codex")).toHaveLength(4);
    for (const next of [frame(2, "这是另一个回答"), frame(2, today, 45)]) {
      expect(paneMessages(frame(0) + "\n" + next, "codex")).toHaveLength(8);
    }
    const native = [...paneMessages(frame(0), "codex"), ...paneMessages(frame(2), "codex")];
    expect(chatMessages(native, frame(2), "codex")).toEqual(native);
  });

  it("keeps the fuller table across polls, history requests and a late response", async () => {
    const label = "db-codex-000000000001";
    const snapshot = {
      workspaces: [{ workspace_id: 1, label }],
      panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P" }],
      agents: [{ agent: "codex", terminal_id: "T", name: label, agent_status: "done" }],
    };
    const execute = vi.fn(async (_: string, args: string[]) => {
      if (args[2] !== "pane") return { stdout: JSON.stringify({ result: { snapshot } }) };
      return { stdout: await output };
    });
    let output: string | Promise<string> = frame(0, today.slice(0, 15));
    const host = createHost({ topic: { id: "topic", workspaceRoot: process.cwd() }, binary: "herdr", execute });
    const initial = await host.view("T");
    expect(initial.messages).toHaveLength(4);
    let release!: (value: string) => void;
    output = new Promise<string>((resolve) => { release = resolve; });
    const late = host.view("T");
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
    for (const n of [1, 2, 6, 7]) {
      output = frame(n);
      expect((await host.view("T")).messages).toHaveLength(4);
    }
    release("› 另一段旧画面\n• 旧答案");
    expect((await late).messages.at(-1).text).toBe(today);
    const { messages } = await host.history("T");
    expect(messages.map((m: any) => m.text)).toEqual([first, expect.stringContaining("研究任务"), second, today]);
    expect(execute).toHaveBeenCalledTimes(14);
  });
});

describe("Codex chat log matching", () => {
  it("recovers the ordered public turns of a desktop-hosted Codex TUI but rejects unrelated editor logs", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-tui-history-"));
    vi.stubEnv("CODEX_HOME", root);
    try {
      const id = "019b76da-a800-7000-8000-000000000019";
      const dir = path.join(root, "sessions", "2026", "01", "01");
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, "rollout-test-" + id + ".jsonl");
      const last = "请开始下一轮";
      const answer = "本轮工作已经开始，结果将依次显示在这里。";
      const header = { id, cwd: root, session_id: id, thread_source: "user", originator: "codex-tui", source: "vscode" };
      const write = () => fs.writeFile(file, [
        { type: "session_meta", payload: header },
        { type: "response_item", payload: { role: "user", content: "hidden" } },
        ...[first, ending, second, today, last, answer].map((message, i) => ({
          type: "event_msg", payload: { type: i % 2 ? "agent_message" : "user_message", message },
        })),
      ].map((row) => JSON.stringify(row)).join("\n"));
      await fs.writeFile(path.join(root, "history.jsonl"), JSON.stringify({ session_id: id, text: last }));
      await write();
      const pane = paneMessages("› " + last + "\n• " + answer, "codex");
      const read = (id: string) => transcript(root, { id, kind: "codex" }, pane);
      expect((await read("A")).map((m: any) => m.text)).toEqual([first, ending, second, today, last, answer]);
      header.thread_source = "subagent";
      await write();
      expect(await read("B")).toEqual([]);
      header.thread_source = "user";
      header.session_id = "019b76da-a800-7000-8000-000000000020";
      await write();
      expect(await read("C")).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  it("reads appended CLI turns when an open log keeps its old mtime and inherits a desktop originator", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-viewport-"));
    const now = vi.spyOn(Date, "now");
    vi.stubEnv("CODEX_HOME", root);
    try {
      const id = "019b76da-a800-7000-8000-000000000012";
      const dir = path.join(root, "sessions", "2026", "01", "01");
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, "rollout-test-" + id + ".jsonl");
      const index = path.join(root, "history.jsonl");
      const entry = (text: string) => JSON.stringify({ session_id: id, text }) + "\n";
      const event = (type: string, message: string) =>
        JSON.stringify({ type: "event_msg", payload: { type, message } }) + "\n";
      const header = { id, cwd: root, originator: "Codex Desktop", source: "cli" };
      const firstAnswer = "第一行，之前的终端输出。\n\n" + ending + "\n\n最后一段也是当前视窗中可见的一部分。";
      const log = () => JSON.stringify({ type: "session_meta", payload: header }) + "\n" +
        event("user_message", first) + event("agent_message", firstAnswer);
      await fs.writeFile(index, entry(first));
      await fs.writeFile(file, log());
      await fs.utimes(file, 1000, 1000);
      const label = "db-codex-000000000009";
      const snapshot = {
        workspaces: [{ workspace_id: 1, label }],
        panes: [{ workspace_id: 1, terminal_id: "T", pane_id: "P", scroll: { max_offset_from_bottom: 0 } }],
        agents: [{ agent: "codex", terminal_id: "T", name: label, agent_status: "idle" }],
      };
      let output = "› " + first + "\n\n  " + ending + "\n\n  最后一段也是当前视窗中可见的一部分。";
      const host = createHost({
        binary: "herdr", topic: { id: "topic", workspaceRoot: root },
        execute: async (_: string, args: string[]) => ({
          stdout: args[2] === "pane" ? output : JSON.stringify({ result: { snapshot } }),
        }),
      });
      expect((await host.view("T")).messages[1].text).toContain("之前的终端输出");
      await fs.appendFile(index, entry(second));
      await fs.appendFile(file, event("user_message", second) + event("agent_message", today));
      await fs.utimes(file, 1000, 1000);
      now.mockReturnValue(Date.now() + 1200);
      output += "\n› " + second + "\n• " + today;
      const messages = (await host.view("T")).messages;
      expect(messages[1].text).toContain("之前的终端输出");
      expect(messages.at(-1).text).toEqual(today);
      header.source = "vscode";
      await fs.writeFile(file, log() + event("user_message", second) + event("agent_message", today));
      now.mockReturnValue(Date.now() + 1200);
      expect(await transcript(root, { id: "T", kind: "codex" }, paneMessages(output, "codex"))).toEqual([]);
    } finally {
      now.mockRestore();
      vi.unstubAllEnvs();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
