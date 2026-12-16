const { setTimeout: delay } = require("node:timers/promises");

const codex = ["Ask for approval", "Approve for me", "Full Access", "Read Only"];
const claude = ["bypass permissions", "auto mode", "manual mode", "accept edits", "plan mode"];

function permissionMenu(text) {
  const lines = text.trimEnd().split("\n").map((line) => line.trim());
  const start = lines.lastIndexOf("Update Model Permissions");
  if (start < 0 || !/^enter select\s+·\s+esc back$/i.test(lines.at(-1))) return;
  const modes = [];
  let cursor, current;
  for (const line of lines.slice(start + 1, -1)) {
    const row = line.match(/^(›)?\s*(\d+)\.\s+(.*)$/);
    if (!row) {
      if (/^[›❯>]/.test(line) || line.includes("(current)")) return;
      continue;
    }
    const mode = codex.find((name) => row[3] === name || row[3].startsWith(name + " "));
    if (!mode || modes.includes(mode) || Number(row[2]) !== modes.length + 1) return;
    if (row[1]) {
      if (cursor) return;
      cursor = mode;
    }
    if (row[3].slice(mode.length).trimStart().startsWith("(current)")) {
      if (current) return;
      current = mode;
    }
    modes.push(mode);
  }
  if (current && cursor && modes.length >= 2) return { modes, current, cursor };
}

function permissionDialog(text) {
  return /enter select\s+·\s+esc back\s*$/i.test(text) &&
    /Update Model Permissions|Enable full access\?|Set up the Codex agent sandbox/i.test(text);
}

function claudeMode(text) {
  const footer = text.trimEnd().split("\n").at(-1).trim().replace(/^[⏵⏸▶\s]+/u, "");
  return claude.find((m) => footer === m + " on" || footer.startsWith(m + " on "));
}

function emptyPrompt(kind, text) {
  const lines = text.trimEnd().split("\n").map((line) => line.trim()).filter(Boolean);
  const i = lines.findLastIndex((line) => /^[›❯]/.test(line));
  if (i < 0) return false;
  const tail = lines.slice(i + 1).filter((line) => !/^[─━]{4,}$/.test(line));
  if (kind === "claude") return lines[i] === "❯" && tail.length === 1 && !!claudeMode(text);
  return /^›(?:\s+Ask Codex to do anything|\s+Try "[^"]+")?$/.test(lines[i]) &&
    tail.length <= 2 && (tail.length < 2 || tail[0].includes(" · ")) && /\? for shortcuts/.test(tail.at(-1));
}

// Reading the chat must never type into a terminal. Only an explicit click may
// open /permissions. Close our own recognized menu before returning to chat.
function sessionPermissions(inspect, call) {
  const verified = new Map();
  function remember(s, current) {
    if (verified.size >= 64) verified.delete(verified.keys().next().value);
    verified.set(s.id, { label: s.label, pane: s.pane, current });
    return current;
  }
  function badge(s, text) {
    if (s.status === "terminal") return;
    if (s.kind === "claude") return claudeMode(text);
    if (s.kind !== "codex" || permissionDialog(text)) return;
    const record = verified.get(s.id);
    if (record?.label === s.label && record.pane === s.pane) return record.current;
    // The startup banner remains visible after a permission change.
    if (/^\s*>_ OpenAI Codex \(v.+\)\s*$/m.test(text) && /^\s*permissions: YOLO mode\s*$/m.test(text)
      && !/Permission selection requested:|^•|^›(?! Ask Codex to do anything| Try "|$)/m.test(text))
      return remember(s, "Full Access");
  }
  async function change(id, mode, expected, canSubmit) {
    const first = await inspect(id, true);
    const { s } = first;
    const changed = () => Error("会话或权限已变化，请重新打开权限菜单。");
    const guard = (next) => {
      if (!canSubmit() || next.s.label !== s.label || next.s.pane !== s.pane ||
          next.s.native !== s.native || next.s.scrolled || !next.s.ready) throw changed();
    };
    guard(first);
    if (first.info.blocked || !emptyPrompt(s.kind, first.text))
      throw Error("请先在终端完成当前交互或清空草稿，再切换权限。");
    const read = async () => {
      const next = await inspect(id, true);
      guard(next);
      return next;
    };
    if (s.kind === "claude") {
      const current = claudeMode(first.text);
      if (mode === undefined) return { current, modes: ["next"] };
      if (mode !== "next" || expected !== current) throw changed();
      await call(["pane", "send-text", s.pane, "\x1b[Z"], true);
      for (let i = 0; i < 4; i++) {
        await delay(140);
        const after = await read();
        const value = claudeMode(after.text);
        if (!after.info.blocked && value && value !== current) return { current: value };
      }
      throw Error("未能确认切换结果，请在终端查看权限。");
    }
    if (s.kind !== "codex" || (mode !== undefined && !codex.includes(mode))) throw changed();
    const keys = (...names) => call(["agent", "send-keys", s.label, ...names]);
    const open = async () => {
      await call(["agent", "prompt", s.label, "/permissions"]);
      for (let i = 0; i < 4; i++) {
        await delay(130);
        const menu = permissionMenu((await read()).text);
        if (menu) return menu;
      }
      throw Error("没有识别到权限菜单，请在终端查看。");
    };
    const close = async ({ current, modes }) => {
      await keys("esc");
      for (let i = 0; i < 4; i++) {
        await delay(80);
        const next = await read();
        if (!next.info.blocked && emptyPrompt(s.kind, next.text))
          return { current: remember(s, current), modes };
      }
      throw Error("请在终端核对权限菜单是否已关闭。");
    };
    verified.delete(id);
    const menu = await open();
    if (mode === undefined) return close(menu);
    if (expected !== menu.current || !menu.modes.includes(mode)) {
      await close(menu);
      throw changed();
    }
    if (mode === menu.current) return close(menu);
    const delta = menu.modes.indexOf(mode) - menu.modes.indexOf(menu.cursor);
    if (delta) {
      await keys(...Array(Math.abs(delta)).fill(delta > 0 ? "down" : "up"));
      await delay(160);
      const moved = permissionMenu((await read()).text);
      if (moved?.cursor !== mode || moved.current !== expected || moved.modes.join() !== menu.modes.join())
        throw changed();
    }
    await keys("enter");
    // Never press Enter on a follow-up dialog (full access, Windows setup, etc.).
    await delay(250);
    const after = await read();
    if (after.info.blocked || !emptyPrompt(s.kind, after.text)) return { terminal: true };
    const result = await close(await open());
    if (result.current !== mode) throw Error("CLI 尚未切换到所选权限，请在终端核对。");
    return result;
  }
  return { badge, change, forget: (id) => verified.delete(id) };
}

module.exports = { sessionPermissions, permissionDialog, permissionMenu };
