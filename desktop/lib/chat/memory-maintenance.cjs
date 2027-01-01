const { targetFor, validateTarget } = require("./memory-targets.cjs");
const { memoryInput, memoryItem, inputLimit } = require("./memory-prompts.cjs");

const defaults = Object.freeze({
  enabled: false, autoExtract: false, autoTidy: false, warning: 160, immediate: 200,
  provider: "", model: "", effort: "", extractAddition: "", tidyAddition: "",
});

function settings(input, fallback) {
  if (!input || Object.keys(defaults).some(key => typeof input[key] !== typeof defaults[key]))
    throw Error("请核对课题记忆设置");
  const out = Object.fromEntries(Object.keys(defaults).map(key => [key, input[key]]));
  if (!Number.isInteger(out.warning) || !Number.isInteger(out.immediate) ||
      out.warning < 1 || out.immediate > 10000 || out.warning >= out.immediate)
    throw Error("请将警戒线和立即线设为递增的正整数，最多 10000 条");
  const separate = input.tidyTarget != null;
  validateTarget(out, !fallback?.provider && out.enabled && (out.autoExtract || (!separate && out.autoTidy)));
  if (separate) out.tidyTarget = validateTarget(input.tidyTarget, !fallback?.provider && out.enabled && out.autoTidy);
  if ([out.tidyAddition, out.extractAddition].some(text => text.length > 8000 || text.includes("\0")))
    throw Error("每份补充提示最多 8000 字");
  return out;
}

// 只补最近一个错过的当地 03:00。白天才越过警戒线的课题不能提前整理。
function lastNight(now) {
  const at = new Date(now);
  at.setHours(3, 0, 0, 0);
  if (+at > now) at.setDate(at.getDate() - 1);
  return +at;
}

function schedule(q, config, count, version, now, ownTidy = false, fallback) {
  const active = config.enabled && config.autoTidy && !!targetFor(config, "tidy", fallback).provider;
  const above = active && count > config.warning;
  if (above) q.aboveSince ??= now;
  else delete q.aboveSince;
  const night = lastNight(now);
  const daily = above && q.aboveSince <= night && !(q.lastNight >= night);
  const high = active && count > config.immediate;
  if (count <= config.immediate || !config.enabled || !config.autoTidy) delete q.handled;
  if (ownTidy && high) q.handled = version;
  if (daily) q.lastNight = night;
  if (q.tidy !== "manual") {
    if (!above || (q.tidy === "high" && !high)) delete q.tidy;
    if (daily && !ownTidy) q.tidy = "night";
    if (high && q.handled !== version && !ownTidy) {
      q.tidy = "high";
      // 同时记住排队版本，冷启动后切换默认模型也能识别已取消的旧批次。
      q.handled = version;
    }
  }
}

const sensitive = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}|(?:密码|口令|密钥|api[_ -]?key|password|authorization|access_token)\s*[:=：]|\bBearer\s+\S+/i;
const eligibleText = text => typeof text === "string" && !!text.trim() && !sensitive.test(text);
const bytes = value => Buffer.byteLength(JSON.stringify(value));

// 保留首尾及明确的省略标记。按转义后的 UTF-8 长度计算，不能切断代理对。
function excerpt(text, limit) {
  const sample = n => (text.slice(0, n) + "\n[…中间省略…]\n" + text.slice(text.length - n)).toWellFormed();
  let lo = 0, hi = Math.min(limit, Math.floor(text.length / 2));
  while (lo < hi) {
    const n = Math.ceil((lo + hi) / 2);
    if (bytes(sample(n)) <= limit) lo = n;
    else hi = n - 1;
  }
  return sample(lo);
}

// 只有三轮背景和首轮新问答本身就放不下时才摘录，先缩短最长的 AI 回复。
function openingBytes(history, first, budget) {
  const pairs = [...history, first];
  let total = bytes(history) - 2 + bytes(first);
  for (const key of ["assistant", "user"]) {
    if (total <= budget) break;
    for (const pair of pairs.sort((a, b) => b[key].length - a[key].length)) {
      const size = bytes(pair[key]);
      const limit = Math.max(256, budget - total + size);
      if (size <= limit) continue;
      pair[key] = excerpt(pair[key], limit);
      total += bytes(pair[key]) - size;
      if (total <= budget) break;
    }
  }
  return total;
}

// 只回读已入队的指针。重新核对原消息，避免越过清空、停用或更换模型的边界。
function extraction(db, topic, refs, prior = [], items = [], addition = "") {
  const message = db.prepare("SELECT rowid,data FROM messages WHERE session=? AND id=?");
  const owning = db.prepare("SELECT 1 FROM sessions WHERE topic=? AND id=?");
  function read({ session, user, answer }) {
    if (!owning.get(topic, session)) return;
    const row = message.get(session, user);
    const u = JSON.parse(row?.data ?? "null");
    const a = JSON.parse(message.get(session, answer)?.data ?? "null");
    if (!u || !a || !u.turnId || u.turnId !== a.turnId || u.delivery !== "completed" ||
        u.type !== "user" || u.synthetic || u.internalDispatch || u.steer || u.pageText || u.notes || u.attachments?.length || u.quote || u.reading ||
        a.type !== "assistant" || !a.settled || a.synthetic || (a.phase && a.phase !== "final_answer") ||
        !eligibleText(u.text) || !eligibleText(a.text)) return;
    return { pair: { user: u.text, assistant: a.text },
      source: { sessionId: session, sourceRow: row.rowid, source: "主聊天 · " + u.turnId } };
  }

  const history = prior.filter(ref => ref.session === refs[0]?.session).slice(-3)
    .map(ref => read(ref)?.pair).filter(Boolean);
  const turns = [], accepted = [], sources = new Map();
  let room = inputLimit - Buffer.byteLength(memoryInput({ kind: "extract", addition, items: [] }));
  let consumed = 0;
  for (const ref of refs) {
    if (ref.session !== refs[0].session) break;
    const entry = read(ref);
    if (!entry) { consumed++; continue; }
    const id = String(turns.length + 1);
    const turn = { id, ...entry.pair };
    const size = turns.length ? bytes(turn) + 1 : openingBytes(history, turn, room);
    if (size > room) break;
    room -= size;
    turns.push(turn);
    sources.set(id, entry.source);
    accepted.push(ref);
    consumed++;
  }

  // 预算允许时全部带入。溢出时先选收藏，同类优先较大编号，投递仍按原序。
  const selected = new Set();
  for (const starred of [true, false]) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.archived || !!item.starred !== starred) continue;
      const size = bytes(memoryItem(item)) + (selected.size ? 1 : 0);
      if (size > room) continue;
      room -= size;
      selected.add(item);
    }
  }
  return { turns, sources, history, consumed, accepted, items: items.filter(item => selected.has(item)) };
}

function* batches(items) {
  const groups = new Map();
  for (const item of items) {
    if (item.starred || item.manual || item.archived) continue;
    const key = JSON.stringify([item.scope, item.sessionId]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  // 限制每次后台处理的输入，与前台完整投递无关。
  for (const group of groups.values())
    for (let i = 0; i < group.length; i += 220) yield group.slice(i, i + 220);
}

module.exports = { defaults, settings, lastNight, schedule, eligibleText, extraction, batches };
