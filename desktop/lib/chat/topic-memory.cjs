const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { MemoryStore } = require("./memory-store.cjs");
const { supportedMemoryProviders, targetFor } = require("./memory-targets.cjs");
const { prompts } = require("./memory-prompts.cjs");
const { snapshots, empty } = require("./memory-delivery.cjs");
const { defaults, settings, schedule, extraction, batches, lastNight } = require("./memory-maintenance.cjs");

const notCurrent = () => Error("记忆或设置已变更，请刷新后再试");
const readError = "暂时无法读取记忆，请检查课题目录和记忆日文件。下一次发送将重试。";
const idleMs = 90000;

class TopicMemory {
  constructor(host, checkRoot) {
    this.host = host;
    this.db = host.j.db;
    this.checkRoot = checkRoot;
    // 聊天启动、记忆投递和手动管理均不加载后台客户端。
    this.runCli = task => require("./memory-cli.cjs").runMemoryCli(task);
    this.topics = new Map();
    this.db.exec("CREATE TABLE IF NOT EXISTS topic_memory(topic TEXT PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS memory_delivery(session TEXT PRIMARY KEY, data TEXT NOT NULL)");
    for (const row of this.db.prepare("SELECT * FROM topic_memory").all()) {
      const data = JSON.parse(row.data);
      if (data.q.inFlight) {
        data.q.tidy = data.q.inFlight;
        delete data.q.inFlight;
      }
      // 旧版只有一个重试时间。拆开后，单一路线失败不能挡住另一条路线。
      if (data.q.retry && !data.q.retry.kind && data.q.tidy) {
        data.q.tidyRetry = data.q.retry;
        delete data.q.retry;
      }
      this.open(row.topic, data.root, data);
    }
    // 首次验证登记在子进程消息通道就绪之后。关闭的课题不查目录、不启动模型。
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
    if (t) {
      this.abort(t);
      data = { root, config: t.data.config, revision: randomUUID(), q: { refs: [], floors: t.data.q.floors } };
    }
    t = {
      topic, root, touched: data ? 0 : Date.now(), store: new MemoryStore({ dir: this.host.dir, topicId: topic, root }),
      data: data ?? { root, config: defaults, revision: "0", q: { refs: [], floors: [] } },
    };
    this.topics.set(topic, t);
    return t;
  }

  save(t) {
    if (this.closed || this.topics.get(t.topic) !== t) return;
    this.db.prepare("INSERT OR REPLACE INTO topic_memory VALUES(?,?)").run(t.topic, JSON.stringify(t.data));
  }

  async verify(t, signal) {
    signal?.throwIfAborted();
    if (this.checkRoot && await this.checkRoot(t.topic) !== t.root) throw Error("课题登记已变化");
    signal?.throwIfAborted();
    if (this.closed || this.topics.get(t.topic) !== t) throw notCurrent();
  }

  tick(now = Date.now()) {
    for (const t of this.topics.values()) {
      const { config, q } = t.data;
      if (t.running) continue;
      if (!config.enabled && !q.floors.length) {
        if (now - t.touched >= 300000) { delete t.view; delete t.cache; }
        continue;
      }
      const nightDue = q.aboveSince && !(q.lastNight >= lastNight(now)) && q.aboveSince <= lastNight(now);
      // 未打开的课题不反复扫描日文件。仅在有待办、启动复核或到达整理时点时唤醒。
      const recentlyUsed = now - t.touched < 300000;
      if (!recentlyUsed && !q.floors.length && !q.refs.length && !q.tidy && !nightDue &&
          (!config.autoTidy || t.checked)) {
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
    delete t.readError;
    this.plan(t, t.checked, ownTidy);
  }

  plan(t, now, ownTidy = false) {
    const { config, q } = t.data;
    if (!t.cache || q.floors.length) return;
    const before = [q.tidy, q.aboveSince, q.handled, q.lastNight];
    schedule(q, config, t.cache.ordinary, t.view.version, now, ownTidy);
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
        t.readError = readError;
        throw error;
      } finally {
        delete t.refresh;
      }
    })();
    return t.refresh;
  }

  warm(topic, root) {
    const t = this.topics.get(topic);
    if (!t?.data.config.enabled || !root) return;
    const current = this.open(topic, root);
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
    if (t?.data.config.enabled) {
      if (!t.cache || t.root !== s.cwd || t.data.q.floors.length) {
        if (!adapter.memoryWarning) {
          adapter.memoryWarning = true;
          this.host.j.message(s, { type: "notice", text: t.readError || "记忆仍在加载，本轮先发送问题，下轮自动补发。" });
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

  candidate(s, user) {
    const t = this.topics.get(s.topicId);
    const config = t?.data.config;
    if (s.role === "home" && !s.topicCreator && config?.enabled && config.autoExtract && t.root === s.cwd)
      return { user, revision: t.data.extractRevision ?? t.data.revision };
  }

  completed(s, candidate, answer) {
    const t = this.topics.get(s.topicId);
    if (!answer || candidate.revision !== (t?.data.extractRevision ?? t?.data.revision) || answer.turnId !== s.turnId) return;
    const q = t.data.q;
    q.refs.push({ session: s.sessionId, user: candidate.user, answer: answer.id });
    q.idleAt = Date.now() + idleMs;
    this.save(t);
  }

  boundary(s) {
    const t = this.topics.get(s.topicId);
    if (!t || s.role !== "home" || t.root !== s.cwd) return;
    this.abort(t);
    const q = t.data.q;
    q.refs = q.refs.filter(r => r.session !== s.sessionId);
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
    const t = this.open(input.topicId, root);
    const data = t.data;
    const q = data.q;
    const view = await this.refresh(t);
    if (q.floors.length || this.topics.get(t.topic) !== t) throw notCurrent();
    if (op === "configureTopicMemory") {
      if (data.revision !== input.settingsVersion) throw notCurrent();
      const config = settings(input.settings);
      const previous = data.config;
      const routeChanged = config.provider !== previous.provider || config.model !== previous.model;
      const extractChanged = routeChanged || ["enabled", "autoExtract", "effort", "extractAddition"]
        .some(key => config[key] !== previous[key]);
      const tidyChanged = JSON.stringify(targetFor(config, "tidy")) !== JSON.stringify(targetFor(previous, "tidy")) ||
        ["enabled", "autoTidy", "warning", "immediate", "tidyAddition"].some(key => config[key] !== previous[key]);
      if ((t.running === "extract" && extractChanged) || (t.running === "tidy" && tidyChanged)) this.abort(t);
      // 模型 ID 也可包含供应商路由。不得把旧问答静默转交给另一条线路。
      if (!config.enabled || !config.autoExtract || routeChanged) {
        q.refs = [];
        data.extractRevision = randomUUID();
      } else data.extractRevision ??= data.revision;
      if (extractChanged) delete q.retry;
      if (tidyChanged) {
        if (config.warning !== previous.warning) delete q.aboveSince;
        delete q.tidy;
        delete q.handled;
        delete q.tidyRetry;
      }
      delete data.error;
      data.config = config;
      data.revision = randomUUID();
      this.plan(t, Date.now());
      this.save(t);
    } else if (op === "editTopicMemory") {
      const { change } = input;
      if (!change || typeof change.op !== "string") throw Error("缺少记忆操作");
      if (change.op === "cancel") {
        this.abort(t);
        q.refs = [];
        delete q.tidy;
        delete q.retry;
        delete q.tidyRetry;
        q.handled = t.view.version;
        data.result = "已取消后台任务";
        this.save(t);
      } else {
        if (input.version !== view.version) throw notCurrent();
        if (change.op === "tidy") {
          if (!data.config.enabled || !targetFor(data.config, "tidy").provider) throw Error("请启用课题记忆并选择本机 CLI");
          if (t.running !== "tidy") {
            q.tidy = "manual";
            delete q.tidyRetry;
            this.save(t);
            this.wake();
          }
        } else {
          const { op: action, id, text, starred } = change;
          const next = await t.store.apply({ version: input.version, actor: "user", changes: [{ op: action, id, text, starred }] });
          this.publish(t, next);
        }
      }
    }
    const { result, error, lastRunAt, config } = data;
    return {
      ...t.view, prompts, settingsVersion: data.revision, settings: config,
      preview: config.enabled ? t.cache?.home.text ?? "" : "", providers: supportedMemoryProviders,
      status: { running: t.running, pending: Boolean(q.tidy || q.refs.length), error: t.readError || error, lastRunAt, result },
    };
  }

  abort(t) {
    delete t.data.q.inFlight;
    t.controller?.abort();
  }

  // 整个宿主只运行一个后台 CLI。立即越线无需等空闲批次，提炼避开前台推理。
  wake() {
    if (this.closed || this.task || this.soon) return;
    this.soon = setImmediate(() => {
      this.soon = undefined;
      const now = Date.now();
      const ready = [...this.topics.values()].filter(t => {
        const { config, q } = t.data;
        return t.cache && !q.floors.length && config.enabled;
      });
      const tidy = ready.find(({ data: { config, q } }) =>
        q.tidy && !(q.tidyRetry?.at > now) && targetFor(config, "tidy").provider);
      if (!tidy && [...this.host.live.values()].some(live => live.active())) return;
      const t = tidy ?? ready.find(({ data: { config, q } }) =>
        config.autoExtract && config.provider && q.refs.length && q.idleAt <= now && !(q.retry?.at > now));
      if (!t) return;
      this.task = this.run(t, tidy ? "tidy" : "extract").finally(() => {
        delete this.task;
        this.wake();
      });
    });
  }

  async run(t, kind) {
    const data = t.data;
    const { config, q } = data;
    const reason = kind === "tidy" ? q.tidy : undefined;
    const retryKey = reason ? "tidyRetry" : "retry";
    const target = targetFor(config, kind);
    const refs = reason ? [] : q.refs.slice(0, 6);
    const controller = new AbortController();
    const { signal } = controller;
    t.controller = controller;
    t.running = kind;
    delete data.error;
    let changed = 0;
    let calls = 0;
    let view = t.view;
    const request = async (items, turns = []) => {
      await this.verify(t, signal);
      calls++;
      const changes = await this.runCli({
        ...target, kind, signal,
        dir: this.host.dir, addition: config[kind + "Addition"], items, turns,
      });
      await this.verify(t, signal);
      if (t.view.version !== view.version) throw notCurrent();
      return changes;
    };
    const apply = async changes => {
      if (!changes.length) return;
      const prev = view.version;
      view = await t.store.apply({ version: prev, changes, actor: kind, signal });
      if (view.version !== prev) changed += changes.length;
      if (signal.aborted || q.floors.length) return;
      this.publish(t, view, kind === "tidy");
    };
    try {
      // 执行前复核最新文件和条数，尤其是休眠恢复及用户刚刚收藏时。
      await this.verify(t, signal);
      view = await this.refresh(t);
      signal.throwIfAborted();
      if (reason) {
        if (!q.tidy) return;
        q.handled = view.version;
        q.inFlight = q.tidy;
        delete q.tidy;
        // 进程退出后可重新复核。每个已提交批次均保留原子变更记录。
        this.save(t);
        for (const group of batches(view.items)) {
          signal.throwIfAborted();
          await apply(await request(group));
        }
      } else {
        const { turns, sources } = extraction(this.db, t.topic, refs);
        if (turns.length) {
          const existing = view.items.filter(item => !item.archived).slice(-120);
          const changes = await request(existing, turns);
          await apply(changes.map(({ text, ref }) => ({ op: "add", text, ...sources.get(ref) })));
        }
        if (!signal.aborted) q.refs.splice(0, refs.length);
      }
      if (signal.aborted) return;
      delete q[retryKey];
      data.result = kind === "tidy" ?
        (!calls ? "没有可自动整理的普通记忆" : changed ? "已整理 " + changed + " 条" : "没有可安全精简的条目") :
        (changed ? "已提炼 " + changed + " 条" : "没有需要新增的记忆");
    } catch (error) {
      if (signal.aborted) return;
      if (view.version !== t.view?.version || error.code === "MEMORY_CONFLICT") {
        data.result = "记忆已变化，已丢弃过期提案";
        await this.refresh(t, true).catch(() => {});
      } else {
        const retry = !q[retryKey];
        const hint = error.memoryHint || "请检查 CLI 登录、模型和配置。";
        data.error = "记忆" + (reason ? "整理" : "提炼") + "（" + target.provider + "）未完成。" + hint +
          (retry ? "将在 5 分钟后重试一次。" : "已停止重试。");
        if (retry) {
          q[retryKey] = { kind, at: Date.now() + 300000 };
          if (reason) q.tidy = reason;
        } else {
          delete q[retryKey];
          if (!reason) q.refs.splice(0, refs.length);
          else if (q.tidy === reason) {
            q.handled = view.version;
            delete q.tidy;
          }
        }
      }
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
    clearImmediate(this.boot);
    clearImmediate(this.soon);
    for (const t of this.topics.values()) this.abort(t);
    await Promise.allSettled([this.task, ...[...this.topics.values()].map(t => t.refresh)]);
  }
}

module.exports = { TopicMemory };
