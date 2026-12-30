const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { readJson, writeJson } = require("./kernel-runtime.cjs");

const digest = value => createHash("sha256").update(value).digest("hex");
const identifier = /^[A-Za-z0-9_.:-]{1,128}$/;
const batchSize = 64;
const maxAttempts = 2;

// Scope, identity and text come from the host or an independent backend inspection.
// Never use iframe-supplied instructions, file names, model choices or repair arguments.
function issuesFrom(response) {
  const issues = response?.backgroundIssues;
  if (!Array.isArray(issues) || issues.length > 4096) throw Error("无效的异常清单");
  const ids = new Set(), keys = new Set();
  return issues.map(({ id, key = id, code, mode, summary }) => {
    if (typeof id !== "string" || !identifier.test(id) || ids.has(id) ||
        typeof key !== "string" || !identifier.test(key) || keys.has(key) ||
        typeof code !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(code) ||
        !["review", "auto", "observe"].includes(mode) ||
        typeof summary !== "string" || !summary.trim() || summary.length > 160 ||
        /[\p{Cc}\u2028\u2029\\/]|Bearer\s|sk-[\w-]{10,}/iu.test(summary))
      throw Error("无效的异常描述");
    ids.add(id);
    keys.add(key);
    return { id, key: digest(JSON.stringify([key, code])), code, mode, summary };
  });
}

// Even an exception thrown by a tool may contain the full request, path or credential.
// Classify locally and discard the message. Never replay the user's operation.
const failures = {
  denied: "工具访问受限",
  missing: "工具所需资源不存在",
  busy: "工具资源繁忙或请求超时",
  offline: "工具服务不可用",
  failed: "工具调用未完成",
  invalid: "工具返回的异常清单不完整，已保留原件",
  inspect: "无法核实工具报告的异常，已暂停写入",
  read: "课题记忆读取失败，保留原日文件和回执",
  extract: "课题记忆提炼失败，重试由原记忆队列负责",
  tidy: "课题记忆整理失败，重试由原记忆队列负责",
};
function failureCode(error) {
  const text = String(error?.code ?? "") + " " + String(error?.message ?? "");
  if (/EACCES|EPERM|DENIED|FORBIDDEN|权限|拒绝访问/i.test(text)) return "denied";
  if (/ENOENT|NOT_FOUND|不存在|未找到/i.test(text)) return "missing";
  if (/EBUSY|ETIMEDOUT|TIMEOUT|BUSY|超时|繁忙/i.test(text)) return "busy";
  if (/ECONN|UNAVAILABLE|连接失败|未运行/i.test(text)) return "offline";
  return "failed";
}

function createBackground({ dir, readConfig, resolve, refresh = () => {},
  review = task => require("./chat/memory-cli.cjs").reviewIssues(task), delay = 750, backoff = 60_000 }) {
  const file = path.join(dir, "background-issues.json");
  const jobs = new Map();
  const delivered = new Set();
  let history = [], generation = 0, config, closed = false, active, timer, loading, saving, writing = Promise.resolve();
  const ready = readJson(file).then(data => {
    if (data?.version !== 1 || !Array.isArray(data.jobs) || !Array.isArray(data.history)) return;
    history = data.history.slice(0, 150);
    if (Array.isArray(data.delivered)) for (const id of data.delivered.slice(-128)) delivered.add(id);
    for (const job of data.jobs) {
      if (typeof job?.id === "string" && Number.isFinite(job.due) && Array.isArray(job.items) && job.items.length &&
          (job.failure ? Object.hasOwn(failures, job.failure) : typeof job.topicId === "string" && typeof job.pluginId === "string") &&
          typeof job.source === "string" && typeof job.topic === "string" &&
          job.items.every(i => i && typeof i.key === "string" && Number.isInteger(i.attempts))) jobs.set(job.id, job);
    }
  }).catch(() => console.warn("后台处理记录不可读，等待工具重新报告。"));

  function save() {
    if (saving) return writing;
    saving = true;
    writing = writing.then(() => {
      saving = false;
      return writeJson(file, structuredClone({ version: 1, jobs: [...jobs.values()], history, delivered: [...delivered] }));
    }).catch(() => {
      console.warn("后台处理记录暂时无法保存。");
    });
    return writing;
  }
  function log({ topic, source }, status, summary) {
    history.unshift({ id: randomUUID(), at: new Date().toISOString(), topic, source, status, summary });
    history.length = Math.min(150, history.length);
  }
  const pending = item => !item.done && item.attempts < maxAttempts;
  const enabled = () => Boolean(config?.target?.provider);
  const same = (job, list) => {
    if (job.items.length !== list.length) return false;
    const revisions = new Map(list.map(i => [i.key, i.id]));
    return job.items.every(item => revisions.has(item.key) && revisions.get(item.key) === item.revision);
  };
  function reconcile(job, list) {
    const existing = new Map(job.items.map(item => [item.key, item]));
    job.items = list.map(({ key, id: revision }) => {
      const old = existing.get(key);
      return old && old.revision === revision ? old : { key, revision, attempts: 0 };
    });
    if (!job.items.length) jobs.delete(job.id);
  }

  async function start() {
    await ready;
    if (closed) return;
    if (!config) {
      try {
        loading ??= readConfig();
        const initial = await loading;
        config ??= initial;
      } catch {
        // The chat worker may have restarted. Retry on the next report or kernel generation.
        loading = undefined;
        return;
      }
    }
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (closed || !generation || !enabled() || active) return;
    let at = Infinity;
    for (const job of jobs.values()) if (job.items.some(pending)) at = Math.min(at, job.due);
    if (Number.isFinite(at)) timer = setTimeout(() => void drain(), Math.max(0, at - Date.now()));
    timer?.unref?.();
  }
  function report(context, issues) {
    const { id } = context;
    const job = jobs.get(id) ?? { ...context, items: [], due: Date.now() + delay };
    if (issues.length && !config && !loading) void start();
    // A fast successful call can clear a fault, but must not cancel its first diagnosis.
    if (!issues.length && job.failure && job.items.some(pending)) {
      job.recovered = true;
      void save();
      return;
    }
    if (issues.length && job.recovered) { delete job.recovered; void save(); }
    if (same(job, issues)) return;
    if (active?.job === job) active.controller.abort();
    if (context.failure) job.failure = context.failure;
    if (issues.length && !jobs.has(id) && jobs.size >= 256) {
      const old = [...jobs.values()].find(j => !j.items.some(pending));
      if (!old) {
        log(job, "未完成", "后台队列已满，工具保留本地诊断");
        void save();
        return;
      }
      jobs.delete(old.id);
    }
    jobs.set(id, job);
    reconcile(job, issues);
    if (job.items.length) {
      log(job, enabled() ? "待复查" : "等待配置", context.failure
        ? failures[context.failure] : "发现 " + issues.length + " 项异常，已合并同一来源的报告");
    } else log(job, "已复查", "工具已恢复，未发现原有异常");
    void save();
    schedule();
  }

  function current(job, signal) {
    signal.throwIfAborted();
    if (closed || jobs.get(job.id) !== job) throw Error("报告已失效");
  }

  async function work(job, signal) {
    // When an operation fails before returning its catalog, ask the same plugin to
    // discover repairable facts. Never resubmit the failed operation or its payload.
    if (job.failure && job.pluginId && job.root) {
      try {
        const inspect = await resolve(job);
        current(job, signal);
        if (inspect) {
          const list = issuesFrom(await inspect("background.inspect", {}));
          current(job, signal);
          report(catalogContext(job.topicId, job.topic, job.root, job.pluginId), list);
        }
      } catch {
        current(job, signal); // Optional on older plugins. Still dispatch the original failure.
      }
    }
    let backend, list;
    if (!job.failure) {
      try {
        backend = await resolve(job);
        current(job, signal);
        if (!backend) {
          jobs.delete(job.id);
          log(job, "已保留", "原课题或插件已变更，已停止旧任务");
          return;
        }
        list = issuesFrom(await backend("background.inspect", {}));
      } catch (error) {
        current(job, signal);
        // No trustworthy IDs. Diagnose only the failure, never dispatch another job from it.
        if (!job.items.some(item => item.attempts)) {
          await review({ target: config.target, dir, signal, issues: [
            { mode: "observe", code: "inspect", summary: failures.inspect },
          ] }).catch(() => {});
        }
        throw error;
      }
    } else {
      const { key, revision: id } = job.items[0];
      list = [{ key, id, mode: "observe", code: job.failure, summary: failures[job.failure] }];
    }
    current(job, signal);
    reconcile(job, list);
    if (!list.length) {
      log(job, "已复查", "复查时异常已消失，无需写入");
      refresh(job);
      return;
    }
    const batch = job.items.filter(pending).slice(0, batchSize);
    if (!batch.length) return;
    const candidates = new Set(batch.map(item => item.key));
    const selected = list.filter(i => candidates.has(i.key));
    const ids = selected.filter(i => i.mode === "auto").map(i => i.id);
    // 规则修复也参与诊断。模型只决定是否执行 review 候选。
    let reason, reviewFailed = false;
    // An interrupted launch counts toward the retry limit, even after a process restart.
    for (const item of batch) item.attempts++;
    await save();
    current(job, signal);
    if (selected.length) {
      try {
        const answer = await review({ target: config.target, dir, issues: selected, signal });
        current(job, signal);
        for (const id of answer.ids) {
          if (!selected.some(i => i.id === id && i.mode === "review")) throw Error("无效的修复候选");
        }
        ids.push(...answer.ids);
        reason = answer.reason;
      } catch {
        current(job, signal);
        reviewFailed = true;
      }
    }
    let remaining = list;
    if (backend && ids.length) {
      // Recheck the registration after inference. The plugin verifies each ID under its write lock.
      const apply = await resolve(job);
      current(job, signal);
      if (!apply) throw Error("工具已变更");
      remaining = issuesFrom(await apply("background.repair", { ids }));
      current(job, signal);
    }
    const still = new Set(remaining.map(i => i.key));
    const attempted = new Set(ids);
    let resolved = 0, held = 0;
    for (const [index, issue] of selected.entries()) {
      if (!still.has(issue.key)) resolved++;
      else if (!attempted.has(issue.id) && !reviewFailed) {
        batch[index].done = true;
        held++;
      }
    }
    reconcile(job, remaining);
    const unfinished = batch.filter(i => still.has(i.key) && !i.done);
    const retry = unfinished.some(pending);
    const status = retry ? "等待重试" : unfinished.length ? "未完成" : held ? "已保留" : "已复查";
    log(job, status, [
      job.failure ? failures[job.failure] : "复查 " + batch.length + " 项，已消除 " + resolved + " 项",
      reason ? "后台判断为" + reason : "", held ? "保留 " + held + " 项，未改动原件" : "",
      reviewFailed ? "模型未返回有效判断" : unfinished.length ? "仍有异常" : "",
    ].filter(Boolean).join("。"));
    if (job.recovered) {
      jobs.delete(job.id);
      log(job, "已复查", "后续同类调用已成功，原请求未重放");
    } else if (retry) job.due = Date.now() + backoff;
    if (backend && (ids.length || held || !retry)) refresh(job);
  }

  async function drain() {
    if (!generation || !enabled() || closed || active) return;
    const job = [...jobs.values()].find(j => j.due <= Date.now() && j.items.some(pending));
    if (!job) return schedule();
    const controller = new AbortController();
    const prior = new Map(job.items.map(i => [i.key, i.attempts]));
    active = { job, controller, promise: work(job, controller.signal) };
    try {
      await active.promise;
    } catch {
      if (controller.signal.aborted || jobs.get(job.id) !== job) return;
      for (const item of job.items.filter(i => !i.done && (prior.get(i.key) ?? 0) < maxAttempts).slice(0, batchSize))
        item.attempts = Math.max(item.attempts, (prior.get(item.key) ?? 0) + 1);
      const retry = job.items.some(pending);
      job.due = Date.now() + backoff;
      log(job, retry ? "等待重试" : "未完成", "无法核实处理结果，原请求未重放");
    } finally {
      active = undefined;
      void save();
      schedule();
    }
  }

  function catalogContext(topicId, topic, root, pluginId) {
    return { id: digest(JSON.stringify([topicId, root, pluginId])), topicId, topic, root, source: pluginId, pluginId };
  }
  function fault(source, action, topicId, failure, scope, revision) {
    if (closed) return;
    const root = scope && digest(scope.workspaceRoot);
    const origin = digest(JSON.stringify(["tool", source, action, topicId, ...(root ? [root] : [])]));
    void ready.then(() => {
      if (closed) return;
      // Different faults on one operation must not supersede one another during debounce.
      if (!failure) {
        for (const key of [origin, ...Object.keys(failures).map(code => origin + ":" + code)]) {
          const job = jobs.get(key);
          if (job && !job.recovered) report(job, []);
        }
        return;
      }
      const id = origin + ":" + failure;
      report({ id, topic: scope?.displayName || topicId || "工作台", source, failure,
        ...(scope && { topicId, root, pluginId: source }) }, [{ key: failure, id: revision }]);
    });
  }
  return {
    start,
    configure(value) {
      active?.controller.abort();
      config = value;
      for (const job of jobs.values()) if (!job.failure) refresh(job);
      schedule();
    },
    observe(next) {
      if (generation === next) return;
      active?.controller.abort();
      generation = next;
      if (generation && !config && !loading && jobs.size) void start();
      schedule();
    },
    catalog(scope, pluginId, result) {
      if (!result || !Object.hasOwn(result, "backgroundIssues")) return result;
      let list;
      try { list = issuesFrom(result); }
      catch {
        fault(pluginId, "catalog-format", scope.scopeId, "invalid", scope);
        return { ...result, backgroundManaged: false };
      }
      fault(pluginId, "catalog-format", scope.scopeId, undefined, scope);
      const context = catalogContext(scope.scopeId, scope.displayName || scope.scopeId, digest(scope.workspaceRoot), pluginId);
      void ready.then(() => { if (!closed) report(context, list); });
      const known = jobs.get(context.id);
      const full = !known && jobs.size >= 256;
      const exhausted = known?.items.some(i => !i.done && !pending(i));
      return { ...result, backgroundManaged: enabled() && !full && !exhausted };
    },
    tool(source, action, topicId, error, scope) {
      fault(source, action, topicId, error ? failureCode(error) : undefined, scope);
    },
    async kernel(rows) {
      await ready;
      if (closed) return;
      for (const row of rows) {
        if (!row || typeof row.key !== "string" || !/^[a-f0-9]{64}$/.test(row.key) ||
            typeof row.id !== "string" || !/^[0-9a-f-]{36}$/i.test(row.id) || delivered.has(row.id) ||
            !["DENIED", "NOT_FOUND", "UNAVAILABLE", "BUSY", "FAILED"].includes(row.code)) continue;
        const topicId = typeof row.topicId === "string" && /^top_[0-9a-f-]{36}$/i.test(row.topicId) ? row.topicId : undefined;
        delivered.add(row.id);
        if (delivered.size > 128) delivered.delete(delivered.values().next().value);
        fault("内核工具", row.key, topicId, failureCode(row), undefined, row.id);
      }
    },
    memory({ topicId, kind, recovered }) {
      const task = kind === "read" || kind === "tidy" ? kind : "extract";
      fault("课题记忆", task, topicId, recovered ? undefined : task);
    },
    async history() { await ready; return [...history]; },
    get busy() { return Boolean(active); },
    async close() {
      closed = true;
      clearTimeout(timer);
      active?.controller.abort();
      await ready;
      await active?.promise.catch(() => {});
      await writing;
    },
  };
}

module.exports = { createBackground, issuesFrom, digest };
