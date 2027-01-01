const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { MemoryStore } = require("./memory-store.cjs");
const { supportedMemoryProviders, supportedEnhancementProviders, validateTarget } = require("./memory-targets.cjs");
const { snapshots, empty } = require("./memory-delivery.cjs");
const { schedule, eligibleText, visibleReply, extraction, batches, lastNight } = require("./memory-maintenance.cjs");

const notCurrent = () => Error("记忆或设置已变更，请刷新后再试");
const readError = "暂时无法读取记忆，请检查课题目录和记忆日文件。下一次发送将重试。";
const retryMs = 300000;
const emptyTarget = { provider: "", model: "", effort: "" };
const fresh = (root, floors = []) => ({ root, revision: randomUUID(), q: { refs: [], history: [], floors } });

class TopicMemory {
  constructor(host, checkRoot) {
    this.host = host;
    this.db = host.j.db;
    this.checkRoot = checkRoot;
    this.runCli = task => require("./memory-cli.cjs").runMemoryCli(task);
    this.topics = new Map();
    // 只有当前进程刚完成的轮次可以展示建议，持久队列只用于补提记忆。
    this.latest = new Map();
    this.db.exec("CREATE TABLE IF NOT EXISTS background_agent(id INTEGER PRIMARY KEY CHECK(id=1), version TEXT NOT NULL, target TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS topic_memory(topic TEXT PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS memory_delivery(session TEXT PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS chat_experience(id INTEGER PRIMARY KEY CHECK(id=1), version TEXT NOT NULL, enabled INTEGER NOT NULL, migrated INTEGER NOT NULL)");
    const saved = this.db.prepare("SELECT version,target FROM background_agent WHERE id=1").get();
    this.background = { version: saved?.version ?? "0", target: saved
      ? validateTarget(JSON.parse(saved.target), false) : emptyTarget };
    const row = this.db.prepare("SELECT * FROM chat_experience WHERE id=1").get();
    const records = this.db.prepare("SELECT * FROM topic_memory").all();
    this.experience = { version: row?.version ?? "0", enabled: Boolean(row?.enabled), migrated: Boolean(row?.migrated) };
    // 首次升级只保留记忆文件与清空边界。旧的课题选择不是对所有课题的授权。
    this.host.j.transaction(() => {
      for (const entry of records) {
        let data = JSON.parse(entry.data);
        const legacy = !row || !!data.config;
        if (legacy) {
          if (data.config?.enabled) this.experience.migrated = true;
          data = fresh(data.root, data.q.floors);
        }
        if (data.q.inFlight) {
          data.q.tidy = data.q.inFlight;
          delete data.q.inFlight;
        }
        const t = this.open(entry.topic, data.root, data);
        if (legacy) this.save(t);
      }
      if (!row) this.saveExperience(this.experience);
    });
    this.timer = setInterval(() => this.tick(), 30000);
    this.timer.unref();
    this.boot = setImmediate(() => this.tick());
  }

  open(topic, root, data) {
    if (!path.isAbsolute(root || "") || !topic) throw Error("缺少有效的课题目录");
    let t = this.topics.get(topic);
    if (t?.root === root) {
      if (!data) t.touched = Date.now();
      return t;
    }
    const restored = !!data;
    if (t) {
      this.abort(t);
      this.resetSessions(t);
      data = fresh(root, t.data.q.floors);
    }
    t = {
      topic, root, touched: restored ? 0 : Date.now(), store: new MemoryStore({ dir: this.host.dir, topicId: topic, root }),
      data: data ?? fresh(root),
    };
    this.topics.set(topic, t);
    if (!restored && data) this.save(t);
    return t;
  }

  readBackgroundAgent() {
    return { ...this.background, providers: supportedMemoryProviders,
      enhancementProviders: supportedEnhancementProviders, experience: { ...this.experience } };
  }

  saveExperience({ version, enabled, migrated }) {
    this.db.prepare("INSERT OR REPLACE INTO chat_experience VALUES(1,?,?,?)").run(version, +enabled, +migrated);
  }

  configureExperience(input) {
    if (typeof input?.enabled !== "boolean" || input.version !== this.experience.version ||
        input.backgroundVersion !== this.background.version) throw notCurrent();
    return this.configure(this.background.target, input.enabled);
  }

  configureBackgroundAgent(input) {
    if (input?.version !== this.background.version) throw Error("后台 Agent 设置已变更，请刷新后再试");
    const target = validateTarget(input.target, false);
    if (input.enableExperience !== undefined && input.enableExperience !== this.experience.version) throw notCurrent();
    return this.configure(target, input.enableExperience !== undefined ||
      (this.experience.enabled && supportedEnhancementProviders.includes(target.provider)));
  }

  configure(target, enabled) {
    if (enabled && !target.provider) throw Error("请先设置后台 Agent");
    if (enabled && !supportedEnhancementProviders.includes(target.provider))
      throw Error("所选后台 Agent 无法禁用内置工具，请在后台 Agent 设置中更换客户端。");
    const changed = JSON.stringify(target) !== JSON.stringify(this.background.target);
    if (!changed && enabled === this.experience.enabled) return this.readBackgroundAgent();
    const background = changed ? { version: randomUUID(), target } : this.background;
    const experience = { enabled, version: randomUUID(), migrated: !enabled && this.experience.migrated };
    const updates = new Map();
    // 提交后才撤销在途调用。仅切换增强时保留工具诊断的配置版本。
    this.host.j.transaction(() => {
      if (changed) this.db.prepare("INSERT OR REPLACE INTO background_agent VALUES(1,?,?)")
        .run(background.version, JSON.stringify(target));
      this.saveExperience(experience);
      for (const t of this.topics.values()) {
        const next = fresh(t.root, t.data.q.floors);
        if (enabled && t.touched) next.active = true;
        if (changed && this.experience.enabled && enabled) next.q.handled = t.view?.version;
        this.save(t, next);
        updates.set(t, next);
      }
    });
    this.background = background;
    this.experience = experience;
    for (const [t, next] of updates) {
      this.abort(t);
      t.data = next;
    }
    this.resetSessions();
    if (enabled) this.tick();
    return this.readBackgroundAgent();
  }

  resetSessions(t) {
    if (t) {
      for (const [sessionId, ref] of this.latest)
        if (ref.topic === t.topic) this.spoken({ sessionId });
    } else {
      this.latest.clear();
      this.onSuggestion?.({ sessionId: "", turnId: "", suggestions: [] });
    }
    if (this.used) void require("./memory-cli.cjs").resetEnhancementSessions(t?.data.revision).catch(() => {});
  }

  save(t, data = t.data) {
    if (this.closed || this.topics.get(t.topic) !== t) return;
    this.db.prepare("INSERT OR REPLACE INTO topic_memory VALUES(?,?)").run(t.topic, JSON.stringify(data));
  }

  async verify(t, signal) {
    signal?.throwIfAborted();
    if (this.checkRoot && await this.checkRoot(t.topic) !== t.root) throw Error("课题登记已变化");
    signal?.throwIfAborted();
    if (this.closed || this.topics.get(t.topic) !== t) throw notCurrent();
  }

  tick(now = Date.now()) {
    for (const t of this.topics.values()) {
      const { q, active } = t.data;
      if (t.running) continue;
      if ((!this.experience.enabled || !active) && !q.floors.length) {
        if (now - t.touched >= 300000) { delete t.view; delete t.cache; }
        continue;
      }
      const nightDue = q.aboveSince && !(q.lastNight >= lastNight(now)) && q.aboveSince <= lastNight(now);
      // 未打开的课题不反复扫描日文件。仅在有待办、启动复核或到达整理时点时唤醒。
      const recentlyUsed = now - t.touched < 300000;
      if (!recentlyUsed && !q.floors.length && !q.refs.length && !q.tidy && !nightDue &&
          t.checked) {
        delete t.view;
        delete t.cache;
        continue;
      }
      if (!t.refresh && (!t.cache || now - t.checked >= 60000 || nightDue)) {
        void this.refresh(t, true).catch(() => {});
      } else if (t.cache && !t.refresh) {
        this.plan(t, now);
      }
    }
  }

  publish(t, view, ownTidy = false) {
    if (this.closed || this.topics.get(t.topic) !== t || t.data.q.floors.length) return;
    if (view.version !== t.view?.version || !t.cache) t.cache = snapshots(view.items);
    t.view = view;
    t.checked = Date.now();
    if (t.readError) this.onRecovered?.({ topicId: t.topic, kind: "read" });
    delete t.readError;
    this.plan(t, t.checked, ownTidy);
  }

  plan(t, now, ownTidy = false) {
    const { q } = t.data;
    if (!this.experience.enabled || !t.data.active || !t.cache || q.floors.length) return;
    const before = [q.tidy, q.aboveSince, q.handled, q.lastNight];
    schedule(q, t.cache.ordinary, t.view.version, now, ownTidy);
    if ([q.tidy, q.aboveSince, q.handled, q.lastNight].some((v, i) => v !== before[i])) this.save(t);
    this.wake();
  }

  async refresh(t, verify = false) {
    if (t.refresh) return t.refresh;
    t.refresh = (async () => {
      try {
        if (verify) await this.verify(t);
        const q = t.data.q;
        while (q.floors.length) {
          const { session, row } = q.floors[0];
          await t.store.clearSession(session, row);
          q.floors.shift();
          this.save(t);
        }
        const view = await t.store.read();
        if (!q.floors.length) this.publish(t, view);
        return view;
      } catch (error) {
        delete t.cache;
        if (this.onFailure) {
          if (!t.readError) this.onFailure({ topicId: t.topic, kind: "read" });
          if (error instanceof Error && Object.isExtensible(error)) error.backgroundReported = true;
        }
        t.readError = readError;
        throw error;
      } finally {
        delete t.refresh;
      }
    })();
    return t.refresh;
  }

  activate(t) {
    if (this.experience.enabled && !t.data.active) {
      t.data.active = true;
      this.save(t);
      if (t.cache) this.plan(t, Date.now());
    }
    return t;
  }

  warm(topic, root) {
    if (!this.experience.enabled || !topic || !root) return;
    const current = this.activate(this.open(topic, root));
    if (current.cache) return;
    const loading = this.refresh(current).catch(() => {});
    // 冷读与建连重叠，遇到文件锁或离线目录时不把数秒的锁等待转嫁给聊天。
    return new Promise(resolve => {
      const timer = setTimeout(resolve, 50);
      loading.then(() => { clearTimeout(timer); resolve(); });
    });
  }

  // 在连接准备时并行预热。热路径不读文件，不等正在运行的 CLI。
  attach(s, adapter) {
    delete adapter.memoryDelivery;
    delete adapter.pendingMemory;
    if (s.topicCreator || !["home", "parallel", "subchat", "worker"].includes(s.role)) return;
    const t = this.topics.get(s.topicId);
    let current = empty;
    if (this.experience.enabled) {
      if (!t?.cache || t.root !== s.cwd || t.data.q.floors.length) {
        if (!adapter.memoryWarning) {
          adapter.memoryWarning = true;
          this.host.j.message(s, { type: "notice", text: t?.readError || "记忆仍在加载，本轮先发送问题，下轮自动补发。" });
        }
        return;
      }
      delete adapter.memoryWarning;
      current = s.role === "home" ? t.cache.home : t.cache.shared;
    }
    if (s.deliveredMemory === current.stamp || (!s.deliveredMemory && !current.text)) return;
    // 逐项回执单独保存，避免每次流式正文和列表事件反复序列化数百个指纹。
    const saved = s.deliveredMemory && this.db.prepare("SELECT data FROM memory_delivery WHERE session=?").get(s.sessionId);
    adapter.memoryDelivery = { current, held: saved ? JSON.parse(saved.data) : undefined };
  }

  acknowledge(s, receipt) {
    this.db.prepare("INSERT OR REPLACE INTO memory_delivery VALUES(?,?)").run(s.sessionId, JSON.stringify(receipt));
    s.deliveredMemory = receipt.stamp;
  }

  extracting(s) {
    if (!this.closed && this.experience.enabled && s.role === "home" && !s.topicCreator && s.topicId && s.cwd)
      return this.activate(this.open(s.topicId, s.cwd));
  }

  spoken(s) {
    if (this.latest.delete(s.sessionId))
      this.onSuggestion?.({ sessionId: s.sessionId, turnId: "", suggestions: [] });
  }

  readSuggestions(s) {
    const entry = this.latest.get(s.sessionId);
    if (!this.experience.enabled || entry?.topic !== s.topicId || !entry.event) return null;
    return structuredClone(entry.event);
  }

  dismissSuggestions(s, turnId) {
    const entry = this.latest.get(s.sessionId);
    if (entry?.topic === s.topicId && entry.ref.turn === turnId) this.spoken(s);
  }

  candidateRevision(s, text) {
    if (!text?.trim() || eligibleText(text)) return this.extracting(s)?.data.revision;
  }

  completed(s, candidate, answer) {
    if (!candidate || !visibleReply(answer) || answer.turnId !== s.turnId) return;
    const t = this.topics.get(s.topicId);
    if (!t || !this.experience.enabled || this.closed || t.root !== s.cwd || candidate.revision !== t.data.revision) return;
    const q = t.data.q;
    if (q.refs.some(r => r.answer === answer.id) || q.history.some(r => r.answer === answer.id)) return;
    const ref = { topic: s.topicId, session: s.sessionId, user: candidate.user, answer: answer.id, turn: s.turnId };
    q.refs.push(ref);
    // 持久队列只有来源指针。候选单独留在内存，切页补读时不需要重跑模型。
    this.spoken(s);
    const fallback = answer.dispatch?.kind === "final"
      ? { kind: "verify", text: "对照最初的任务要求，逐项核验各执行者的交付结果。" }
      : Object.keys(s.dispatchOpen ?? {}).length
        ? { kind: "ask", text: "哪些任务还在进行，接下来要核验哪些交付物？" }
        : { kind: "verify", text: "这次答复中哪一点最需要核验？请给出具体检查方法。" };
    this.latest.set(s.sessionId, { topic: s.topicId, ref, fallback });
    this.save(t);
    if (!t.cache) void this.refresh(t, true).catch(() => {});
    else this.wake();
  }

  boundary(s) {
    const t = this.topics.get(s.topicId);
    if (!t || s.role !== "home" || t.root !== s.cwd) return;
    this.abort(t);
    this.resetSessions(t);
    const q = t.data.q;
    t.data.revision = randomUUID();
    q.refs = q.refs.filter(ref => ref.session !== s.sessionId);
    q.history = q.history.filter(ref => ref.session !== s.sessionId);
    q.floors.push({ session: s.sessionId, row: this.host.j.contextFloor(s.sessionId) });
    delete t.cache;
    this.save(t);
    return t;
  }

  async clear(t) {
    if (!t) return;
    await t.refresh?.catch(() => {});
    if (t.data.q.floors.length) await this.refresh(t).catch(() => {});
  }

  async call(op, input, root) {
    const t = this.activate(this.open(input.topicId, root));
    const data = t.data;
    const q = data.q;
    const view = await this.refresh(t);
    if (q.floors.length || this.topics.get(t.topic) !== t) throw notCurrent();
    if (op === "editTopicMemory") {
      const { change } = input;
      if (!change || typeof change.op !== "string") throw Error("缺少记忆操作");
      if (change.op === "cancel") {
        this.abort(t);
        this.resetSessions(t);
        t.data = fresh(t.root, q.floors);
        t.data.active = data.active;
        t.data.q.handled = t.view.version;
        t.data.result = "已取消后台任务";
        this.save(t);
      } else {
        if (input.version !== view.version) throw notCurrent();
        const { op: action, id, text, starred } = change;
        const next = await t.store.apply({ version: input.version, actor: "user", changes: [{ op: action, id, text, starred }] });
        this.publish(t, next);
      }
    }
    const { result, error, lastRunAt } = t.data;
    const enabled = this.experience.enabled;
    return {
      ...t.view, enabled, preview: enabled ? t.cache?.home.text ?? "" : "",
      status: { running: t.running, pending: Boolean(t.data.q.tidy || t.data.q.refs.length), error: t.readError || error, lastRunAt, result },
    };
  }

  abort(t) {
    delete t.remaining;
    delete t.data.q.inFlight;
    t.controller?.abort();
  }

  // 每轮即时处理，失败只补提一次。长整理在批次之间让位，连续问答也会留出整理机会。
  wake() {
    if (this.closed || !this.experience.enabled || this.task || this.soon) return;
    this.soon = setImmediate(() => {
      this.soon = undefined;
      if (!this.experience.enabled || this.closed) return;
      const now = Date.now();
      let nextAt = Infinity, tidy, freshTurn, retry;
      for (const t of this.topics.values()) {
        const { q, active } = t.data;
        if (!active || !t.cache || q.floors.length) continue;
        if (q.tidy) {
          if (q.tidyRetry > now) nextAt = Math.min(nextAt, q.tidyRetry);
          else tidy ??= t;
        }
        const ref = q.refs.find(r => !r.retryAt);
        if (ref) freshTurn ??= { t, ref };
        for (const r of q.refs) if (r.retryAt) {
          if (r.retryAt > now) nextAt = Math.min(nextAt, r.retryAt);
          else retry ??= { t, ref: r };
        }
      }
      clearTimeout(this.idleTimer);
      const turn = freshTurn ?? retry;
      const maintenance = tidy && (!turn || this.streak >= 4);
      if (!maintenance && !turn) {
        if (Number.isFinite(nextAt)) this.idleTimer = setTimeout(() => this.wake(), nextAt - now).unref();
        return;
      }
      const t = maintenance ? tidy : turn.t;
      this.streak = maintenance ? 0 : (this.streak ?? 0) + 1;
      this.task = this.run(t, maintenance ? null : turn.ref).finally(() => {
        this.task = undefined;
        this.wake();
      });
    });
  }

  async run(t, ref) {
    const data = t.data;
    const { q } = data;
    const target = this.background.target;
    const reason = ref ? null : q.tidy;
    const kind = ref ? "extract" : "tidy";
    const controller = new AbortController();
    const { signal } = controller;
    t.controller = controller;
    t.running = kind;
    delete data.error;
    let view = t.view, shown = false, published = false, answered = false;
    const send = suggestions => {
      if (!ref || ref.retryAt || signal.aborted || this.closed) return;
      const current = this.latest.get(ref.session);
      if (current?.ref !== ref) return;
      const event = { sessionId: ref.session, turnId: ref.turn, suggestions };
      shown = suggestions.length > 0;
      published = true;
      current.event = shown ? event : undefined;
      this.onSuggestion?.(event);
    };
    // 仅补当前轮，已撤回、已忽略、重启补提和迟到的结果不得覆盖输入框。
    const suggestLocally = () => {
      const current = ref && this.latest.get(ref.session);
      if (!published && current && current.ref === ref) send([current.fallback]);
    };
    const consume = () => {
      const index = q.refs.indexOf(ref);
      if (index >= 0) q.refs.splice(index, 1);
    };
    const request = async fields => {
      await this.verify(t, signal);
      this.used = true;
      const changes = await this.runCli({ ...target, dir: this.host.dir, signal, ...fields });
      await this.verify(t, signal);
      if (t.data !== data || t.view?.version !== view.version) throw notCurrent();
      return changes;
    };
    const apply = async changes => {
      if (!changes.length) return 0;
      const version = view.version;
      view = await t.store.apply({ version, changes, actor: kind, signal });
      signal.throwIfAborted();
      this.publish(t, view, !ref);
      return view.version === version ? 0 : changes.length;
    };
    try {
      await this.verify(t, signal);
      view = await this.refresh(t);
      signal.throwIfAborted();
      if (ref) {
        const batch = extraction(this.db, t.topic, [ref], ref.retryAt ? [] : q.history.slice(-2), view.items);
        const turn = batch.turns[0];
        if (turn) {
          const source = batch.sources.get(turn.id);
          // 在连续会话里每轮都使用不同的本地编号，旧回复里的 ref 无法引用当前轮。
          turn.id = String(source.sourceRow);
          const changes = await request({
            kind: "enhance", scope: data.revision, items: batch.items, turns: batch.turns, history: batch.history,
            sessionKey: ref.retryAt ? undefined : JSON.stringify([t.topic, ref.session, data.revision]),
            onSuggestion: ref.retryAt ? undefined : send,
          });
          answered = true;
          suggestLocally();
          const count = await apply(changes.map(({ text, ref: id }) => {
            if (id !== turn.id) throw Error("记忆来源不符");
            return { op: "add", text, ...source };
          }));
          data.result = count ? "已提炼 " + count + " 条" : "没有需要新增的记忆";
          if (!ref.retryAt) q.history = [...q.history.slice(-1), ref];
        }
        consume();
      } else {
        if (!q.tidy) return;
        q.handled = view.version;
        q.inFlight = q.tidy;
        delete q.tidy;
        this.save(t);
        // 批次间重新取快照，收藏、手动修订和删除立即生效。
        const remaining = t.remaining;
        const groups = [...batches(remaining ? view.items.filter(item => remaining.has(item.id)) : view.items)];
        const group = groups.shift();
        if (group) {
          const count = await apply(await request({ kind, items: group }));
          data.result = count ? "已整理 " + count + " 条" : "没有可安全精简的条目";
        } else data.result = "没有可自动整理的普通记忆";
        t.remaining = groups.length ? new Set(groups.flat().map(item => item.id)) : undefined;
        if (t.remaining) q.tidy = reason;
        delete q.tidyRetry;
      }
      if (!signal.aborted) this.onRecovered?.({ topicId: t.topic, kind });
    } catch (error) {
      if (signal.aborted) return;
      // 记忆落盘失败不影响已经验证的建议。无结果时提供一条本地检查建议。
      if (shown && !answered) send([]);
      else suggestLocally();
      const conflict = view?.version !== t.view?.version || error.code === "MEMORY_CONFLICT";
      const retry = !error.unavailable && (ref ? !ref.retryAt : !q.tidyRetry);
      if (ref) {
        if (error.unavailable) q.refs = [];
        else if (retry) ref.retryAt = Date.now() + retryMs;
        else consume();
      } else if (retry) {
        q.tidyRetry = Date.now() + retryMs;
        q.tidy = reason;
      } else {
        delete q.tidyRetry;
        delete t.remaining;
        delete q.tidy;
      }
      const hint = conflict ? "记忆已变化，已丢弃过期提案。" : error.memoryHint || "请检查 CLI 登录、模型和配置。";
      data.error = "记忆" + (ref ? "提炼" : "整理") + "（" + target.provider + "）未完成。" + hint +
        (retry ? "将在 5 分钟后重试一次。" : "已停止重试。");
      this.onFailure?.({ topicId: t.topic, kind });
      if (conflict) await this.refresh(t, true).catch(() => {});
    } finally {
      delete q.inFlight;
      delete t.controller;
      delete t.running;
      if (!signal.aborted) data.lastRunAt = new Date().toISOString();
      this.save(t);
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.idleTimer);
    clearImmediate(this.boot);
    clearImmediate(this.soon);
    for (const t of this.topics.values()) this.abort(t);
    await Promise.allSettled([this.task, ...[...this.topics.values()].map(t => t.refresh)]);
    if (this.used) await require("./memory-cli.cjs").resetEnhancementSessions();
  }
}

module.exports = { TopicMemory };
