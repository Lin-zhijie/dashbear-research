const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { glob } = require("node:fs/promises");
const { publicTurns, claudeTool } = require("./workbench-activity.cjs");
const { calling } = require("./workbench-approval.cjs");
const { intro: annotationIntro } = require("./annotation-format.json");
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
    if (kind === "codex" && /^•\s+Hook failed$/.test(line)) {
      const reason = /^\s+└\s*(.*)$/.exec(lines[i + 1] ?? "");
      if (reason || !lines[i + 1] || separator.test(lines[i + 1])) {
        flush();
        const approval = /^plugin contents changed; hook approval required$/i.test(reason?.[1] ?? "");
        messages.push({ role: "tool", text: "Hook", hook: approval ? "approval" : "failed" });
        if (reason) i++;
        continue;
      }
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
      if (kind === "claude" && reply) {
        // Only use a terminal summary when the CLI output gutter confirms
        // a tool row. Never parse the result below it as assistant content.
        const tool = /^(ToolSearch|Read|Glob|Grep|Bash|PowerShell)\((.*)\)$/.exec(body);
        if (tool && /^\s*⎿/.test(lines[i+1] ?? "")) {
          const key = {ToolSearch:"query",Read:"file_path",Glob:"pattern",Grep:"pattern",
            Bash:"command",PowerShell:"command"}[tool[1]];
          messages.push(claudeTool({name:tool[1],input:{[key]:tool[2].replace(/^"([^"]*)"$/, "$1")}}));
          continue;
        }
      }
      let role = question ? "user" : failure ? "error" : "assistant";
      if (reply && /^(?:API Error|Invalid API key|Connection refused)/i.test(body)) role = "error";
      if (
        reply &&
        /^(?:Ran |Explored$|Edited |Called |Read\(|Bash\(|Write\(|Edit\(|Search\(|Grep\()/.test(body)
      )
        role = "tool";
      if (reply && /^(?:Working|Thinking|Running)\b.*esc to interrupt/i.test(body)) continue;
      // Codex echoes a multiline annotation before any assistant/error marker
      // exists. Its Markdown headings are still part of the user message.
      const annotation = role === "user" && kind === "codex" && body === annotationIntro;
      block = { role, lines: [body], annotation, unmarked: !annotation && unmarked.has(i), footer: unmarked.get(i) };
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
        (kind === "claude" && block.role === "user" && /^\s+Thought for (?:\d+[hms]\s*)+(?:\(ctrl\+o to expand\))?$/.test(line)) ||
        // Indented box drawing in a Codex answer is content. Tool blocks
        // still end at their output gutter and never expose command output.
        ((kind !== "codex" || block.role !== "assistant") && /^\s*[└│╰]/.test(line)) ||
        /^(?:\S|\s*⎿|\s*← for agents|\s*\? for shortcuts)|esc to interrupt|· f2 to view/.test(line)
      ) {
        flush();
      } else if (block.role !== "tool") {
        const continuation = line.replace(/^ {1,2}/, "");
        // A narrow pane wraps the intro. Keep it identical to the sent text.
        if (kind === "codex" && block.role === "user" && block.lines.length === 1 &&
            annotationIntro.startsWith(block.lines[0]) && block.lines[0] + continuation === annotationIntro) {
          block.lines[0] = annotationIntro;
          block.annotation = true;
          block.unmarked = false;
        } else {
          // trimEnd removes the space in an empty quoted line.
          block.lines.push(block.annotation && continuation === ">" ? "> " : continuation);
        }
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
  const merged = mergeMessages(native, pane, limit);
  // Hook diagnostics are terminal-only. Anchor each group to the same turn,
  // even when native messages take over from the streaming fallback.
  if (!pane.some(m => m.hook)) return merged;
  const result = merged.slice();
  let end = pane.length;
  for (let j = merged.length - 1; j >= 0 && end > 0; j--) {
    if (merged[j].role !== "user") continue;
    let i = end - 1;
    while (i >= 0 && pane[i].role !== "user") i--;
    if (i < 0 || pane[i].text !== merged[j].text) break;
    const notices = pane.slice(i + 1, end).filter(m => m.hook);
    if (notices.length) result.splice(j + 1, 0, ...notices);
    end = i;
  }
  return result;
}

function mergeMessages(native, pane, limit) {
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

function claudeModel(value) {
  return typeof value === "string" && /^[a-z0-9][\w./:+-]{0,127}(?:\[1m\])?$/i.test(value) &&
    !/^(?:unknown|synthetic|default|null|undefined|sk-.*|ghp_.*)$/i.test(value) ? value : undefined;
}

function decode(lines, kind, publicOnly = false, limit = 100, claudeScope, metadata) {
  const calls = new Map();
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
    if (kind === "claude" && row?.type === "system" && row.subtype === "turn_duration" &&
        !row.isSidechain && Number.isFinite(row.durationMs) && row.durationMs >= 0 &&
        (!claudeScope || (row.sessionId === claudeScope.native && typeof row.cwd === "string" &&
          path.relative(claudeScope.root, row.cwd) === ""))) {
      const last = messages.at(-1);
      if (last?.role === "assistant") last.durationMs = row.durationMs;
      calls.clear();
      continue;
    }
    // Claude directory names are sanitized and can collide. Validate each
    // inferred public event before it may contribute to the chat.
    if (claudeScope && (row?.sessionId !== claudeScope.native ||
        typeof row.cwd !== "string" || path.relative(claudeScope.root, row.cwd) !== "" ||
        !["user", "assistant"].includes(row.type) || row.type !== row.message?.role)) continue;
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
    if (metadata && kind === "claude" && row.type === "assistant" && data.role === "assistant" &&
        (!row.sessionId || row.sessionId === metadata.native)) {
      const model = claudeModel(data.model) ?? claudeModel(row.requestedModel);
      if (model) {
        metadata.model = model;
        metadata.event = row.uuid ?? row.timestamp ?? data.id;
      }
    }
    const blocks = Array.isArray(data.content) ? data.content : [{ text: data.content }];
    for (const b of blocks) {
      if (kind === "claude" && b?.type === "tool_result" && data.role === "user") {
        const step = calls.get(b.tool_use_id);
        if (step) {
          delete step.pending;
          if (b.is_error === true) step.text += " · 失败";
          calls.delete(b.tool_use_id);
        }
        continue;
      }
      if (kind === "claude" && b?.type === "tool_use" && data.role === "assistant") {
        const step = claudeTool(b);
        if (typeof b.id === "string" && b.id) {
          step.pending = true;
          calls.set(b.id, step);
        }
        messages.push(step);
        continue;
      }
      if (kind === "claude" && b?.type && b.type !== "text") continue;
      if (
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
const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
async function candidateIds(prompt, claudeRoot) {
  const file = path.join(claudeRoot ? claudeHome() : codexHome(), "history.jsonl");
  const f = await fs.open(file, "r");
  try {
    const { size, mtimeMs } = await f.stat();
    const key = JSON.stringify([file, size, mtimeMs, prompt, claudeRoot]);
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
      if (claudeRoot) {
        if (typeof row?.project === "string" && path.relative(claudeRoot, row.project) === "" &&
          typeof row.display === "string" && row.display.trim() === prompt && uuid.test(row.sessionId)) ids.add(row.sessionId);
      } else if (typeof row?.text === "string" && row.text.trim() === prompt && uuid.test(row.session_id))
        ids.add(row.session_id);
    }
    const id = [...ids];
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

async function codexFile(id) {
  // UUIDv7 carries the creation timestamp. Look only at its local and UTC dates.
  if (typeof id !== "string" || !uuid.test(id)) return;
  const when = new Date(parseInt(id.replaceAll("-", "").slice(0, 12), 16));
  for (const day of [when, new Date(+when - when.getTimezoneOffset() * 60000)]) {
    const dir = path.join(codexHome(), "sessions", ...day.toISOString().slice(0, 10).split("-"));
    for await (const match of glob("rollout-*-" + id + ".jsonl", { cwd: dir }))
      return path.join(dir, match);
  }
}

function userThread(header, root, id) {
  const meta = header?.payload;
  const hosted = meta?.source === "vscode" && meta.originator === "codex-tui" &&
    meta.thread_source === "user" && meta.session_id === id;
  return header?.type === "session_meta" && meta?.id === id &&
    (meta.session_id == null || meta.session_id === id) &&
    (meta.thread_source == null || meta.thread_source === "user") &&
    (hosted || (meta.source == null ? meta.originator === "codex-tui" : meta.source === "cli")) &&
    typeof meta.cwd === "string" && !!meta.cwd && path.relative(root, meta.cwd) === "";
}

const historyBytes = 16 * 1024 * 1024;

// Read complete JSONL rows only. A partial leading row belongs to the next
// page, including its newline. Offsets are bytes, not JS string lengths.
async function readBlock(f, end, max, requireNewline = false) {
  const length = Math.min(end, max);
  const { buffer, bytesRead } = await f.read(Buffer.alloc(length), 0, length, end - length);
  if (bytesRead !== length || (requireNewline && buffer[length - 1] !== 10)) throw Error("历史记录已变化");
  const skip = length === end ? 0 : buffer.indexOf(10) + 1;
  if (length < end && (!skip || skip === length)) {
    // Large attachments can occupy a whole block. Only grow a read when
    // paging backwards, keeping the initial tail read strictly bounded.
    if (!requireNewline) return { start:end, lines:"" };
    if (max >= historyBytes) throw Error("单条记录过大");
    return readBlock(f, end, Math.min(max * 2, historyBytes), true);
  }
  return { start:end - length + skip, lines:buffer.toString("utf8", skip) };
}

function logHeader(lines) {
  try { return JSON.parse(lines.split("\n", 1)[0]); } catch { return undefined; }
}

// Only the main process holds log paths. Treat the fork boundary as the
// parent's immutable end, even if its original window is still receiving turns.
async function parentBlock(root, id, header, seen, max) {
  const meta = header.payload;
  const { thread_id: parent, end_byte_offset: end, end_ordinal_exclusive: next } = meta.history_base;
  if (seen.length > 12 || seen.includes(parent) || !userThread(header, root, id) ||
      meta.history_mode !== "paginated" || meta.forked_from_id !== parent ||
      !Number.isSafeInteger(next) || next < 1 || next !== meta.forked_from_ordinal_exclusive ||
      next !== header.ordinal || !Number.isSafeInteger(end) || end < 1) throw Error();
  const file = await codexFile(parent);
  if (!file) throw Error();
  const f = await fs.open(file, "r");
  try {
    if ((await f.stat()).size < end) throw Error();
    const block = await readBlock(f, end, max, true);
    const head = logHeader(block.start ? await readRange(f, Math.min(end, 128 * 1024)) : block.lines);
    if (!userThread(head, root, parent)) throw Error();
    const last = JSON.parse(block.lines.slice(block.lines.lastIndexOf("\n", block.lines.length - 2) + 1));
    if (last.ordinal !== next - 1 || !Number.isSafeInteger(head.ordinal) ||
        head.ordinal < 0 || head.ordinal >= next) throw Error();
    return { ...block, file, end, header: head, id: parent, seen: [...seen, parent] };
  } finally {
    await f.close();
  }
}

async function expandFork(root, id, record, status) {
  let { messages, header } = record;
  let remaining = historyBytes - record.size;
  let seen = [id];
  while (header?.payload?.history_base && messages.length < 1000 && remaining > 0) {
    try {
      const block = await parentBlock(root, id, header, seen, remaining);
      messages = [...decode(block.lines, "codex", true, 1000 - messages.length), ...messages];
      if (block.start) break;
      remaining -= block.end;
      ({ header, id, seen } = block);
    } catch {
      if (status) status.incomplete = true;
      break;
    }
  }
  return messages;
}

function previousPage(source) {
  return source.count || source.start || source.header?.payload?.history_base ? source : undefined;
}

// Drain already decoded messages first. Never reread the live tail or ask
// Herdr for thousands of terminal rows when the native log is available.
async function historyPage(root, source) {
  let page = source;
  while (!page.count) {
    const { kind, id, file, start, header, seen, inferred } = page;
    let block;
    if (start) {
      const f = await fs.open(file, "r");
      try {
        if ((await f.stat()).size < start) throw Error();
        block = await readBlock(f, start, 1024 * 1024, true);
        if (!block.start && kind === "codex") block.header = logHeader(block.lines);
      } finally {
        await f.close();
      }
    } else {
      if (!header?.payload?.history_base) return { messages: [] };
      block = await parentBlock(root, id, header, seen, 1024 * 1024);
    }
    const { lines, ...position } = block;
    const items = decode(lines, kind, kind === "codex",
      Infinity, inferred && kind === "claude" ? { root, native: id } : undefined);
    page = { ...page, ...position, items, count: items.length };
    if (items.length) break;
    // Yield even when a log contains long stretches of tool output.
    await new Promise(resolve => setImmediate(resolve));
  }
  let cut = Math.max(0, page.count - 40);
  // Keep a question, its work and the final answer together when possible.
  while (cut && cut > page.count - 60 && page.items[cut].role !== "user") cut--;
  return { messages: page.items.slice(cut, page.count), previous: previousPage({ ...page, count: cut }) };
}

async function transcript(root, s, pane = [], expanded = false, onVerified, status) {
  if (!["claude", "codex"].includes(s.kind)) return [];
  const display = (id, record) => {
    if (status && record.claude?.model) status.claude = record.claude;
    if (status && !expanded && record.file) {
      status.native = id;
      status.previous = record.previous;
    }
    return expanded && record.header?.payload?.history_base
      ? expandFork(root, id, record, status) : record.messages;
  };
  if (s.native) return uuid.test(s.native) ? display(s.native, await loadRecord(root, s, false, expanded)) : [];
  const pos = pane.findLastIndex((m) => m.role === "user");
  const reply = pane.slice(pos + 1).findLast((m) => m.role === "assistant");
  if (pos < 0 || !reply) return [];
  const prompt = pane[pos].text.trim();
  const candidates = await candidateIds(prompt, s.kind === "claude" ? root : undefined);
  if (candidates.length !== 1) return [];
  const native = candidates[0];
  const source = await loadRecord(root, { ...s, native }, true, expanded);
  const record = source.messages;
  const i = record.findLastIndex((m) => m.role === "user");
  const last = record.at(-1);
  const answer = last?.role === "progress" ? last.steps.findLast((m) => m.role === "assistant") : last;
  if (
    record[i]?.text.trim() !== prompt ||
    answer?.role !== "assistant" ||
    !matchesReply(answer.text, reply.text)
  )
    return [];
  onVerified?.(native);
  return display(native, source);
}

async function loadRecord(root, s, inferred, expanded) {
  const home = s.kind === "claude" ? claudeHome() : codexHome();
  const key = JSON.stringify([root, s.id, s.kind, s.native, inferred, home, expanded]);
  const last = cache.get(key);
  if (last && last.next > Date.now()) return last;
  let file = last?.file;
  if (!file) {
    if (s.kind === "claude") {
      const base = claudeHome();
      file = path.join(base, "projects", root.replace(/[^a-z0-9]/gi, "-"), s.native + ".jsonl");
    } else {
      file = await codexFile(s.native);
    }
  }
  const claude = s.kind === "claude" ? {native:s.native} : undefined;
  let messages = [],
    previous,
    header,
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
      if (last?.mtime === mtime && last.size === size) {
        last.next = Date.now() + 800;
        return last;
      }
      if (inferred && s.kind === "codex") {
        const header = JSON.parse((await readRange(f, Math.min(stat.size, 128 * 1024))).split("\n", 1)[0]);
        if (!userThread(header, root, s.native)) return { messages: [] };
      }
      const tail = s.kind === "codex" ? 4 * 1024 * 1024 : 512 * 1024;
      const { start, lines } = await readBlock(f, size, expanded ? historyBytes : tail);
      if (!start && s.kind === "codex") header = logHeader(lines);
      const items = decode(lines, s.kind, inferred && s.kind === "codex",
        expanded ? 1000 : Infinity, inferred && s.kind === "claude" ? { root, native: s.native } : undefined, claude);
      messages = expanded ? items : items.slice(-100);
      if (!expanded) {
        previous = previousPage({ items, count: items.length - messages.length, start, file,
          id: s.native, kind: s.kind, seen: [s.native], inferred, header });
      }
    } finally {
      await f.close();
    }
  }
  if (cache.size >= 12) cache.delete(cache.keys().next().value);
  const record = { messages, previous, header, file, mtime, size, claude, next: Date.now() + (file ? 800 : 10000) };
  cache.set(key, record);
  return record;
}
// Only on an explicit resume request. Failed turns have no matching answer.
// Intersect history IDs with public turns in the same project. Never select
// the latest thread by timestamp or use the display title for routing.
async function resumeCandidate(root, s, pane) {
  if (s.native || !["codex", "claude"].includes(s.kind)) return s.native;
  const prompts = pane.filter(m => m.role === "user").map(m => m.text.trim());
  const prompt = prompts.at(-1);
  if (!prompt) return;
  const ids = await candidateIds(prompt, s.kind === "claude" ? root : undefined);
  if (ids.length > 6) return;
  const matches = [];
  for (const native of ids) {
    const { messages: record } = await loadRecord(root, { ...s, native }, true, false);
    const turns = record.filter(m => m.role === "user");
    if (turns.at(-1)?.text.trim() !== prompt) continue;
    // Fork logs may contain only the new suffix, while the TUI shows the parent too.
    if (turns.length > 1 && prompts.length > 1 && turns.at(-2)?.text.trim() !== prompts.at(-2)) continue;
    matches.push(native);
  }
  if (matches.length === 1) return matches[0];
}

module.exports = { resumeCandidate, claudeModel, historyPage, transcript, decode, paneMessages, chatMessages, foldRedraws };
