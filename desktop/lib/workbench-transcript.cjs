const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { glob } = require("node:fs/promises");
const cache = new Map();

// Keep terminal parsing separate from input handling. This is display-only,
// bounded to the selected pane, and never used to locate a file or send keys.
function paneMessages(text, kind) {
  if (!["codex", "claude"].includes(kind)) return [];
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd());
  const menu = lines.findLastIndex(
    (line, i) =>
      /^\s*[>❯›→]?\s*1[.)]\s+/.test(line) &&
      /^\s*[>❯›→]?\s*2[.)]\s+/.test(lines[i + 1]) &&
      lines.slice(i, i + 9).some((item) => /^\s*[>❯›→]\s*\d[.)]\s+/.test(item)),
  );
  if (menu >= 0 && !lines.slice(menu + 1).some((line) => /^[•●]\s|^[›❯]\s+(?!\d[.)])/.test(line)))
    lines.length = menu;
  const separator = /^\s*[─━╌]{5,}\s*$/u;
  const user = kind === "codex" ? /^›(?:\s+(.*))?$/u : /^❯(?:\s+(.*))?$/u;
  const assistant = kind === "codex" ? /^•\s+(.*)$/u : /^●\s+(.*)$/u;
  // The editable prompt uses the same glyph as a submitted message. Exclude
  // the entire composer, even when it contains an unsent multiline draft.
  let end = lines.length;
  const lastPrompt = lines.findLastIndex((line) => user.test(line));
  if (lastPrompt >= 0) {
    const before = lines.slice(0, lastPrompt).findLastIndex((line) => line);
    const after = lines.slice(lastPrompt + 1);
    const hasReply = after.some((line) => assistant.test(line) || /^■/.test(line));
    if (separator.test(lines[before]) && !hasReply) end = before;
    else if (/^[›❯]\s*(?:Ask Codex to do anything|Try ".+"|$)/.test(lines[lastPrompt]) && !hasReply)
      end = lastPrompt;
  }
  const messages = [];
  let block;
  function flush() {
    if (!block) return;
    const body = block.lines.join("\n").trimEnd();
    if (body) messages.push({ role: block.role, text: body, ...(block.partial ? { partial: true } : {}) });
    block = undefined;
  }
  for (const line of lines.slice(0, end)) {
    const question = line.match(user);
    const reply = line.match(assistant);
    const failure =
      line.match(/^■\s+(.+)/) ??
      line.match(
        /^\s*(?:[✻✽✶✳✢✱✴✹✷✸✦✺✲✵✧✼*⎿]\s*)?((?:Connection refused|API Error|Invalid API key|Error:|unexpected status|Your access token could not be refreshed|There's an issue with the selected model).*)/i,
      );
    if (question || reply || failure) {
      flush();
      const body = (question ?? reply ?? failure)[1] || "";
      if (!body) continue;
      let role = question ? "user" : failure ? "error" : "assistant";
      if (reply && /^(?:API Error|Invalid API key|Connection refused)/i.test(body)) role = "error";
      if (
        reply &&
        /^(?:Ran |Explored$|Edited |Called |Read\(|Bash\(|Write\(|Edit\(|Search\(|Grep\()/.test(body)
      )
        role = "tool";
      if (reply && /^(?:Working|Thinking|Running)\b.*esc to interrupt/i.test(body)) continue;
      block = { role, lines: [body] };
    } else if (block) {
      if (!line) {
        if (block.lines.at(-1)) block.lines.push("");
      } else if (
        kind === "codex" &&
        block.role === "user" &&
        block.lines.at(-1) === "" &&
        /^  \S/.test(line) &&
        !separator.test(line)
      ) {
        // Codex pins the question while the first line of a long reply scrolls
        // off its alternate screen. The first surviving body paragraph no
        // longer has an assistant bullet. Never attach it to the pinned user.
        flush();
        block = { role: "assistant", lines: [line.slice(2)], partial: true };
      } else if (
        separator.test(line) ||
        (kind === "claude" && block.role === "user" && /^\s+Thought for (?:\d+[hms]\s*)+$/.test(line)) ||
        /^(?:\S|\s*[└│⎿╰]|\s*← for agents|\s*\? for shortcuts)|esc to interrupt|· f2 to view/.test(line)
      ) {
        flush();
      } else if (block.role !== "tool") {
        block.lines.push(line.replace(/^ {1,2}/, ""));
      }
    }
  }
  flush();
  return messages.slice(-100);
}

function chatMessages(native, text, kind, pane = paneMessages(text, kind)) {
  if (!native.length) return pane;
  if (pane.at(-1)?.role === "error" && native.at(-1)?.text === pane.at(-1).text)
    return [...native.slice(0, -1), pane.at(-1)];
  // Native logs can trail the TUI during streaming. Only extend a matching
  // tail, keeping native formatting and avoiding a duplicate completed turn.
  const lastUser = native.findLastIndex((m) => m.role === "user");
  const lastReply = native.slice(lastUser + 1).findLast((m) => m.role === "assistant");
  const replyIndex =
    lastReply && pane.findLastIndex((m) => m.role === "assistant" && m.text === lastReply.text);
  if (replyIndex >= 0) {
    const extra = pane.slice(replyIndex + 1).filter((m) => m.role !== "tool");
    return [...native, ...extra].slice(-100);
  }
  const anchor = pane.findLastIndex((m) => m.role === "user" && m.text === native[lastUser]?.text);
  if (anchor >= 0) {
    const next = pane.findIndex((m, i) => i > anchor && m.role === "user");
    if (!lastReply || next >= 0) {
      const extra = pane.slice(lastReply ? next : anchor + 1).filter((m) => m.role !== "tool");
      return [...native, ...extra].slice(-100);
    }
  }
  return pane.at(-1)?.role === "error" ? [...native, pane.at(-1)] : native;
}

function decode(lines, kind, publicOnly = false) {
  const messages = [];
  const events = [];
  const completed = [];
  for (const line of lines.split("\n")) {
    // Inferred sessions may only contribute public events, never model inputs.
    if (publicOnly && !/"type"\s*:\s*"event_msg"/.test(line.slice(0, 256))) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const data = kind === "codex" ? row?.payload : row?.message;
    if (!data || row.isSidechain || row.isMeta) continue;
    // Claude's api-request-blob mirrors a turn, including its message.role.
    // Filter by event type so two genuine identical prompts remain distinct.
    if (kind === "claude" && row.type != null && !["user", "assistant"].includes(row.type)) continue;
    if (kind === "codex" && row.type === "event_msg") {
      const item = data.item;
      if (
        data.type === "item_completed" &&
        ["AgentMessage", "UserMessage"].includes(item?.type) &&
        Array.isArray(item.content)
      ) {
        const text = item.content
          .filter((b) => ["text", "Text"].includes(b?.type) && typeof b.text === "string")
          .map((b) => b.text)
          .join("\n");
        if (text && item.phase !== "commentary")
          completed.push({ role: item.type === "UserMessage" ? "user" : "assistant", text });
      }
      if (["user_message", "agent_message"].includes(data.type) && typeof data.message === "string")
        events.push({ role: data.type === "user_message" ? "user" : "assistant", text: data.message });
      continue;
    }
    if (publicOnly) continue;
    if (kind === "codex" && row.type !== "response_item") continue;
    if (data.type === "function_call") {
      if (typeof data.name === "string") {
        const tool = { role: "tool", text: data.name };
        messages.push(tool);
        events.push(tool);
      }
      continue;
    }
    if (!["assistant", "user"].includes(data.role)) continue;
    const blocks = Array.isArray(data.content) ? data.content : [{ text: data.content }];
    for (const b of blocks) {
      if (b?.type === "tool_use") messages.push({ role: "tool", text: b.name });
      else if (
        typeof b?.text === "string" &&
        !/^<(environment_context|permissions instructions|system-reminder)|^# AGENTS\.md instructions/.test(
          b.text,
        )
      )
        messages.push({ role: data.role, text: b.text });
    }
  }
  // Codex also stores copies of the visible events in response_item alongside
  // injected context. Prefer the public event stream when available.
  if (completed.length) return completed.slice(-100);
  return (events.some((m) => m.role !== "tool") ? events : messages).slice(-100);
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");

async function readRange(f, size, start = 0) {
  const { buffer, bytesRead } = await f.read(Buffer.alloc(size), 0, size, start);
  return buffer.toString("utf8", 0, bytesRead);
}
// This index only supplies a candidate ID. Neither the newest file nor a
// matching question alone is sufficient to display another turn.
let historyLookup;
async function candidateId(prompt) {
  const file = path.join(codexHome(), "history.jsonl");
  const f = await fs.open(file, "r");
  try {
    const { size, mtimeMs } = await f.stat();
    const key = JSON.stringify([file, size, mtimeMs, prompt]);
    if (historyLookup?.key === key) return historyLookup.id;
    const len = Math.min(size, 512 * 1024);
    const lines = await readRange(f, len, size - len);
    const ids = new Set();
    const needle = JSON.stringify(prompt).slice(1, -1);
    for (const line of lines.split("\n")) {
      if (!line.includes(needle)) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof row?.text === "string" && row.text.trim() === prompt && uuid.test(row.session_id))
        ids.add(row.session_id);
    }
    const id = ids.size === 1 ? [...ids][0] : undefined;
    historyLookup = { key, id };
    return id;
  } finally {
    await f.close();
  }
}

function matchesReply(answer, visible) {
  const normalize = (text) => text.normalize("NFKC").replace(/[\s`*_#|•─━-]/gu, "");
  const body = normalize(answer);
  const fragment = normalize(visible);
  if (fragment.length >= 12 && body === fragment) return true;
  const parts = new Set(
    visible
      .split("\n")
      .map(normalize)
      .filter((x) => x.length >= 12),
  );
  if (parts.size < 2) return false;
  let offset = 0;
  for (const part of parts) {
    const start = body.indexOf(part, offset);
    if (start < 0) return false;
    offset = start + part.length;
  }
  return true;
}

async function transcript(root, s, pane = []) {
  if (!["claude", "codex"].includes(s.kind)) return [];
  if (s.native) return uuid.test(s.native) ? loadRecord(root, s, false) : [];
  if (s.kind !== "codex") return [];
  const pos = pane.findLastIndex((m) => m.role === "user");
  const reply = pane.slice(pos + 1).findLast((m) => m.role === "assistant");
  if (pos < 0 || !reply) return [];
  const prompt = pane[pos].text.trim();
  const native = await candidateId(prompt);
  if (!native) return [];
  const record = await loadRecord(root, { ...s, native }, true);
  const i = record.findLastIndex((m) => m.role === "user");
  const answer = record.at(-1);
  if (
    record[i]?.text.trim() !== prompt ||
    answer?.role !== "assistant" ||
    !matchesReply(answer.text, reply.text)
  )
    return [];
  return record;
}

async function loadRecord(root, s, inferred) {
  const key = JSON.stringify([root, s.id, s.kind, s.native, inferred, codexHome()]);
  const last = cache.get(key);
  if (last && last.next > Date.now()) return last.messages;
  let file = last?.file;
  if (!file) {
    if (s.kind === "claude") {
      const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
      file = path.join(base, "projects", root.replace(/[^a-z0-9]/gi, "-"), s.native + ".jsonl");
    } else {
      const base = codexHome();
      // UUIDv7 carries the creation timestamp. Look only at its local and UTC dates.
      const when = new Date(parseInt(s.native.replaceAll("-", "").slice(0, 12), 16));
      const days = [when, new Date(+when - when.getTimezoneOffset() * 60000)];
      for (const day of days) {
        const dir = path.join(base, "sessions", ...day.toISOString().slice(0, 10).split("-"));
        for await (const match of glob("rollout-*-" + s.native + ".jsonl", { cwd: dir }))
          file = path.join(dir, match);
        if (file) break;
      }
    }
  }
  let messages = [],
    mtime;
  if (file) {
    const f = await fs.open(file, "r");
    try {
      const stat = await f.stat();
      mtime = stat.mtimeMs;
      if (last?.mtime === mtime) messages = last.messages;
      else {
        if (inferred) {
          const header = JSON.parse((await readRange(f, Math.min(stat.size, 128 * 1024))).split("\n", 1)[0]);
          const meta = header.payload;
          if (
            header.type !== "session_meta" ||
            meta?.id !== s.native ||
            meta.originator !== "codex-tui" ||
            !meta.cwd ||
            path.relative(root, meta.cwd) !== ""
          )
            return [];
        }
        const len = Math.min(stat.size, s.kind === "codex" ? 4 * 1024 * 1024 : 512 * 1024);
        messages = decode(await readRange(f, len, stat.size - len), s.kind, inferred);
      }
    } finally {
      await f.close();
    }
  }
  if (cache.size >= 12) cache.delete(cache.keys().next().value);
  cache.set(key, { messages, file, mtime, next: Date.now() + (file ? 800 : 10000) });
  return messages;
}
module.exports = { transcript, decode, paneMessages, chatMessages };
