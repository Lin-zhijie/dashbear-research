// Claude Agent SDK 的输入流跨轮保留。模型目录查询不向队列投递提示词。
// 设计参考 stablyai/orca (MIT, Copyright (c) 2026 Lovecast Inc.)，见 THIRD_PARTY_NOTICES.md。
const { claudeChild, claudeBlock } = require("./playback.cjs");
const { claudeOptions, contextBlocks, resetDeltaState } = require("./bot-context.cjs");
const { spawn } = require("node:child_process");
const { launch, timeout, terminate, additionalDirectories } = require("./transport.cjs");
const { roleTools } = require("./role-tools.cjs");
const { claudeTool } = require("./tool-activity.cjs");
function claudePermissionMode(session) {
  if (session.workMode === "plan") return "plan";
  if (session.permission === "fullAccess") return "bypassPermissions";
  if (session.permission === "autoReview") return "acceptEdits";
  return session.workMode || "default";
}
class ClaudeAdapter {
  constructor(session, dir, emit, ask) {
    Object.assign(this, { session, dir, emit, ask });
    this.catalog = { models: [], commands: [] };
  }
  async fork(checkpoint) {
    const { forkSession } = await import("@anthropic-ai/claude-agent-sdk");
    return (await forkSession(this.session.nativeId, { dir: this.session.cwd, upToMessageId: checkpoint }))
      .sessionId;
  }
  async *inputs() {
    while (!this.closed) {
      if (!this.message) await new Promise((resolve) => (this.wake = resolve));
      if (this.closed) return;
      const value = this.message;
      this.message = null;
      yield value;
    }
  }
  async init() {
    const s = this.session,
      { file, args, env } = await launch(s, this.dir);
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    this.roleTools = await roleTools(s);
    if (this.closed) {
      this.roleTools?.close?.();
      throw Error("已取消启动");
    }
    this.roleTools?.configure?.(env);
    if (s.workMode && !["plan", "default"].includes(s.workMode)) throw Error("Claude 未确认工作模式");
    const sysVer = s.guidance?.systemVersion || "";
    const keepOldPrefix = Boolean(
      s.nativeId && !s.pendingPrefixRefresh && sysVer && s.nativePrefixVersion !== sysVer,
    );
    this.wrotePrefix = !keepOldPrefix;
    if (this.wrotePrefix && sysVer) {
      this.prefixWrittenVersion = sysVer;
      this.lastSystemVersion = sysVer;
    }
    const settingsIdx = args.indexOf("--settings");
    const settingsFile = settingsIdx >= 0 ? args[settingsIdx + 1] : undefined;
    const sourcesIdx = args.indexOf("--setting-sources");
    const settingSources =
      sourcesIdx >= 0 && typeof args[sourcesIdx + 1] === "string"
        ? args[sourcesIdx + 1].split(",").map((x) => x.trim()).filter(Boolean)
        : ["user", "project", "local"];
    this.query = query({
      prompt: this.inputs(),
      options: {
        cwd: s.cwd,
        additionalDirectories: additionalDirectories(s),
        env,
        pathToClaudeCodeExecutable: file,
        includePartialMessages: true,
        permissionMode: claudePermissionMode(s),
        ...(s.permission === "fullAccess" ? { allowDangerouslySkipPermissions: true } : {}),
        settingSources,
        ...claudeOptions(s, { skipSystemPrompt: keepOldPrefix }),
        ...(this.roleTools ? { strictMcpConfig: true, mcpServers: this.roleTools.servers } : {}),
        ...(settingsFile ? { settings: settingsFile } : {}),
        ...(s.model ? { model: s.model } : {}),
        ...(s.effort ? { effort: s.effort } : {}),
        ...(s.nativeId ? { resume: s.nativeId } : {}),
        spawnClaudeCodeProcess: (opts) => {
          if (this.closed) throw Error("已取消启动");
          this.child = spawn(opts.command, opts.args, {
            cwd: opts.cwd,
            env: opts.env,
            windowsHide: true,
            detached: process.platform !== "win32",
            stdio: "pipe",
          });
          this.child.stderr.resume();
          return this.child;
        },
        canUseTool: (tool, input, meta) => this.permission(tool, input, meta),
        onUserDialog: async () => ({ behavior: "cancelled" }),
      },
    });
    this.consume().catch((error) => {
      if (!this.closed) {
        this.active?.reject(error);
        this.emit({ type: "disconnect", error });
      }
    });
    if (this.roleTools) {
      const init = await timeout(this.query.initializationResult());
      if (!init.mcp_servers_applied)
        throw Error("Claude 未确认会话工具配置，未发送消息。");
      for (let attempt = 0; ; attempt++) {
        const servers = await timeout(this.query.mcpServerStatus());
        if (servers.some(row => row.name !== "dashbear_role" && row.status === "connected"))
          throw Error("Claude 仍有其他 MCP 工具可用，未发送消息。");
        const server = servers.find(row => row.name === "dashbear_role");
        if (server?.status === "connected" && this.roleTools.ready((server.tools || []).map(t => t.name))) break;
        if (attempt >= 120 || server?.status !== "pending" || this.closed)
          throw Error("Claude 未能加载本次会话工具，请检查内核与插件的运行版本。");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  }
  async consume() {
    for await (const frame of this.query) if (!this.closed) this.frame(frame);
    throw Error("Claude 连接已结束");
  }
  async permission(tool, input, { requestId, signal, agentID }) {
    const deny = { behavior: "deny", message: "未获允许" };
    if (!this.active || signal?.aborted) return deny;
    if (agentID && (this.taskRuns?.get(agentID)?.stopping || this.taskRuns?.get(agentID)?.finished))
      return deny;
    const nativeAgentID = agentID;
    agentID = this.agentTasks?.get(agentID) || agentID;
    const id = requestId || require("node:crypto").randomUUID();
    const withdraw = () => this.emit({ type: "withdraw", id });
    signal?.addEventListener("abort", withdraw, { once: true });
    try {
      if (tool === "AskUserQuestion") {
        const questions = input.questions.map((q, i) => ({
          id: String(i),
          text: q.question,
          multiple: q.multiSelect,
          options: q.options.map((o) => o.label),
        }));
        const { answers } = await this.ask({
          id,
          kind: "question",
          agentID,
          nativeAgentID,
          title: "需要回答",
          questions,
          options: [],
        });
        if (signal?.aborted) return deny;
        const response = Object.fromEntries(questions.map((q) => [q.text, answers[q.id].join(", ")]));
        return {
          behavior: "allow",
          updatedInput: {
            ...input,
            answers: response,
          },
        };
      }
      if (tool !== "AskUserQuestion" && this.session.permission === "fullAccess") {
        return { behavior: "allow", updatedInput: input };
      }
      const { optionId } = await this.ask({
        id,
        kind: "approval",
        agentID,
        nativeAgentID,
        title: [tool, input.command || input.file_path].filter(Boolean).join(" "),
        options: [
          { id: "deny", label: "拒绝" },
          { id: "allow", label: "允许一次" },
        ],
      });
      return optionId === "allow" && !signal?.aborted ? { behavior: "allow", updatedInput: input } : deny;
    } catch {
      return deny;
    } finally {
      signal?.removeEventListener("abort", withdraw);
    }
  }
  async discover() {
    if (!this.query) await this.init();
    if (this.session.modelsOnly) {
      const models = await timeout(this.query.supportedModels());
      this.catalog = {
        workModes: ["default", "plan"],
        models: models.map((m) => ({
          id: m.value,
          label: m.displayName || m.value,
          efforts: m.supportedEffortLevels || [],
        })),
        commands: [],
      };
      return this.catalog;
    }
    const [models, commands] = await timeout(
      Promise.all([this.query.supportedModels(), this.query.supportedCommands()]),
    );
    this.catalog = {
      workModes: ["default", "plan"],
      models: models.map((m) => ({
        id: m.value,
        label: m.displayName || m.value,
        efforts: m.supportedEffortLevels || [],
      })),
      commands: commands.map((c) => ({ name: c.name, description: c.description })),
    };
    return this.catalog;
  }
  async prepare() {
    if (!this.query) await this.init();
    const targetMode = claudePermissionMode(this.session);
    if (this.session.workMode || targetMode !== "default") {
      const applied =
        typeof this.query.setPermissionMode === "function"
          ? await timeout(this.query.setPermissionMode(targetMode), 8000).catch(() => null)
          : null;
      if (this.session.workMode && applied?.mode !== this.session.workMode)
        throw Error("Claude 未确认工作模式，未投递");
    }
  }
  async setLiveOption(next) {
    if (!this.query || this.closed) return false;
    if (next.effort !== undefined && next.effort !== this.session.effort) return false;
    try {
      if (next.permission !== undefined) {
        const target = claudePermissionMode({ ...this.session, permission: next.permission });
        if (typeof this.query.setPermissionMode === "function") {
          await timeout(this.query.setPermissionMode(target), 6000);
        } else {
          return false;
        }
      }
      if (next.model !== undefined) {
        if (typeof this.query.setModel !== "function") return false;
        await timeout(this.query.setModel(next.model || undefined), 6000);
      }
      return true;
    } catch {
      return false;
    }
  }
  async send(text, files) {
    if (!this.query) await this.init();
    this.roleTools?.notify(this.emit);
    const content = files
      .filter((f) => f.image)
      .map((f) => ({ type: "image", source: { type: "base64", media_type: f.mime, data: f.data } }));
    content.unshift(...contextBlocks(this, text));
    if (text) content.push({ type: "text", text });
    // 任务可在同一原生身份下重开。只给本轮明确声明的后台代理提供停止入口。
    this.agentTasks = new Map();
    this.agentTools = new Set();
    this.taskRuns = new Map();
    this.used = null;
    this.sawText = false;
    this.block = undefined;
    return new Promise((resolve, reject) => {
      this.active = { resolve, reject };
      this.message = {
        type: "user",
        session_id: this.session.nativeId || "",
        message: { role: "user", content },
        parent_tool_use_id: null,
      };
      this.wake?.();
    });
  }
  frame(f) {
    if (!this.active || (this.id && f.session_id && this.id !== f.session_id)) return;
    // 后台 Agent 的回报会自动开启一次主助手续答。即使通知早于首个 result，
    // 也要等到该通知之后的 init 和 result，期间不允许队列抢占当前轮次。
    if (f.type === "system" && f.subtype === "init") {
      clearTimeout(this.resumeTimer);
      this.waitingForReport = false;
      for (const run of this.taskRuns.values()) if (run.finished) run.reported = true;
    }
    if (f.type === "rate_limit_event")
      return this.emit({
        type: "limit",
        limit: require("./service.cjs").limits("claude", f.rate_limit_info),
      });
    const task = f.task_id && this.taskRuns?.get(f.task_id);
    if (
      task &&
      f.run_id &&
      task.runId !== f.run_id &&
      (f.subtype !== "task_started" || f.run_id < task.runId)
    )
      return;
    if (task && f.subtype === "task_started") {
      if (!f.run_id || task.runId === f.run_id) return;
      this.emit({ type: "agentEnded", agentID: task.id, replaced: true });
    }
    if (claudeChild(this, f)) {
      const id = this.agentTasks?.get(f.task_id);
      if (id && f.subtype === "task_started" && typeof f.run_id === "string") {
        const run = { id, runId: f.run_id, background: !!f.is_backgrounded };
        (this.taskRuns ??= new Map()).set(f.task_id, run);
        this.emit({
          type: "agent",
          id,
          status: "running",
          taskId: f.task_id,
          runId: f.run_id,
          canStop: run.background && typeof this.query?.stopTask === "function",
        });
      }
      if (task && f.subtype === "task_updated" && typeof f.patch?.is_backgrounded === "boolean") {
        task.background = f.patch.is_backgrounded;
        this.emit({
          type: "agent",
          id: task.id,
          canStop: task.background && typeof this.query?.stopTask === "function",
        });
      }
      if (task && f.subtype === "task_notification") {
        task.finished = true;
        this.watchReport();
      }
      if (f.subtype === "task_notification" && this.agentTasks?.has(f.task_id))
        this.emit({ type: "agentEnded", agentID: this.agentTasks.get(f.task_id) });
      return;
    }
    if (f.session_id && !this.id) {
      if (this.session.nativeId && this.session.nativeId !== f.session_id)
        throw Error("Claude 原生 ID 已改变");
      this.id = f.session_id;
      this.emit({ type: "native", id: this.id, fork: "native" });
      if (this.wrotePrefix && this.prefixWrittenVersion) {
        this.emit({ type: "prefixSync", version: this.prefixWrittenVersion });
      }
    }
    // 只读本轮主助手的 SDK 错误枚举。子任务失败不推断成根会话失败。
    if (f.type === "assistant" && !f.parent_tool_use_id) this.active.assistantError = f.error;
    if (f.type === "stream_event") {
      const e = f.event;
      if (e.type === "message_start") this.block = e.message.id;
      if (e.delta?.type === "text_delta") this.sawText = true;
      if (e.delta?.type === "text_delta")
        this.emit({ type: "text", key: this.block + ":" + e.index, delta: e.delta.text });
      if (e.delta?.type === "thinking_delta") this.emit({ type: "thinking" });
    }
    if (f.type === "assistant" || f.type === "user") {
      const m = f.message;
      if (f.type === "assistant" && f.uuid) this.emit({ type: "checkpoint", id: f.uuid });
      if (f.type === "assistant" && m.usage) {
        const u = m.usage;
        this.used =
          (u.input_tokens || 0) +
          (u.cache_read_input_tokens || 0) +
          (u.cache_creation_input_tokens || 0) +
          (u.output_tokens || 0);
        this.model = m.model;
      }
      if (Array.isArray(m.content))
        m.content.forEach((c, index) => {
          if (c.type === "text" && f.type === "assistant") this.sawText = true;
          if (c.type === "text" && f.type === "assistant")
            this.emit({ type: "text", key: m.id + ":" + index, final: c.text });
          if (claudeBlock(this, c)) return;
          if (c.type === "image" && f.type === "assistant")
            this.emit({ type: "media", mime: c.source?.media_type, data: c.source?.data });
          if (c.type === "tool_use" || c.type === "tool_result") this.emit(claudeTool(c));
        });
    }
    if (f.type === "system" && f.subtype === "compact_boundary") {
      resetDeltaState(this);
      this.emit({ type: "compacted", text: "已压缩上下文" });
    }
    if (f.type === "result") {
      if (this.used)
        this.emit({
          type: "usage",
          used: this.used,
          limit: f.modelUsage?.[this.model]?.contextWindow,
          estimated: true,
        });
      if (f.is_error || f.subtype !== "success")
        this.active.reject(
          Object.assign(Error(f.errors?.[0] || f.result || f.subtype), {
            assistantError: this.active.assistantError,
          }),
        );
      else {
        if (!this.sawText && f.result) this.emit({ type: "text", final: f.result });
        if ([...this.taskRuns.values()].some((run) => run.background && !run.reported)) {
          this.sawText = false;
          this.waitingForReport = true;
          this.active.continued = true;
          this.watchReport();
          return;
        }
        if (!this.active.continued && Number.isFinite(f.duration_ms))
          this.emit({ type: "checkpoint", durationMs: f.duration_ms });
        this.active.resolve();
      }
      clearTimeout(this.resumeTimer);
      this.active = null;
    }
  }
  watchReport() {
    // 只限制全部后台工作结束后等待 SDK 唤醒的间隙，不限制子任务或主助手的执行时间。
    if (!this.waitingForReport || [...this.taskRuns.values()].some((run) => run.background && !run.finished))
      return;
    clearTimeout(this.resumeTimer);
    const turn = this.active;
    this.resumeTimer = setTimeout(() => {
      if (this.active !== turn || !this.waitingForReport) return;
      turn.reject(Error("已收到子任务终态，Claude 尚未接续汇总。请查看子任务记录。"));
    }, 30000);
    this.resumeTimer.unref?.();
  }
  async stopAgent({ taskId, runId, agentID }) {
    const task = this.taskRuns?.get(taskId);
    if (
      !this.active ||
      !task?.background ||
      task.finished ||
      task.stopping ||
      task.id !== agentID ||
      task.runId !== runId ||
      !this.query?.stopTask
    )
      throw Error("当前连接没有可停止的该次子任务");
    task.stopping = true;
    try {
      await timeout(this.query.stopTask(taskId), 5000);
    } catch {
      throw Error("停止结果未确认，请核对子任务状态，未重复请求");
    }
  }
  cancel() {
    return this.query?.interrupt();
  }
  async interruptTurn() {
    if (!this.active || !this.query || this.closed) return false;
    const turn = this.active;
    let settled = false;
    const done = new Promise((resolve) => {
      const prevResolve = turn.resolve;
      const prevReject = turn.reject;
      turn.resolve = (v) => {
        settled = true;
        resolve(true);
        prevResolve(v);
      };
      turn.reject = (e) => {
        settled = true;
        resolve(true);
        prevReject(e);
      };
    });
    try {
      await timeout(Promise.resolve().then(() => this.query.interrupt()), 800);
      await timeout(done, 1000);
    } catch {}
    return settled && !this.closed && !this.active;
  }
  async close() {
    this.closed = true;
    clearTimeout(this.resumeTimer);
    this.wake?.();
    this.roleTools?.close?.();
    this.active?.reject(Error("已停止"));
    try {
      this.query?.close();
    } finally {
      await terminate(this.child);
    }
  }
}
module.exports = { ClaudeAdapter };
