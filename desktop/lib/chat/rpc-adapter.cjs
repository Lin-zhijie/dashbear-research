// 协议与模型方言参考 stablyai/orca (MIT, Copyright (c) 2026 Lovecast Inc.)，见 THIRD_PARTY_NOTICES.md。
const { connect, launch, timeout, additionalDirectories } = require("./transport.cjs");
const { roleTools } = require("./role-tools.cjs");
const { instructions, contextBlocks } = require("./bot-context.cjs");
const { pathToFileURL } = require("node:url");
const commands = { agy: ["acp"], dsh: ["--profile", "acp"], opencode: ["acp"] };
// 表单回答只返回声明的字段。拒绝无法表示的复合对象，避免把问题当成授权。
async function answerForm(schema, ask, id, title) {
  const fields = Object.entries(schema.properties || {});
  if (
    !fields.length ||
    fields.some(([, f]) => !["string", "boolean", "integer", "number", "array"].includes(f.type))
  )
    return { action: "cancel" };
  const questions = fields.map(([key, f]) => ({
    id: key,
    text: f.title || f.description || key,
    multiple: f.type === "array",
    options: f.type === "boolean" ? ["true", "false"] : (f.enum || f.items?.enum || []).map(String),
  }));
  const { answers } = await ask({ id, title, kind: "question", questions, options: [] });
  const content = Object.create(null);
  for (const [key, f] of fields) {
    const v = answers[key][0];
    if (f.type === "boolean" && !["true", "false"].includes(v)) return { action: "cancel" };
    if (["integer", "number"].includes(f.type) && !Number.isFinite(Number(v))) return { action: "cancel" };
    content[key] =
      f.type === "array"
        ? answers[key]
        : f.type === "boolean"
          ? v === "true"
          : f.type === "string"
            ? v
            : Number(v);
  }
  return { action: "accept", content };
}
const opts = (items = []) => items.flatMap((x) => (x.options ? opts(x.options) : [x]));
function acpOptions(data) {
  const cfg = data.configOptions || [],
    model = cfg.find((c) => c.category === "model" || c.id === "model");
  const effort = cfg.find((c) => /reasoning_effort|effort|thinking/.test(c.category + " " + c.id));
  return {
    model,
    effort,
    models: opts(model?.options || data.models?.availableModels).map((row) => {
      const id = row.value ?? row.modelId;
      return {
        id,
        label: row.name || id,
        efforts: !model || id === model.currentValue ? opts(effort?.options).map((x) => x.value) : [],
      };
    }),
  };
}
// 单会话连接只路由本次打开的线程。未识别的反向 RPC 明确拒绝，绝不回车代选。
const { codexChildren, acpChild } = require("./playback.cjs");
const { acpModes, limits } = require("./service.cjs");
class RpcAdapter {
  constructor(session, dir, emit, ask, open = connect, resolve = launch) {
    Object.assign(this, { session, dir, emit, ask, open, resolve });
    // 只认本轮在当前根会话收到的原生子标识。绝不从工具正文猜测执行者。
    this.children = new Map();
    this.childTools = new Map();
    this.emit = (event) => {
      if (event.type === "agent" && this.active && event.id && event.id !== this.id) {
        if (
          [
            "completed",
            "failed",
            "cancelled",
            "aborted",
            "stopped",
            "errored",
            "notFound",
            "interrupted",
            "shutdown",
          ].includes(event.status)
        ) {
          this.children.delete(event.id);
          emit({ type: "agentEnded", agentID: event.id });
        } else if (!this.children.has(event.id)) this.children.set(event.id, null);
      }
      emit(event);
    };
    this.codex = session.provider === "codex";
    this.catalog = { models: [], commands: [] };
  }
  async init() {
    const s = this.session,
      spec = await this.resolve(s, this.dir);
    if (s.provider === "opencode")
      Object.assign(spec.env, { OPENCODE_CLIENT: "acp", OPENCODE_ENABLE_QUESTION_TOOL: "false" });
    this.roleTools = await roleTools(s);
    if (this.closed) {
      this.roleTools?.close?.();
      throw Error("已取消启动");
    }
    this.roleTools?.configure?.(spec.env);
    const dirs = additionalDirectories(s);
    if (this.codex && dirs.length) this.runtimeWorkspaceRoots = [s.cwd, ...dirs];
    this.mcpServers = Object.entries(this.roleTools?.servers || {}).map(([name, config]) => ({
      ...config, name, env: Object.entries(config.env).map(([name, value]) => ({ name, value })),
    }));
    spec.args = this.codex
      ? [
          ...spec.args.filter((_, i) => i < spec.args.indexOf("--model") || !spec.args.includes("--model")),
          ...(this.roleTools ? ["-c", "features.apps=false", "-c", "features.plugins=false",
            "-c", "features.skill_mcp_dependency_install=false"] : []),
          "app-server",
          "--listen",
          "stdio://",
        ]
      : s.provider === "agy"
        ? [...commands.agy, ...dirs.flatMap((dir) => ["--add-dir", dir])]
        : commands[s.provider];
    if (s.provider === "dsh" && s.discovery) {
      // 探测会话独立保存，避免写入用户历史。参考 Orca 的 dsh-acp-launch-spec。
      const fs = require("node:fs"),
        path = require("node:path");
      const base = path.join(this.dir, "chat", "dsh-probe");
      fs.mkdirSync(path.join(base, "sessions"), { recursive: true });
      const patch = path.join(base, "sessions.patch.json");
      fs.writeFileSync(
        patch,
        JSON.stringify([
          { id: "session-persistence-jsonl", config: { root: path.join(base, "sessions") } },
          { id: "session-query-sqlite", disabled: true },
        ]),
      );
      spec.args = [...spec.args, "--patch", patch];
    }
    spec.args = [...(spec.prefix || []), ...spec.args];
    this.rpc = this.open(
      spec,
      s.cwd,
      (frame) => this.frame(frame),
      (err) => this.fail(err),
    );
    if (this.codex) {
      await this.rpc.call("initialize", {
        clientInfo: { name: "dashbear", title: "DashBear", version: "1.0" },
        capabilities: { experimentalApi: true },
      });
      this.rpc.notify("initialized");
      if (this.roleTools) {
        // Codex 对配置做深合并。只传新表不会清空全局或项目级配置，逐项关停后再按线程注入。
        const { config } = await this.rpc.call("config/read", { cwd: s.cwd, includeLayers: false });
        if (!config || config.mcp_servers?.dashbear_role) throw Error("无法确认 Codex 的会话工具配置。");
        const disabled = Object.keys(config.mcp_servers || {}).map(name => [name, { enabled: false }]);
        this.threadConfig = {
          mcp_servers: { ...Object.fromEntries(disabled), ...this.roleTools.servers },
        };
      }
    } else {
      const hello = await this.rpc.call("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          elicitation: { form: {} },
          ...(s.provider === "opencode" ? { _meta: { "opencode/child-session-updates": true } } : {}),
        },
        clientInfo: { name: "dashbear", version: "1.0" },
      });
      this.caps = hello.agentCapabilities || {};
    }
  }
  async discover() {
    if (!this.rpc) await this.init();
    if (!this.codex) {
      if (!this.id) await this.start();
      await new Promise((resolve) => setTimeout(resolve, 150));
      return this.catalog;
    }
    const models = [];
    let cursor;
    do {
      const page = await this.rpc.call("model/list", { limit: 100, includeHidden: false, cursor });
      for (const row of page.data)
        if (!row.hidden)
          models.push({
            id: row.model || row.id,
            label: row.displayName || row.model || row.id,
            efforts: (row.supportedReasoningEfforts || []).map((e) => e.reasoningEffort),
          });
      cursor = page.nextCursor;
    } while (cursor && models.length < 2000);
    this.catalog.models = models;
    this.catalog.workModes = await this.codexModes();
    const skills = await this.rpc.call("skills/list", { cwds: [this.session.cwd] }, 4000).catch(() => null);
    this.catalog.commands = (skills?.data || [])
      .flatMap((d) => d.skills || [])
      .filter((x) => x.enabled !== false)
      .map((x) => ({ name: x.name, description: x.description }));
    return this.catalog;
  }
  // 独立连接只创建副本。Codex 核对返回的最后一轮，避免旧服务忽略 lastTurnId。
  async fork(checkpoint) {
    await this.init();
    const { nativeId, cwd, model } = this.session;
    if (this.codex) {
      const { thread } = await this.rpc.call("thread/fork", {
        threadId: nativeId,
        developerInstructions: instructions({ ...this.session, role: "subchat" }),
        ...(this.threadConfig ? { config: this.threadConfig } : {}),
        lastTurnId: checkpoint,
        cwd,
        runtimeWorkspaceRoots: this.runtimeWorkspaceRoots,
        model,
      });
      if (
        thread.turns?.at(-1)?.id !== checkpoint ||
        (thread.cwd && require("node:path").relative(cwd, thread.cwd))
      )
        throw Error("无法确认分支终点，请改用公开副本");
      return thread.id;
    }
    if (
      !this.caps.sessionCapabilities?.fork ||
      !(this.caps.sessionCapabilities.resume || this.caps.loadSession)
    )
      throw Error("CLI 未确认分支及恢复能力");
    return (await this.rpc.call("session/fork", { sessionId: nativeId, cwd, mcpServers: this.mcpServers })).sessionId;
  }
  async codexModes() {
    // 空目录与调用失败有不同含义。模型列表成功也不能证明模式查询成功。
    let reply;
    try {
      reply = await this.rpc.call("collaborationMode/list", {}, 4000);
    } catch (error) {
      this.catalog.modeStatus = error?.code === -32601 ? "known" : "error";
      return [];
    }
    const valid = Array.isArray(reply?.data) && reply.data.every((m) => typeof m?.mode === "string");
    this.catalog.modeStatus = valid ? "known" : "unknown";
    if (!valid) return [];
    const ids = reply.data.map((m) => m.mode);
    return ids.includes("default") && ids.includes("plan") ? ["default", "plan"] : [];
  }
  // 发送时以当前连接为准。失败发生在进入投递区间前，不替用户变更已选模式。
  checkMode(modes) {
    if (modes.includes(this.session.workMode)) return;
    const why =
      this.catalog.modeStatus === "error"
        ? "模式查询暂时失败"
        : this.catalog.modeStatus === "known"
          ? "当前服务未提供可用的模式组合"
          : "服务未确认模式能力";
    throw Error(why + "，未投递。请打开底部工作模式，重新检查或清除选择。");
  }
  async readLimits() {
    if (!this.rpc) await this.init();
    const result = await this.rpc.call("account/rateLimits/read", {}, 6000);
    return limits("codex", result.rateLimits);
  }
  async pauseGoal(goal) {
    const threadId = this.id;
    const current = (await this.rpc.call("thread/goal/get", { threadId }, 4000)).goal;
    if (
      this.closed ||
      current?.status !== "active" ||
      current.updatedAt !== goal.updatedAt ||
      current.objective !== goal.objective
    )
      throw Error("服务目标已变化，请重新核对");
    const reply = await this.rpc.call(
      "thread/goal/set",
      { threadId, origin: "user", status: "paused" },
      4000,
    );
    if (reply.goal?.status !== "paused") throw Error("服务尚未确认目标暂停");
    this.emit({ type: "goal", goal: reply.goal });
  }
  async start() {
    if (!this.rpc) await this.init();
    const s = this.session;
    if (this.codex) {
      const out = await this.rpc.call(s.nativeId ? "thread/resume" : "thread/start", {
        threadId: s.nativeId,
        developerInstructions: instructions(s) || undefined,
        ...(this.threadConfig ? { config: this.threadConfig } : {}),
        cwd: s.cwd,
        runtimeWorkspaceRoots: this.runtimeWorkspaceRoots,
        model: s.model,
        approvalPolicy: "on-request",
        sandbox: s.permission === "readOnly" ? "read-only" : "workspace-write",
      });
      this.id = out.thread.id;
      if (this.runtimeWorkspaceRoots) {
        if (out.sandbox?.type === "readOnly" && s.permission !== "readOnly")
          this.workspaceNotice = "Codex 返回了只读沙箱。原生文件操作将遵循本次会话的只读设置。";
        else if (this.runtimeWorkspaceRoots.some((dir) => !out.runtimeWorkspaceRoots?.includes(dir)))
          this.workspaceNotice = "Codex 未确认全部工作目录。访问会话目录外的文件时，可能需要另行授权。";
      }
      if (this.threadConfig) {
        s.onGuidance?.("developerInstructions");
        await this.checkCodexTools();
      }
      if (s.workMode) {
        this.checkMode(await this.codexModes());
        if (!(s.model || out.model)) throw Error("当前服务未确认工作模式所需的模型，未投递");
        this.collaborationMode = {
          mode: s.workMode,
          settings: {
            model: s.model || out.model,
            reasoning_effort: s.effort || out.reasoningEffort || null,
            developer_instructions: null,
          },
        };
      }
      if (out.thread.cwd && require("node:path").relative(s.cwd, out.thread.cwd))
        throw Error("原生线程目录不匹配");
    } else {
      const caps = this.caps.sessionCapabilities;
      const method = !s.nativeId ? "new" : caps?.resume ? "resume" : this.caps.loadSession ? "load" : null;
      if (!method) throw Error("该 CLI 未声明可恢复能力，请另建子会话");
      const out = await this.rpc.call("session/" + method, {
        cwd: s.cwd,
        mcpServers: this.mcpServers,
        sessionId: s.nativeId,
      });
      this.id = s.nativeId || out.sessionId;
      this.configure(out);
      if (s.workMode) {
        this.checkMode(this.catalog.workModes);
        const changed = await this.rpc.call("session/set_config_option", {
          sessionId: this.id,
          configId: "mode",
          value: s.workMode,
        });
        const mode = changed.configOptions?.find((c) => c.id === "mode");
        if (mode?.currentValue !== s.workMode) throw Error("CLI 未确认工作模式，未投递");
        const priorModel = this.config.model?.currentValue;
        this.configure(changed);
        if (priorModel && this.config.model?.currentValue !== priorModel)
          throw Error("工作模式改变了模型线路，请先在原客户端核对，未投递");
      }
      for (const key of ["model", "effort"]) {
        if (s[key] === undefined) continue;
        const opt = this.config[key];
        if (opt?.currentValue === s[key]) continue;
        if (opt) {
          const updated = await this.rpc.call("session/set_config_option", {
            sessionId: this.id,
            configId: opt.id,
            value: s[key],
          });
          this.configure(updated);
          if (this.config[key]?.currentValue !== s[key]) throw Error("CLI 未确认模型或推理强度");
        } else if (key === "model")
          await this.rpc.call("session/set_model", { sessionId: this.id, modelId: s.model });
        else throw Error("不支持此推理强度");
      }
    }
    if (!this.id || (s.nativeId && this.id !== s.nativeId)) throw Error("原生会话身份不匹配");
    this.emit({
      type: "native",
      id: this.id,
      fork: this.codex
        ? "native"
        : this.caps.sessionCapabilities?.fork &&
            (this.caps.sessionCapabilities.resume || this.caps.loadSession)
          ? "tip"
          : undefined,
    });
  }
  async checkCodexTools() {
    let cursor, ready = false;
    do {
      const page = await this.rpc.call("mcpServerStatus/list", { threadId: this.id, cursor });
      for (const row of page.data) {
        const tools = Object.keys(row.tools || {});
        if (row.name !== "dashbear_role") {
          if (tools.length) throw Error("Codex 仍有其他 MCP 工具可用，未发送消息。");
          continue;
        }
        ready = this.roleTools.ready(tools) && !row.toolsError;
      }
      cursor = page.nextCursor;
    } while (cursor);
    if (this.mcpServers.length && !ready)
      throw Error("Codex 未能加载本次会话工具，请检查内核与插件的运行版本。");
  }
  configure(data) {
    const mode = data.configOptions?.find((o) => o.id === "mode" && o.category === "mode");
    this.catalog.modeStatus = Array.isArray(mode?.options) ? "known" : "unknown";
    this.catalog.workModes = acpModes(data, this.session.provider);
    this.config = acpOptions(data);
    this.catalog.models = this.config.models;
  }
  async prepare() {
    if (!this.id) await this.start();
  }
  async send(text, files) {
    this.children.clear();
    this.childTools.clear();
    if (!this.id) await this.start();
    this.roleTools?.notify(this.emit);
    const s = this.session;
    if (this.codex) {
      if (this.workspaceNotice) {
        this.emit({ type: "notice", text: this.workspaceNotice });
        this.workspaceNotice = undefined;
      }
      const done = new Promise((resolve, reject) => {
        this.active = { resolve, reject };
      });
      const current = this.active;
      const input = [
        ...contextBlocks(this, text),
        { type: "text", text },
        ...files.filter((f) => f.image).map((f) => ({ type: "localImage", path: f.path })),
      ];
      const compact = text === "/compact";
      this.compact = compact;
      this.rpc
        .call(
          compact ? "thread/compact/start" : "turn/start",
          compact
            ? { threadId: this.id }
            : {
                threadId: this.id,
                input,
                model: s.model,
                effort: s.effort,
                ...(this.collaborationMode ? { collaborationMode: this.collaborationMode } : {}),
              },
        )
        .then(
          (r) => {
            if (this.active === current && r.turn?.id && !this.turn) {
              this.turn = r.turn.id;
              if (this.canSteer()) this.emit({ type: "steerable" });
            }
          },
          (e) => {
            if (this.active === current) this.fail(e);
          },
        );
      return done;
    }
    const previousRole = this.roleSent;
    const prompt = [...contextBlocks(this, text), { type: "text", text }];
    for (const f of files) {
      if (f.image && this.caps.promptCapabilities?.image)
        prompt.push({ type: "image", mimeType: f.mime, data: f.data });
      else if (f.image)
        prompt.push({ type: "text", text: "\n附件 " + f.name + " " + pathToFileURL(f.path).href });
    }
    this.active = {};
    try {
      const request = this.rpc.call("session/prompt", { sessionId: this.id, prompt }, 0);
      if (!previousRole && this.roleSent && this.roleTools) {
        s.onGuidance?.("acp");
        if (!this.scopeNotice) {
          this.scopeNotice = true;
          const external = s.provider !== "agy" && additionalDirectories(s).length;
          this.emit({ type: "notice",
            text: "已按角色提交工作台工具。ACP 客户端可能另行加载全局工具，本机命令范围由客户端控制。" +
              (external ? "本次 ACP 连接只传入会话目录，访问其他工作目录时可能需要另行授权。" : "") });
        }
      }
      const result = await request;
      if (!["end_turn", "stop_sequence"].includes(result.stopReason))
        throw Object.assign(Error("会话结束 " + result.stopReason), { acpStop: result.stopReason });
    } finally {
      this.active = null;
    }
  }
  fail(error) {
    this.active?.reject?.(error);
    if (!this.closed) this.emit({ type: "disconnect", error });
  }
  frame({ method, params: p = {}, id }) {
    if (this.closed) return;
    const source = p.threadId ?? p.sessionId;
    const child = this.children.has(source) ? source : undefined;
    if (id != null) {
      const reject = () => {
        if (!this.closed)
          this.rpc.answer(id, null, { code: -32601, message: "Unsupported or expired request" });
      };
      if (
        !this.active ||
        !this.id ||
        (this.codex && method === "session/request_permission") ||
        (!this.codex && method.startsWith("item/")) ||
        (child && !this.codex && method !== "session/request_permission") ||
        (child && this.codex && !method.startsWith("item/")) ||
        (child && this.codex && (!p.turnId || this.children.get(child) !== p.turnId)) ||
        (source !== this.id && !child && !(method === "elicitation/create" && !p.sessionId && !this.codex))
      )
        return reject();
      const toolOwner = this.childTools.get(p.toolCall?.toolCallId);
      if (
        p._meta?.isReplay ||
        toolOwner === null ||
        (toolOwner && (!this.children.has(toolOwner) || (child && child !== toolOwner)))
      )
        return reject();
      this.request(method, p, id, child || toolOwner)
        .then((result) => {
          if (!this.closed) this.rpc.answer(id, result);
        })
        .catch(reject);
      return;
    }
    if (!this.codex) {
      if (acpChild(this, method, p)) {
        const tool = p.update?.toolCallId;
        // 只认已验证的子会话帧。两个子任务复用相同工具标识时拒绝推断归属。
        const owner =
          p.rootSessionId === this.id
            ? p.childSessionId
            : this.session.provider === "agy" && p.sessionId === this.id
              ? tool?.split(":")[0]
              : undefined;
        if (this.active && !p._meta?.isReplay && tool && this.children.has(owner)) {
          const previous = this.childTools.get(tool);
          this.childTools.set(tool, previous === undefined || previous === owner ? owner : null);
        }
        return;
      }
      if (
        method === "notifications/cancelled" &&
        p.requestId != null &&
        (!source || source === this.id || child)
      )
        return this.emit({ type: "withdraw", id: p.requestId, agentID: child });
      if (this.id && p.sessionId !== this.id) return;
      const u = p.update;
      if (!u) return;
      if (u.sessionUpdate === "available_commands_update") this.catalog.commands = u.availableCommands || [];
      if (u.sessionUpdate === "config_option_update") this.configure(u);
      if (!this.active) return; // load 的回放不得重入历史
      switch (u.sessionUpdate) {
        case "agent_message_chunk":
          if (["image", "resource", "resource_link", "audio"].includes(u.content?.type)) {
            const c = u.content;
            return this.emit({
              type: "media",
              name: c.name,
              mime: c.mimeType || c.resource?.mimeType,
              data: c.data || c.resource?.blob,
              text: c.resource?.text,
            });
          }
          return this.emit({ type: "text", delta: u.content?.text });
        case "agent_thought_chunk":
          return this.emit({ type: "thinking" });
        case "tool_call":
        case "tool_call_update":
          return this.emit({
            type: "tool",
            id: u.toolCallId,
            name: u.title,
            status: u.status,
            detail: u.content?.[0]?.content?.text,
            diff: u.content?.find((c) => c.type === "diff")?.newText,
          });
        case "usage_update":
          return this.emit({ type: "usage", used: u.used, limit: u.size });
        case "compaction_update":
          this.roleSent = false;
          this.lastLabels = undefined;
          return this.emit({ type: "notice", text: "上下文压缩 " + (u.status || "") });
      }
      return;
    }
    if (method === "account/rateLimits/updated" && !this.session.profileId)
      return this.emit({ type: "limit", limit: limits("codex", p.rateLimits) });
    if (this.id && p.threadId === this.id && ["thread/goal/updated", "thread/goal/cleared"].includes(method))
      return this.emit({ type: "goal", goal: method === "thread/goal/cleared" ? null : p.goal });
    if (child && this.active) {
      if (method === "serverRequest/resolved")
        return this.emit({ type: "withdraw", id: p.requestId, agentID: child });
      if (method === "turn/started" && p.turn?.id && !this.children.get(child))
        this.children.set(child, p.turn.id);
      const childTurn = this.children.get(child);
      if (!childTurn || (p.turnId || p.turn?.id) !== childTurn) return;
      if (method === "item/completed" && p.item?.type === "agentMessage")
        this.emit({ type: "agent", id: child, detail: p.item.text });
      // 已确认的子轮只回放公开结果和工具种类，不收集原始参数、命令、路径或思考。
      if (
        method === "item/completed" &&
        ["commandExecution", "fileChange", "mcpToolCall", "webSearch", "collabAgentToolCall"].includes(
          p.item?.type,
        )
      ) {
        const kind = {
          commandExecution: "执行命令",
          fileChange: "变更文件",
          mcpToolCall: "调用工具",
          webSearch: "检索",
          collabAgentToolCall: "协作",
        }[p.item.type];
        this.emit({ type: "agent", id: child, detail: [kind, p.item.status].filter(Boolean).join(" · ") });
      }
      if (method === "turn/completed") this.emit({ type: "agent", id: child, status: p.turn.status });
      return;
    }
    if (p.threadId !== this.id || !this.active) return;
    if (method === "turn/started") {
      if (this.turn && this.turn !== p.turn.id) return;
      this.turn = p.turn.id;
      if (this.canSteer()) this.emit({ type: "steerable" });
    }
    if (this.turn && (p.turnId || p.turn?.id) && (p.turnId || p.turn.id) !== this.turn) return;
    const i = p.item;
    switch (method) {
      case "item/agentMessage/delta":
        return this.emit({ type: "text", key: p.itemId, delta: p.delta });
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        return this.emit({ type: "thinking" });
      case "item/started":
      case "item/completed":
        if (i.type === "agentMessage" && i.text) return this.emit({ type: "text", key: i.id, final: i.text });
        if (
          ["collabAgentToolCall", "subAgentActivity"].includes(i.type) &&
          codexChildren(this, i, method === "item/started")
        ) return;
        if (i.type === "imageGeneration" && method === "item/completed" && i.result)
          this.emit({ type: "media", mime: "image/png", data: i.result });
        if (i.type === "contextCompaction") {
          this.lastLabels = undefined;
          return this.emit({ type: "notice", text: "上下文压缩" });
        }
        if (!["userMessage", "agentMessage", "reasoning", "plan"].includes(i.type))
          this.emit({
            type: "tool",
            id: i.id,
            name: i.type === "imageGeneration" ? "生成图片" : i.tool || i.type,
            status: i.status || (method === "item/completed" ? "completed" : "running"),
            detail: i.aggregatedOutput,
            diff: i.changes?.map?.((c) => [c.path, c.diff].filter(Boolean).join("\n")).join("\n"),
          });
        break;
      case "thread/tokenUsage/updated":
        return this.emit({
          type: "usage",
          used: p.tokenUsage.last?.totalTokens,
          limit: p.tokenUsage.modelContextWindow,
        });
      case "serverRequest/resolved":
        return this.emit({ type: "withdraw", id: p.requestId, agentID: null });
      case "error":
        if (!p.willRetry)
          this.active.reject(
            Object.assign(Error(p.error?.message || "Codex 请求失败"), {
              codexErrorInfo: p.error?.codexErrorInfo,
            }),
          );
        break;
      case "turn/completed":
        if (p.turn.status === "completed") {
          this.emit({ type: "checkpoint", id: p.turn.id });
          this.active.resolve();
        } else
          this.active.reject(
            Object.assign(Error(p.turn.error?.message || p.turn.status), {
              codexErrorInfo: p.turn.error?.codexErrorInfo,
            }),
          );
        this.active = null;
        this.turn = null;
    }
  }
  // Codex 必须锁定 turn/start 确认的原生轮次。通用 ACP prompt 没有同等保证。
  canSteer() {
    return !!(this.codex && this.active && this.turn && this.id && !this.closed && !this.compact);
  }
  async steer(text, files, clientUserMessageId) {
    if (!this.canSteer()) throw Error("原轮不可插话");
    const expectedTurnId = this.turn;
    const answer = await this.rpc.call("turn/steer", {
      threadId: this.id,
      expectedTurnId,
      clientUserMessageId,
      input: [
        { type: "text", text },
        ...files.filter((f) => f.image).map((f) => ({ type: "localImage", path: f.path })),
      ],
    });
    if (answer?.turnId !== expectedTurnId) throw Error("原轮未确认");
  }
  async request(method, p, id, agentID) {
    if (!agentID && p.turnId && this.turn && p.turnId !== this.turn) throw Error("旧请求");
    if (method === "item/tool/requestUserInput") {
      const questions = p.questions.map((q) => ({
        id: q.id,
        text: q.question,
        options: (q.options || []).map((o) => o.label),
      }));
      const { answers } = await this.ask({
        id,
        agentID,
        kind: "question",
        title: "需要回答",
        questions,
        options: [],
      });
      return { answers: Object.fromEntries(questions.map((q) => [q.id, { answers: answers[q.id] }])) };
    }
    if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(method)) {
      // 不把会话级/永久授权混入一次性决定，也不突破用户选择的只读边界。
      const offered = Array.isArray(p.availableDecisions) ? p.availableDecisions : ["decline", "accept"];
      const options = [
        { id: "decline", label: "拒绝" },
        { id: "cancel", label: "取消本轮" },
        { id: "accept", label: "仅允许一次" },
      ].filter(
        (o) => offered.includes(o.id) && (o.id !== "accept" || this.session.permission !== "readOnly"),
      );
      if (!options.length) throw Error("没有符合当前权限的选项");
      const { optionId } = await this.ask({
        id,
        kind: "approval",
        agentID,
        title: p.command || p.reason || "允许文件变更？",
        options,
      });
      return { decision: optionId };
    }
    if (method === "elicitation/create" && p.requestedSchema)
      return answerForm(p.requestedSchema, this.ask, id, p.message);
    if (method === "session/request_permission") {
      const options = p.options
        .filter((o) => !agentID || ["allow_once", "reject_once"].includes(o.kind))
        .map((o) => ({ id: o.optionId, label: o.name }));
      if (agentID) {
        if (options.some((o) => o.id === "__cancel_child")) throw Error("无效选项");
        options.unshift({ id: "__cancel_child", label: "取消请求" });
      }
      const { optionId } = await this.ask({
        id,
        agentID,
        kind: p.toolCall?.toolCallId?.startsWith("interaction_") ? "question" : "approval",
        title: p.toolCall?.title || "请求权限",
        options,
      });
      if (agentID && optionId === "__cancel_child") return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId } };
    }
    throw Error("不支持的请求");
  }
  async cancel() {
    if (!this.id) return;
    if (this.codex && this.turn)
      await timeout(this.rpc.call("turn/interrupt", { threadId: this.id, turnId: this.turn }), 1200);
    if (!this.codex) this.rpc.notify("session/cancel", { sessionId: this.id });
  }
  close() {
    this.closed = true;
    this.active?.reject?.(Error("已停止"));
    this.roleTools?.close?.();
    return this.rpc?.close();
  }
}
module.exports = { RpcAdapter, acpOptions };
