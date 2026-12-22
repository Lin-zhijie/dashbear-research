// 只解释本连接收到的公开字段。没有执行者标识的普通工具继续走工具卡。
function claudeChild(adapter, f) {
  const map = (adapter.agentTasks ??= new Map());
  const tools = (adapter.agentTools ??= new Set());
  const send = (id, data) => adapter.emit({ type: "agent", id, ...data });
  if (f.type === "system" && f.task_id) {
    if (
      f.subtype === "task_started" &&
      !f.ambient &&
      !f.skip_transcript &&
      (["local_agent", "local_subagent", "subagent", "teammate"].includes(f.task_type) ||
        (f.task_type == null && f.subagent_type))
    ) {
      map.set(f.task_id, f.tool_use_id || f.task_id);
      tools.add(map.get(f.task_id));
    }
    const id = map.get(f.task_id);
    if (id && ["task_started", "task_progress", "task_updated", "task_notification"].includes(f.subtype)) {
      send(id, {
        name: f.subagent_type,
        parent: map.get(f.parent_task_id),
        parentTaskId: f.parent_task_id,
        taskId: f.task_id,
        detail: f.summary || f.description || f.patch?.description,
        status: f.status,
      });
      return true;
    }
  }
  if (f.parent_tool_use_id) {
    const id = f.parent_tool_use_id;
    tools.add(id);
    // 完整公开块与流式增量二选一，绝不把子线程增量写到主回答。
    if (Array.isArray(f.message?.content))
      for (const c of f.message.content) {
        if (f.type === "assistant" && c.type === "text") send(id, { detail: c.text });
        if (c.type === "tool_use") send(id, { detail: "使用工具 · " + c.name });
        if (c.type === "tool_result") send(id, { detail: c.is_error ? "工具执行失败" : "工具执行完成" });
      }
    return true;
  }
  return false;
}

function claudeBlock(adapter, c) {
  if (c.type === "tool_use" && ["Task", "Agent"].includes(c.name) && c.id) {
    adapter.agentTools.add(c.id);
    adapter.emit({ type: "agent", id: c.id, name: c.input?.subagent_type, detail: c.input?.description });
    return true;
  }
  if (c.type === "tool_result" && adapter.agentTools.has(c.tool_use_id)) {
    // 后台任务的启动回执不代表执行完成，等待 task_notification。
    const background = [...adapter.agentTasks.values()].includes(c.tool_use_id);
    if (!c.is_error && [...(adapter.taskRuns?.values() || [])].some((run) => run.id === c.tool_use_id && run.background))
      return true;
    adapter.emit({
      type: "agent",
      id: c.tool_use_id,
      status: c.is_error ? "failed" : background ? undefined : "completed",
      detail:
        typeof c.content === "string"
          ? c.content
          : c.content
              ?.filter?.((v) => v.type === "text")
              .map((v) => v.text)
              .join("\n"),
    });
    return true;
  }
  return false;
}

// OpenCode 和 Antigravity 各自显式报告子会话。仅接入本轮根会话，回放、未知方言与私有思考都不入库。
function acpChild(adapter, method, p) {
  const provider = adapter.session.provider;
  const open = provider === "opencode" && method?.replace(/^_/, "") === "opencode/session/child_update";
  const agy = provider === "agy" && method === "antigravity/session/child_update";
  const u = p.update;
  const tool = ["tool_call", "tool_call_update"].includes(u?.sessionUpdate);
  if (!open && !agy) {
    // agy 还会在主会话中用子会话 UUID 前缀标出工具归属。
    if (provider !== "agy" || method !== "session/update" || p.sessionId !== adapter.id || !tool)
      return false;
    const child = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):.+/i.exec(
      u.toolCallId,
    )?.[1];
    if (!child || child.toLowerCase() === adapter.id?.toLowerCase()) return false;
    p = { ...p, rootSessionId: p.sessionId, childSessionId: child, type: "update" };
  }
  if (
    !adapter.active ||
    !adapter.id ||
    p.rootSessionId !== adapter.id ||
    p._meta?.isReplay ||
    !p.childSessionId ||
    p.childSessionId === adapter.id ||
    (open && !p.parentSessionId)
  )
    return true;
  const info = {
    type: "agent",
    id: p.childSessionId,
    name: open ? p.title : p.label,
    parent: open && p.parentSessionId !== adapter.id ? p.parentSessionId : undefined,
    direct: open && p.parentSessionId === adapter.id,
  };
  if (p.type === "status") {
    adapter.emit({ ...info, status: open ? p.status : p.state, detail: open ? p.error?.message : p.error });
  } else if (p.type === "update") {
    if (tool) adapter.emit({ ...info, detail: [u.title, u.status].filter(Boolean).join(" · ") });
    if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text")
      adapter.emit({ ...info, detail: u.content.text, chunk: true });
  }
  return true;
}

function codexChildren(adapter, item, started) {
  // 两代协议可能交错。只把根线程发来的原生标识挂到本轮，不能靠文字认领执行者。
  if (item.senderThreadId && item.senderThreadId !== adapter.id) return true;
  const valid = (id) => typeof id === "string" && !!id && id.length <= 256 && id !== adapter.id;
  const model = [item.model, item.reasoningEffort].filter(Boolean).join(" · ");
  if (item.type === "subAgentActivity") {
    const id = item.agentThreadId;
    if (!valid(id)) return true;
    const status = { started: "running", interrupted: "interrupted", completed: "completed" }[item.kind];
    if (started && item.kind !== "started") return true;
    adapter.emit({
      type: "agent",
      id,
      name: item.agentPath,
      status,
      detail: item.kind === "started" && model ? "执行模型 · " + model : undefined,
    });
    return true;
  }
  const states = item.agentsStates || {};
  const ids = new Set([
    ...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []),
    ...Object.keys(states),
  ].filter(valid));
  // spawn 的开始帧通常还没有接收线程。等回执再开卡，避免普通工具永远显示运行中。
  if (!ids.size) return started;
  for (const id of ids) {
    const state = states[id];
    const label = new Map([
      ["spawnAgent", "启动"],
      ["wait", "等待结果"],
      ["sendInput", "补充输入"],
      ["sendMessage", "发送消息"],
      ["followupTask", "跟进任务"],
      ["resumeAgent", "恢复执行"],
      ["interruptAgent", "中断"],
      ["closeAgent", "结束"],
    ]).get(item.tool);
    adapter.emit({
      type: "agent",
      id,
      status: state?.status || (item.tool === "spawnAgent" ? "pendingInit" : undefined),
      detail: [label || item.tool, item.tool === "spawnAgent" && model && "请求模型 " + model, state?.message || item.prompt].filter(Boolean).join(" · "),
    });
  }
  return true;
}

// 媒体只接收协议内联内容。模型给出的 URL 或文件路径不能变成本机读取请求。
function recordMedia(j, s, event) {
  const { data, mime, name, text } = event;
  let file;
  try {
    if (typeof text === "string" && text && text.length <= 16 * 1024 * 1024) {
      file = j.upload(s, { name: "助手文档.txt", mime: "text/plain", bytes: Buffer.from(text) });
    } else {
      if (!data || typeof data !== "string" || data.length > 23 * 1024 * 1024) throw Error();
      const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(data);
      const format = match?.[1] || mime;
      if (!/^image\/(png|jpeg|gif|webp)$/.test(format)) throw Error();
      const encoded = data.slice(match?.[0].length || 0).replace(/\s/g, "");
      const bytes = Buffer.from(encoded, "base64");
      if (!bytes.length || bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, ""))
        throw Error();
      file = j.upload(s, { name: "助手图片." + format.split("/")[1], mime: format, bytes });
    }
    j.transaction(() => {
      j.file(s, file.id, "claim");
      j.message(s, { type: "media", text: file.name, attachments: [file] });
    });
  } catch {
    if (file) {
      try {
        j.file(s, file.id, "remove");
      } catch {}
    }
    j.message(s, {
      type: "notice",
      text:
        "助手媒体未保存 · 仅支持 16 MiB 以内的内联图片或文本，外部资源未加载。" +
        (typeof name === "string" ? name.slice(0, 120) : ""),
    });
  }
}
module.exports = { acpChild, claudeChild, claudeBlock, codexChildren, recordMedia };
