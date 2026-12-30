const { targetFor, validateTarget } = require("./memory-targets.cjs");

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

// 仅处理正常结束、直接输入的问答。队列只存消息指针，执行时再核对归属和结果。
function extraction(db, topic, refs) {
  const message = db.prepare("SELECT rowid,data FROM messages WHERE session=? AND id=?");
  const owning = db.prepare("SELECT 1 FROM sessions WHERE topic=? AND id=?");
  const turns = [];
  const sources = new Map();
  const sensitive = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}|(?:密码|口令|密钥|api[_ -]?key|password|authorization|access_token)\s*[:=：]|\bBearer\s+\S+/i;
  for (const { session, user, answer } of refs) {
    if (!owning.get(topic, session)) continue;
    const row = message.get(session, user);
    const u = JSON.parse(row?.data ?? "null");
    const a = JSON.parse(message.get(session, answer)?.data ?? "null");
    if (!u || !a || !u.turnId || u.turnId !== a.turnId || u.delivery !== "completed" ||
        u.type !== "user" || u.synthetic || u.pageText || u.notes || u.attachments?.length || u.quote || u.reading ||
        a.type !== "assistant" || !a.settled || a.synthetic || (a.phase && a.phase !== "final_answer") ||
        !u.text?.trim() || !a.text?.trim() || u.text.length + a.text.length > 12000 ||
        sensitive.test(u.text) || sensitive.test(a.text)) continue;
    const id = String(turns.length + 1);
    turns.push({ id, user: u.text, assistant: a.text });
    sources.set(id, { sessionId: session, sourceRow: row.rowid, source: "主聊天 · " + u.turnId });
  }
  return { turns, sources };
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

module.exports = { defaults, settings, lastNight, schedule, extraction, batches };
