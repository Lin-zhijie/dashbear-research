const { randomUUID } = require("node:crypto");
const { MemoryFiles, hash, conflict, index } = require("./memory-store-files.cjs");

function sentence(text) {
  if (typeof text !== "string" || !text.trim() || !text.isWellFormed() ||
      /[\p{Cc}\u2028\u2029]/u.test(text) || text.length > 500)
    throw Error("记忆须为一行非空短句，最多 500 个字符");
  return text.trim();
}

function dayOf(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function number(id, prefix) {
  const n = Number(id.slice(1));
  if (!Number.isSafeInteger(n) || n < 1 || id !== prefix + String(n).padStart(3, "0"))
    throw Error("记忆编号无效");
  return n;
}

function allocate(state, prefix) {
  const id = prefix + String(++state.last).padStart(3, "0");
  number(id, prefix);
  return id;
}

function validDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
    throw Error("记忆日期无效");
}

const localState = raw => raw === null ? { last: 0, items: [], history: [], floors: [] } : JSON.parse(raw);

// 日文件是有效课题短句的唯一正文。索引只记摘要和属性，归档后正文转入索引。
function open(snapshot) {
  const local = localState(snapshot.local);
  const rawIndex = snapshot.files.get(index);
  const shared = rawIndex === null ? { last: 0, items: [] } : JSON.parse(rawIndex);
  const items = new Map(), metadata = new Map();
  for (const state of [local, shared]) {
    if (!Number.isSafeInteger(state.last) || state.last < 0 || !Array.isArray(state.items))
      throw Error("记忆索引无效");
    for (const record of state.items) {
      const { id, day, scope, revision, archived, starred } = record;
      const topic = state === shared;
      validDay(day);
      if (number(id, topic ? "M" : "L") > state.last || scope !== (topic ? "topic" : "local") ||
          typeof archived !== "boolean" || typeof starred !== "boolean" ||
          !Number.isSafeInteger(revision) || revision < 1 || items.has(id) || metadata.has(id))
        throw Error("记忆索引损坏或编号重复");
      if (topic && (record.sessionId != null || record.sourceRow != null)) throw Error("课题记忆不能绑定本机会话");
      if (record.source != null) sentence(record.source);
      if (topic && !archived) metadata.set(id, record);
      else items.set(id, { ...record, text: sentence(record.text) });
    }
  }
  for (const [name, raw] of snapshot.files) {
    if (name === index) continue;
    const day = name.slice(0, 10);
    validDay(day);
    for (const line of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
      if (!line.trim() || line.trim() === "# " + day) continue;
      const match = /^- \[(M\d+)\] (.+)$/.exec(line);
      if (!match) throw Error(name + " 含无法识别的记忆行，请核对原文件");
      const id = match[1], text = sentence(match[2]);
      if (items.has(id)) throw Error("记忆编号重复 " + id);
      shared.last = Math.max(shared.last, number(id, "M"));
      const { digest, ...meta } = metadata.get(id) ?? { scope: "topic", starred: false, archived: false, revision: 0 };
      if (digest !== hash(text) || meta.day !== day) {
        meta.manual = true;
        meta.revision++;
      }
      items.set(id, { ...meta, id, day, text });
    }
  }
  return { local, shared, items, version: snapshot.version };
}

function updatesFor(snapshot, db, changed) {
  db.local.items = [...db.items.values()].filter(item => item.scope === "local");
  const updates = new Map();
  if (!changed.some(id => id.startsWith("M"))) return updates;
  const topic = [...db.items.values()].filter(item => item.scope === "topic");
  db.shared.items = topic.map(({ text, ...item }) => item.archived ? { ...item, text } : { ...item, digest: hash(text) });
  updates.set(index, JSON.stringify(db.shared));
  const days = new Map();
  for (const item of topic) {
    if (item.archived) continue;
    const name = item.day + ".md";
    if (!days.has(name)) days.set(name, []);
    days.get(name).push("- [" + item.id + "] " + item.text);
  }
  for (const name of new Set([...snapshot.files.keys(), ...days.keys()])) {
    if (name === index) continue;
    const raw = snapshot.files.get(name) ?? "";
    const lines = days.get(name) ?? [];
    if (raw.split(/\r?\n/).filter(line => line.startsWith("- ")).join("\n") === lines.join("\n")) continue;
    const newline = raw.includes("\r\n") ? "\r\n" : "\n";
    updates.set(name, lines.length ? ["# " + name.slice(0, 10), "", ...lines, ""].join(newline) : null);
  }
  return updates;
}

function canUndo(entry, items) {
  return !entry.undone && entry.changes.every(({ id, after }) => {
    const now = items.get(id);
    return after && now && ["revision", "text", "day", "starred", "archived", "manual", "source", "updatedAt"]
      .every(key => now[key] === after[key]);
  });
}

function describe({ id, before, after }) {
  if (!before) return id + " 新增 " + after.text;
  if (before.text !== after.text) return id + " " + before.text + " → " + after.text;
  const action = before.starred !== after.starred ? after.starred ? "收藏" : "取消收藏" :
    after.archived ? "归档" : "恢复";
  return id + " " + action + " " + after.text;
}

function view({ items, local, version }) {
  return {
    version, items: [...items.values()].sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true })),
    history: local.history.map(entry => ({
      id: entry.id, at: entry.at, actor: entry.actor, summary: entry.changes.map(describe).join("\n"),
      canUndo: canUndo(entry, items),
    })),
  };
}

function purge(local, ids) {
  if (!ids.size) return;
  local.history = local.history.filter(entry => {
    const kept = entry.changes.filter(change => !ids.has(change.id));
    // 一批整理缺少关联项后，保留其余来源的记录，但不能撤销半批合并。
    if (kept.length !== entry.changes.length && entry.actor === "tidy") entry.undone = true;
    entry.changes = kept;
    return kept.length;
  });
}

function add(db, change, actor, at) {
  const text = sentence(change.text);
  const scope = change.scope ?? (actor === "extract" ? "local" : "topic");
  if (!["topic", "local"].includes(scope) || (change.starred != null && typeof change.starred !== "boolean"))
    throw Error("记忆范围或收藏标记无效");
  const source = change.source ? sentence(change.source) : undefined;
  const item = { day: dayOf(new Date(at)), text, scope, source, starred: change.starred ?? false, archived: false };
  if (actor === "extract") {
    const { sessionId, sourceRow } = change;
    if (scope !== "local" || item.starred || !Number.isSafeInteger(sourceRow) || sourceRow < 1 ||
        !sessionId || typeof sessionId !== "string") throw Error("自动提炼需要本机会话来源");
    if (sourceRow <= (new Map(db.local.floors).get(sessionId) ?? 0)) conflict();
    Object.assign(item, { sessionId, sourceRow });
  }
  if ([...db.items.values()].some(other => other.text === text && (actor === "extract" || other.scope === scope))) {
    if (actor === "extract") return;
    throw Error("已存在相同记忆");
  }
  item.id = scope === "topic" ? allocate(db.shared, "M") : allocate(db.local, "L");
  db.items.set(item.id, item);
}

function applyChanges(db, { actor, changes }) {
  if (!["user", "extract", "tidy"].includes(actor) || !Array.isArray(changes)) throw Error("记忆操作无效");
  const at = new Date().toISOString();
  const before = new Map(db.items);
  const { items, local } = db;
  const removed = new Set();
  const scopes = new Set();
  for (const change of changes) {
    const { id, op } = change;
    if ((actor === "extract" && op !== "add") || (actor === "tidy" && !["archive", "edit"].includes(op)))
      throw Error("不支持的自动记忆操作");
    if (op === "add") {
      add(db, change, actor, at);
      continue;
    }
    if (op === "undo") {
      const entry = local.history.find(row => row.id === id);
      if (changes.length !== 1 || !entry || !canUndo(entry, items)) conflict();
      for (const diff of entry.changes) {
        if (diff.before) items.set(diff.id, diff.before);
        else items.delete(diff.id);
      }
      entry.undone = true;
      continue;
    }
    const current = items.get(id);
    if (!current) conflict();
    if (actor === "tidy") {
      scopes.add(JSON.stringify([current.scope, current.sessionId]));
      if (current.starred || current.manual || current.archived || scopes.size > 1)
        throw Error("整理不能改动收藏、人工修订、归档或不同范围的记忆");
    }
    const item = { ...current };
    switch (op) {
      case "edit":
        item.text = sentence(change.text);
        if (actor === "user") item.manual = true;
        break;
      case "star":
        if (typeof change.starred !== "boolean") throw Error("收藏标记无效");
        item.starred = change.starred;
        break;
      case "archive":
      case "restore":
        item.archived = op === "archive";
        break;
      case "forget":
      case "publish":
        if (op === "publish") {
          if (item.scope !== "local") throw Error("仅本机记忆可以发布");
          const next = allocate(db.shared, "M");
          items.set(next, { id: next, scope: "topic", text: item.text, day: item.day,
            starred: item.starred, archived: item.archived, manual: item.manual });
        }
        items.delete(id);
        removed.add(id);
        continue;
      default: throw Error("未知记忆操作");
    }
    if (item.sessionId && item.starred) {
      // 明确保留的本机短句与原会话脱钩，撤销收藏也不恢复问答关联。
      delete item.sessionId;
      delete item.sourceRow;
      delete item.source;
      purge(local, new Set([id]));
    }
    items.set(id, item);
  }
  const diffs = [];
  const seen = new Set();
  for (const [id, item] of items) {
    const key = JSON.stringify([item.scope, item.text]);
    if (!item.archived && seen.has(key)) throw Error("已存在相同记忆");
    if (!item.archived) seen.add(key);
    const previous = before.get(id);
    if (item === previous) continue;
    const after = { ...item, updatedAt: at, revision: (previous?.revision ?? 0) + 1 };
    items.set(id, after);
    const old = previous?.sessionId && !item.sessionId ? { ...after, starred: previous.starred } : previous;
    diffs.push({ id, before: old, after });
  }
  for (const id of before.keys()) if (!items.has(id)) removed.add(id);
  purge(local, removed);
  if (diffs.length && changes[0]?.op !== "undo")
    local.history.unshift({ id: randomUUID(), at, actor, changes: diffs });
  return [...removed, ...diffs.map(diff => diff.id)];
}

class MemoryStore {
  constructor(options) {
    this.files = new MemoryFiles(options);
  }

  read() {
    return this.files.run(async () => view(open(await this.files.snapshot())));
  }

  apply(request) {
    return this.files.run(async hasLock => {
      request.signal?.throwIfAborted();
      const snapshot = await this.files.snapshot();
      if (request.version !== snapshot.version) conflict();
      const db = open(snapshot);
      const changed = applyChanges(db, request);
      if (!changed.length) return view(db);
      await this.files.publish(snapshot, db.local, updatesFor(snapshot, db, changed), request.signal, hasLock);
      return view(open(await this.files.snapshot()));
    });
  }

  async clearSession(sessionId, floor) {
    if (typeof sessionId !== "string" || !sessionId || !Number.isSafeInteger(floor) || floor < 0)
      throw Error("会话清空边界无效");
    await this.files.clearLocal(raw => {
      const local = localState(raw);
      const floors = new Map(local.floors);
      floors.set(sessionId, Math.max(floors.get(sessionId) ?? 0, floor));
      local.floors = [...floors];
      const removed = new Set(local.items.filter(item => item.sessionId === sessionId &&
        item.sourceRow <= floors.get(sessionId)).map(item => item.id));
      local.items = local.items.filter(item => !removed.has(item.id));
      purge(local, removed);
      return local;
    });
    return this.read();
  }
}

module.exports = { MemoryStore };
