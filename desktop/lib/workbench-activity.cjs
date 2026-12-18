// Derive a bounded display record only from public CLI events. Never pass the
// event, arbitrary argument object, raw outputs, or hidden reasoning to the UI.
function excerpt(value, limit = 900) {
  if (typeof value !== "string" || !value.trim()) return "";
  if (/authorization|bearer\s|(?:passw(?:or)?d|secret|token|api[-_]?key|cookie|credential|private[-_ ]?key)\b|(?:sk-|ghp_|github_pat_)[a-z0-9_-]{10}|(?:https?:\/\/)[^\s/]*@|\.env\b/i.test(value))
    return "已隐藏可能包含凭据的内容";
  const text = value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g," ").trim();
  return text.length > limit ? text.slice(0,limit) + "…" : text;
}
const fields = {
  intent:"目标", description:"说明", label:"任务", title:"标题",
  category:"分类", query:"查询", pattern:"匹配", file:"文件", path:"路径", source:"来源",
  runId:"Run", topicId:"课题", slug:"名称", url:"地址", command:"命令", cmd:"命令",
};
function actionDetails(item) {
  const lines = [];
  const duration = item.duration;
  let summary = "", imagePath = "";
  function line(name, value) {
    const clean = excerpt(value, 220);
    if (clean) {
      lines.push(name + "  " + clean);
      summary ||= clean;
    }
  }
  if (item.type === "CommandExecution") {
    const argv = Array.isArray(item.command) ? item.command : [];
    const cmd = argv.length && argv.every(x => typeof x === "string") ?
      (/^(?:-c|-command|\/c)$/i.test(argv.at(-2)) ? argv.at(-1) : argv.join(" ")) :
      (item.parsed_cmd?.[0]?.cmd ?? (Number.isInteger(item.exit_code) ? item.command : ""));
    summary = excerpt(cmd, 1600);
    if (summary) lines.push(summary);
    if (Number.isInteger(item.exit_code)) lines.push("退出码 " + item.exit_code);
  } else if (item.type === "McpToolCall") {
    const args = item.arguments;
    if (args && typeof args === "object" && !Array.isArray(args)) {
      for (const key of Object.keys(fields)) {
        if (lines.length < 6) line(fields[key], args[key]);
      }
      if (Array.isArray(args.queries)) for (const q of args.queries.slice(0,4)) line("查询", q);
      if (Array.isArray(args.commands)) for (const c of args.commands.slice(0,5)) line(c?.label ? "任务" : "命令", c?.label ?? c?.command);
      if (item.tool === "ctx_execute" || item.tool === "ctx_execute_file") {
        const code = excerpt(args.code);
        if (code) {
          summary ||= code;
          lines.push((identifier(args.language) || "代码") + "\n" + code);
        }
      }
    }
  } else if (item.type === "FileChange") {
    const files = Array.isArray(item.changes) ? item.changes.map(f => f?.path) : Object.keys(item.changes ?? {});
    for (const file of files.slice(0,8)) line("文件", file);
  } else if (item.type === "ImageView") {
    line("图片", item.path);
    if (typeof item.path === "string" && /\.(?:png|jpe?g|webp|gif)$/i.test(item.path) && excerpt(item.path, 2048) === item.path)
      imagePath = item.path;
  }
  else if (item.type === "WebSearch") line("搜索", item.query ?? item.action?.query);
  const ms = item.duration_ms ?? (duration?.secs * 1000 + (duration?.nanos ?? 0) / 1e6);
  if (Number.isFinite(ms) && ms >= 0) lines.push("用时 " + (ms < 1000 ? Math.round(ms) + " ms" : (ms/1000).toFixed(1) + " s"));
  if (!lines.length) return;
  return { ...(imagePath ? { imagePath } : {}), summary: excerpt(summary.split("\n").find(Boolean), 84), detail:lines.join("\n").slice(0,2600) };
}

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

// Claude supplies a tool_use block followed by a tool_result in a user
// envelope. Only project public fields. Never copy the result or patch body.
const claudeLabels = {
  ToolSearch:"查找工具", Read:"读取文件", Write:"写入文件", Edit:"编辑文件", MultiEdit:"编辑文件",
  NotebookEdit:"编辑笔记本", Bash:"运行命令", PowerShell:"运行命令", Glob:"查找文件",
  Grep:"搜索内容", WebSearch:"搜索网页", WebFetch:"读取网页", Agent:"调用子任务",
  Task:"调用子任务", TodoWrite:"更新待办", Skill:"使用技能", AskUserQuestion:"询问用户",
  TaskCreate:"创建任务", TaskUpdate:"更新任务", TaskList:"查看任务列表", TaskGet:"查看任务",
  EnterPlanMode:"进入计划模式", ExitPlanMode:"退出计划模式",
};
function claudeTool(block) {
  const name = identifier(block.name) || "调用工具";
  const input = block.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return { role:"tool", text:name };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const label = mcp ? mcp[1] + " · " + mcp[2] : Object.hasOwn(claudeLabels,name) ? claudeLabels[name] : name;
  let display;
  if (mcp) {
    display = actionDetails({type:"McpToolCall",tool:mcp[2],arguments:input});
  } else {
    const lines = [];
    let hint = "";
    function add(key, value) {
      const text = excerpt(value, key === "命令" ? 900 : 220);
      if (!text) return;
      hint ||= text;
      lines.push(key + "  " + text);
    }
    if (name === "ToolSearch") {
      const query = excerpt(input.query,220);
      const target = /^select:(?:mcp__[^,]+?__)?([\w.:-]+)$/.exec(query);
      if (target) hint = target[1];
      add("查询", query);
      if (Number.isSafeInteger(input.max_results)) lines.push("最多返回 " + input.max_results + " 项");
    } else if (name === "Bash" || name === "PowerShell") {
      add("说明", input.description);
      add("命令", input.command);
    } else {
      add("任务",input.subject ?? input.description);
      add("查询",input.query);
      add("匹配",input.pattern);
      add("文件",input.file_path ?? input.notebook_path);
      add("路径",input.path);
      add("网页",input.url);
      add("技能",input.skill);
      if (name === "Read") {
        if (Number.isSafeInteger(input.offset)) lines.push("起始行 " + input.offset);
        if (Number.isSafeInteger(input.limit)) lines.push("行数 " + input.limit);
        add("页码",input.pages);
      }
      if (name === "TodoWrite" && Array.isArray(input.todos)) add("待办", input.todos.length + " 项");
    }
    if (lines.length) display = {summary:excerpt(hint.split("\n")[0],84), detail:lines.join("\n").slice(0,1600)};
  }
  return { role:"tool", text:label, ...display, claudeTool:true };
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
    if (type === "context_compacted" && active) {
      activity(active).steps.push({role:"tool",text:"上下文已压缩"});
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
    const display = actionDetails(item);
    if (display) {
      if (!display.summary && step.summary) {
        display.summary = step.summary;
        display.detail = (step.detail + "\n" + display.detail).slice(0,2600);
      }
      Object.assign(step, display);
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
      const hooks = new Map();
      const items = steps.flatMap((m) => {
        if (m.hook) {
          const previous = hooks.get(m.hook);
          if (previous) {
            previous.summary = ++previous.count + " 次未执行";
            return [];
          }
          const approval = m.hook === "approval";
          const notice = {
            ...m, count: 1, summary: "1 次未执行",
            text: approval ? "Hooks 待复核" : "Hook 未执行",
            detail: approval
              ? "插件内容有变化，相关 Hook 未运行。请在终端核对变更后决定是否信任。"
              : "请在终端查看具体原因。"
          };
          hooks.set(m.hook, notice);
          return [notice];
        }
        if (m.claudeTool) {
          const { claudeTool, pending, ...step } = m;
          if (pending && live && m === last) step.text += " · 执行中";
          return [step];
        }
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
module.exports = { publicTurns, groupActivity, claudeTool };
