// 单写 SQLite 保存消息投影和递增序号。崩溃后只从投影重建，不重发任何写操作。
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const { contentHash } = require("../../../shared/agent-attachments.cjs");
const assignment = require("./assignment.cjs");
const dispatch = require("./dispatch.cjs");
const { defaultPermissionFor } = require("./codex-permissions.cjs");
const { publicTool } = require("./tool-activity.cjs");
const emptyDraft = () => ({ text: "", attachmentIds: [] });
function isUserMessage(m) {
  return m.type === "user" && !m.synthetic && !m.inherited && !m.internalDispatch &&
    m.delivery !== "stored" && m.delivery !== "dismissed";
}
// 队列仅持久化可公开的分类。文件系统错误可能包含本机路径，不能直接展示。
function attachmentError(issue, message) {
  return Object.assign(Error(message), { attachmentIssue: issue });
}
class Journal {
  constructor(dir, publish) {
    this.publish = publish;
    this.files = path.join(dir, "attachments");
    fs.mkdirSync(this.files, { recursive: true, mode: 0o700 });
    const db = (this.db = new DatabaseSync(path.join(dir, "sessions.sqlite")));
    if (db.prepare("PRAGMA user_version").get().user_version > 1)
      throw Error("聊天数据库来自较新版本，保留原文件");
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS bots(topic TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,topic TEXT NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_topic ON sessions(topic);
      CREATE TABLE IF NOT EXISTS messages(session TEXT,id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS history ON messages(session);
      CREATE TABLE IF NOT EXISTS operations(session TEXT,op TEXT,hash TEXT,result TEXT,PRIMARY KEY(session,op));
      CREATE TABLE IF NOT EXISTS files(session TEXT,id TEXT PRIMARY KEY,data TEXT,claimed INTEGER);
      CREATE TABLE IF NOT EXISTS child_events(seq INTEGER PRIMARY KEY,session TEXT NOT NULL,card TEXT NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_child ON child_events(session,card,seq);
      PRAGMA user_version=1;`);
    // 旧版没有记录派工来源，只能识别已知的派工正文和回报格式。
    // null 表示已核对但没有本人发言。仅为缺字段的旧会话批量回填，列表始终只读 sessions。
    db.function("legacy_user_time", (data, assignment) => {
      const m = JSON.parse(data);
      if (!isUserMessage(m) || !Number.isFinite(m.createdAt) || (assignment && m.text === assignment)) return null;
      if (/^【子会话(?:自动回报|审批请求)】执行者「|^【子会话批量回报（共 \d+ 条）】/u.test(m.text)) return null;
      if (/^【来自「.*?」的(?:续派任务|打断指令|补充指令|实时插话)】\n/u.test(m.text)) return null;
      return m.createdAt;
    });
    db.exec(`
      WITH history_times AS (
        SELECT s.id, MAX(legacy_user_time(m.data,json_extract(s.data,'$.assignment')))
          FILTER (WHERE m.data IS NOT NULL) AS sent
        FROM sessions s LEFT JOIN messages m ON m.session=s.id
          AND json_extract(m.data,'$.type')='user'
        WHERE json_type(s.data,'$.lastUserMessageAt') IS NULL
        GROUP BY s.id
      )
      UPDATE sessions SET data=json_set(data,'$.lastUserMessageAt',history_times.sent)
      FROM history_times WHERE sessions.id=history_times.id;`);
    db.function("chat_lower", (text) => String(text ?? "").toLowerCase());
    db.function("chat_tool_text", (data) => {
      const { name, server, input, error, detail, diff } = publicTool(JSON.parse(data).tool || {});
      return [name, server, input, error, detail, diff].filter(Boolean).join("\n");
    });
    this.cache = new Map();
    this.icons = new Map();
    // 原连接无法证明仍在等待，旧请求一律过期。草稿和已提交消息保留。
    for (const row of db
      .prepare(
        "SELECT data FROM sessions WHERE json_extract(data,'$.status')!='idle' OR json_extract(data,'$.outbox') IS NOT NULL",
      )
      .all()) {
      const s = JSON.parse(row.data);
      this.cache.set(s.sessionId, s);
      this.transaction(() => {
        if (s.outbox) s.outbox.paused = "桌面已重启，确认后继续";
        if (s.status === "idle") {
          this.update(s);
          return;
        }
        this.expire(s);
        let recoveredDurationMs;
        if (s.turnId) {
          const span = this.db
            .prepare(
              "SELECT MIN(json_extract(data,'$.createdAt')) AS firstAt, MAX(json_extract(data,'$.createdAt')) AS lastAt FROM messages WHERE session=? AND json_extract(data,'$.turnId')=?",
            )
            .get(s.sessionId, s.turnId);
          if (Number.isFinite(span?.firstAt)) {
            const endAt = Math.max(
              Number.isFinite(span.lastAt) ? span.lastAt : 0,
              Number.isFinite(s.updatedAt) ? s.updatedAt : 0,
            );
            if (endAt >= span.firstAt) recoveredDurationMs = Math.max(0, endAt - span.firstAt);
          }
        }
        dispatch.interrupt(this, s);
        const stored = this.interrupt(s, "unknown", undefined, recoveredDurationMs);
        s.status = "idle";
        s.pendingCount = 0;
        const managedWorker = Boolean(s.parentSessionId && s.reportToParent && !s.userOwned);
        if (managedWorker) {
          s.unread = 0;
          s.workerState = "failed";
          s.interruptedByRestart = true;
          s.reportedAt = Date.now();
        } else {
          if ((s.role === "home" || s.role === "parallel") && !stored) {
            s.interruptedByRestart = true;
            s.unread = 0;
          } else {
            s.unread++;
            s.lastTurnFailed = true;
          }
        }
        if (!stored)
          this.message(s, {
            type: "notice",
            recovery: "restart",
            text: "连接中断，未决请求已失效。请核对原消息，系统未自动重发。",
          });
        this.update(s);
      });
    }
    // 兼容旧版本：若某条已空闲的派工子会话最后一条消息仍是断连/重启中断（即使曾被旧逻辑误标 userOwned），
    // 启动时补回 failed + interruptedByRestart，确保侧栏「已中断」与「一键恢复中断派工」准确出现。
    for (const row of db
      .prepare(
        "SELECT id, data FROM sessions WHERE json_extract(data,'$.status')='idle' AND json_extract(data,'$.parentSessionId') IS NOT NULL AND json_extract(data,'$.reportToParent')=1",
      )
      .all()) {
      const s = this.cache.get(row.id) || JSON.parse(row.data);
      if (s.archived || s.workerState === "superseded" ||
          (s.workerState === "failed" && s.interruptedByRestart && !s.userOwned)) continue;
      const tail = db
        .prepare("SELECT json_extract(data,'$.type') AS type, json_extract(data,'$.recovery') AS recovery, json_extract(data,'$.text') AS text FROM messages WHERE session=? ORDER BY rowid DESC LIMIT 2")
        .all(s.sessionId);
      const last = tail[0];
      const prev = tail[1];
      const interruptedNotice =
        last?.type === "notice" &&
        ((last.recovery === "disconnect" && prev?.type !== "error") ||
          last.recovery === "restart" ||
          last.recovery === "plugin_changed" ||
          (last.recovery === "stopped" &&
            prev?.type === "notice" &&
            /专家已停用或版本已变化/.test(String(prev.text || ""))));
      if (interruptedNotice) {
        this.cache.set(s.sessionId, s);
        this.transaction(() => {
          delete s.userOwned;
          s.workerState = "failed";
          s.interruptedByRestart = true;
          s.unread = 0;
          this.update(s);
        });
      } else if (!last && !s.turnId && !s.reportedAt && s.workerState !== "failed") {
        // 兼容旧版本：异步派工在进入首轮前就因插件更新或连接异常失败，被静默吞掉后留在 idle 且无任何消息。
        // 启动时显式标为 failed 并补写说明，避免继续被误归入「已完成派工」。
        this.cache.set(s.sessionId, s);
        this.transaction(() => {
          delete s.userOwned;
          delete s.interruptedByRestart;
          s.workerState = "failed";
          s.unread = 0;
          this.message(s, {
            type: "notice",
            text: "派工启动失败：重启前未能进入首轮（可能因插件已更新或启动异常）。可点击「一键恢复中断派工」或直接发送继续。",
          });
          this.update(s);
        });
      }
    }
    // 先完成各会话的恢复，再更新父级通知，避免旧会话快照覆盖已恢复的状态。
    for (const child of [...this.cache.values()]) {
      if (child.dispatchLink && child.workerState === "failed") dispatch.abandon(this, child);
    }
    // 兼容主干 Bot：若主干会话在重启/断连后停在中断提示且无待确认未投递消息，补齐 interruptedByRestart，纳入一键恢复。
    for (const row of db
      .prepare(
        "SELECT id, data FROM sessions WHERE json_extract(data,'$.status')='idle' AND json_extract(data,'$.role')='home'",
      )
      .all()) {
      const s = this.cache.get(row.id) || JSON.parse(row.data);
      if (s.archived || s.interruptedByRestart || s.deliveryOp) continue;
      const tail = db
        .prepare("SELECT json_extract(data,'$.type') AS type, json_extract(data,'$.recovery') AS recovery FROM messages WHERE session=? ORDER BY rowid DESC LIMIT 2")
        .all(s.sessionId);
      const last = tail[0];
      const prev = tail[1];
      if (last?.type === "notice" && (last.recovery === "restart" || (last.recovery === "disconnect" && prev?.type !== "error"))) {
        this.cache.set(s.sessionId, s);
        this.transaction(() => {
          s.interruptedByRestart = true;
          this.update(s);
        });
      }
    }
  }
  transaction(fn) {
    if (this.frames) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    // 原子提交后才向窗口发布。回滚时恢复被引用的同一会话对象。
    this.frames = [];
    let r;
    try {
      r = fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      this.frames = null;
      for (const [id, s] of this.cache) {
        const row = this.db.prepare("SELECT data FROM sessions WHERE id=?").get(id);
        if (!row) this.cache.delete(id);
        else {
          for (const key of Object.keys(s)) delete s[key];
          Object.assign(s, JSON.parse(row.data));
        }
      }
      throw e;
    }
    const frames = this.frames;
    this.frames = null;
    for (const frame of frames) this.publish(frame);
    return r;
  }
  // 仅预取同一课题尚未载入的候选人。后续仍逐一通过 session 检查归属，保留活连接引用。
  primeSessions(topicId, ids) {
    const missing = ids.filter(id => !this.cache.has(id));
    if (missing.length < 2) return;
    const rows = this.db.prepare("SELECT id,data FROM sessions WHERE topic=? AND id IN (SELECT value FROM json_each(?))")
      .all(topicId, JSON.stringify(missing));
    for (const row of rows) this.cache.set(row.id, JSON.parse(row.data));
  }
  session(scope) {
    const { sessionId, topicId } = scope;
    let s = this.cache.get(sessionId);
    if (!s) {
      const row = this.db.prepare("SELECT data FROM sessions WHERE id=? AND topic=?").get(sessionId, topicId);
      if (!row) throw Error("会话不属于当前课题");
      s = JSON.parse(row.data);
      this.cache.set(sessionId, s);
    }
    if (s.topicId !== topicId && s.previousCreatorTopicId !== topicId) throw Error("课题不匹配");
    return s;
  }
  public(s) {
    const { outbox, reportQueue, steerOp, cwd, draft, usage, turnId, seed, checkpoint, nativeFork, nativeTools, boundRun,
      libraryPrepared, inputsPrepared, libraryMode, libraryFolder, iconKey, roleSource, codexBinding, needsMemory,
      previousRoute, pendingHandoff, lastReportedTurnId, deliveredSoulKey, deliveredPolicyKey, nativePrefixVersion,
      deliveredLinksHash,
      deliveredMemory, deliveredSystemVersion, pendingPrefixRefresh, approvalEscalated, userOwned, promotedFromCreator, creatorContext,
      previousCreatorTopicId, dispatchLink, dispatchOpen, dispatchTurn,
      ...session } = s;
    if (session.lastUserMessageAt == null) delete session.lastUserMessageAt;
    const roleId = s.role === "home" || s.role === "parallel" ? "core" : s.roleId || "general";
    const current = this.roleDirectory?.get(roleId);
    if (s.role === "subchat") Object.assign(session, assignment.project(s), {
      residentDir: current?.workspaceDir ?? s.residentDir,
    });
    if (current && s.role!=="worker") {
      session.roleId=roleId;
      session.roleName=current.name;
      session.roleIcon=current.icon;
    } else if (iconKey) {
      if (!this.icons.has(iconKey)) {
        if (this.icons.size >= 64) this.icons.delete(this.icons.keys().next().value);
        this.icons.set(iconKey,this.db.prepare("SELECT uri FROM role_icons WHERE id=?").get(iconKey)?.uri);
      }
      session.roleIcon=this.icons.get(iconKey);
    }
    // 活跃轮可能已有数百条工具记录，停止生成不能依赖本页仍有首条用户消息。
    if (s.status !== "idle") session.activeTurnId = turnId;
    if (dispatch.internalBusy(s)) session.internalDispatchBusy = true;
    if (pendingHandoff) session.pendingHandoff = true;
    // 当前页可能已没有派工通知。只按仍有交接关系的批次主键取锚点，不扫描消息正文。
    if (s.role === "home" || s.role === "parallel") {
      const ids = new Set(Object.values(dispatchOpen || {}).map(link => link.id));
      if (dispatchTurn) ids.add(dispatchTurn.id);
      if (s.pendingDecision?.dispatchId) ids.add(s.pendingDecision.dispatchId);
      for (const report of reportQueue ?? []) if (report.dispatchId) ids.add(report.dispatchId);
      // 固定先迭代少量批次再按主键取通知，避免 SQLite 对长会话选择顺序扫描。
      session.activeDispatches = ids.size ? this.db.prepare(
        "SELECT m.data FROM json_each(?) AS batch CROSS JOIN messages m ON m.id=batch.value " +
        "WHERE m.session=? ORDER BY m.rowid"
      ).all(JSON.stringify([...ids]), s.sessionId).map(row => this.publicMessage(s, row.data))
        .filter(m => m.dispatch?.kind === "assignment" && ["running", "waiting"].includes(m.dispatch.state)) : [];
    }
    const dispatched =
      s.role === "subchat" && !s.residentPage && Boolean(s.reportToParent || s.assignment || s.proposalId);
    if (dispatched && !userOwned) {
      if (s.status === "replying") session.workerState = "running";
      else if (s.status === "needs_you") session.workerState = approvalEscalated ? "asking_bot" : "needs_you";
      else if (s.workerState === "failed") {
        session.workerState = "failed";
        if (s.interruptedByRestart) session.interruptedByRestart = true;
      } else {
        session.workerState = "settled";
        delete session.interruptedByRestart;
      }
      if (s.parentSessionId && s.reportToParent && s.status === "idle") {
        // 历史已完工派工统一归零未读，避免升级前遗留的旧未读继续卡住自动折叠。
        session.unread = 0;
      }
    } else {
      delete session.workerState;
      if ((s.role === "home" || s.role === "parallel") && s.status === "idle" && s.interruptedByRestart) {
        session.interruptedByRestart = true;
      } else {
        delete session.interruptedByRestart;
      }
    }
    if (Array.isArray(reportQueue) && reportQueue.length) {
      session.reportQueue = reportQueue.map(({ id, kind, title, createdAt, preview, dispatchId }) => ({
        id,
        ...(dispatchId ? { dispatchId } : {}),
        kind: kind === "approval" || kind === "question" ? kind : "report",
        title,
        createdAt,
        ...(preview ? { preview } : {}),
      }));
    }
    return { ...session, queuedCount: outbox?.items.length || 0 };
  }
  save(s) {
    this.db
      .prepare("INSERT OR REPLACE INTO sessions VALUES(?,?,?)")
      .run(s.sessionId, s.topicId, JSON.stringify(s));
  }
  rebindSessionTopic(s, nextTopicId, nextCwd) {
    s.topicId = nextTopicId;
    if (nextCwd) s.cwd = nextCwd;
    this.save(s);
    this.cache.set(s.sessionId, s);
  }
  deleteSession(sessionId) {
    this.cache.delete(sessionId);
    const files = this.db.prepare("SELECT id FROM files WHERE session=?").all(sessionId);
    for (const row of files) {
      try { fs.rmSync(path.join(this.files, row.id), { force: true }); } catch {}
    }
    this.transaction(() => {
      this.db.prepare("DELETE FROM child_events WHERE session=?").run(sessionId);
      this.db.prepare("DELETE FROM files WHERE session=?").run(sessionId);
      this.db.prepare("DELETE FROM operations WHERE session=?").run(sessionId);
      this.db.prepare("DELETE FROM messages WHERE session=?").run(sessionId);
      this.db.prepare("DELETE FROM sessions WHERE id=?").run(sessionId);
    });
  }
  bot(topicId, cwd, initial = { provider: "codex" }) {
    const row = this.db.prepare("SELECT data FROM bots WHERE topic=?").get(topicId);
    if (row) {
      const bot = JSON.parse(row.data);
      if (cwd && this.session({ topicId, sessionId: bot.homeChatId }).cwd !== cwd)
        throw Error("课题目录已变更，请核对原会话");
      return bot;
    }
    if (!cwd) throw Error("请先打开课题聊天");
    return this.transaction(() => {
      const defaultPermission = defaultPermissionFor(initial.provider);
      const home = this.create(topicId, cwd, "主聊天", { ...initial, permission: defaultPermission }, "home");
      const b = {
        topicId,
        ...initial,
        permission: defaultPermission,
        title: "课题 Bot",
        homeChatId: home.sessionId,
        selectedSessionId: home.sessionId,
      };
      this.saveBot(b);
      return b;
    });
  }
  saveBot(bot) {
    this.db.prepare("INSERT OR REPLACE INTO bots VALUES(?,?)").run(bot.topicId, JSON.stringify(bot));
  }
  create(topicId, cwd, title, selection, role = "subchat") {
    const now = Date.now();
    const s = {
      topicId,
      cwd,
      title,
      sessionId: randomUUID(),
      role,
      permission: defaultPermissionFor(selection?.provider),
      ...selection,
      ...(selection?.permission === undefined ? { permission: defaultPermissionFor(selection?.provider) } : {}),
      status: "idle",
      preview: "",
      unread: 0,
      createdAt: now,
      lastUserMessageAt: null,
      updatedAt: now,
      seq: 0,
      generation: 0,
      archived: false,
      draft: emptyDraft(),
      usage: null,
    };
    this.save(s);
    this.cache.set(s.sessionId, s);
    return s;
  }
  list(topicId, cwd, initial) {
    const bot = this.bot(topicId, cwd, initial);
    const sessions = this.db
      .prepare("SELECT data FROM sessions WHERE topic=?")
      .all(topicId)
      .map((row) => this.public(JSON.parse(row.data)))
      .sort((a, b) => Number(b.role === "home") - Number(a.role === "home") || b.updatedAt - a.updatedAt);
    return { bot, sessions };
  }
  /** 跨课题轻量状态快照：仅返回未归档且处于工作中、待处理或有未查看结果的会话，供顶栏课题标签首帧初始化。 */
  listActivity() {
    const rows = this.db
      .prepare(
        `SELECT id, topic, data FROM sessions
         WHERE json_extract(data,'$.archived') IS NOT 1
           AND json_extract(data,'$.role') != 'worker'
           AND (
             json_extract(data,'$.status') != 'idle'
             OR IFNULL(json_extract(data,'$.unread'), 0) > 0
             OR IFNULL(json_extract(data,'$.pendingCount'), 0) > 0
             OR IFNULL(json_extract(data,'$.interruptedByRestart'), 0) = 1
             OR json_extract(data,'$.pendingDecision') IS NOT NULL
           )`,
      )
      .all();
    if (!rows.length) return [];
    const botTitles = new Map();
    for (const b of this.db.prepare("SELECT topic, json_extract(data,'$.title') AS title FROM bots").all()) {
      if (b.topic && typeof b.title === "string" && b.title.trim()) botTitles.set(b.topic, b.title);
    }
    const out = [];
    for (const row of rows) {
      if (typeof row.topic === "string" && row.topic.startsWith("__topic_creator__:")) continue;
      const raw = this.cache.get(row.id) || JSON.parse(row.data);
      if (raw.archived || raw.role === "worker") continue;
      const pub = this.public(raw);
      if (pub.role === "home" && botTitles.has(pub.topicId)) {
        pub.title = botTitles.get(pub.topicId);
      }
      out.push(pub);
    }
    return out;
  }
  // 分支与主聊天接续共用 /clear 边界，兼容早期只有提示文字的记录。
  contextFloor(sessionId, after = 0) {
    return this.db.prepare(`SELECT rowid FROM messages WHERE session=? AND rowid>? AND
      (json_extract(data,'$.boundary')=1 OR (json_extract(data,'$.type')='notice' AND
       json_extract(data,'$.text')='已清空模型上下文，以上记录仅供查阅')) ORDER BY rowid DESC LIMIT 1`)
      .get(sessionId, after)?.rowid || 0;
  }
  messages(s) {
    return this.db
      .prepare("SELECT data FROM messages WHERE session=? ORDER BY rowid")
      .all(s.sessionId)
      .map((r) => JSON.parse(r.data));
  }
  viewDraft(s) {
    return s.outbox ? { ...s.draft, outbox: s.outbox } : s.draft;
  }
  publicMessage(s, data) {
    const m = JSON.parse(data);
    const { id, turnId, createdAt, type, dispatch } = m;
    if (type === "thinking") return { id, turnId, createdAt, type, text: "推理活动", inherited: m.inherited, ...(dispatch ? { dispatch } : {}) };
    if (type !== "tool") return m;
    const tool = publicTool(m.tool || {});
    if (tool.status === "running" && (s.status === "idle" || s.turnId !== turnId))
      tool.status = "unknown";
    return { id, turnId, createdAt, type, text: tool.name, tool, inherited: m.inherited, ...(dispatch ? { dispatch } : {}) };
  }
  // 外部游标只用消息 ID。rowid 只在同一次同步读取中使用，避免重开后依赖物理行号。
  history(s, { before, after, around } = {}) {
    const id = s.sessionId,
      cursor = before || after || around;
    let key = 0;
    if (cursor) {
      const row =
        this.db.prepare("SELECT rowid FROM messages WHERE session=? AND id=?").get(id, cursor) ||
        (around &&
          this.db
            .prepare(
              "SELECT rowid FROM messages WHERE session=? AND json_extract(data,'$.request.requestId')=?",
            )
            .get(id, cursor));
      if (!row) throw Error("在本会话中找不到目标消息");
      key = row.rowid;
    }
    // history(session) 的隐含第二键是 rowid。每侧只多探一条，返回值不含探测行。
    const read = (op, order, count) =>
      this.db
        .prepare(
          `SELECT data FROM messages WHERE session=? ${op ? "AND rowid " + op + " ?" : ""} ORDER BY rowid ${order} LIMIT ?`,
        )
        .all(id, ...(op ? [key] : []), count + 1);
    const n = around ? 60 : 120;
    const left = after ? [] : read(cursor ? "<" : "", "DESC", n);
    const right = around || after ? read(around ? ">=" : ">", "ASC", n) : [];
    const messages = left.slice(0, n).reverse().concat(right.slice(0, n)).map(r => this.publicMessage(s, r.data));
    return {
      seq: s.seq,
      earlier: !!after || left.length > n,
      later: !!before || right.length > n,
      messages: dispatch.history(this, id, messages),
    };
  }
  find(s, query) {
    if (typeof query !== "string" || !query || query.length > 1000) throw Error("请输入 1 至 1000 字符");
    // 查找只回传标识，避免把全部正文送往渲染进程。
    return this.db
      .prepare(
        `SELECT id FROM messages WHERE session=? AND
      json_extract(data,'$.synthetic') IS NULL AND
      json_extract(data,'$.type') IN ('user','assistant','agent','tool') AND
      instr(chat_lower(CASE WHEN json_extract(data,'$.type')='tool'
        THEN chat_tool_text(data) ELSE json_extract(data,'$.text') END),?)>0 ORDER BY rowid`,
      )
      .all(s.sessionId, query.toLowerCase())
      .map((row) => row.id);
  }
  turnOutline(s) {
    // 仅回传全会话真实用户消息的极轻量索引，供右侧消息定位轨跨页直达任意消息，避免拉取全量正文。
    const rows = this.db
      .prepare(
        `SELECT id,
          json_extract(data,'$.createdAt') AS createdAt,
          json_extract(data,'$.internalDispatch') AS internalDispatch,
          substr(COALESCE(json_extract(data,'$.text'),''), 1, 220) AS text,
          json_extract(data,'$.attachments[0].name') AS firstAttachment,
          COALESCE(json_array_length(json_extract(data,'$.attachments')), 0) AS attachmentCount,
          COALESCE(json_array_length(json_extract(data,'$.notes')), 0) AS noteCount,
          substr(COALESCE(json_extract(data,'$.quote.text'),''), 1, 140) AS quoteText,
          CASE WHEN json_extract(data,'$.reading') IS NOT NULL AND length(json_extract(data,'$.reading')) > 0 THEN 1 ELSE 0 END AS hasReading
        FROM messages
        WHERE session=?
          AND json_extract(data,'$.type')='user'
          AND json_extract(data,'$.synthetic') IS NULL
          AND json_extract(data,'$.request') IS NULL
        ORDER BY rowid`,
      )
      .all(s.sessionId);
    const out = [];
    for (const r of rows) {
      const text = String(r.text || "").trim();
      if (r.internalDispatch) continue;
      if (r.internalDispatch == null && /^【子会话(?:自动回报|批量回报(?:（共 \d+ 条）)?|审批请求|提问)】/.test(text)) continue;
      out.push({
        id: r.id,
        ...(typeof r.createdAt === "number" ? { createdAt: r.createdAt } : {}),
        text,
        ...(r.attachmentCount > 0
          ? { firstAttachment: String(r.firstAttachment || ""), attachmentCount: r.attachmentCount }
          : {}),
        ...(r.noteCount > 0 ? { noteCount: r.noteCount } : {}),
        ...(r.quoteText ? { quoteText: String(r.quoteText) } : {}),
        ...(r.hasReading ? { hasReading: true } : {}),
      });
    }
    return out;
  }
  snapshot(s, historySeq) {
    // 仅在重新打开时补齐草稿附件的展示信息，不把二进制数据放入事件流。
    const files = s.draft.attachmentIds.flatMap((id) => {
      const row = this.db.prepare("SELECT data FROM files WHERE session=? AND id=?").get(s.sessionId, id);
      return row ? [JSON.parse(row.data)] : [];
    });
    const draft = files.length ? { ...this.viewDraft(s), files } : this.viewDraft(s);
    // 仅复用订阅者已经持有的同水位尾页。活跃轮和待答始终重新投影，草稿始终取当前值。
    const unchanged = historySeq === s.seq && s.status === "idle" && !s.pendingCount;
    return {
      session: this.public(s),
      usage: s.usage,
      draft,
      ...(unchanged ? { historyUnchanged: true, messages: [] } : this.history(s)),
      pendingAnchor: s.pendingCount
        ? this.db
            .prepare(
              "SELECT json_extract(data,'$.request.requestId') AS id FROM messages WHERE session=? AND json_extract(data,'$.request.state')='pending' LIMIT 1",
            )
            .get(s.sessionId)?.id
        : undefined,
    };
  }
  frame(s, data) {
    const frame = structuredClone({ topicId: s.topicId, sessionId: s.sessionId, seq: s.seq, ...data });
    if (this.frames) this.frames.push(frame);
    else this.publish(frame);
  }
  update(s) {
    // 需要用户处理、重启或暂停后，原消息回到可编辑、可恢复的待发列表。旧的打断按钮随版本失效。
    if (s.outbox?.items[0]?.waitingForDispatch &&
        (s.outbox.paused || s.status === "needs_you" || s.pendingDecision || s.dispatchTurn?.human)) {
      delete s.outbox.items[0].waitingForDispatch;
      s.outbox.version = randomUUID();
    }
    s.seq++;
    this.save(s);
    this.frame(s, { type: "updated", session: this.public(s), usage: s.usage, draft: this.viewDraft(s) });
  }
  message(s, fields, previous, childEvent) {
    const message = previous
      ? { ...previous, ...fields }
      : { id: randomUUID(), createdAt: Date.now(), turnId: s.turnId || "", ...fields };
    if (!previous && !message.dispatch && s.dispatchTurn?.origin === "report" &&
        !s.dispatchTurn.human && ["assistant", "thinking", "tool"].includes(message.type))
      message.dispatch = { id: s.dispatchTurn.id, kind: "work" };
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO messages VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data")
        .run(s.sessionId, message.id, JSON.stringify(message));
      if (!previous) this.pageAppend?.(s,message);
      // 入队或仅保存还未发送的消息不计入。后续回执、工具和回答不改变发言顺序。
      if ((!previous || previous.delivery === "stored") && isUserMessage(message))
        s.lastUserMessageAt = message.createdAt;
      // 正文事件与摘要在同一事务落盘。状态改变和请求各自保留时间顺序。
      if (message.agent || message.request?.agentMessageId)
        require("./child-history.cjs").append(this, s, message, previous, childEvent);
      if (!message.synthetic && (!message.dispatch || ["attention", "final"].includes(message.dispatch.kind)) &&
          (fields.text !== undefined || fields.settled) && ["assistant", "user", "error", "request"].includes(message.type))
        s.preview = message.text.slice(-100);
      s.updatedAt = Date.now();
      s.seq++;
      this.save(s);
    });
    this.frame(s, { type: previous ? "replacement" : "appended", message });
    return message;
  }
  expire(s) {
    const open = this.db
      .prepare(
        `SELECT data FROM messages WHERE session=? AND
      (json_extract(data,'$.request.state')='pending' OR json_extract(data,'$.tool.status')='running'
      OR json_extract(data,'$.agent.status')='running')`,
      )
      .all(s.sessionId);
    for (const { data } of open) {
      const m = JSON.parse(data);
      if (m.agent) this.message(s, { agent: { ...m.agent, status: "unknown" } }, m);
      if (m.request?.state === "pending") this.message(s, { request: { ...m.request, state: "expired" } }, m);
      if (m.tool?.status === "running") this.message(s, { tool: { ...m.tool, status: "unknown" } }, m);
    }
  }
  // 投递状态和可见用户行在同一事务改变。调用前先持久化不可重入边界，
  // 崩溃时宁可保留“不确定”，也不能把可能已执行的提示词自动发第二次。
  delivery(s, from, to, key = "deliveryOp", turnDurationMs, extraPatch) {
    return this.transaction(() => {
      const id = s[key];
      const result = this.receipt(s, id);
      if (!result || result.turnId !== s.turnId || result.delivery !== from)
        throw Error("投递状态已变化，请重新读取会话");
      const row = this.db
        .prepare("SELECT data FROM messages WHERE session=? AND id=?")
        .get(s.sessionId, result.messageId);
      if (!row || JSON.parse(row.data).clientOperationId !== id) throw Error("找不到原消息");
      result.delivery = to;
      const changed = this.db
        .prepare(
          "UPDATE operations SET result=? WHERE session=? AND op=? AND json_extract(result,'$.delivery')=?",
        )
        .run(JSON.stringify(result), s.sessionId, id, from);
      if (!changed.changes) throw Error("该消息已处理");
      if (to !== "dispatching") delete s[key];
      // 投递前的重试必须保留完整请求。进入调用区间后，公开历史只显示页面上输入的正文。
      const previous = JSON.parse(row.data);
      const { pageText, ...visible } = previous;
      this.message(s, {
        ...(pageText !== undefined ? { text: pageText } : {}),
        ...(extraPatch || {}),
        delivery: to, ...(Number.isFinite(turnDurationMs) ? { turnDurationMs } : {}),
      }, visible);
      this.update(s);
      return result;
    });
  }
  interrupt(s, status = "unknown", extraPatch, turnDurationMs) {
    delete s.canSteer;
    if (s.steerOp) this.delivery(s, "dispatching", status, "steerOp", turnDurationMs, extraPatch);
    if (!s.deliveryOp) return false;
    if (this.receipt(s, s.deliveryOp)?.delivery === "stored") return true;
    this.delivery(s, "dispatching", status, "deliveryOp", turnDurationMs, extraPatch);
    return false;
  }
  receipt(s, id) {
    const row = this.db
      .prepare("SELECT result FROM operations WHERE session=? AND op=?")
      .get(s.sessionId, id);
    return row ? this.decode(row.result, s) : null;
  }
  // 旧版本只有本机回执，无法从它推断 CLI 是否已执行。
  decode(value, s) {
    const result = JSON.parse(value);
    // 强制打断只提前投递队列原项。按钮请求与自动投递共用同一份可恢复回执。
    if (result.sentQueuedId) return this.receipt(s, result.sentQueuedId);
    if (result.turnId && !result.delivery) result.delivery = "unknown";
    return result;
  }
  operation(s, id, hash, result) {
    if (typeof id !== "string" || !id || id.length > 160) throw Error("消息需提供唯一 clientOperationId");
    const row = this.db
      .prepare("SELECT hash,result FROM operations WHERE session=? AND op=?")
      .get(s.sessionId, id);
    if (row) {
      if (hash !== row.hash) throw Error("重复操作标识对应不同消息");
      return this.decode(row.result, s);
    }
    if (result)
      this.db
        .prepare("INSERT INTO operations VALUES(?,?,?,?)")
        .run(s.sessionId, id, hash, JSON.stringify(result));
  }
  upload(s, { name, mime, bytes }) {
    if (!(bytes instanceof Uint8Array) || !bytes.length)
      throw Error("附件内容不能为空");
    if (typeof name !== "string" || !name || name.length > 180 || /[\\/\0\r\n]/.test(name))
      throw Error("无效文件名");
    if (typeof mime !== "string" || mime.length > 120) throw Error("无效附件类型");
    // 只在首次收到原始字节时记录摘要。后续认领、复制消息元数据与重开都不能给缓存补签。
    const file = { id: randomUUID(), name, mime, size: bytes.length, sha256: contentHash(bytes) };
    const target = path.join(this.files, file.id);
    fs.writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
    try {
      this.db.prepare("INSERT INTO files VALUES(?,?,?,0)").run(s.sessionId, file.id, JSON.stringify(file));
    } catch (e) {
      fs.unlinkSync(target);
      throw e;
    }
    return file;
  }
  file(s, id, action, expectedSha256) {
    const row = this.db.prepare("SELECT * FROM files WHERE session=? AND id=?").get(s.sessionId, id);
    if (!row) throw attachmentError("missing", "附件不属于当前会话");
    const file = JSON.parse(row.data),
      target = path.join(this.files, file.id);
    if (action === "remove") {
      if (row.claimed) throw Error("已发送的附件不能移除");
      fs.rmSync(target, { force: true });
      this.db.prepare("DELETE FROM files WHERE id=?").run(id);
      return;
    }
    if (action === "read") {
      // 索引由宿主保存。消息上的摘要只能加严核对，不能顶替缺失的原始记录。
      if (!/^[a-f0-9]{64}$/.test(file.sha256) || expectedSha256 === null)
        throw attachmentError("unverified", "附件未验证：缺少原始摘要，无法确认本机副本");
      if (expectedSha256 !== undefined && expectedSha256 !== file.sha256)
        throw attachmentError("changed", "附件校验失败：消息与附件记录不一致");
      // 核对文件身份、长度和读取结果，用已验证的同一份字节响应，不二次按路径打开。
      let fd, bytes;
      try {
        const stat = fs.lstatSync(target);
        if (
          file.id !== id ||
          !/^[0-9a-f-]{36}$/.test(id) ||
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size !== file.size ||
          fs.realpathSync(target) !== path.join(fs.realpathSync(path.dirname(this.files)), "attachments", id)
        )
          throw Error();
        fd = fs.openSync(target, "r");
        const opened = fs.fstatSync(fd);
        if (
          opened.dev !== stat.dev ||
          opened.ino !== stat.ino ||
          opened.size !== file.size ||
          opened.nlink !== 1
        )
          throw Error();
        bytes = fs.readFileSync(fd);
      } catch (error) {
        throw attachmentError(
          error.code === "ENOENT" ? "missing" : "unavailable",
          "本机附件已丢失、被替换或没有读取权限",
        );
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      if (bytes.length !== file.size || contentHash(bytes) !== file.sha256)
        throw attachmentError("changed", "附件校验失败：本机副本与原件不一致");
      return bytes;
    }
    if (action === "claim") this.db.prepare("UPDATE files SET claimed=1 WHERE id=?").run(id);
    return file;
  }
  attachments(s, ids, marked = []) {
    if (!Array.isArray(ids)) throw Error("附件列表无效");
    return ids.map((id) => {
      const file = this.file(s, id),
        target = path.join(this.files, id);
      const image = /^image\/(png|jpeg|gif|webp)$/.test(file.mime);
      const note = marked.find((f) => f.id === id);
      const data = note
        ? this.file(s, id, "read", note.sha256).toString("base64")
        : image
          ? fs.readFileSync(target, "base64")
          : undefined;
      return { ...file, path: target, image, data };
    });
  }
}
module.exports = { Journal, emptyDraft };
