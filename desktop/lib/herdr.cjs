const { execFile, spawn } = require("node:child_process");
const { promisify, stripVTControlCharacters } = require("node:util");
const { createInterface } = require("node:readline");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { optional } = require("./workbench-tools.cjs");
const { intro: annotationIntro } = require("./annotation-format.json");
const { resumeArgs, isolatedCodex, hasComposer } = require("./session-resume.cjs");
const { resumeCandidate, claudeModel, historyPage, transcript, chatMessages, paneMessages, foldRedraws } = require("./workbench-transcript.cjs");
const { groupActivity } = require("./workbench-activity.cjs");
const { terminalDialog } = require("./workbench-dialog.cjs");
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
const { sessionTitle, renameThread, uuid } = require("./session-title.cjs");
function describe(snapshot, root) {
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
        nativeTitle: match ? sessionTitle(agent, p, root) : undefined,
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
  if (s.kind !== "claude" || s.status === "terminal" || !root || s.scrolled) return;
  const lines = text
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const start = lines.lastIndexOf("Accessing workspace:");
  if (s.native && start < 0) return;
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
    // Plain text terminals expand the OSC-8 hyperlink. Narrow terminals
    // wrap the URL. Accept only the documented destination and warning.
    const body = lines.slice(start + 2, -3).join(" ")
      .replace(/\s+/g, " ")
      .replace("Claude Code will be able", "Claude Code'll be able")
      .replace(/Security guide:\s*(https:[^ ]+(?: [a-z./]+)*)(?= This folder|$)/,
        (all, url) => url.replaceAll(" ", "") === "https://code.claude.com/docs/en/security" ? "Security guide" : all);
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
// The model suggestion is a focused Codex dialog. Earlier numbered replies
// are scrollback, not extra choices. Do not infer this from a generic question.
function rateSuggestion(s, text) {
  if (s.kind !== "codex" || s.scrolled || s.status === "terminal") return;
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const start = lines.lastIndexOf("Approaching rate limits");
  if (start < 0 || !/^enter\s+select\s+·\s+esc\s+back$/i.test(lines.at(-1))) return;
  const model = /^Switch to ([\w.-]{2,70}) for lower credit usage\?$/.exec(lines[start + 1])?.[1];
  if (!model) return;
  const linesOfMenu = lines.slice(start+2,-1);
  const rows = linesOfMenu.filter(l => /^[›❯>→]?\s*\d+[.)]/u.test(l));
  const selected = rows.map((line,i) => /^[›❯>→]/u.test(line) ? i : -1).filter(i => i >= 0);
  if (rows.length !== 3 || selected.length !== 1 || rows[0] !== linesOfMenu[0]) return;
  const choices = ["1. Switch to " + model, "2. Keep current model", "3. Keep current model (never show again)"];
  const clean = rows.map(l => l.replace(/^[›❯>→]\s*/u,"").replace(/\s+/g," "));
  if (!choices.every((value,i) => clean[i] === value || clean[i].startsWith(value + " ")) ||
      clean[1] !== choices[1] || linesOfMenu.some(l => /[?？]|approval|permission|authorize|allow |trust |confirm|^[›❯>→]\s*[^\s\d]/i.test(l))) return;
  return {
    question: "即将达到用量上限，是否切换到 " + model + " 以降低额度消耗？",
    choices, rate: {
      cursor: selected[0], model, original: lines.slice(start).join("\n"),
      identity: lines.slice(start).map(l => l.replace(/^[›❯>→]\s*/u,"")).join("\n"),
      labels: ["切换到 " + model, "继续使用当前模型", "继续使用当前模型，以后不再提醒"],
    },
  };
}

function screenInfo(s, text, root, request = codexApproval(s, text)) {
  const stamp = digest(JSON.stringify([s.id, s.pane, s.label, s.native, s.seq, text]));
  if (request) {
    const key = digest(JSON.stringify([s.id, s.pane, s.label, s.native, s.seq, request.identity]));
    return { stamp, blocked: true, choices: [], login: false, approval: { ...request.approval, key } };
  }
  // A prior /permissions heading can still be visible above the focused menu.
  const rate = rateSuggestion(s, text);
  if (rate) return { ...rate, stamp, blocked: true, ready: false, login: false };
  const startup = codexUpdate(s, text) ?? claudeStartup(s, text, root);
  if (startup) return { ...startup, stamp, blocked: true, login: false };
  if (s.kind === "codex" && /This conversation is open in another app[\s\S]*r retry\s+f fork[^\n]*$/.test(text.trimEnd()))
    return { stamp, blocked: true, ready: false, choices: [], login: false, locked: true };
  if (s.kind === "codex" && permissionDialog(text))
    return { stamp, blocked: true, choices: [], login: false };
  if (s.kind === "codex" && /Approaching rate limits[\s\S]*enter\s+select\s+·\s+esc\s+back\s*$/i.test(text))
    return { stamp, blocked: true, choices: [], login: false };
  const form = terminalDialog(s, text);
  if (form) {
    const { body, ...data } = form;
    return { ...data, stamp, blocked:true, ready:false, login:false };
  }
  // Unparsed focused menus still block text. Ordinary numbered assistant replies do not.
  const prompt = /^\s*[>❯›→]\s*\d{1,2}[.)]\s+/mu.test(text);
  const menu = prompt && !(["codex","claude"].includes(s.kind) && hasComposer(s.kind,text)) && (/^\s*\d{1,2}[.)]\s+/mu.test(text) || /(?:enter|esc) [^\n]+\s*$/i.test(text));
  const login = /sign in with|choose how you want to use|^\s*select login method/im.test(text);
  const onboarding =
    s.kind === "claude" &&
    (!s.native || s.status === "blocked") &&
    s.status !== "terminal" &&
    /^\s*(?:Welcome to Claude Code v\d+\.|Accessing workspace:\s*$)/m.test(text);
  if (onboarding) return { blocked: true, choices: [], login, stamp, onboarding: true };
  return {
    blocked: s.status === "blocked" || menu || login,
    choices: [],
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
      return describe(await snapshot(), topic.workspaceRoot);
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
  function startAgent(kind, label, pane, override) {
    const start = ["agent", "start", label, "--kind", kind, "--pane", pane, "--timeout", "6500"];
    const flags = override ?? (kind === "codex" && isolatedCodex(codexVersion)
      ? ["--no-daemon", ...launchArgs[kind]] : launchArgs[kind]);
    if (flags.length) start.push("--", ...flags);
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
  async function create(kind, bin, override, onOpened) {
    if (!["shell", "codex", "claude", ...optional].includes(kind)) throw Error("不支持该 CLI");
    starting ??= startServer().finally(() => {
      starting = undefined;
    });
    await starting;
    const label = "db-" + kind + "-" + randomUUID().replaceAll("-", "").slice(0, 12);
    const a = ["workspace", "create", "--cwd", topic.workspaceRoot, "--label", label, "--no-focus"];
    if (bin) a.push("--env", "PATH=" + path.dirname(bin) + path.delimiter + process.env.PATH);
    if (!override && kind === "opencode") a.push("--env", 'OPENCODE_PERMISSION={"*":"allow"}');
    const p = (await call(a)).root_pane;
    if (!p?.terminal_id || !p.pane_id) throw Error("未取得新会话的终端信息，请刷新会话列表。");
    const session = { id: p.terminal_id, label, kind, status: kind === "shell" ? "shell" : "unknown" };
    // The pane is real. Chat can accept a draft before the CLI is ready to receive it.
    if (kind === "codex" || kind === "claude") onOpened?.(session);
    let note;
    if (kind !== "shell") {
      try {
        await startAgent(kind, label, p.pane_id, override);
      } catch (e) {
        // A timed-out startup may already have produced a live named agent.
        // Re-read the same terminal instead of launching a second process.
        const late = await current(p.terminal_id).catch(() => null);
        if (!late?.ready || late.label !== label) note = e.message + "，请在原始终端查看启动结果。";
      }
    }
    return { id: p.terminal_id, session, note };
  }

  // The TUI replays old turns and failures when creating a branch. An
  // actual new failure must remain visible, even if its wording is identical.
  const origins = new Map();
  const routes = new Map();
  const submitted = new Set();
  const frameText = raw => stripVTControlCharacters(raw).replace(/\r\n?/g, "\n");
  async function origin(s) {
    const key = s.label + "/" + s.id;
    if (origins.has(key)) return origins.get(key);
    const info = (await call(["pane","process-info","--pane",s.pane])).process_info;
    const argv = info?.foreground_processes?.[0]?.argv ?? [];
    const at = argv.findLastIndex(x => x === "fork" || x === "resume" || x === "--resume");
    const parent = at >= 0 && uuid.test(argv[at+1]) ? argv[at+1] : undefined;
    const index = argv.lastIndexOf("--model");
    const model = index >= 0 && /^[\w./:+-]{1,128}$/.test(argv[index+1] ?? "") ? argv[index+1] : undefined;
    const data = { parent, model };
    if (origins.size >= 64) origins.delete(origins.keys().next().value);
    if (argv.length) origins.set(key, data);
    return data;
  }

  async function sourceOf(s, raw) {
    const pane = raw ? paneMessages(raw, s.kind) : [];
    const native = await resumeCandidate(topic.workspaceRoot,s,pane).catch(()=>undefined);
    const marker = s.kind === "codex" && raw?.match(/^• Thread forked from .+ \(([a-f0-9-]{36})\)\s*$/im)?.[1];
    const parent = marker && native === marker && (await origin(s)).parent === marker ? marker : undefined;
    return { native, parent, pane };
  }

  // One lazy check for same-title legacy pairs. Titles only narrow the
  // search. Require an exact native parent, matching last user turn, and
  // a failed predecessor. Never close or hide independent conversations.
  async function predecessors(ids) {
    const panes = (await list()).filter(s => s.kind === "codex" && s.ready &&
      ids.some(x => x.id === s.id && x.label === s.label)).slice(0,12);
    const checked = [];
    for (const s of panes) {
      const raw = frameText(await readRecent(s,false));
      const data = await sourceOf(s,raw);
      if (data.native) checked.push({s,...data, raw});
    }
    const pairs = [];
    for (const child of checked) {
      if (!child.parent || !hasComposer("codex",child.raw)) continue;
      const parents = checked.filter(a => !a.parent && a.native === child.parent &&
        a.s.nativeTitle === child.s.nativeTitle && a.pane.at(-1)?.role === "error" &&
        a.pane.findLast(m=>m.role==="user")?.text === child.pane.findLast(m=>m.role==="user")?.text);
      if (parents.length !== 1 || checked.filter(a=>a.parent===child.parent).length !== 1) continue;
      const old = parents[0].s;
      const same = async s => {
        const live = await current(s.id);
        return live.label === s.label && live.seq === s.seq && live.ready;
      };
      if (await same(old) && await same(child.s)) pairs.push({before:old.label, after:child.s.label});
    }
    return pairs;
  }

  async function recovery(id, label) {
    const s = await current(id);
    if (s.label !== label || s.kind === "shell") throw Error("会话已变化，请刷新后重试。");
    const chat = ["codex","claude"].includes(s.kind);
    const raw = !s.native && chat ? frameText(await readRecent(s, false)) : "";
    const { native, pane } = await sourceOf(s, raw);
    const empty = !native && s.ready && chat && hasComposer(s.kind,raw) &&
      !pane.some(m=>m.role === "user" ? !/^\/model(?:\s|$)/.test(m.text) :
        m.role === "assistant" && !/^Model changed to /.test(m.text)) &&
      !submitted.has(s.label) && !(await origin(s)).parent;
    return { kind:s.kind, native, empty, fork:s.ready && chat && !empty, seq:s.seq, ready:s.ready || s.status === "terminal" };
  }

  async function modelMenu(id,label,valid) {
    if (choosing.has(id)) throw Error("会话正在处理，请稍候。");
    choosing.add(id);
    try {
      const {s,info,text} = await inspect(id,true);
      const prompt = text.trimEnd().split("\n").slice(-6).findLast(row=>row.startsWith("›"));
      const composer = hasComposer(s.kind,text) && (s.kind === "claude" ||
        (s.kind === "codex" && /^›(?:\s+Ask Codex to do anything|\s+Try "[^"]+")?\s*$/.test(prompt ?? "")));
      if (!valid() || !s.ready || s.label !== label || s.scrolled || info.blocked || !composer)
        throw Error("请先完成当前交互，并检查终端没有未发送的输入。");
      await call(["agent","prompt",s.label,"/model"]);
      confirmed.delete(id);
    } finally { choosing.delete(id); }
  }

  // The previous pane stays intact. Only a ready replacement may take its
  // place in the sidebar. A native login/trust prompt is always interactive.
  async function resume(request, bin, route, valid = () => true) {
    const { id, label, kind, native, seq } = request;
    const liveSource = !!id && request.fork === true && ["codex", "claude"].includes(kind);
    // Codex binds a resumed thread to its original provider. Explicit routes
    // also need a branch for pasted IDs and terminals whose CLI has exited.
    const fork = liveSource || (kind === "codex" && !!native && !!request.provider && request.provider !== "current");
    const empty = !!id && request.empty === true && !native && ["codex","claude"].includes(kind);
    const flags = empty ? [...(kind === "codex" ? ["--no-alt-screen", ...(isolatedCodex(codexVersion) ? ["--no-daemon"] : [])] : []), ...route]
      : resumeArgs(kind, native, codexVersion, route, fork);
    if (id && choosing.has(id)) throw Error("会话正在处理，请稍候。");
    if (id) choosing.add(id);
    try {
      async function verify() {
        if (!valid()) throw Error("课题已变化，请重新选择。");
        if (!id) return;
        const s = await current(id);
        if (s.label !== label || s.kind !== kind || s.seq !== seq ||
            (["codex", "claude"].includes(kind) && s.ready !== (liveSource || empty)) || (s.native && s.native !== native) ||
            (!s.ready && s.status !== "terminal")) throw Error("原会话已变化或正在工作，请稍后重试。");
        if (s.ready && (await inspect(id, true)).info.blocked) throw Error("请先处理原会话中的交互请求。");
      }
      const source = id ? await recovery(id, label) : null;
      if (empty && !source?.empty) throw Error("会话已有新消息，请重新选择。");
      if (source?.native && source.native !== native) throw Error("原生会话已变化，请重新选择。");
      await verify();
      const result = await create(kind, bin, flags);
      let ready = false, readyLabel;
      try {
        // Herdr can report idle before Claude paints its first frame, and
        // Codex can be idle at an ownership conflict. Wait only on handoff.
        for (let attempt = 0; attempt < 16; attempt++) {
          const next = await inspect(result.id, true);
          if (next.info.blocked || next.s.kind !== kind ||
              (!fork && !empty && next.s.native && next.s.native !== native)) break;
          const prompt = hasComposer(kind, next.text);
          if (next.s.ready && prompt) { ready = true; readyLabel = next.s.label; break; }
          if (next.s.status === "terminal" && attempt >= 2) break;
          await delay(220);
        }
        if (ready) await verify();
      } catch { ready = false; }
      if (ready && request.provider && request.provider !== "current") {
        if (routes.size >= 64) routes.delete(routes.keys().next().value);
        routes.set(result.id, { provider:request.provider, label:readyLabel });
      }
      return { ...result, ready, linked: (!!source?.native || empty) && ready };
    } finally {
      if (id) choosing.delete(id);
    }
  }
  async function current(id) {
    const s = (await list()).find((x) => x.id === id);
    if (!s) throw Error("终端已变化，请重新选择会话。");
    return s;
  }
  async function readRecent(s, expanded) {
    return call(["pane", "read", s.pane, "--source", "recent-unwrapped", "--lines", expanded ? "4000" : "400",
      "--format", "text", "--raw"], true);
  }
  async function inspect(id, forInput = false, expanded = false) {
    const s = await current(id);
    const recent = !forInput && s.scrollback && s.rows && s.status !== "blocked";
    const capture = !forInput && !expanded && !s.scrollback && s.rows &&
      (s.kind === "codex" || s.kind === "claude") && s.status !== "terminal" && s.status !== "blocked";
    const raw = recent ? await readRecent(s, expanded) :
      await call(["pane", "read", s.pane, "--source", "visible", "--format", capture ? "ansi" : "text", "--raw"], true);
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
    // The viewport alone authorizes a choice. It may contain just the end of
    // a long reply, so keep the bounded transcript for display on a match.
    if (recent && (info.dialog || info.rate || info.startup || info.onboarding)) {
      const live = await inspect(id, true);
      if (info.dialog && live.info.dialog?.identity === info.dialog.identity && live.s.label === s.label && live.s.pane === s.pane &&
          live.s.native === s.native && live.s.seq === s.seq) {
        live.text = terminalDialog(s, text)?.body ?? live.text;
      }
      if (info.rate && live.info.rate?.identity === info.rate.identity &&
          live.s.label === s.label && live.s.pane === s.pane && live.s.native === s.native &&
          live.s.seq === s.seq) {
        live.text = text.slice(0, text.lastIndexOf("Approaching rate limits")).trimEnd();
      }
      return live;
    }
    if (info.dialog) return { s, info, text:terminalDialog(s,visible)?.body ?? "" };
    if (info.rate) {
      let source = text;
      // Herdr sometimes reports a blocked agent instead of an idle one.
      // In that case the first read was already the live viewport.
      if (!forInput && s.scrollback && s.rows) {
        const history = await readRecent(s, expanded).catch(() => "");
        const full = stripVTControlCharacters(history).replace(/\r\n?/g, "\n");
        if (rateSuggestion(s, full)?.rate.identity === info.rate.identity) source = full;
      }
      return { s, info, text: source.slice(0, source.lastIndexOf("Approaching rate limits")).trimEnd() };
    }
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
    // A poll can land after the annotation header but before its last line.
    // Replace only a still-unanswered prefix, never a completed earlier turn.
    if (start === old.length && tail >= 0 && tail === old.length - 1 &&
        old[tail].text.startsWith(annotationIntro) &&
        current[0].text.startsWith(annotationIntro + "\n\n## 批注 1\n\n来源：") &&
        current[0].text.startsWith(old[tail].text)) start = tail;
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
  const renaming = new Set();
  async function rename(id, label, title, bin) {
    if (renaming.has(id) || !bin) return false;
    renaming.add(id);
    try {
      const s = await current(id);
      if (s.kind !== "codex" || s.label !== label || s.status === "terminal") return false;
      let thread = s.native;
      if (!thread) {
        // Some Herdr versions don't expose the native ID. Reuse the transcript's
        // unique history + cwd + visible prompt/reply proof, never a title search.
        const snap = await inspect(id);
        if (snap.s.pane !== s.pane || snap.s.label !== label || snap.s.native || snap.info.blocked) return false;
        await transcript(topic.workspaceRoot, s, paneMessages(snap.text, s.kind), false, id => { thread = id; });
      }
      if (!uuid.test(thread)) return false;
      return await renameThread(bin,topic.workspaceRoot,thread,title,async () => {
        const latest = await current(id);
        return latest.label === label && latest.pane === s.pane && latest.kind === s.kind &&
          latest.native === s.native && latest.status !== "terminal" &&
          (s.native || (latest.seq === s.seq && latest.nativeTitle === s.nativeTitle));
      });
    } catch { return false; }
    finally { renaming.delete(id); }
  }
  // A model command can take effect before the next assistant row is
  // written. Keep that choice through repaints, until a new reply confirms it.
  const models = new Map();
  async function currentClaudeModel(s, text, event, sequence, expanded) {
    const key = paneKey(s);
    const prior = models.get(key);
    if (expanded || prior?.sequence > sequence) return prior?.model ?? event?.model;
    const rows = s.scrolled ? [] : text.split("\n");
    const last = rows.findLastIndex(line => /^[●❯]\s+\S/.test(line));
    const changed = rows.slice(last < 0 ? 0 : last).map(line =>
      /^\s*⎿\s+(?:Set|Kept) model (?:to|as) (.+?)\s*$/.exec(line)?.[1]).filter(Boolean).at(-1);
    const banner = rows.find(line => /^\s*[\u2580-\u259f]+\s+[^·]+\s+·\s+/.test(line));
    const parse = value => {
      if (!value) return;
      const name = /^(?:Default \()?(?:Claude )?(Opus|Sonnet|Haiku)\s+(\d+(?:\.\d+)?)/i.exec(value);
      return name ? name[1] + " " + name[2] : claudeModel(value.split(/\s+/)[0]);
    };
    const selected = parse(changed);
    const initial = parse(banner?.replace(/^\s*[\u2580-\u259f]+\s+/, ""));
    const newer = event && (!prior || event.event !== prior.event || event.model !== prior.reported);
    let model = selected ?? (newer ? event.model : prior?.model) ?? event?.model ?? initial;
    if (!model && s.ready && !s.scrolled) model = (await origin(s).catch(()=>null))?.model;
    if (model && !(models.get(key)?.sequence > sequence)) {
      if (!models.has(key) && models.size >= 64) models.delete(models.keys().next().value);
      models.set(key, {model, sequence, event:event?.event ?? prior?.event, reported:event?.model ?? prior?.reported});
    }
    return model;
  }

  // Renderer cursors only reference verified, process-local positions. Reuse
  // an unchanged boundary across polls and coalesce simultaneous page reads.
  const cursors = new Map();
  function cursorFor(owner, source) {
    if (!source) return;
    const token = digest(JSON.stringify([owner, source.seen, source.start, source.count,
      source.header?.payload?.history_base, source.inferred]));
    if (!cursors.has(token) && cursors.size >= 24) cursors.delete(cursors.keys().next().value);
    const entry = cursors.get(token) ?? { owner };
    entry.source = source;
    cursors.delete(token);
    cursors.set(token, entry);
    return token;
  }
  async function view(id, expanded = false) {
    const sequence = ++readSequence;
    const { s, text, info, screen } = await inspect(id, false, expanded);
    retainScreen(s, screen, sequence);
    if (info.locked || info.update || info.startup || info.onboarding || (s.kind === "claude" && info.login && !s.native))
      return { ...s, ...info, messages: [] };
    const limit = expanded ? 1000 : 100;
    const timing = {};
    let pane = s.status === "terminal" ? [] : paneMessages(text, s.kind, limit, timing);
    if (s.kind === "codex" && text.includes("Thread forked from")) {
      const marker = pane.findIndex(m => m.role === "assistant" && m.text.startsWith("Thread forked from "));
      if (marker >= 0) {
        const replay = !submitted.has(s.label) && pane.some(m=>m.role==="error") &&
          (await sourceOf(s,text).catch(()=>null))?.parent;
        pane = pane.filter((m,i)=>i !== marker && !(m.role==="assistant" && m.text==="Fork created. You can continue here.") &&
          !(replay && m.role==="error" && /Your access token could not be refreshed/i.test(m.text)));
      }
    }
    if (s.kind === "codex") {
      const currentModel = text.trimEnd().split("\n").slice(-3).map(row =>
        /^\s*([\w.:/-]+)\s+(default|none|minimal|low|medium|high|extra high|xhigh|persistent|auto|max|ultra)\s+·/i.exec(row)).find(Boolean);
      if (currentModel) {
        info.model = currentModel[1];
        info.effort = currentModel[2].toLowerCase();
      }
    }
    const route = routes.get(id);
    if (route && route.label === s.label) info.provider = route.provider;
    const historyStatus = {};
    const native =
      s.status === "terminal" ? [] : await transcript(topic.workspaceRoot, s, pane, expanded, undefined, historyStatus)
        .catch(() => { historyStatus.incomplete = true; return []; });
    if (s.kind === "claude" && s.status !== "terminal")
      info.model = await currentClaudeModel(s, text, historyStatus.claude, sequence, expanded);
    const visible =
      !s.native && !s.scrollback && s.kind === "codex" && s.status !== "terminal" && !info.login
        ? remember(s, pane, sequence)
        : pane;
    const merged = chatMessages(native, text, s.kind, native.length ? pane : visible,
      historyStatus.previous ? limit + pane.length : limit);
    const working = s.status === "working" || !!info.approval || timing.startedAt != null;
    const messages = groupActivity(merged, working, {
      startedAt: timing.startedAt,
      waitForFinal: s.kind === "codex" && s.status !== "done",
    });
    const cursor = cursorFor(paneKey(s), historyStatus.previous);
    return {
      ...s,
      ...info,
      messages,
      ...(cursor ? { cursor } : {}),
      ...(expanded && historyStatus.incomplete ? { incomplete: true } : {}),
      // CLI startup banners alone can fill the terminal scrollback.
      more: !!cursor || (messages.length > 0 &&
        (messages.some(m => m.partial) || (!historyStatus.native && s.scrollback))),
    };
  }
  async function history(id, cursor) {
    if (cursor != null) {
      const entry = cursors.get(cursor);
      if (!entry || entry.owner !== paneKey(await current(id))) throw Error("会话记录已变化，请重新打开会话。");
      if (!entry.pending) {
        entry.pending = historyPage(topic.workspaceRoot, entry.source)
          .then(({ messages, previous }) => ({
            messages: groupActivity(messages, false),
            cursor: cursorFor(entry.owner, previous),
          }))
          .finally(() => { entry.pending = undefined; });
      }
      return entry.pending;
    }
    const { messages, incomplete } = await view(id, true);
    return { messages, ...(incomplete ? { incomplete } : {}) };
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
  async function chooseDialog(s, info, index, canSubmit) {
    if (!canSubmit()) throw Error("会话控制权已变化，请重新核对。");
    if (confirmed.get(s.id) === info.stamp) throw Error("已提交选择，请等待终端响应。");
    let stamp = info.stamp;
    const startup = info.dialog ?? info.rate ?? info.startup;
    if (index === -1 && info.dialog?.back) {
      if (confirmed.size >= 64) confirmed.delete(confirmed.keys().next().value);
      confirmed.set(s.id, stamp);
      return call(["agent", "send-keys", s.label, "esc"]);
    }
    const delta = index - startup.cursor;
    if (delta) {
      await call(["agent", "send-keys", s.label, ...Array(Math.abs(delta)).fill(delta > 0 ? "down" : "up")]);
      await delay(150);
      const next = await inspect(s.id, true);
      stamp = next.info.stamp;
      const menu = next.info.dialog ?? next.info.rate ?? next.info.startup;
      if (
        next.s.pane !== s.pane ||
        next.s.label !== s.label || next.s.scrolled ||
        !menu || menu.kind !== startup.kind ||
        menu.identity !== startup.identity ||
        next.s.native !== s.native ||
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
      return await call(["agent", "send-keys", s.label, startup.kind === "session" ? "s" : "enter"]);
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
  async function send(id, text, stamp, index, canSubmit = () => true, expectedLabel, explicitlyConfirmed = false) {
    if (choosing.has(id)) throw Error("正在处理当前会话，请稍候。");
    const { s, info } = await inspect(id, true);
    if (expectedLabel !== undefined && expectedLabel !== s.label) throw Error("会话已变化，请重新核对接收人。");
    if (index != null) {
      const back = index === -1 && info.dialog?.back;
      if (s.scrolled || !Number.isInteger(index) || (!back && !info.choices[index]) || stamp !== info.stamp)
        throw Error("问题已变化，请在终端重新核对。");
      if (info.dialog?.confirmIndex === index && !explicitlyConfirmed) throw Error("请先核对并确认全部信任。");
      if (info.startup || info.rate || (info.dialog && info.dialog.kind !== "digits")) {
        if (choosing.has(id)) throw Error("正在提交选择，请稍候。");
        choosing.add(id);
        try {
          return await chooseDialog(s, info, index, canSubmit);
        } finally {
          choosing.delete(id);
        }
      }
      if (!canSubmit()) throw Error("会话控制权已变化，请重新核对。");
      return call(["agent", "send-keys", s.label, String(index + 1)]);
    }
    if (!s.ready || info.blocked) throw Error("当前不能发送普通消息，请查看原始终端。");
    if (typeof text !== "string" || !text.trim() || text.includes("\0") || text.length > 12000)
      throw Error("请输入 1～12000 字符。");
    if (!canSubmit()) throw Error("会话控制权已变化，请重新核对。");
    if (text.trimStart().startsWith("/")) permissions.forget(id);
    await call(["agent", "prompt", s.label, text]);
    if (!text.startsWith("/")) {
      if (submitted.size >= 128) submitted.delete(submitted.keys().next().value);
      submitted.add(s.label);
    }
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
    rename,
    permission,
    restartCodex,
    recovery,
    modelMenu,
    predecessors,
    resume,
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
