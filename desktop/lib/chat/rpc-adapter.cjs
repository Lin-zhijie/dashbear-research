// 协议与模型方言参考 stablyai/orca (MIT, Copyright (c) 2026 Lovecast Inc.)，见 THIRD_PARTY_NOTICES.md。
const { connect, launch, timeout, additionalDirectories } = require("./transport.cjs");
const { roleTools } = require("./role-tools.cjs");
const { threadPolicy, turnPolicy } = require("./codex-permissions.cjs");
const { routeKey, connectHome } = require("./codex-recovery.cjs");
const { instructions, contextBlocks, resetDeltaState } = require("./bot-context.cjs");
const { acpTool, codexTool, argumentsSummary, clean } = require("./tool-activity.cjs");
const ELICITATION = "mcpServer/elicitation/request";
const DYNAMIC_CALL = "item/tool/call";
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const commands = { agy: ["acp"], mcode: ["acp"], dsh: ["--profile", "acp"], opencode: ["acp"] };
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const EFFORT_SUFFIX_RE = /^(.*?)([-:])(none|minimal|low|medium|high|xhigh|max|ultra)$/i;

// Codex 相对路径以本连接的 cwd 为准。只保留能明确落在课题内的路径，真实文件和版本另由索引核对。
function fileChanges(session, changes) {
  const root = session.role === "home" || session.role === "parallel" ? session.cwd : session.guidance?.topicRoot;
  const outputs = [], preview = [], paths = [];
  if (!root || !path.isAbsolute(root) || !Array.isArray(changes)) return { hidden: !!changes?.length };
  for (const change of changes.slice(0, 64)) {
    const file = change?.path;
    if (typeof file !== "string" || !file.trim() || file.length > 4096 || /[\0\r\n]/.test(file)) continue;
    if (!path.isAbsolute(file) && (session.cwd !== root || /^[a-z]:/i.test(file))) continue;
    const relative = path.relative(root, path.resolve(session.cwd, file));
    if (!relative || relative.length > 2048 || path.isAbsolute(relative) ||
        relative === ".." || relative.startsWith(".." + path.sep) || relative.includes(":")) continue;
    const name = relative.split(path.sep).join("/");
    paths.push(name);
    if (typeof change.diff === "string") preview.push(name + "\n" + clean(change.diff, 2001));
    const kind = change.kind?.type ?? change.kind;
    // 移动涉及两个对象，没有双端回执时保留未知。
    if (["add", "update", "delete"].includes(kind) && !change.kind?.move_path && !change.kind?.movePath)
      outputs.push({ path: name, kind });
  }
  return { outputs, paths, diff: preview.join("\n"), hidden: paths.length < changes.length };
}
// 表单回答只返回声明的字段。拒绝无法表示的复合对象，避免把问题当成授权。
async function answerForm(schema, ask, id, title, agentID) {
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
    options: f.type === "boolean" ? ["true", "false"] :
      (f.enum || f.items?.enum || (f.oneOf || f.items?.anyOf || []).map(o => o.const)).map(String),
  }));
  const { answers } = await ask({ id, agentID, title, kind: "question", questions, options: [] });
  const content = Object.create(null);
  for (const [key, f] of fields) {
    const v = answers[key][0];
    if (f.type === "boolean" && !["true", "false"].includes(v)) return { action: "cancel" };
    if (["integer", "number"].includes(f.type) && !Number.isFinite(Number(v))) return { action: "cancel" };
    if (f.type === "integer" && !Number.isInteger(Number(v))) return { action: "cancel" };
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

// Codex 把工具审批也封装成表单。只有明确声明的空表单可发出一次性许可。
async function elicit(adapter, p, id, agentID) {
  const schema = p.requestedSchema;
  const fields = schema?.properties;
  const form = (p.mode === undefined || p.mode === "form") && schema?.type === "object" &&
    fields && typeof fields === "object" && !Array.isArray(fields);
  const title = [p.serverName, p.message].filter(Boolean).join(" · ");
  if (p._meta?.codex_approval_kind === "mcp_tool_call" && form &&
      !Object.keys(fields).length && !schema.required?.length) {
    const options = [
      { id: "decline", label: "拒绝" },
      { id: "cancel", label: "取消请求" },
      { id: "accept", label: "仅允许一次" },
    ].filter(o => o.id !== "accept" || adapter.session.permission !== "readOnly");
    const { optionId } = await adapter.ask({
      id, agentID, kind: "approval", options,
      title: [title, argumentsSummary(p._meta.tool_params)].filter(Boolean).join("\n"),
    });
    if (!options.some(o => o.id === optionId)) throw Error("无效的审批选择");
    return { action: optionId, content: null,
      _meta: optionId === "cancel" ? { codex_approval_cancellation_reason: "user" } : null };
  }
  if (!p._meta?.codex_approval_kind && form && Object.keys(fields).length)
    return answerForm(schema, adapter.ask, id, title, agentID);
  adapter.emit({ type: "notice", text: "无法展示此 MCP 请求，已取消，未授予权限。" });
  return { action: "cancel", content: null };
}
const opts = (items = []) => items.flatMap((x) => (x.options ? opts(x.options) : [x]));
function orderEfforts(values) {
  const hasEmpty = (values || []).includes("");
  const clean = [...new Set((values || []).filter((v) => typeof v === "string" && v && v !== "default"))];
  clean.sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a.toLowerCase());
    const ib = EFFORT_ORDER.indexOf(b.toLowerCase());
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  return hasEmpty ? ["", ...clean] : clean;
}
function familyEffortsFromModels(availableModels = []) {
  const byFamily = new Map();
  const rawIds = new Set(availableModels.map((m) => m?.modelId).filter(Boolean));
  for (const row of availableModels) {
    const id = row?.modelId;
    if (typeof id !== "string") continue;
    const match = EFFORT_SUFFIX_RE.exec(id);
    if (!match) continue;
    const [, family, sep, level] = match;
    if (sep === "-" && rawIds.has(family)) continue;
    const set = byFamily.get(family) || new Set();
    set.add(level.toLowerCase());
    byFamily.set(family, set);
  }
  const out = new Map();
  for (const [family, set] of byFamily) {
    if (set.size > 0) out.set(family, orderEfforts([...set]));
  }
  return out;
}
function acpOptions(data, provider) {
  const cfg = data.configOptions || [],
    model = cfg.find((c) => c.category === "model" || c.id === "model");
  const effort = cfg.find(
    (c) =>
      c.category === "thought_level" ||
      /thought_level|reasoning_effort|effort|thinking/.test((c.category || "") + " " + (c.id || "")),
  );
  const mode = cfg.find((c) => c.category === "mode" || c.id === "mode");
  const permission = cfg.find((c) => c.category === "_permission" || c.id === "permissionMode");
  const globalEfforts = orderEfforts(opts(effort?.options).map((x) => x.value));
  const familyEfforts = familyEffortsFromModels(data.models?.availableModels);
  const rawModels = opts(model?.options || data.models?.availableModels);
  return {
    model,
    effort,
    mode,
    permission,
    hasLegacyModes: Array.isArray(data.modes?.availableModes) && data.modes.availableModes.length > 0,
    models: rawModels.map((row) => {
      const id = row.value ?? row.modelId;
      // 1. MiniMax Code 等在模型 _meta 中显式声明每个模型的可用强度
      const mcodeEfforts = row._meta?.["minimax-code/model"]?.thinking?.effortOptions;
      let efforts = [];
      if (Array.isArray(mcodeEfforts) && mcodeEfforts.length) {
        efforts = orderEfforts(mcodeEfforts);
      } else if (familyEfforts.has(id)) {
        // 2. Antigravity (agy) 等在 availableModels 中以 <family>-<level> / <family>:<level> 列出各模型强度
        efforts = familyEfforts.get(id);
      } else if (provider === "agy" && familyEfforts.size > 0) {
        // agy 已有完整变体清单：不在清单中的 Orchestrator 等模型确实不支持调节强度
        efforts = !model || id === model.currentValue ? globalEfforts : [];
      } else if (globalEfforts.length) {
        // 3. 其他 ACP 客户端若声明全局 thought_level/effort 选项，回退到全局可选强度
        efforts = globalEfforts;
      }
      return {
        id,
        label: row.name || id,
        efforts,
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
    const homeRoute = this.codex && (s.role === "home" || s.role === "parallel") && { args: spec.args, env: spec.env, codexProfile: spec.codexProfile };
    if (s.provider === "opencode")
      Object.assign(spec.env, { OPENCODE_CLIENT: "acp", OPENCODE_ENABLE_QUESTION_TOOL: "false" });
    this.roleTools = await roleTools(s, { deferTransport: this.codex });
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
    const codexRouteArgs = [];
    if (this.codex && Array.isArray(spec.args)) {
      for (let i = 0; i < spec.args.length; i++) {
        if (spec.args[i] === "--model") {
          i++;
          continue;
        }
        codexRouteArgs.push(spec.args[i]);
      }
    }
    spec.args = this.codex
      ? [
          ...codexRouteArgs,
          ...(this.roleTools ? ["-c", "features.apps=false", "-c", "features.plugins=false",
            "-c", "features.skill_mcp_dependency_install=false"] : []),
          "app-server",
          "--listen",
          "stdio://",
        ]
      : s.provider === "agy"
        ? [
            ...commands.agy,
            ...(!s.discovery && s.permission === "fullAccess" ? ["--dangerously-skip-permissions"] : []),
            ...dirs.flatMap((dir) => ["--add-dir", dir]),
          ]
        : commands[s.provider];
    if (s.provider === "dsh" && s.discovery) {
      // 探测会话独立保存，避免写入用户历史。参考 Orca 的 dsh-acp-launch-spec。
      const fs = require("node:fs");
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
      const hello = await this.rpc.call("initialize", {
        clientInfo: { name: "dashbear", title: "DashBear", version: "1.0" },
        capabilities: { experimentalApi: true },
      });
      this.rpc.notify("initialized");
      const config = (this.roleTools || spec.codexProfile) &&
        (await this.rpc.call("config/read", { cwd: s.cwd, includeLayers: false })).config;
      if (spec.codexProfile) {
        if (!hello?.codexHome || path.relative(path.toNamespacedPath(spec.codexProfile.targetHome), path.toNamespacedPath(hello.codexHome)))
          throw Error("Codex 未确认独立会话目录。");
        this.refreshLogin = await require("./codex-login.cjs").loginCodex(spec, this.rpc, config);
      }
      if (this.roleTools) {
        // Codex 对配置做深合并。只传新表不会清空全局或项目级配置，逐项关停后再按线程注入。
        if (!config || config.mcp_servers?.dashbear_role) throw Error("无法确认 Codex 的会话工具配置。");
        if (homeRoute) this.route = routeKey(s, homeRoute, config);
        // Dynamic tools are a thread/start property, persisted by app-server.
        // An existing thread created with stdio cannot be upgraded on resume.
        const version = hello?.userAgent?.match(/\/(\d+)\.(\d+)\.\d+/);
        const supported = version && (+version[1] > 0 || +version[2] >= 179);
        this.nativeTools = !!(supported && (!s.nativeId || s.nativeTools));
        if (!this.nativeTools) await this.roleTools.compatibility();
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
    if (this.session.modelsOnly) return this.catalog;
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
      const developerInstructions = instructions({ ...this.session, role: "subchat" });
      const { thread } = await this.rpc.call("thread/fork", {
        threadId: nativeId,
        ...threadPolicy(this.session.permission),
        developerInstructions,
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
  async start(home) {
    if (!this.rpc) await this.init();
    const s = this.session;
    let recovery, binding;
    if (this.codex) {
      const sysVer = s.guidance?.systemVersion || "";
      const sysText = instructions(s) || undefined;
      // 系统规则升级后的普通恢复：保留底层原前缀不炸 KV 缓存，由本轮 contextBlocks 做一次热注入；
      // 仅新建线程或压缩后（pendingPrefixRefresh）才写入最新 developerInstructions 替换底层。
      const keepOldPrefix = Boolean(
        s.nativeId && !s.pendingPrefixRefresh && sysVer && s.nativePrefixVersion !== sysVer,
      );
      const baseOptions = {
        ...(this.threadConfig ? { config: this.threadConfig } : {}),
        cwd: s.cwd,
        runtimeWorkspaceRoots: this.runtimeWorkspaceRoots,
        model: s.model,
        ...threadPolicy(s.permission),
      };
      const threadId = s.nativeId;
      let wrotePrefix = false;
      const { out, ...context } = await connectHome({
        home, rpc: this.rpc, route: this.route, id: threadId, cwd: s.cwd,
        resume: () => {
          const resumeOptions = keepOldPrefix
            ? baseOptions
            : { ...baseOptions, developerInstructions: sysText };
          wrotePrefix = !keepOldPrefix;
          return this.rpc.call("thread/resume", { ...resumeOptions, threadId });
        },
        start: async () => {
          wrotePrefix = true;
          const dynamicTools = this.nativeTools ? await this.roleTools.native() : undefined;
          return this.rpc.call("thread/start", {
            ...baseOptions,
            developerInstructions: sysText,
            ...(dynamicTools && { dynamicTools }),
          });
        },
      });
      if (wrotePrefix && sysVer) {
        this.prefixWrittenVersion = sysVer;
        this.lastSystemVersion = sysVer;
        this.emit({ type: "prefixSync", version: sysVer });
      }
      ({ recovery, binding } = context);
      this.turnPermissions = turnPolicy(s.permission, out);
      this.id = out.thread.id;
      if (s.permission === "autoReview" && out.sandbox?.type === "readOnly")
        this.workspaceNotice = "Codex 已启用自动审查，但当前沙箱只读。写入请求仍需通过审查。";
      else if (this.runtimeWorkspaceRoots?.some((dir) => !out.runtimeWorkspaceRoots?.includes(dir)))
        this.workspaceNotice = "Codex 未确认全部工作目录。访问会话目录外的文件时，可能需要另行授权。";
      if (this.threadConfig) await this.checkCodexTools();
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
      if (out.thread.cwd && path.relative(path.toNamespacedPath(s.cwd), path.toNamespacedPath(out.thread.cwd)))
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
      // 应用非 Codex ACP 客户端的权限模式（mcode 支持 permissionMode；agy 支持 default/auto 模式切换）
      if (!s.discovery) await this.applyAcpPermission(s.permission);
      if (s.workMode) {
        this.checkMode(this.catalog.workModes);
        if (this.config.mode) {
          const changed = await this.rpc.call("session/set_config_option", {
            sessionId: this.id,
            configId: this.config.mode.id,
            value: s.workMode,
          });
          const mode = changed.configOptions?.find((c) => c.id === this.config.mode.id);
          if (mode?.currentValue !== s.workMode) throw Error("CLI 未确认工作模式，未投递");
          const priorModel = this.config.model?.currentValue;
          this.configure(changed);
          if (priorModel && this.config.model?.currentValue !== priorModel)
            throw Error("工作模式改变了模型线路，请先在原客户端核对，未投递");
        } else if (this.config.hasLegacyModes) {
          await this.rpc.call("session/set_mode", { sessionId: this.id, modeId: s.workMode });
        } else {
          throw Error("CLI 未确认工作模式，未投递");
        }
      }
      for (const key of ["model", "effort"]) {
        if (s[key] === undefined) continue;
        const opt = this.config[key];
        if (opt?.currentValue === s[key]) continue;
        if (opt) {
          const offered = opts(opt.options).map((o) => o.value);
          // 客户端版本或模型切换后若旧 effort 不再受支持，优雅跳过而不中断会话。
          if (key === "effort" && offered.length && !offered.includes(s[key])) continue;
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
    if (!this.id || (s.nativeId && this.id !== s.nativeId && recovery !== "missing"))
      throw Error("原生会话身份不匹配");
    if (recovery || home?.pending) home.check(this.id);
    this.emit({
      type: "native",
      ...(binding && { binding, recovery }),
      id: this.id,
      ...(this.nativeTools ? { nativeTools: true } : {}),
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
        if (this.nativeTools || row.name !== "dashbear_role") {
          if (tools.length) throw Error("Codex 仍有其他 MCP 工具可用，未发送消息。");
          continue;
        }
        ready = this.roleTools.ready(tools) && !row.toolsError;
      }
      cursor = page.nextCursor;
    } while (cursor);
    if (this.roleTools?.servers && !ready)
      throw Error("Codex 未能加载本次会话工具，请检查内核与插件的运行版本。");
  }
  configure(data) {
    const mode = data.configOptions?.find((o) => o.id === "mode" && o.category === "mode");
    const hasLegacy = Array.isArray(data.modes?.availableModes) && data.modes.availableModes.length > 0;
    this.catalog.modeStatus = Array.isArray(mode?.options) || hasLegacy ? "known" : "unknown";
    this.catalog.workModes = acpModes(data, this.session.provider);
    this.config = acpOptions(data, this.session.provider);
    this.catalog.models = this.config.models;
  }
  async applyAcpPermission(permission = "default") {
    const s = this.session;
    try {
      if (s.provider === "mcode" && this.config?.permission) {
        const map = { default: "default", autoReview: "auto", fullAccess: "bypassPermissions" };
        const target = map[permission] || "default";
        const offered = opts(this.config.permission.options).map((o) => o.value);
        if ((!offered.length || offered.includes(target)) && this.config.permission.currentValue !== target) {
          const updated = await this.rpc.call(
            "session/set_config_option",
            { sessionId: this.id, configId: this.config.permission.id, value: target },
            6000,
          );
          this.configure(updated);
        }
        return true;
      }
      if (s.provider === "agy" && !s.workMode && this.config?.mode) {
        const target = permission === "autoReview" ? "auto" : "default";
        const offered = opts(this.config.mode.options).map((o) => o.value);
        if (offered.includes(target) && this.config.mode.currentValue !== target) {
          const updated = await this.rpc.call(
            "session/set_config_option",
            { sessionId: this.id, configId: this.config.mode.id, value: target },
            6000,
          );
          this.configure(updated);
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
  async prepare(home) {
    if (!this.id) await this.start(home);
  }
  async setLiveOption(next) {
    if (!this.id || this.closed) return false;
    if (this.codex) {
      // Codex 权限模式与沙箱在线程启动时绑定，改权限需要重连；模型/强度每轮动态携带无需重连。
      if (next.permission !== undefined && next.permission !== this.session.permission) return false;
      return true;
    }
    try {
      if (next.permission !== undefined) {
        const prevPerm = this.session.permission || "default";
        const nextPerm = next.permission || "default";
        if (this.session.provider === "agy") {
          // agy 的 fullAccess 依赖启动参数 --dangerously-skip-permissions，进出 fullAccess 时需要重连。
          if ((prevPerm === "fullAccess") !== (nextPerm === "fullAccess")) return false;
          await this.applyAcpPermission(nextPerm);
        } else if (this.session.provider === "mcode") {
          await this.applyAcpPermission(nextPerm);
        }
        // dsh / opencode 的 fullAccess 由宿主在 session/request_permission 动态自动批准，无需重连。
      }
      if (next.model !== undefined) {
        if (this.config?.model) {
          const updated = await this.rpc.call(
            "session/set_config_option",
            { sessionId: this.id, configId: this.config.model.id, value: next.model || "" },
            6000,
          );
          this.configure(updated);
        } else if (next.model) {
          await this.rpc.call("session/set_model", { sessionId: this.id, modelId: next.model }, 6000);
        } else {
          return false;
        }
      }
      if (next.effort !== undefined) {
        if (this.config?.effort) {
          const value = next.effort || (this.session.provider === "mcode" ? "default" : "");
          if (!value) return false;
          const updated = await this.rpc.call(
            "session/set_config_option",
            { sessionId: this.id, configId: this.config.effort.id, value },
            6000,
          );
          this.configure(updated);
        } else {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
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
      const method = compact ? "thread/compact/start" : "turn/start";
      this.compact = compact;
      this.rpc
        .call(
          method,
          compact
            ? { threadId: this.id }
            : {
                threadId: this.id,
                input,
                ...this.turnPermissions,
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
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    this.active = { done };
    try {
      const request = this.rpc.call("session/prompt", { sessionId: this.id, prompt }, 0);
      if (!previousRole && this.roleSent && this.roleTools && !this.scopeNotice) {
        this.scopeNotice = true;
      }
      const result = await request;
      if (!["end_turn", "stop_sequence"].includes(result.stopReason))
        throw Object.assign(Error("会话结束 " + result.stopReason), { acpStop: result.stopReason });
    } finally {
      this.active = null;
      resolveDone();
    }
  }
  fail(error) {
    this.abortCalls();
    this.active?.reject?.(error);
    if (!this.closed) this.emit({ type: "disconnect", error });
  }
  frame({ method, params: p = {}, id }) {
    if (this.closed) return;
    if (id != null && this.codex && this.refreshLogin && method === "account/chatgptAuthTokens/refresh") {
      this.refreshLogin(p.previousAccountId).then(
        tokens => { if (!this.closed) this.rpc.answer(id, tokens); },
        () => { if (!this.closed) this.rpc.answer(id, null, { code: -32603, message: "Codex 登录已变化或无法刷新" }); },
      ).catch(error => this.fail(error));
      return;
    }
    const source = p.threadId ?? p.sessionId;
    const child = this.children.has(source) ? source : undefined;
    if (id != null) {
      const active = this.active;
      const elicitation = this.codex && method === ELICITATION;
      const dynamic = this.codex && method === DYNAMIC_CALL;
      const reject = () => {
        if (this.closed) return;
        if (elicitation) return this.rpc.answer(id, { action: "cancel", content: null });
        if (dynamic) return this.rpc.answer(id, { success: false,
          contentItems: [{ type: "inputText", text: "调用未确认，工具不可用或请求已失效。请核对后再操作。" }] });
        this.rpc.answer(id, null, { code: -32601, message: "Unsupported or expired request" });
      };
      // 同一反向请求只能答一次。重复帧既不创建新卡片，也不抢答正在等待的原请求。
      if (active?.requests?.has(id)) return;
      if (
        !active ||
        !this.id ||
        ((elicitation || dynamic) && (!p.threadId || !p.turnId || (!child && p.turnId !== this.turn))) ||
        (dynamic && (child || !this.nativeTools || !this.roleTools?.call)) ||
        (this.codex && method === "session/request_permission") ||
        (!this.codex && method.startsWith("item/")) ||
        (child && !this.codex && method !== "session/request_permission") ||
        (child && this.codex && !method.startsWith("item/") && !elicitation) ||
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
      const request = { owner: child || toolOwner || null };
      if (this.codex) (active.requests ??= new Map()).set(id, request);
      const expired = () => this.closed || this.active !== active || request.withdrawn;
      this.request(method, p, id, child || toolOwner)
        .then((result) => {
          if (expired()) return;
          this.rpc.answer(id, result);
        }, () => {
          if (expired()) return;
          if (elicitation) this.emit({ type: "notice", text: "MCP 审批未完成，请求已失效或未能展示。" });
          reject();
        }).catch(error => this.fail(error));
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
      if (!this.active || p._meta?.isReplay || u._meta?.isReplay) return; // load 的回放不得重入历史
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
          return this.emit(acpTool(u));
        case "usage_update":
          return this.emit({ type: "usage", used: u.used, limit: u.size });
        case "compaction_update":
          this.roleSent = false;
          resetDeltaState(this);
          return this.emit({ type: "compacted", text: "上下文压缩 " + (u.status || "") });
      }
      return;
    }
    if (method === "account/rateLimits/updated")
      return this.emit({ type: "limit", limit: limits("codex", p.rateLimits) });
    if (this.id && p.threadId === this.id && ["thread/goal/updated", "thread/goal/cleared"].includes(method))
      return this.emit({ type: "goal", goal: method === "thread/goal/cleared" ? null : p.goal });
    if (child && this.active) {
      if (method === "serverRequest/resolved")
        return this.withdraw(p.requestId, child);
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
    if (p.threadId !== this.id || !this.active || p._meta?.isReplay) return;
    if (method === "turn/started") {
      if (this.turn && this.turn !== p.turn.id) return;
      this.turn = p.turn.id;
      if (this.canSteer()) this.emit({ type: "steerable" });
    }
    if (this.turn && (p.turnId || p.turn?.id) && (p.turnId || p.turn.id) !== this.turn) return;
    const i = p.item;
    switch (method) {
      case "item/commandExecution/outputDelta": {
        // 终帧缺失聚合输出时才使用本轮分片。拼接后统一脱敏，避免逐片写入半个凭据。
        const chunks = this.active.commandOutput;
        if (chunks?.has(p.itemId) && typeof p.delta === "string") {
          const previous = chunks.get(p.itemId);
          if (previous.length < 4096) chunks.set(p.itemId, previous + p.delta.slice(0, 4096 - previous.length));
        }
        return;
      }
      case "item/agentMessage/delta":
        return this.emit({ type: "text", key: p.itemId, delta: p.delta });
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        return this.emit({ type: "thinking" });
      case "item/started":
      case "item/completed":
        if (i.type === "agentMessage" && i.text)
          return this.emit({ type: "text", key: i.id, final: i.text, phase: i.phase });
        if (
          ["collabAgentToolCall", "subAgentActivity"].includes(i.type) &&
          codexChildren(this, i, method === "item/started")
        ) return;
        if (i.type === "imageGeneration" && method === "item/completed" && i.result)
          this.emit({ type: "media", mime: "image/png", data: i.result });
        if (i.type === "contextCompaction") {
          resetDeltaState(this);
          return this.emit({ type: "compacted", text: "上下文压缩" });
        }
        if (!["userMessage", "agentMessage", "reasoning", "plan"].includes(i.type)) {
          const files = i.type === "fileChange" ? fileChanges(this.session, i.changes) : undefined;
          let item = i;
          if (i.type === "commandExecution") {
            const chunks = (this.active.commandOutput ??= new Map());
            if (method === "item/started") {
              if (!chunks.has(i.id)) chunks.set(i.id, "");
            } else {
              if (i.aggregatedOutput == null && chunks.get(i.id))
                item = { ...i, aggregatedOutput: chunks.get(i.id) };
              chunks.delete(i.id);
            }
          }
          this.emit({
            ...codexTool(item, method === "item/completed", files),
            outputs: method === "item/completed" && i.status === "completed" && i.id && !p._meta?.isReplay &&
              this.turn && p.turnId === this.turn ? files?.outputs : undefined,
          });
        }
        break;
      case "thread/tokenUsage/updated":
        return this.emit({
          type: "usage",
          used: p.tokenUsage.last?.totalTokens,
          limit: p.tokenUsage.modelContextWindow,
        });
      case "serverRequest/resolved":
        return this.withdraw(p.requestId, null);
      case "error":
        if (!p.willRetry)
          this.active.reject(
            Object.assign(Error(p.error?.message || "Codex 请求失败"), {
              codexErrorInfo: p.error?.codexErrorInfo,
            }),
          );
        break;
      case "turn/completed":
        this.abortCalls();
        if (p.turn.status === "completed") {
          this.emit({ type: "checkpoint", id: p.turn.id, durationMs: p.turn.durationMs });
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
    const input = [
      { type: "text", text },
      ...files.filter((f) => f.image).map((f) => ({ type: "localImage", path: f.path })),
    ];
    const answer = await this.rpc.call("turn/steer", {
      threadId: this.id,
      expectedTurnId,
      clientUserMessageId,
      input,
    });
    if (answer?.turnId !== expectedTurnId) throw Error("原轮未确认");
  }
  abortCalls() {
    for (const request of this.active?.requests?.values() || []) {
      request.withdrawn = true;
      request.controller?.abort();
    }
  }
  withdraw(id, agentID) {
    const request = this.active.requests?.get(id);
    if (request && request.owner === agentID) {
      request.withdrawn = true;
      request.controller?.abort();
    }
    this.emit({ type: "withdraw", id, agentID });
  }
  async dynamicCall(p, id) {
    const active = this.active;
    if (!p.callId || typeof p.callId !== "string" || !p.tool ||
        active.callIds?.has(p.callId)) throw Error("缺少工具身份或重复调用");
    (active.callIds ??= new Set()).add(p.callId);
    const controller = new AbortController();
    const request = active.requests.get(id);
    request.controller = controller;
    const item = { id: p.callId, type: "dynamicToolCall", tool: p.tool, arguments: p.arguments, namespace: p.namespace };
    this.emit(codexTool(item, false));
    try {
      const result = await this.roleTools.call(p, controller.signal);
      if (this.active === active && !controller.signal.aborted)
        this.emit(codexTool({ ...item, ...result }, true));
      return result;
    } finally {
      delete request.controller;
    }
  }
  async request(method, p, id, agentID) {
    if (!agentID && p.turnId && this.turn && p.turnId !== this.turn) throw Error("旧请求");
    if (this.codex && (method === ELICITATION || method === DYNAMIC_CALL)) {
      if (method === ELICITATION) return elicit(this, p, id, agentID);
      return this.dynamicCall(p, id);
    }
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
      const isQuestion = !!p.toolCall?.toolCallId?.startsWith("interaction_");
      // 完全访问模式下，宿主自动批准非交互式工具权限请求（参考 Orca fullAccessAnswersRequests）。
      if (!isQuestion && this.session.permission === "fullAccess") {
        const allow =
          p.options.find((o) => o.kind === "allow_once") ||
          p.options.find((o) => o.kind === "allow_always") ||
          p.options.find((o) => /allow|approve|accept/i.test(String(o.kind || o.optionId || o.name)));
        if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
      }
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
        kind: isQuestion ? "question" : "approval",
        title: p.toolCall?.title || "请求权限",
        options,
      });
      if (agentID && optionId === "__cancel_child") return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId } };
    }
    throw Error("不支持的请求");
  }
  async cancel() {
    this.abortCalls();
    if (!this.id) return;
    if (this.codex && this.turn)
      await timeout(this.rpc.call("turn/interrupt", { threadId: this.id, turnId: this.turn }), 1200);
    if (!this.codex) this.rpc.notify("session/cancel", { sessionId: this.id });
  }
  async interruptTurn() {
    if (!this.active || !this.id || this.closed) return false;
    if (!this.codex) {
      const done = this.active.done;
      if (!done) return false;
      this.abortCalls();
      try {
        this.rpc.notify("session/cancel", { sessionId: this.id });
        const settled = await timeout(
          done.then(() => true),
          1000,
        ).catch(() => false);
        return Boolean(settled) && !this.closed && !this.active;
      } catch {
        return false;
      }
    }
    if (!this.turn) return false;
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
    this.abortCalls();
    try {
      await timeout(this.rpc.call("turn/interrupt", { threadId: this.id, turnId: this.turn }), 800);
      await timeout(done, 1000);
    } catch {}
    return settled && !this.closed && !this.active;
  }
  close() {
    this.closed = true;
    this.abortCalls();
    this.active?.reject?.(Error("已停止"));
    this.roleTools?.close?.();
    return this.rpc?.close();
  }
}
module.exports = { RpcAdapter, acpOptions };
