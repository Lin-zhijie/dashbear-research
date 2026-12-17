const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { glob } = require("node:fs/promises");
const { publicTurns } = require("./workbench-activity.cjs");
const { calling } = require("./workbench-approval.cjs");
const cache = new Map();

// Codex draws a rule per column. Column offsets are terminal cells, not JS
// string indices (a Chinese character usually occupies two cells).
const tableRule = /^\s*[─━]{2,}(?:\s+[─━]{2,})+\s*$/u;
function tableCells(line, rule) {
  const spans = [...rule.matchAll(/[─━]+/gu)];
  const cells = spans.map(() => "");
  let x = 0,
    col = 0;
  for (const ch of line) {
    if (col + 1 < spans.length && x >= spans[col + 1].index) col++;
    if (ch !== " " && (x < spans[col].index || x >= spans[col].index + spans[col][0].length)) {
      // Some renderers omit padding at the edges of a row.
      const parts = line.trim().split(/ {2,}/);
      return parts.length === spans.length ? parts : null;
    }
    cells[col] += ch;
    x += /[\p{Mark}\u200d]/u.test(ch)
      ? 0
      : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\p{Emoji_Presentation}\p{Script=Han}]/u.test(
            ch,
          )
        ? 2
        : 1;
  }
  return cells.map((c) => c.trim());
}

const diagramEdge = /^\s*[│┃┌┐└┘├┤┬┴┼╭╮╰╯]/u;
function startsDiagram(line, next) {
  return diagramEdge.test(line) || (/^ +\S/.test(line) && diagramEdge.test(next));
}

function restoreMarkdown(lines) {
  const out = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      rule = lines[i + 1];
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      out.push(line);
      continue;
    }
    // Codex can render diagrams without their Markdown fences. Keep indented
    // labels and connectors together so HTML doesn't collapse their spacing.
    if (!fenced && startsDiagram(line, rule)) {
      out.push("```", line);
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (!diagramEdge.test(next) && !/^ +\S/.test(next)) break;
        if (/^\s*```/.test(next) || tableRule.test(next) || tableRule.test(lines[i + 2])) break;
        out.push(lines[++i]);
      }
      out.push("```");
      continue;
    }
    if (fenced || !line || !tableRule.test(rule)) {
      out.push(line);
      continue;
    }
    const rows = [line];
    let j = i + 1;
    while (tableRule.test(lines[j]) && lines[j + 1] && !tableRule.test(lines[j + 1])) {
      rows.push(lines[j + 1]);
      j += 2;
    }
    if (rows.length < 2) {
      out.push(line);
      continue;
    }
    const cells = rows.map((s) => tableCells(s, rule));
    if (!rows.some((s) => s.includes("|")) && cells.every(Boolean)) {
      cells.splice(
        1,
        0,
        cells[0].map(() => "---"),
      );
      out.push(...cells.map((row) => "| " + row.join(" | ") + " |"));
    } else {
      // Preserve ambiguous rows verbatim in a horizontally scrollable block.
      out.push("```", ...rows, "```");
    }
    i = j - 1;
  }
  return out;
}

// Keep terminal parsing separate from input handling. This is display-only,
// bounded to the selected pane, and never used to locate a file or send keys.
function clockMs(value) {
  if (value.trim() === "<1s") return 0;
  const match = /^(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/.exec(value.trim());
  if (!match || !match[0]) return;
  return ((+match[1] || 0) * 3600 + (+match[2] || 0) * 60 + (+match[3] || 0)) * 1000;
}

// Codex right-aligns quota notices just above the composer. They belong to
// the terminal, not to a pasted question, reply or the transcript match.
const quotaFooter = /^\s*⚠\uFE0F?\s*(?:weekly|\d+\s*h(?:our)?) limit:\s*\d{1,3}% left\s*·\s*resets at [^·\n]{1,80}·\s*\/status$/i;
function paneMessages(text, kind, limit = 100, timing = {}) {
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
  if (kind === "codex") {
    for (let i = 0; i < lines.length; i++) {
      if (quotaFooter.test(lines[i]) && (i === lines.length - 1 || separator.test(lines[i + 1]))) {
        lines[i] = "";
      }
    }
  }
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
  // A pinned question may be followed by another turn in the same read.
  // Only an explicit answer in *this* turn protects a pasted user table.
  const workedLine = /^\s*([▸▹]?)\s*Worked for (.+?)\s*[•·]\s*\d{1,2}:\d{2}\s*$/;
  const unmarked = new Map();
  if (kind === "codex") {
    let hasReply = false;
    let footer = false;
    for (let i = end - 1; i >= 0; i--) {
      if (assistant.test(lines[i]) || /^■/.test(lines[i])) hasReply = true;
      const worked = workedLine.exec(lines[i]);
      if (worked && !worked[1] && clockMs(worked[2]) != null) footer = true;
      if (user.test(lines[i])) {
        if (!hasReply) unmarked.set(i, footer);
        hasReply = false;
        footer = false;
      }
    }
  }
  let block, pendingDuration;
  function flush() {
    if (!block) return;
    const body = (block.role === "assistant" && kind === "codex" ? restoreMarkdown(block.lines) : block.lines)
      .join("\n")
      .trimEnd();
    if (body) {
      const msg = { role: block.role, text: body, ...(block.partial ? { partial: true } : {}) };
      if (block.role === "assistant" && pendingDuration != null) msg.durationMs = pendingDuration;
      messages.push(msg);
      pendingDuration = undefined;
    }
    block = undefined;
  }
  for (let i = 0; i < end; i++) {
    const line = lines[i];
    if (kind === "codex") {
      const running = /^\s*(?:•\s*)?(?:Working|Thinking|Running)\s+\(([^•·)]+)[•·]\s*esc to interrupt/i.exec(line);
      if (running) {
        flush();
        const ms = clockMs(running[1]);
        if (ms != null) timing.startedAt = Date.now() - ms;
        continue;
      }
      const worked = workedLine.exec(line);
      if (worked) {
        const ms = clockMs(worked[2]);
        if (ms != null) {
          flush();
          timing.startedAt = undefined;
          // Codex renders a disclosure before the reply or an indented
          // footer after it. Keep the clock out of Markdown and copy text.
          const previous = messages.at(-1);
          if (!worked[1] && previous?.role === "assistant") previous.durationMs = ms;
          else pendingDuration = ms;
          continue;
        }
      }
    }
    if (kind === "codex" && /^• Permission selection requested: (Ask for approval|Approve for me|Full Access|Read Only)$/.test(line)) {
      flush();
      continue;
    }
    if (kind === "codex" && calling.test(line)) {
      flush();
      block = { role: "tool", lines: ["Called " + calling.exec(line)[1]] };
      continue;
    }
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
      block = { role, lines: [body], unmarked: unmarked.has(i), footer: unmarked.get(i) };
    } else if (block) {
      if (!line) {
        if (block.lines.at(-1)) block.lines.push("");
      } else if (
        kind === "codex" &&
        block.role === "user" &&
        block.unmarked &&
        (((block.footer || block.lines.at(-1) === "") && /^  \S/.test(line)) ||
          (block.footer && line.startsWith("  ") && startsDiagram(line, lines[i + 1])) ||
          /^\s*#{1,6}\s+/.test(line) || tableRule.test(line) || tableRule.test(lines[i + 1])) &&
        !separator.test(line)
      ) {
        // Codex pins the question while the first line of a long reply scrolls
        // off its alternate screen. The first surviving body paragraph no
        // longer has an assistant bullet. Never attach it to the pinned user.
        flush();
        block = {
          role: "assistant",
          lines: tableRule.test(line) ? [] : [line.replace(/^ {1,2}/, "")],
          partial: true,
        };
      } else if (
        separator.test(line) ||
        (kind === "claude" && block.role === "user" && /^\s+Thought for (?:\d+[hms]\s*)+$/.test(line)) ||
        // Indented box drawing in a Codex answer is content. Tool blocks
        // still end at their output gutter and never expose command output.
        ((kind !== "codex" || block.role !== "assistant") && /^\s*[└│╰]/.test(line)) ||
        /^(?:\S|\s*⎿|\s*← for agents|\s*\? for shortcuts)|esc to interrupt|· f2 to view/.test(line)
      ) {
        flush();
      } else if (block.role !== "tool") {
        block.lines.push(line.replace(/^ {1,2}/, ""));
      }
    }
  }
  flush();
  return (kind === "codex" ? foldRedraws(messages) : messages).slice(-limit);
}

// A repaint can leave several copies of the same screen in scrollback.
// Require a clipped answer and a second matching question. Never deduplicate
// native events, or infer a replay from the prompt text alone.
function foldRedraws(messages) {
  if (!messages.some((m) => m.partial)) return messages;
  const out = [];
  const prompts = new Map();
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const start = m.role === "user" ? prompts.get(m.text) : undefined;
    if (start != null && (out[start + 1]?.partial || messages[i + 1]?.partial)) {
      const length = out.length - start;
      const merged = i + length <= messages.length && matchRedraw(out, start, messages, i);
      if (merged) {
        out.splice(start, length, ...merged);
        i += length - 1;
        continue;
      }
    }
    if (m.role === "user") prompts.set(m.text, out.length);
    out.push(m);
  }
  return out;
}

// When the header scrolls off, the same rows may appear as a fenced block
// or a Markdown table. Strip table decorations but preserve signed values.
function redrawText(text) {
  return text.replace(/^\|(?: --- \|)+$|^```$/gm, "").replace(/[\s|─━]/gu, "");
}

function matchRedraw(before, start, after, index) {
  let questions = 0;
  const merged = [];
  for (let j = start; j < before.length; j++) {
    const a = before[j], b = after[index++];
    if (a.role !== b.role || (a.durationMs != null && b.durationMs != null && a.durationMs !== b.durationMs)) return;
    if (a.role === "user") questions++;
    let best = b;
    if (a.text !== b.text) {
      if (a.role !== "assistant") return;
      const x = redrawText(a.text), y = redrawText(b.text);
      if (Math.min(x.length, y.length) < 12) return;
      const clipped = (a.partial && y.endsWith(x)) || (b.partial && x.endsWith(y));
      const streaming = j === before.length - 1 &&
        ((a.durationMs == null && y.startsWith(x)) || (b.durationMs == null && x.startsWith(y)));
      if (!clipped && !streaming) return;
      if (x.length > y.length) best = a;
    } else if (b.partial && !a.partial) best = a;
    const durationMs = b.durationMs ?? a.durationMs;
    merged.push(durationMs == null ? best : { ...best, durationMs });
  }
  return questions >= 2 ? merged : undefined;
}

function chatMessages(native, text, kind, pane = paneMessages(text, kind), limit = 100) {
  if (!native.length) return pane;
  if (pane.at(-1)?.role === "error" && native.at(-1)?.text === pane.at(-1).text)
    return [...native.slice(0, -1), pane.at(-1)];
  // Native logs can trail the TUI during streaming. Only extend a matching
  // tail, keeping native formatting and avoiding a duplicate completed turn.
  const lastUser = native.findLastIndex((m) => m.role === "user");
  const lastReply = native.slice(lastUser + 1).findLast((m) => m.role === "assistant");
  if (!lastReply && native.at(-1)?.role === "progress") {
    return pane.at(-1)?.role === "error" ? [...native, pane.at(-1)] : native;
  }
  const replyIndex =
    lastReply && pane.findLastIndex((m) => m.role === "assistant" && m.text === lastReply.text);
  if (replyIndex >= 0) {
    const extra = pane.slice(replyIndex + 1).filter((m) => m.role !== "tool");
    const durationMs = pane[replyIndex].durationMs;
    if (durationMs != null && native.at(-1) === lastReply && lastReply.durationMs == null &&
        pane.slice(0, replyIndex).findLast((m) => m.role === "user")?.text === native[lastUser]?.text) {
      return [...native.slice(0, -1), { ...lastReply, durationMs }, ...extra].slice(-limit);
    }
    return [...native, ...extra].slice(-limit);
  }
  const anchor = pane.findLastIndex((m) => m.role === "user" && m.text === native[lastUser]?.text);
  if (anchor >= 0) {
    const next = pane.findIndex((m, i) => i > anchor && m.role === "user");
    if (!lastReply || next >= 0) {
      const extra = pane.slice(lastReply ? next : anchor + 1).filter((m) => m.role !== "tool");
      return [...native, ...extra].slice(-limit);
    }
  }
  return pane.at(-1)?.role === "error" ? [...native, pane.at(-1)] : native;
}

function decode(lines, kind, publicOnly = false, limit = 100) {
  const messages = [];
  const events = [];
  const completed = publicTurns();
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
      completed.accept(data);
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
  if (completed.messages.some((m) => m.role !== "progress")) return completed.messages.slice(-limit);
  return (events.some((m) => m.role !== "tool") ? events : messages).slice(-limit);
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
  const normalize = (text) =>
    text
      .normalize("NFKC")
      .replace(/\[([^\]\n]+)\]\(/g, "$1(")
      .replace(/[\s`*_#|•─━–—-]/gu, "");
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

async function transcript(root, s, pane = [], expanded = false) {
  if (!["claude", "codex"].includes(s.kind)) return [];
  if (s.native) return uuid.test(s.native) ? loadRecord(root, s, false, expanded) : [];
  if (s.kind !== "codex") return [];
  const pos = pane.findLastIndex((m) => m.role === "user");
  const reply = pane.slice(pos + 1).findLast((m) => m.role === "assistant");
  if (pos < 0 || !reply) return [];
  const prompt = pane[pos].text.trim();
  const native = await candidateId(prompt);
  if (!native) return [];
  const record = await loadRecord(root, { ...s, native }, true, expanded);
  const i = record.findLastIndex((m) => m.role === "user");
  const last = record.at(-1);
  const answer = last?.role === "progress" ? last.steps.findLast((m) => m.role === "assistant") : last;
  if (
    record[i]?.text.trim() !== prompt ||
    answer?.role !== "assistant" ||
    !matchesReply(answer.text, reply.text)
  )
    return [];
  return record;
}

async function loadRecord(root, s, inferred, expanded) {
  const key = JSON.stringify([root, s.id, s.kind, s.native, inferred, codexHome(), expanded]);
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
    mtime,
    size;
  if (file) {
    const f = await fs.open(file, "r");
    try {
      const stat = await f.stat();
      mtime = stat.mtimeMs;
      size = stat.size;
      // On Windows the CLI can keep the log open across turns without
      // advancing its last-write timestamp. Appended bytes still invalidate it.
      if (last?.mtime === mtime && last.size === size) messages = last.messages;
      else {
        if (inferred) {
          const header = JSON.parse((await readRange(f, Math.min(stat.size, 128 * 1024))).split("\n", 1)[0]);
          const meta = header.payload;
          // A desktop-hosted Codex TUI can inherit the vscode source. Its
          // user thread and both IDs must agree before checking cwd and turns.
          const hostedTui = meta?.source === "vscode" && meta.originator === "codex-tui" &&
            meta.thread_source === "user" && meta.session_id === s.native;
          if (
            header.type !== "session_meta" ||
            meta?.id !== s.native ||
            (!hostedTui && (meta.source == null ? meta.originator !== "codex-tui" : meta.source !== "cli")) ||
            !meta.cwd ||
            path.relative(root, meta.cwd) !== ""
          )
            return [];
        }
        const tail = s.kind === "codex" ? 4 * 1024 * 1024 : 512 * 1024;
        const len = Math.min(stat.size, expanded ? 16 * 1024 * 1024 : tail);
        messages = decode(await readRange(f, len, stat.size - len), s.kind, inferred, expanded ? 1000 : 100);
      }
    } finally {
      await f.close();
    }
  }
  if (cache.size >= 12) cache.delete(cache.keys().next().value);
  cache.set(key, { messages, file, mtime, size, next: Date.now() + (file ? 800 : 10000) });
  return messages;
}
module.exports = { transcript, decode, paneMessages, chatMessages, foldRedraws };
