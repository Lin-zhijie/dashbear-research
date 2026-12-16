// Only project public events and tool identifiers. Arguments, outputs, model
// inputs, and reasoning items must never become activity text.
const labels = {
  CommandExecution: "运行命令",
  FileChange: "编辑文件",
  WebSearch: "搜索网页",
  ImageView: "查看图像",
  ImageGeneration: "生成图像",
  DynamicToolCall: "调用工具",
  CollabAgentToolCall: "调用子任务",
};
function identifier(value) {
  return typeof value === "string" && /^[\w.:-]{1,120}$/.test(value) ? value : "";
}
function toolLabel(item) {
  if (item.type === "McpToolCall") {
    return [identifier(item.server), identifier(item.tool)].filter(Boolean).join(" · ") || "调用 MCP 工具";
  }
  if (Object.hasOwn(labels, item.type)) return labels[item.type];
}

function publicTurns() {
  const messages = [];
  const turns = new Map();
  let turn;
  function start(id, startedAt) {
    turn = { id, startedAt, calls: new Map(), segments: [] };
    if (id) turns.set(id, turn);
    return turn;
  }
  function activity(t) {
    if (!t.progress) {
      t.progress = { role: "progress", text: "", steps: [] };
      if (t.id) t.progress.turnId = t.id + "/" + t.segments.length;
      t.segments.push(t.progress);
      if (Number.isFinite(t.startedAt)) t.progress.startedAt = t.startedAt;
      messages.push(t.progress);
    }
    return t.progress;
  }
  function accept(data) {
    const { type, turn_id: id, item } = data;
    if (type === "task_started") {
      start(id, Number.isFinite(data.started_at) ? data.started_at * 1000 : undefined);
      return;
    }
    const active = id ? turns.get(id) : turn;
    if (type === "task_complete") {
      const last = active?.segments.at(-1) ?? active?.answer;
      if (!last) return;
      const ms = data.duration_ms ?? data.completed_at * 1000 - active.startedAt;
      if (Number.isFinite(ms) && ms >= 0) last.durationMs = ms;
      if (active.answer) for (const segment of active.segments) segment.finished = true;
      return;
    }
    if (!item || !["item_started", "item_completed"].includes(type)) return;
    const done = type === "item_completed";
    if (["UserMessage", "AgentMessage"].includes(item.type)) {
      if (!done || !Array.isArray(item.content)) return;
      const text = item.content
        .filter((b) => ["text", "Text"].includes(b?.type) && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
      if (!text) return;
      if (item.type === "UserMessage") {
        const t = active && (id || !active.user) ? active : start(id);
        // Steering in the same turn splits the timeline around a visible user
        // message. Keep the original start time and only show one total.
        t.progress = undefined;
        t.answer = undefined;
        for (const segment of t.segments) segment.continues = true;
        t.user = true;
        t.startedAt ??= data.started_at_ms;
        messages.push({ role: "user", text });
      } else if (item.phase === "commentary") {
        activity(active ?? start(id)).steps.push({ role: "assistant", text });
      } else {
        const answer = { role: "assistant", text };
        messages.push(answer);
        if (active) {
          active.answer = answer;
          if (item.phase === "final_answer") {
            for (const segment of active.segments) segment.finished = true;
          }
        }
      }
      return;
    }
    const label = toolLabel(item);
    if (!label) return;
    const t = active ?? start(id);
    let step = item.id && t.calls.get(item.id);
    if (!step) {
      step = { role: "tool", text: label };
      if (item.id) t.calls.set(item.id, step);
      activity(t).steps.push(step);
    }
    step.text = label + (!done ? " · 执行中" : item.status === "failed" ? " · 失败" : "");
  }
  return { messages, accept };
}

// Pane-only sessions and older CLI formats have no explicit phase. Keep
// the last answer outside the disclosure and never fold errors into it.
function groupActivity(messages, working, { startedAt, waitForFinal = false } = {}) {
  const output = [];
  const pending = [];
  let steps = [];
  function flush(tail) {
    const progress = steps.find((m) => m.role === "progress");
    const last = steps.at(-1);
    const live = tail && !progress?.finished && last?.durationMs == null && working;
    let final = !live && last?.role === "assistant" ? steps.pop() : null;
    if (final?.durationMs != null) {
      for (const segment of pending) segment.finished = true;
      pending.length = 0;
    }
    if (steps.length) {
      const items = steps.flatMap((m) => {
        if (m.role === "progress") return m.steps;
        if (m.role !== "tool") return [m];
        const name = m.text.split(/[\s(]/, 1)[0];
        const label = { Ran: "运行命令", Explored: "查阅文件", Edited: "编辑文件", Called: "调用工具" };
        return [
          { role: "tool", text: Object.hasOwn(label, name) ? label[name] : identifier(name) || "调用工具" },
        ];
      });
      // A temporary idle/blocked snapshot is not a completed turn. In
      // particular a commentary-only segment must remain visible.
      const finished = !!progress?.finished || (!!final && (!waitForFinal || final.durationMs != null));
      const group = { role: "progress", text: "", ...progress, steps: items, finished };
      // Pane-only steering has no turn ID. Keep earlier segments visible
      // across the user's message until the terminal shows the final clock.
      if (!progress && !tail && !finished && waitForFinal) {
        group.continues = true;
        pending.push(group);
      }
      if (live && startedAt != null) group.startedAt ??= startedAt;
      if (final?.durationMs != null) {
        group.durationMs ??= final.durationMs;
        final = { ...final };
        delete final.durationMs;
      }
      output.push(group);
    }
    if (final) output.push(final);
    steps = [];
  }
  for (const msg of messages) {
    if (msg.role === "user" || msg.role === "error") {
      flush(false);
      if (msg.role === "error") pending.length = 0;
      output.push(msg);
    } else steps.push(msg);
  }
  flush(true);
  return output;
}
module.exports = { publicTurns, groupActivity };
