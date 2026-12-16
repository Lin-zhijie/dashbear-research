const { execFile, spawn } = require("node:child_process");
const { promisify, stripVTControlCharacters } = require("node:util");
const { createInterface } = require("node:readline");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { optional } = require("./workbench-tools.cjs");
const { transcript, chatMessages, paneMessages } = require("./workbench-transcript.cjs");
const executeFile = promisify(execFile);

const digest = (s) => createHash("sha256").update(s).digest("hex");
function sessionName(topic) {
  return "dashbear-" + digest(topic.id + "\0" + topic.workspaceRoot).slice(0, 18);
}
function scopedEnv(name) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^HERDR_/i.test(k)) delete env[k];
  env.HERDR_SESSION = name;
  return env;
}
function describe(snapshot) {
  return snapshot.panes.flatMap((p) => {
    const w = snapshot.workspaces.find((w) => w.workspace_id === p.workspace_id);
    const m = w?.label?.match(/^db-(shell|codex|claude|gemini|opencode|copilot|kimi|qwen)-([a-f0-9]{12})$/);
    if (!m || !p.terminal_id) return [];
    const agent = snapshot.agents.find((a) => a.terminal_id === p.terminal_id);
    const kind = m[1],
      match = agent?.agent === kind && agent.name === w.label;
    return [
      {
        id: p.terminal_id,
        pane: p.pane_id,
        kind,
        label: w.label,
        status: match ? agent.agent_status : kind === "shell" ? "shell" : "terminal",
        native: match ? agent.agent_session?.value : undefined,
        ready: !!(match && agent.interactive_ready && ["idle", "done"].includes(agent.agent_status)),
        seq: agent?.state_change_seq,
        rows: p.scroll?.viewport_rows,
        scrollback: p.scroll?.max_offset_from_bottom > 0,
      },
    ];
  });
}
// Only the pre-session Claude Code menus have these cursor/Enter semantics.
// Unknown layouts, truncated paths and ordinary permission prompts stay manual.
function claudeStartup(s, text, root) {
  if (s.kind !== "claude" || s.native || s.status === "terminal" || !root) return;
  const lines = text
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const start = lines.indexOf("Accessing workspace:");
  const theme = lines.indexOf("Choose the text style that looks best with your terminal");
  const welcome = lines.some((x) => /^Welcome to Claude Code v\d+\./.test(x));
  const notes = lines.indexOf("Security notes:");
  if (
    welcome &&
    notes >= 0 &&
    lines.at(-1) === "Press Enter to continue" &&
    /^Learn more: https:\/\/\S+$/.test(lines.at(-2)) &&
    lines.slice(notes + 1, -2).join(" ") ===
      "1. Claude can make mistakes. You're responsible for Claude's actions and should always review them, especially when running code. 2. Due to prompt injection risks, only use it with code you trust"
  ) {
    return {
      question: "使用 Claude Code 前请注意",
      choices: ["Press Enter to continue"],
      startup: { kind: "notes", cursor: 0, labels: ["继续"], original: lines.slice(notes).join("\n") },
    };
  }
  let question, choices, labels, options, original, folder, repository;
  if (start >= 0 && s.status === "blocked") {
    folder = lines[start + 1];
    if (
      !folder ||
      !path.isAbsolute(folder) ||
      path.relative(root, folder) !== "" ||
      lines.at(-1) !== "enter to confirm · esc to cancel"
    )
      return;
    const body = lines.slice(start + 2, -3).join(" ");
    const warning =
      "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first. Claude Code'll be able to read, edit, and execute files here. Files here can run code and change settings without asking. Security guide";
    if (body !== warning) {
      const prefix = warning + " This folder is part of the repository at: ";
      const suffix =
        " Saying yes trusts that whole repository, including anything added there later, and its settings can run commands.";
      if (!body.startsWith(prefix) || !body.endsWith(suffix)) return;
      repository = body.slice(prefix.length, -suffix.length);
      const relative = path.relative(repository, root);
      if (!path.isAbsolute(repository) || path.isAbsolute(relative) || relative.split(path.sep)[0] === "..")
        return;
    }
    question = repository ? "是否信任此文件夹及其所在的整个仓库？" : "是否信任此文件夹？";
    choices = ["No, exit", "Yes, I trust this folder" + (repository ? " and its repository" : "")];
    labels = ["不信任，退出", repository ? "信任整个仓库" : "信任此文件夹"];
    options = lines.slice(-3, -1);
    original = lines.slice(start).join("\n");
  } else if (
    theme > 0 &&
    welcome &&
    lines[theme - 1] === "Let's get started." &&
    lines[theme + 1] === "To change this later, run /theme"
  ) {
    question = "选择 Claude Code 的终端主题";
    choices = [
      "Auto (match terminal)",
      "Dark mode",
      "Light mode",
      "Dark mode (colorblind-friendly)",
      "Light mode (colorblind-friendly)",
      "Dark mode (ANSI colors only)",
      "Light mode (ANSI colors only)",
    ];
    labels = [
      "跟随终端",
      "深色",
      "浅色",
      "深色（色盲友好）",
      "浅色（色盲友好）",
      "深色（仅 ANSI 色）",
      "浅色（仅 ANSI 色）",
    ];
    options = lines.slice(theme + 2, theme + 2 + choices.length);
    original = lines.slice(theme, theme + 2 + choices.length).join("\n");
  } else return;
  const cursor = options.findIndex((x) => x.startsWith("❯ "));
  if (
    cursor < 0 ||
    options.filter((x) => x.startsWith("❯ ")).length !== 1 ||
    !choices.every((v, i) => options[i]?.replace(/^❯\s+/, "").replace(/^✔\s+/, "") === v)
  )
    return;
  return {
    question,
    choices,
    startup: { kind: folder ? "trust" : "theme", folder, repository, cursor, labels, original },
  };
}
// Interactive decisions use the current viewport, never the chat transcript.
function screenInfo(s, text, root) {
  const stamp = digest(JSON.stringify([s.id, s.pane, s.label, s.native, s.seq, text]));
  const startup = claudeStartup(s, text, root);
  if (startup) return { ...startup, stamp, blocked: true, login: false };
  const choices = text
    .split(/\r?\n/)
    .map((x) => x.match(/^\s*[>❯›→]?\s*(\d)[.)]\s+(.{1,160})\s*$/u))
    .filter(Boolean)
    .map((m) => m[1] + ". " + m[2].trim());
  const menu = choices.length >= 2 && choices.every((c, i) => Number(c[0]) === i + 1);
  const sensitive =
    /sign in|log in|login|allow|permission|approval|trust|authorize|确认|允许|授权|登录|信任|execute|proceed|approve|accept|run (this|the)|\byes\b|\bno\b/i.test(
      text,
    );
  const prompt = /^(?:\s*[>❯›→]\s*[1-9][.)] )/mu.test(text);
  const question = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .findLast((line) => /[?？]$/.test(line) && line.length <= 300 && !/^[›❯>→]?\s*\d[.)]/.test(line))
    ?.replace(/^[•●]\s+/, "");
  const login = /sign in with|choose how you want to use|^\s*select login method/im.test(text);
  const onboarding =
    s.kind === "claude" &&
    !s.native &&
    s.status !== "terminal" &&
    /^\s*(?:Welcome to Claude Code v\d+\.|Accessing workspace:\s*$)/m.test(text);
  if (onboarding) return { blocked: true, choices: [], login, stamp, onboarding: true };
  const interactive = s.status === "blocked" && menu && prompt && !sensitive && question;
  return {
    blocked: s.status === "blocked" || (menu && prompt) || login,
    choices: interactive ? choices : [],
    question: interactive ? question : undefined,
    login,
    stamp,
  };
}
function createHost({ binary, topic, spawnProcess = spawn, execute = executeFile }) {
  const name = sessionName(topic);
  const options = { windowsHide: true, env: scopedEnv(name), cwd: topic.workspaceRoot };
  const args = (a) => ["--session", name, ...a];
  async function call(a, raw = false) {
    let out;
    try {
      out = (await execute(binary, args(a), { ...options, timeout: 10000, maxBuffer: 2 * 1024 * 1024 }))
        .stdout;
    } catch (e) {
      // execFile errors include argv, which may contain the user's entire prompt.
      if (e.killed) throw Error("Herdr 请求超时，请核对终端，勿重复发送。");
      out = e.stdout?.trim() ? e.stdout : e.stderr;
    }
    if (raw && typeof out === "string" && !/^\{"(?:id":"cli:pane:read",")?error":/.test(out)) return out;
    let data;
    try {
      data = JSON.parse(out);
    } catch {
      throw Error("Herdr 未连接，请检查安装和服务状态。");
    }
    if (data.error) throw Error("Herdr · " + data.error.code);
    if (!data.result) throw Error("无法识别 Herdr 返回内容");
    return data.result;
  }
  const snapshot = async () => (await call(["api", "snapshot"])).snapshot;
  async function list() {
    try {
      return describe(await snapshot());
    } catch (e) {
      if (e.message === "Herdr · server_not_running") return [];
      throw e;
    }
  }
  let starting;
  async function startServer() {
    try {
      await snapshot();
      return;
    } catch (e) {
      if (e.message !== "Herdr · server_not_running") throw e;
    }
    const child = spawnProcess(binary, args(["server"]), { ...options, stdio: "ignore", detached: true });
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.unref();
    for (let i = 0; i < 24 && !failed; i++) {
      await delay(150);
      try {
        await snapshot();
        return;
      } catch {}
    }
    throw Error("无法启动课题独立 Herdr 服务，请检查版本或重试。");
  }
  async function create(kind, bin) {
    if (!["shell", "codex", "claude", ...optional].includes(kind)) throw Error("不支持该 CLI");
    starting ??= startServer().finally(() => {
      starting = undefined;
    });
    await starting;
    const label = "db-" + kind + "-" + randomUUID().replaceAll("-", "").slice(0, 12);
    const a = ["workspace", "create", "--cwd", topic.workspaceRoot, "--label", label, "--no-focus"];
    if (bin) a.push("--env", "PATH=" + path.dirname(bin) + path.delimiter + process.env.PATH);
    const p = (await call(a)).root_pane;
    let note;
    if (kind !== "shell") {
      try {
        await call(["agent", "start", label, "--kind", kind, "--pane", p.pane_id, "--timeout", "6500"]);
      } catch (e) {
        // A timed-out startup may already have produced a live named agent.
        // Re-read the same terminal instead of launching a second process.
        const late = await current(p.terminal_id).catch(() => null);
        if (!late?.ready || late.label !== label) note = e.message + "，请在原始终端查看启动结果。";
      }
    }
    return { id: p.terminal_id, note };
  }
  async function current(id) {
    const s = (await list()).find((x) => x.id === id);
    if (!s) throw Error("终端已变化，请重新选择会话。");
    return s;
  }
  async function inspect(id, forInput = false) {
    const s = await current(id);
    const recent = !forInput && s.scrollback && s.rows && s.status !== "blocked";
    const source = recent ? ["recent-unwrapped", "--lines", "400"] : ["visible"];
    const text = stripVTControlCharacters(
      await call(["pane", "read", s.pane, "--source", ...source, "--format", "text", "--raw"], true),
    )
      .replace(/\r\n?/g, "\n")
      .replace(/\n$/, "");
    const visible = recent ? text.split("\n").slice(-s.rows).join("\n") : text;
    const info = screenInfo(s, visible, topic.workspaceRoot);
    // Unwrapped scrollback is only a display source. Bind startup choices to a real viewport.
    if (recent && (info.startup || info.onboarding)) return inspect(id, true);
    return { s, text, info };
  }
  async function view(id) {
    const { s, text, info } = await inspect(id);
    if (info.startup || info.onboarding || (s.kind === "claude" && info.login && !s.native))
      return { ...s, ...info, messages: [] };
    const pane = s.status === "terminal" ? [] : paneMessages(text, s.kind);
    const native =
      s.status === "terminal" ? [] : await transcript(topic.workspaceRoot, s, pane).catch(() => []);
    const messages = chatMessages(native, text, s.kind, pane);
    return { ...s, ...info, messages };
  }
  const choosing = new Set();
  const confirmed = new Map();
  async function chooseStartup(s, info, index) {
    if (confirmed.get(s.id) === info.stamp) throw Error("已提交选择，请等待终端响应。");
    let stamp = info.stamp;
    const { startup } = info;
    const delta = index - startup.cursor;
    if (delta) {
      await call(["agent", "send-keys", s.label, ...Array(Math.abs(delta)).fill(delta > 0 ? "down" : "up")]);
      await delay(150);
      const next = await inspect(s.id, true);
      stamp = next.info.stamp;
      const menu = next.info.startup;
      if (
        next.s.pane !== s.pane ||
        next.s.label !== s.label ||
        menu?.kind !== startup.kind ||
        menu.cursor !== index ||
        menu.folder !== startup.folder ||
        menu.repository !== startup.repository ||
        next.info.choices[index] !== info.choices[index]
      )
        throw Error("问题或选项已变化，请重新核对。");
    }
    const result = await call(["agent", "send-keys", s.label, "enter"]);
    if (confirmed.size >= 64) confirmed.delete(confirmed.keys().next().value);
    confirmed.set(s.id, stamp);
    return result;
  }
  async function send(id, text, stamp, index) {
    const { s, info } = await inspect(id, true);
    if (index != null) {
      if (!Number.isInteger(index) || !info.choices[index] || stamp !== info.stamp)
        throw Error("问题已变化，请在终端重新核对。");
      if (info.startup) {
        if (choosing.has(id)) throw Error("正在提交选择，请稍候。");
        choosing.add(id);
        try {
          return await chooseStartup(s, info, index);
        } finally {
          choosing.delete(id);
        }
      }
      return call(["agent", "send-keys", s.label, String(index + 1)]);
    }
    if (!s.ready || info.blocked) throw Error("当前不能发送普通消息，请查看原始终端。");
    if (typeof text !== "string" || !text.trim() || text.includes("\0") || text.length > 12000)
      throw Error("请输入 1～12000 字符。");
    await call(["agent", "prompt", s.label, text]);
  }
  async function attach(id, cols, rows, emit) {
    await current(id);
    const clamp = (v) => Math.min(500, Math.max(2, Math.floor(v) || 80));
    const proc = spawnProcess(
      binary,
      args([
        "terminal",
        "session",
        "control",
        id,
        "--cols",
        String(clamp(cols)),
        "--rows",
        String(clamp(rows)),
      ]),
      { ...options, stdio: ["pipe", "pipe", "ignore"] },
    );
    let stopped = false;
    function stop(message) {
      if (stopped) return;
      stopped = true;
      proc.stdin.end('{"type":"terminal.release"}\n');
      const timer = setTimeout(() => {
        if (proc.exitCode === null) proc.kill();
      }, 900);
      timer.unref();
      if (message) emit({ error: message });
    }
    proc.stdin.on("error", () => stop("控制通道已关闭"));
    proc.on("error", () => stop("终端连接失败"));
    proc.on("close", () => stop("终端已断开或已有其他控制者，请重新连接。"));
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (stopped) return;
      try {
        const f = JSON.parse(line);
        if (f.type === "terminal.frame") emit({ bytes: Buffer.from(f.bytes, "base64") });
        else if (f.type === "terminal.closed") stop("终端已关闭");
      } catch {
        stop("无法读取终端帧");
      }
    });
    return {
      stop,
      write(data) {
        if (stopped) return;
        if (proc.stdin.writableLength > 1024 * 1024) return stop("终端输入过快，请重新连接。");
        let cmd;
        if (typeof data.text === "string" && data.text.length <= 65536)
          cmd = { type: "terminal.input", text: data.text };
        else if (Number.isInteger(data.cols) && Number.isInteger(data.rows))
          cmd = { type: "terminal.resize", cols: clamp(data.cols), rows: clamp(data.rows) };
        if (cmd) proc.stdin.write(JSON.stringify(cmd) + "\n");
      },
    };
  }
  return {
    name,
    list,
    create,
    view,
    send,
    attach,
    async close(id, label) {
      const s = await current(id);
      if (s.label !== label) throw Error("会话已变化，请刷新后重试。");
      await call(["pane", "close", s.pane]);
    },
  };
}
module.exports = { createHost, describe, sessionName, screenInfo };
