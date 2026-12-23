// 桌面 IPC 的唯一业务入口。课题由主进程解析，调用方不能传入 cwd 或可执行文件。
const crypto = require("node:crypto"),
  path = require("node:path"),
  fs = require("node:fs/promises");
const { Journal, emptyDraft } = require("./journal.cjs");
const { Live, clean } = require("./live.cjs");
const { homeBinding } = require("./codex-recovery.cjs");
const { memory } = require("./home-memory.cjs");
const { providers, listProviders, profiles, timeout } = require("./transport.cjs");
const { RpcAdapter } = require("./rpc-adapter.cjs");
const { permissionsFor } = require("./codex-permissions.cjs");
const { ClaudeAdapter } = require("./claude.cjs");
const { checkedNotes } = require("./notes.cjs");
const { composeMessage } = require("./message-format.cjs");
const outbox = require("./outbox.cjs");
const { delegationRequest } = require("./bot-context.cjs");
const { Roles } = require("./roles.cjs");
const identity = require("./role-session.cjs");
const assignment = require("./assignment.cjs");
const { intro: readingIntro } = require("../annotation-format.json");
const drain = Symbol("queue");
const commands = Object.entries({
  new: "新建子会话",
  delegate: "请子 Agent 执行任务并回报，需当前助手支持",
  clear: "开始空白上下文，保留原历史",
  btw: "从最近已完成的回复旁问",
  fork: "从最近一次回答分支",
  compact: "请求原生压缩",
  model: "选择模型",
  effort: "选择推理强度",
  context: "查看上下文",
  help: "命令帮助",
}).map(([name, description]) => ({ name: "/" + name, description, source: "builtin" }));
/** @typedef {{send:Function, cancel:Function, close:Function, discover:Function, catalog:object}} StructuredSessionAdapter */
/** @returns {StructuredSessionAdapter} */
function adapter(s, ...rest) {
  return s.provider === "claude" ? new ClaudeAdapter(s, ...rest) : new RpcAdapter(s, ...rest);
}
function quote(j, s, q) {
  if (q == null) return;
  if (
    typeof q.text !== "string" ||
    !q.text.trim() ||
    q.text.length > 8000 ||
    !j.db
      .prepare(
        "SELECT 1 FROM messages WHERE session=? AND id=? AND json_extract(data,'$.type') IN ('assistant','user')",
      )
      .get(s.sessionId, q.messageId)
  )
    throw Error("引用来源或摘录无效");
  return { messageId: q.messageId, text: q.text };
}
function label(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 160) throw Error("无效名称");
  return value.trim();
}
function selection(old, input) {
  const provider = input.provider ?? old.provider;
  if (!providers.includes(provider)) throw Error("未知 CLI");
  const base = provider === old.provider ? old : {};
  const get = (k) => (Object.hasOwn(input, k) ? input[k] : base[k]);
  const model = get("model") || undefined;
  const profileId = Object.hasOwn(input, "model")
    ? input.profileId || undefined
    : get("profileId") || undefined;
  const effort = model !== base.model || profileId !== base.profileId ? input.effort : get("effort");
  // 新供应商不继承上一路线的自动审查或完全访问。保留已选的只读限制。
  const inherited = profileId === base.profileId || base.permission === "readOnly" ? base.permission : undefined;
  const permission = (Object.hasOwn(input, "permission") ? input.permission : inherited) ?? "default";
  if (!permissionsFor(provider).includes(permission)) throw Error("该权限模式不可用");
  if (profileId && (!["codex", "claude"].includes(provider) || !/^[\da-f-]{36}$/i.test(profileId)))
    throw Error("无效供应商");
  for (const v of [model, effort, profileId])
    if (v != null && (typeof v !== "string" || v.length > 512 || /[\0\r\n]/.test(v)))
      throw Error("无效会话选项");
  const workMode = profileId === base.profileId ? base.workMode : undefined;
  return { provider, model, profileId, effort, permission, workMode };
}
class Host {
  constructor(dir, publish = () => {}, factory = adapter, lookupRun, readTopic) {
    this.readTopic = readTopic;
    this.dir = dir;
    this.lookupRun = lookupRun;
    this.factory = factory;
    this.live = new Map();
    this.fetching = new Map();
    this.catalogs = new Map();
    this.probes = new Set();
    this.locks = new Map();
    this.selectionTickets = new Map();
    this.topicTitles = new Map();
    this.j = new Journal(path.join(dir, "chat"), publish);
    this.pages = new (require("./page-discussions.cjs").Discussions)(this);
    this.roles = new Roles(this.j);
    this.roleRevision = 0;
  }
  syncRoles(registry) {
    return identity.sync(this,registry);
  }
  isConsultation(s) {
    return this.pages.isConsultation(s);
  }
  pageCollaboration(s, request) {
    return this.pages.collaborate(s, request);
  }
  // 工具目录发现使用独立短连接，禁止为读取菜单恢复、抢占或改写正在运行的会话。
  async options(s, refresh, target = s.provider, modelsOnly = false) {
    const selected = selection(s, { provider: target }),
      { provider } = selected,
      live = provider === s.provider ? this.live.get(s.sessionId)?.adapter.catalog : undefined,
      key = JSON.stringify([s.topicId, s.cwd, selected]);
    const result = {
      ...selected,
      supportsCompact: ["codex", "claude"].includes(provider),
      commands: [...commands],
      models: [],
      permissions: permissionsFor(provider),
    };
    let catalog = this.catalogs.get(key);
    if (refresh || catalog?.expires < Date.now()) {
      this.catalogs.delete(key);
      catalog = undefined;
    }
    // 只看模型时，当前连接已返回目录就不再启动第二个 CLI。显式刷新和能力核验仍独立探测。
    if (!catalog && !(modelsOnly && !refresh && live?.models?.length)) {
      if (!this.fetching.has(key)) {
        // 目录只需工作区与目标线路。原生身份、草稿、分支和活连接都留在原会话。
        const probe = this.factory(
          { topicId: s.topicId, cwd: s.cwd, ...selected, workMode: undefined, discovery: true },
          this.dir,
          () => {},
          () => Promise.reject(Error("探测不响应审批")),
        );
        this.probes.add(probe);
        this.fetching.set(
          key,
          (async () => {
            try {
              const c = await timeout(probe.discover(), 30000);
              const entry = { ...c, expires: Date.now() + 60000 };
              if (this.catalogs.size >= 64) this.catalogs.delete(this.catalogs.keys().next().value);
              this.catalogs.set(key, entry);
              return entry;
            } finally {
              this.probes.delete(probe);
              try { await probe.close(); }
              finally { this.fetching.delete(key); }
            }
          })(),
        );
      }
      try {
        catalog = await this.fetching.get(key);
      } catch (e) {
        result.error = clean(e.message);
      }
    }
    // 新探测优先于旧连接，查询失败不能拿缓存证明旧模式仍然可用。
    result.modeStatus =
      result.error != null
        ? "error"
        : (catalog?.modeStatus ?? (Array.isArray(catalog?.workModes) ? "known" : "unknown"));
    result.workModes = result.modeStatus === "known" ? catalog.workModes : [];
    result.models = [...(modelsOnly && catalog?.models ? catalog.models :
      live?.models?.length ? live.models : catalog?.models || [])];
    const local = await profiles(this.dir);
    for (const p of local.filter((p) => p.urls[provider]))
      for (const id of p.models)
        result.models.push({ id, label: id, group: p.name, profileId: p.id, efforts: [] });
    // 只有真实客户端补读本机模型，避免夹具访问用户配置。
    if (provider === "claude" && this.factory === adapter) {
      const home = process.env.CLAUDE_CONFIG_DIR || path.join(require("node:os").homedir(), ".claude");
      let config = {};
      try {
        config = JSON.parse(await fs.readFile(path.join(home, "settings.json"), "utf8"));
      } catch {}
      const configured = [
        config.model,
        ...Object.entries({ ...config.env, ...process.env })
          .filter(([k]) => /^ANTHROPIC_(DEFAULT_\w+_)?MODEL$/.test(k))
          .map(([, v]) => v),
      ];
      for (const id of configured)
        if (typeof id === "string" && id && !result.models.some((m) => m.id === id && !m.profileId))
          result.models.push({ id, label: id, group: "本机配置", efforts: [] });
    }
    for (const c of live?.commands?.length ? live.commands : catalog?.commands || []) {
      const name = "/" + String(c.name).replace(/^\//, "");
      if (name === "/compact") result.supportsCompact = true;
      if (!result.commands.some((x) => x.name === name))
        result.commands.push({ name, description: String(c.description || ""), source: "provider" });
    }
    return result;
  }
  create(bot, d, roles, binding) {
    const { topicId } = bot;
    const home = this.j.session({ topicId, sessionId: bot.homeChatId });
    const fields = selection(bot, d);
    if (d.parentSessionId) {
      const parent = this.j.session({ topicId, sessionId: d.parentSessionId });
      if (parent.role === "worker") throw Error("工作会话仅供回看");
      fields.parentSessionId = parent.sessionId;
    }
    fields.title=label(d.title || "新会话");
    return identity.create(this,home,d,fields,roles,binding);
  }
  // 同会话串行控制；发送只确认入队，实际流保持异步，让停止与回答不被堵住。
  async call(op, d = {}, cwd, topicTitle) {
    if (this.closed) throw Error("宿主已退出");
    if (op === "listProviders") return listProviders(this.dir);
    if (op === "listRoles") return this.roles.list();
    if (op === "saveRole") return this.roles.save(d);
    if (["readSouls", "saveSoul", "previewRole"].includes(op))
      return identity.configure(this, op, d, cwd);
    const topicId = typeof d === "string" ? d : d.topicId;
    if (typeof topicId !== "string" || !topicId) throw Error("缺少课题");
    const j = this.j;
    if (op === "getOptions") {
      // 浏览无效范围时也不能经由 bot() 新建主聊天。
      const s = j.session(d);
      if (s.role === "worker") throw Error("工作会话仅供回看");
      if (cwd && s.cwd !== cwd) throw Error("课题目录已变更，请核对原会话");
      return this.options(s, d.refresh, d.provider, d.modelsOnly === true);
    }
    if (cwd && typeof topicTitle === "string") this.topicTitles.set(topicId, topicTitle.slice(0, 256));
    if (op === "listBotSessions") {
      await this.roles.ready;
      return j.list(topicId,cwd);
    }
    const bot = j.bot(topicId, cwd);
    if (op === "openResident") return require("./residents.cjs").open(this, bot, d);
    if (op === "pageChat") {
      await this.roles.ready;
      return this.pages.call(bot, d);
    }
    if (op === "searchSessions") {
      const query = label(d.query);
      return j.db
        .prepare(
          "SELECT DISTINCT messages.session FROM messages JOIN sessions ON messages.session=sessions.id WHERE sessions.topic=? AND json_extract(sessions.data,'$.residentPage') IS NULL AND instr(lower(json_extract(messages.data,'$.text')),lower(?))>0",
        )
        .all(topicId, query)
        .map((row) => row.session);
    }
    if (op === "configureBot") {
      Object.assign(bot, selection(bot, d), { title: label(d.title ?? bot.title) });
      j.saveBot(bot);
      return bot;
    }
    if (op === "createSession") {
      const found = identity.existing(j, topicId, d.requestId, d);
      if (found) return found;
      const home = j.session({ topicId, sessionId: bot.homeChatId });
      const binding = await assignment.initial(this, home, d);
      if (this.closed) throw Error("聊天宿主已退出");
      return this.create(bot, d, await this.roles.list(true), binding);
    }
    const s = j.session(d);
    if (op === "openOutput")
      return assignment.open(this.dir, s, d.folder,
        d.folder === "resident" ? await identity.selected(this, s) : undefined, d.runId);
    if (op === "listChildTasks") return require("./child-history.cjs").list(j, s);
    if (op === "readChildHistory") return require("./child-history.cjs").history(j, s, d);
    // 显式关联的工作会话没有普通输入或控制入口，不能通过手工 IPC 恢复或发送。
    if (s.role === "worker" && op !== "readHistory") throw Error("工作会话仅供回看");
    if (op === "readHistory") return j.history(s, d);
    if (op === "findMessages") return j.find(s, d.query);
    if (op === "getSnapshot") return j.snapshot(s, d.historySeq);
    if (op === "getContextUsage") return s.usage;
    const id = s.sessionId;
    if (op === "selectSession") this.selectionTickets.set(topicId, d);
    if (op === "getBranchOffer") {
      try {
        return require("./branches.cjs").plan(j, s, d).offer;
      } catch (e) {
        return { mode: "unsupported", reason: e.message };
      }
    }
    const pending = (this.locks.get(id) || Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (this.closed) throw Error("宿主退出中");
        return this.control(op, d, s, j.bot(topicId));
      });
    this.locks.set(id, pending);
    try {
      return await pending;
    } finally {
      if (this.locks.get(id) === pending) this.locks.delete(id);
    }
  }
  advance(s) {
    if (!this.closed && s.outbox?.items.length && !s.outbox.paused)
      void this.call(drain, { topicId: s.topicId, sessionId: s.sessionId }).catch((error) => {
        if (!this.closed) console.error("队列调度中断", clean(error.message));
      });
  }
  async control(op, d, s, bot) {
    const j = this.j,
      live = this.live.get(s.sessionId);
    if (s.archived && !["restoreSession", "readAttachment"].includes(op)) throw Error("请先恢复会话");
    switch (op) {
      case "setSessionRuns":
      case "refreshSessionRuns": {
        const editing = op === "setSessionRuns";
        if (editing && !Array.isArray(d.runIds)) throw Error("请选择关联任务");
        await assignment.update(this, s, editing ? d : undefined, !editing);
        return j.public(s);
      }
      case drain:
        return outbox.advance(this, s, bot);
      case "queueMessage":
        if (d.notes?.length || d.confirmedReading !== undefined) throw Error("批注只能随普通消息发送");
        return outbox.change(this, s, d, quote);
      case "steerMessage":
        if (d.notes?.length || d.confirmedReading !== undefined) throw Error("批注只能随普通消息发送");
        return outbox.steer(this, s, d, quote);
      case "dismissDelivery":
        if (s.status !== "idle" || !s.deliveryOp || s.deliveryOp !== d.clientOperationId)
          throw Error("只能放弃尚未开始的原消息");
        return j.delivery(s, "stored", "dismissed");
      case "stopAgent":
        if (!live) throw Error("原连接已断开");
        return live.stopAgent(d);
      case "serviceStatus":
        return require("./service.cjs").service(this, s, d, live);
      case "getReceipt":
        return j.receipt(s, d.clientOperationId);
      case "branchSession":
        return require("./branches.cjs").branch(this, s, d, selection);
      case "selectSession":
        if (s.residentPage) throw Error("请在所属页面打开常驻助手");
        // 阅读位置属于课题。只有未读会话需要新序号，避免旧视图迟到的已读确认清掉提醒。
        if (this.selectionTickets.get(s.topicId) === d && bot.selectedSessionId !== s.sessionId) {
          bot.selectedSessionId = s.sessionId;
          j.saveBot(bot);
        }
        if (s.unread) j.update(s);
        return j.public(s);
      case "markRead":
        if (d.seq !== s.seq || !s.unread) return;
        s.unread = 0;
        break;
      case "renameSession":
        s.title = label(d.title);
        break;
      case "archiveSession":
        if (s.residentPage) throw Error("页面助手随课题保留");
        if (s.outbox) throw Error("请先处理待发队列");
        if (s.role === "home" || s.status !== "idle") throw Error("主聊天或运行中会话不可归档");
        await live?.close();
        s.archived = true;
        if (bot.selectedSessionId === s.sessionId) {
          bot.selectedSessionId = bot.homeChatId;
          j.saveBot(bot);
        }
        break;
      case "restoreSession":
        s.archived = false;
        break;
      case "setOption": {
        // 清除仅撤销本会话的显式覆盖，不探测目录或重选模型。待投递原件仍按原选择处理。
        const clearing = Object.hasOwn(d, "clearWorkMode");
        if (s.outbox && !(clearing && s.outbox.paused)) throw Error("请先处理待发队列");
        if (s.deliveryOp) throw Error("请先处理原消息");
        if (s.status !== "idle") throw Error("请先停止当前轮次");
        if (clearing) {
          if (
            !s.workMode ||
            d.clearWorkMode !== s.workMode ||
            Object.keys(d).some((k) => !["topicId", "sessionId", "clearWorkMode"].includes(k))
          )
            throw Error("工作模式已变化，请重新核对");
          await live?.close();
          delete s.workMode;
          break;
        }
        const next = selection(s, d);
        const reroute = next.provider !== s.provider || next.profileId !== s.profileId;
        if (reroute && (s.nativeId || s.source)) throw Error("更换服务请新建子会话，原生历史不可跨服务发送");
        if (next.profileId && reroute && !d.confirmRoute) throw Error("请先确认供应商");
        if (Object.hasOwn(d, "workMode")) {
          if (reroute || typeof d.workMode !== "string") throw Error("请先确认当前线路");
          const { workModes } = await this.options({ ...s, sessionId: "" });
          if (!workModes.includes(d.workMode)) throw Error("服务未声明该工作模式");
          next.workMode = d.workMode;
        }
        const permissionOnly = Object.hasOwn(d, "permission") && !reroute && s.model === next.model &&
          s.effort === next.effort && s.workMode === next.workMode;
        if (!permissionOnly && (next.effort !== undefined || next.model)) {
          const catalog = await this.options({ ...s, ...next, sessionId: "" });
          const model = catalog.models.find((m) => m.id === next.model && m.profileId === next.profileId);
          if (!model || (next.effort !== undefined && !model.efforts.includes(next.effort)))
            throw Error("目标模型或强度未在目录中确认");
        }
        await live?.close();
        if (reroute || s.model !== next.model) delete s.serviceLimit;
        Object.assign(s, next);
        if (!permissionOnly) s.usage = null;
        break;
      }
      case "uploadAttachment":
        return j.upload(s, d);
      case "readAttachment":
        return j.file(s, d.id, "read", d.expectedSha256);
      case "removeAttachment":
        return j.file(s, d.id, "remove");
      case "saveDraft":
        if (
          typeof d.text !== "string" ||
          d.text.length > 1000000 ||
          !Array.isArray(d.attachmentIds) ||
          d.attachmentIds.length > 8
        )
          throw Error("无效草稿");
        for (const id of d.attachmentIds) j.file(s, id);
        s.draft = {
          text: d.text,
          attachmentIds: d.attachmentIds,
          quote: quote(j, s, d.quote),
          notes: checkedNotes(j, s, d.notes, d.attachmentIds),
          clientOperationId: d.clientOperationId,
        };
        j.update(s);
        return;
      case "respond":
        if (!live) throw Error("请求已失效");
        return live.answer(d);
      case "stopTurn":
        if (!live?.active() || s.turnId !== d.turnId) throw Error("该轮已结束");
        return live.close("stopped");
      case "sendMessage":
        return this.send(s, d, bot);
      default:
        throw Error("未知操作");
    }
    j.update(s);
    return j.public(s);
  }
  async send(s, d, bot, queued = false) {
    const j = this.j,
      ids = d.attachmentIds || [],
      text = d.text;
    const notes = checkedNotes(j, s, d.notes, ids);
    const reading = d.confirmedReading;
    if (reading !== undefined) {
      if (s.role !== "home" || s.sessionId !== bot.homeChatId || queued)
        throw Error("课题阅读批注只能交给本课题 Bot 的主聊天");
      if (typeof reading !== "string" || !reading.startsWith(readingIntro + "\n\n## 批注 1\n") ||
          typeof text !== "string" || text.trimStart().startsWith("/"))
        throw Error("请核对课题批注并随普通消息发送");
    }
    if (typeof text !== "string" || text.length + (reading?.length || 0) > 1000000 ||
        (!text.trim() && !ids.length && !notes && !reading))
      throw Error("请检查消息内容");
    if (notes && (queued || text.trimStart().startsWith("/"))) throw Error("批注只能随普通消息发送");
    const citation = quote(j, s, d.quote);
    const hash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify(reading ? [text, ids, citation, notes, reading] :
          notes ? [text, ids, citation, notes] : citation ? [text, ids, citation] : [text, ids]),
      )
      .digest("hex");
    const receipt = j.operation(s, d.clientOperationId, hash);
    if (receipt && receipt.delivery !== "stored") return receipt;
    if (s.deliveryOp && s.deliveryOp !== d.clientOperationId) throw Error("请先重试或放弃未投递的消息");
    if (receipt && (s.deliveryOp !== d.clientOperationId || s.turnId !== receipt.turnId))
      throw Error("原消息的上下文已变化，未重新投递");
    const delegation = delegationRequest(text);
    if (!queued && s.outbox && !receipt) throw Error("请先处理待发队列");
    if (/^\/btw(?:\s|$)/.test(text.trim())) throw Error("请从旁问入口确认");
    if (s.status !== "idle") throw Error("请等待回复或停止当前轮次");
    if (s.role === "subchat") await assignment.update(this, s);
    let live = this.live.get(s.sessionId);
    if (live?.reconnect) await live.close();
    if (live?.closed) {
      await live.closing;
      live = null;
    }
    const result = receipt || { sessionId: s.sessionId };
    const action = commands.find((c) => c.name === text.trim())?.name;
    if (action === "/fork") throw Error("请先确认分支来源和继承范围");
    if (action && (ids.length || citation)) throw Error("内置命令不接受附件或引用");
    if (action && action !== "/compact") {
      if (action === "/clear") await live?.close();
      const roles = action === "/new" ? await this.roles.list(true) : undefined;
      return j.transaction(() => {
        if (action === "/new") result.sessionId = this.create(bot, {}, roles).sessionId;
        if (action === "/clear") {
          delete s.seed;
          delete s.codexBinding;
          delete s.needsMemory;
          delete s.goal;
          s.nativeId = undefined;
          delete s.nativeTools;
          s.usage = null;
          s.preview = "";
          j.message(s, { type: "notice", boundary: true, text: "已清空模型上下文，以上记录仅供查阅" });
          j.update(s);
        }
        result.action = action;
        j.operation(s, d.clientOperationId, hash, result);
        if (!s.draft.notes && s.draft.text === text) {
          s.draft = emptyDraft();
          j.update(s);
        }
        return result;
      });
    }
    if (action === "/compact" && !s.nativeId) throw Error("尚无可压缩的原生会话");
    if (
      action === "/compact" &&
      s.provider !== "codex" &&
      !(await this.options(s)).supportsCompact &&
      s.provider !== "claude"
    )
      throw Error("此会话未声明压缩能力");
    if (this.closed) throw Error("聊天宿主正在退出");
    const marked = notes?.filter((n) => n.kind === "image").map((n) => n.marked) || [];
    if (!Array.isArray(ids) || marked.some((f) => ids.includes(f.id)))
      throw Error("附件列表无效或重复包含标记图");
    const localSources = notes?.flatMap((n) => (n.kind === "image" && !n.messageId ? [n.source] : [])) || [];
    const files = j.attachments(s, [...ids, ...marked.map((f) => f.id)], [...marked, ...localSources]);
    const command = !delegation && /^\s*\//.test(text);
    const connection = live && command ? live.connection : await identity.connection(this, s, live);
    if (connection !== live?.connection) {
      live = new Live(this, s, connection);
      this.live.set(s.sessionId, live);
    }
    clearTimeout(live.timer);
    // 只在 CLI 尚未收到提示词时允许按原操作号重试。启动和恢复失败不产生接收回执。
    const home = !command ? homeBinding(this, live, s, bot) : undefined;
    let seed = s.seed;
    try {
      await live.adapter.prepare?.(home);
      if (home && s.needsMemory) seed = await memory(this, s);
      // 等待连接期间也可能更换缓存，交付前再检查来源与附图。
      if (marked.length) {
        checkedNotes(j, s, notes, ids, true);
        for (const file of marked) j.file(s, file.id, "read", file.sha256);
      }
      if (this.closed || live.closed) throw Error("连接中断，未投递");
    } catch (e) {
      await live.close();
      throw e;
    }
    j.transaction(() => {
      s.status = "replying";
      // 已提交但尚未进入调用区间。沿用原行、附件和轮次，不触碰后来输入的草稿。
      if (receipt) {
        j.update(s);
        return;
      }
      if (queued) {
        const once = s.outbox.once;
        outbox.take(s, d.clientOperationId);
        if (once) outbox.hold(s, "仅发送一条，队列已暂停");
      }
      // 同一栏中多条“新会话”很难区分。只取首次发送的正文，保留手工名称、分支及任务标题。
      if (s.role === "subchat" && !s.turnId && !s.source && s.title === "新会话") {
        const first = text.trim().replace(/^\/delegate\s+/, "").replace(/\s+/g, " ");
        if (first && !first.startsWith("/")) s.title = Array.from(clean(first, 160)).slice(0, 36).join("");
      }
      result.turnId = s.turnId = crypto.randomUUID();
      const pageText = this.pages.recordTurn(s, d.clientOperationId);
      s.deliveryOp = d.clientOperationId;
      result.delivery = "stored";
      const attachments = ids.map((id) => j.file(s, id, "claim"));
      for (const file of marked) j.file(s, file.id, "claim");
      result.messageId = j.message(s, {
        type: "user",
        delivery: result.delivery,
        text,
        pageText,
        reading,
        attachments,
        quote: citation,
        notes,
        clientOperationId: d.clientOperationId,
      }).id;
      if (j.operation(s, d.clientOperationId, hash, result)) throw Error("该操作已保存，请核对原消息");
      if (
        !queued &&
        (!s.draft.clientOperationId || s.draft.clientOperationId === d.clientOperationId) &&
        // 页面确认委派会给原任务附加材料说明。只清除本次已投递的原始草稿。
        (text === s.draft.text || (s.proposalId && !s.draft.quote && s.assignment === s.draft.text &&
          this.pages.turn(s.sessionId, s.turnId)?.kind === "dispatch")) &&
        JSON.stringify(notes) === JSON.stringify(s.draft.notes) &&
        JSON.stringify(ids) === JSON.stringify(s.draft.attachmentIds)
      )
        s.draft = emptyDraft();
      j.update(s);
    });
    try {
      live.adapter.labels = s.role==="subchat" ? { 子会话:s.title } : {
        课题: this.topicTitles.get(s.topicId),
        助手: bot.title,
        子会话: s.role === "subchat" ? s.title : undefined,
        关联任务: s.linkedRunId,
      };
      return live.start(
        composeMessage({seed,notes,citation,reading,delegation,text}),
        files,
        !!delegation,
        !!(home && s.needsMemory),
      );
    } catch (error) {
      await live.close();
      throw error;
    }
  }
  async close() {
    this.closed = true;
    await this.pages.close();
    await Promise.allSettled([...this.live.values(), ...this.probes].map((x) => x.close()));
    await Promise.allSettled(this.locks.values());
    this.j.db.close();
  }
}
module.exports = { Host, adapter };
