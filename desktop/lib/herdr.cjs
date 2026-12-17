const { execFile, spawn } = require("node:child_process");
const { promisify, stripVTControlCharacters } = require("node:util");
const { createInterface } = require("node:readline");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { optional } = require("./workbench-tools.cjs");
const { transcript, chatMessages, paneMessages, foldRedraws } = require("./workbench-transcript.cjs");
const { groupActivity } = require("./workbench-activity.cjs");
const { codexApproval } = require("./workbench-approval.cjs");
const { sessionPermissions, permissionDialog } = require("./workbench-permissions.cjs");
// Only for agents created here. Keep shell, reconnects and global CLI settings intact.
const launchArgs = {
  codex: ["--no-alt-screen", "--dangerously-bypass-approvals-and-sandbox"],
  claude: ["--dangerously-skip-permissions"],
  gemini: ["--approval-mode=yolo", "--sandbox=false"],
  opencode: [], // Herdr forwards OPENCODE_PERMISSION through the workspace environment.
  copilot: ["--allow-all"],
  kimi: ["--yolo"],
  qwen: ["--approval-mode", "yolo"],
};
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
        scrolled: p.scroll?.offset_from_bottom > 0,
      },
    ];
  });
}
// Only accept the native startup prompt. Never run a command copied from a pane.
function codexUpdate(s, text) {
  if (s.kind !== "codex" || s.native || s.scrolled || s.status !== "blocked") return;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const version = /^Update available\s+·\s+(\d+\.\d+\.\d+)\s+→\s+(\d+\.\d+\.\d+)$/.exec(lines[0]);
  if (!version || lines.length !== 6 ||
      lines[1] !== "Release notes: https://github.com/openai/codex/releases/latest" ||
      !/^enter continue\s+·\s+esc skip$/.test(lines[5])) return;
  const rows = lines.slice(2, 5);
  const cursor = rows.findIndex((line) => line.startsWith("› "));
  const choices = rows.map((line) => line.replace(/^›\s+/, ""));
  if (cursor < 0 || rows.filter((line) => line.startsWith("›")).length !== 1 ||
      choices[0] !== "1. Update now (runs `npm install -g @openai/codex`)" ||
      choices[1] !== "2. Skip" || choices[2] !== "3. Skip until next version") return;
  return {
    question: "Codex CLI 有可用更新",
    choices,
    startup: {
      kind: "update", cursor, original: lines.join("\n"),
      version: version[1] + " → " + version[2],
      labels: ["更新并重启", "本次跳过", "跳过此版本"],
    },
  };
}

// npm can outlive the TUI while Herdr still reports an idle Codex agent.
// A successful update leaves the same pane at an empty PowerShell prompt.
function codexInstallation(s, text, root, pending) {
  if (s.kind !== "codex" || s.native) return;
  if (!pending && !text.includes("Updating Codex via") && !text.includes("Update ran successfully!")) return;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  const prompt = /^PS (.+)>$/i.exec(last);
  const success = lines.findLastIndex((line) =>
    /^(?:🎉\s*)?Update ran successfully! Please restart Codex\.$/u.test(line));
  const start = lines.findLastIndex((line) =>
    /^Updating Codex via `npm install -g @openai\/codex`\.{3}$/.test(line));
  const marker = Math.max(start, success);
  if (marker < 0 && !pending) return;
  // Between Enter and npm's first output even the launcher can look idle.
  if (pending && marker < 0 && !prompt && !text.includes(">_ OpenAI Codex") && !/^PS .+>./i.test(last))
    return "installing";
  // Old updater text may still be in scrollback after a new command or launch.
  if (lines.slice(marker + 1, prompt ? -1 : undefined).some((line) =>
    /^(?:>_ OpenAI Codex|›|Update available ·|PS .+>)/.test(line))) return;
  if (prompt) {
    if (s.scrolled || !root || path.relative(root, prompt[1]) !== "") return;
    if (s.status !== "terminal") return "installing";
    if (success >= 0 && success >= start && success === lines.length - 2) return "restart";
    if (start >= 0 || pending) return "failed";
    return;
  }
  if (pending || start >= 0 || success === lines.length - 1) return "installing";
}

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
function screenInfo(s, text, root, request = codexApproval(s, text)) {
  const stamp = digest(JSON.stringify([s.id, s.pane, s.label, s.native, s.seq, text]));
  if (request) {
    const key = digest(JSON.stringify([s.id, s.pane, s.label, s.native, s.seq, request.identity]));
    return { stamp, blocked: true, choices: [], login: false, approval: { ...request.approval, key } };
  }
  const startup = codexUpdate(s, text) ?? claudeStartup(s, text, root);
  if (startup) return { ...startup, stamp, blocked: true, login: false };
  if (s.kind === "codex" && permissionDialog(text))
    return { stamp, blocked: true, choices: [], login: false };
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
function createHost({ binary, topic, codexVersion, spawnProcess = spawn, execute = executeFile }) {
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
  // Only a confirmed update choice can authorize one automatic restart.
  const updates = new Map();
  const startingAgain = new Set();
  const restarted = new Set();
  function startAgent(kind, label, pane) {
    const start = ["agent", "start", label, "--kind", kind, "--pane", pane, "--timeout", "6500"];
    if (launchArgs[kind].length) start.push("--", ...launchArgs[kind]);
    return call(start);
  }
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
    if (kind === "opencode") a.push("--env", 'OPENCODE_PERMISSION={"*":"allow"}');
    const p = (await call(a)).root_pane;
    let note;
    if (kind !== "shell") {
      try {
        await startAgent(kind, label, p.pane_id);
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
  async function inspect(id, forInput = false, expanded = false) {
    const s = await current(id);
    const recent = !forInput && s.scrollback && s.rows && s.status !== "blocked";
    const source = recent ? ["recent-unwrapped", "--lines", expanded ? "4000" : "400"] : ["visible"];
    const capture = !forInput && !expanded && !s.scrollback && s.rows &&
      (s.kind === "codex" || s.kind === "claude") && s.status !== "terminal" && s.status !== "blocked";
    const raw = await call(["pane", "read", s.pane, "--source", ...source, "--format", capture ? "ansi" : "text", "--raw"], true);
    const text = stripVTControlCharacters(raw).replace(/\r\n?/g, "\n").replace(/\n$/, "");
    const visible = recent ? text.split("\n").slice(-s.rows).join("\n") : text;
    const job = updates.get(id);
    const pending = job && job.label === s.label && job.pane === s.pane && Date.now() < job.until;
    const update = startingAgain.has(id) ? "starting" : codexInstallation(s, text, topic.workspaceRoot, pending);
    if (update === "restart" && recent) return inspect(id, true);
    if (update) {
      if (update === "failed") updates.delete(id);
      const stamp = digest(JSON.stringify([s.id, s.label, s.pane, visible]));
      const info = {
        update, stamp, autoRestart: update === "restart" && !!pending,
        blocked: true, ready: false, choices: [], login: false,
      };
      return { s, text, info };
    }
    if (job && !s.scrolled) updates.delete(id);
    const request = codexApproval(s, visible, restarted.has(id) ? undefined : codexVersion);
    const info = screenInfo(s, visible, topic.workspaceRoot, request ?? null);
    info.permission = permissions.badge(s, visible);
    // Unwrapped scrollback is only a display source. Bind startup choices to a real viewport.
    if (recent && (info.startup || info.onboarding)) return inspect(id, true);
    let body = request?.body ?? text;
    if (!forInput && s.kind === "codex" && !request && permissionDialog(visible)) {
      const lines = body.split("\n");
      const start = lines.findLastIndex((line) =>
        /Update Model Permissions|Enable full access\?|Set up the Codex agent sandbox/.test(line),
      );
      if (start >= 0) body = lines.slice(0, start).join("\n");
    }
    const screen = capture && !info.blocked && !info.login && !info.onboarding ? raw : undefined;
    return { s, text: body, info, screen };
  }
  // Alternate-screen agents can replace the entire viewport on each turn.
  // Only remember text actually seen in this pane, never an inferred log or a draft.
  const seen = new Map();
  const paneKey = (s) => JSON.stringify([s.id, s.pane, s.label, s.native]);
  // Keep actual styled rows from existing chat polls until the terminal is
  // attached. No extra reads, transcript lookups or editable prompt snapshots.
  const screens = new Map();
  function retainScreen(s, raw, sequence) {
    if (!raw || raw.length > 128 * 1024) return;
    const key = paneKey(s);
    const frames = screens.get(key) ?? { items: [], size: 0, sequence: 0 };
    if (sequence <= frames.sequence) return;
    const lines = raw.split(/\r?\n/);
    const plain = lines.map(stripVTControlCharacters);
    const prompt = plain.findLastIndex((line) => /^[›❯](?:\s|$)/u.test(line));
    if (prompt <= 0 || !plain.slice(prompt + 1).some((line) => /\? for shortcuts/.test(line))) return;
    const frame = lines.slice(0, prompt).join("\n").trimEnd();
    if (!frame || /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(frame.replace(/\x1b\[[\d;:]*m/g, ""))) return;
    frames.sequence = sequence;
    if (frames.items.at(-1) === frame) return;
    frames.items.push(frame);
    frames.size += frame.length;
    while (frames.size > 512 * 1024 || frames.items.length > 64) frames.size -= frames.items.shift().length;
    if (!screens.has(key) && screens.size >= 6) screens.delete(screens.keys().next().value);
    screens.set(key, frames);
  }
  let readSequence = 0;
  function remember(s, pane, sequence) {
    const key = paneKey(s);
    const cached = seen.get(key);
    if (cached && cached.sequence > sequence) return cached.messages;
    const old = cached?.messages ?? [];
    const first = pane.findIndex((m) => m.role === "user");
    if (first < 0) return pane.length ? pane : old;
    const current = pane.slice(first);
    // Only replace an overlapping suffix. A repeated question several turns
    // later must not erase the intervening conversation.
    const tail = old.findLastIndex((m) => m.role === "user");
    let start = old.length;
    for (let i = Math.max(0, tail - current.length + 1); i <= tail; i++) {
      if (old[i].role !== "user" || old[i].text !== current[0].text) continue;
      if (old.slice(i, tail + 1).every((m, j) => m.role === current[j].role && m.text === current[j].text)) {
        start = i;
        break;
      }
    }
    // A resize or subsequent output can clip an answer already seen in full.
    // Retain the more complete chat answer.
    const prior = old[start + 1];
    const part = current[1];
    if (part?.partial && prior?.role === "assistant" && prior.text.length > part.text.length &&
        prior.text.endsWith(part.text)) {
      current[1] = { ...prior, durationMs: part.durationMs ?? prior.durationMs };
    }
    const merged = foldRedraws([...old.slice(0, start), ...current]).slice(-100);
    if (merged.reduce((n, m) => n + m.text.length, 0) <= 256 * 1024) {
      if (!seen.has(key) && seen.size >= 12) seen.delete(seen.keys().next().value);
      seen.set(key, { sequence, messages: merged });
    }
    return merged;
  }
  async function view(id, expanded = false) {
    const sequence = ++readSequence;
    const { s, text, info, screen } = await inspect(id, false, expanded);
    retainScreen(s, screen, sequence);
    if (info.update || info.startup || info.onboarding || (s.kind === "claude" && info.login && !s.native))
      return { ...s, ...info, messages: [] };
    const limit = expanded ? 1000 : 100;
    const timing = {};
    const pane = s.status === "terminal" ? [] : paneMessages(text, s.kind, limit, timing);
    const native =
      s.status === "terminal" ? [] : await transcript(topic.workspaceRoot, s, pane, expanded).catch(() => []);
    const visible =
      !s.native && !s.scrollback && s.kind === "codex" && s.status !== "terminal" && !info.login
        ? remember(s, pane, sequence)
        : pane;
    const merged = chatMessages(native, text, s.kind, native.length ? pane : visible, limit);
    const working = s.status === "working" || !!info.approval || timing.startedAt != null;
    const messages = groupActivity(merged, working, {
      startedAt: timing.startedAt,
      waitForFinal: s.kind === "codex" && s.status !== "done",
    });
    return {
      ...s,
      ...info,
      messages,
      // CLI startup banners alone can fill the terminal scrollback.
      more: messages.length > 0 && !!(native.length || s.scrollback || messages.some((m) => m.partial)),
    };
  }
  async function history(id) {
    const { messages } = await view(id, true);
    return { messages };
  }
  const choosing = new Set();
  const confirmed = new Map();
  const permissions = sessionPermissions(inspect, call);
  async function permission(id, mode, expected, canSubmit = () => true) {
    if (choosing.has(id)) throw Error("正在处理当前会话，请稍候。");
    choosing.add(id);
    try {
      return await permissions.change(id, mode, expected, canSubmit);
    } finally {
      choosing.delete(id);
    }
  }
  async function decideTool(id, stamp, decision, canSubmit = () => true) {
    if (decision !== "allowOnce" && decision !== "cancel") throw Error("无效的工具授权选项");
    if (choosing.has(id)) throw Error("正在提交选择，请稍候。");
    choosing.add(id);
    try {
      const { s, info } = await inspect(id, true);
      const request = info.approval;
      if (!request?.interactive || info.stamp !== stamp || confirmed.get(id) === request.key || !canSubmit())
        throw Error("工具请求已变化或已处理，请重新核对。");
      const index = decision === "allowOnce" ? 0 : 1;
      if (request.cursor !== index) {
        await call(["agent", "send-keys", s.label, index ? "down" : "up"]);
        await delay(150);
        const next = (await inspect(id, true)).info.approval;
        if (!next?.interactive || next.cursor !== index || next.key !== request.key || !canSubmit())
          throw Error("工具请求或选项已变化，未提交，请重新核对。");
      }
      // An uncertain delivery must not cause a second Enter on another dialog.
      if (confirmed.size >= 64) confirmed.delete(confirmed.keys().next().value);
      confirmed.set(id, request.key);
      await call(["agent", "send-keys", s.label, "enter"]);
    } finally {
      choosing.delete(id);
    }
  }
  async function chooseStartup(s, info, index, canSubmit) {
    if (!canSubmit()) throw Error("会话控制权已变化，请重新核对。");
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
        menu.version !== startup.version ||
        menu.cursor !== index ||
        menu.folder !== startup.folder ||
        menu.repository !== startup.repository ||
        next.info.choices[index] !== info.choices[index]
      )
        throw Error("问题或选项已变化，请重新核对。");
    }
    if (!canSubmit()) throw Error("会话控制权已变化，请重新核对。");
    if (confirmed.size >= 64) confirmed.delete(confirmed.keys().next().value);
    confirmed.set(s.id, stamp);
    const updating = startup.kind === "update" && index === 0;
    if (updating) {
      if (updates.size >= 64) updates.delete(updates.keys().next().value);
      updates.set(s.id, { label: s.label, pane: s.pane, until: Date.now() + 10 * 60_000 });
    }
    try {
      return await call(["agent", "send-keys", s.label, "enter"]);
    } catch (error) {
      if (updating) updates.delete(s.id);
      throw error;
    }
  }
  async function restartCodex(id, stamp, automatic, canSubmit = () => true) {
    if (choosing.has(id)) throw Error("会话正在处理，请稍候。");
    choosing.add(id);
    try {
      const { s, info } = await inspect(id, true);
      if (info.update !== "restart" || stamp !== info.stamp || (automatic && !info.autoRestart) || !canSubmit())
        throw Error("会话已变化，请重新核对更新结果。");
      updates.delete(id);
      const { process_info: processInfo } = await call(["pane", "process-info", "--pane", s.pane]);
      const foreground = processInfo?.foreground_processes;
      if (foreground?.length !== 1 || !/^(pwsh|powershell)(\.exe)?$/i.test(path.basename(foreground[0].argv0 || "")))
        throw Error("终端尚未返回 PowerShell，请在终端核对。");
      const next = await inspect(id, true);
      if (next.info.update !== "restart" || next.info.stamp !== stamp || !canSubmit())
        throw Error("终端已变化，未启动 Codex。");
      startingAgain.add(id);
      permissions.forget(id);
      // The old version's approval layout is no longer verified for this pane.
      restarted.add(id);
      try {
        await startAgent("codex", s.label, s.pane);
      } catch {
        const late = await current(id).catch(() => null);
        if (!late || late.label !== s.label || late.pane !== s.pane || late.status === "terminal")
          throw Error("未能确认 Codex 已启动，请查看终端后重试。");
      }
    } finally {
      startingAgain.delete(id);
      choosing.delete(id);
    }
  }
  async function send(id, text, stamp, index, canSubmit = () => true, expectedLabel) {
    if (choosing.has(id)) throw Error("正在处理当前会话，请稍候。");
    const { s, info } = await inspect(id, true);
    if (expectedLabel !== undefined && expectedLabel !== s.label) throw Error("会话已变化，请重新核对接收人。");
    if (index != null) {
      if (!Number.isInteger(index) || !info.choices[index] || stamp !== info.stamp)
        throw Error("问题已变化，请在终端重新核对。");
      if (info.startup) {
        if (choosing.has(id)) throw Error("正在提交选择，请稍候。");
        choosing.add(id);
        try {
          return await chooseStartup(s, info, index, canSubmit);
        } finally {
          choosing.delete(id);
        }
      }
      return call(["agent", "send-keys", s.label, String(index + 1)]);
    }
    if (!s.ready || info.blocked) throw Error("当前不能发送普通消息，请查看原始终端。");
    if (typeof text !== "string" || !text.trim() || text.includes("\0") || text.length > 12000)
      throw Error("请输入 1～12000 字符。");
    if (!canSubmit()) throw Error("会话控制权已变化，请重新核对。");
    if (text.trimStart().startsWith("/")) permissions.forget(id);
    await call(["agent", "prompt", s.label, text]);
  }
  async function attach(id, cols, rows, emit) {
    const session = await current(id);
    permissions.forget(id);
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
    const key = paneKey(session);
    if (!session.scrollback) emit({ capture: { key, screens: screens.get(key)?.items ?? [] } });
    screens.delete(key);
    // Herdr turns a scroll into arrow keys in alternate-screen programs.
    // Verify real scrollback before scrolling and share that check across a
    // wheel burst. Typing, resizing or detaching cancels any pending movement.
    let pending = 0;
    let checking;
    let scrollable = false;
    let checkedUntil = 0;
    function flushScroll() {
      const delta = pending;
      pending = 0;
      if (stopped || !delta || proc.stdin.writableLength > 1024 * 1024) return;
      if (!scrollable) return emit({ localScroll: delta });
      const cmd = {
        type: "terminal.scroll",
        direction: delta < 0 ? "up" : "down",
        lines: Math.min(65535, Math.abs(delta)),
      };
      proc.stdin.write(JSON.stringify(cmd) + "\n");
    }
    function scroll(delta) {
      pending += delta;
      if (checking) return;
      if (Date.now() < checkedUntil) return flushScroll();
      const probe = current(id);
      checking = probe;
      probe
        .catch(() => null)
        .then((pane) => {
          if (checking !== probe || stopped) return;
          checking = undefined;
          scrollable = !!pane?.scrollback;
          checkedUntil = Date.now() + 350;
          flushScroll();
        });
    }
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
        if (Number.isSafeInteger(data.scroll) && data.scroll) return scroll(data.scroll);
        pending = 0;
        checking = undefined;
        checkedUntil = 0;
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
    history,
    permission,
    restartCodex,
    decideTool,
    send,
    attach,
    async close(id, label) {
      const s = await current(id);
      if (s.label !== label) throw Error("会话已变化，请刷新后重试。");
      await call(["pane", "close", s.pane]);
      screens.delete(paneKey(s));
      updates.delete(id);
      restarted.delete(id);
    },
  };
}
module.exports = { createHost, describe, sessionName, screenInfo };
