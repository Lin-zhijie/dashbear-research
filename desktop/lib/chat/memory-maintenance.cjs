const { memoryInput, memoryItem, inputLimit } = require("./memory-prompts.cjs");

const warning = 160, immediate = 200;

// 只补最近一个错过的当地 03:00。白天才越过警戒线的课题不能提前整理。
function lastNight(now) {
  const at = new Date(now);
  at.setHours(3, 0, 0, 0);
  if (+at > now) at.setDate(at.getDate() - 1);
  return +at;
}

function schedule(q, count, version, now, ownTidy = false) {
  const above = count > warning;
  if (above) q.aboveSince ??= now;
  else delete q.aboveSince;
  const night = lastNight(now);
  const daily = above && q.aboveSince <= night && !(q.lastNight >= night);
  const high = count > immediate;
  if (!high) delete q.handled;
  if (ownTidy && high) q.handled = version;
  if (daily) q.lastNight = night;
  if (!above || (q.tidy === "high" && !high)) delete q.tidy;
  if (daily && !ownTidy) q.tidy = "night";
  if (high && q.handled !== version && !ownTidy) {
    q.tidy = "high";
    // 同时记住排队版本，冷启动后切换默认模型也能识别已取消的旧批次。
    q.handled = version;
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

// 和派工折叠使用同一份最终分类。流式片段不触发，交接正文不进入增强上下文。
function visibleReply(a) {
  return a?.type === "assistant" && a.settled && !a.synthetic && !a.inherited &&
    (!a.dispatch || a.dispatch.kind === "final" || a.dispatch.kind === "attention") && eligibleText(a.text);
}

// 只回读已入队的指针。重新核对原消息，避免越过清空、停用或更换模型的边界。
function extraction(db, topic, refs, prior = [], items = [], addition = "") {
  const message = db.prepare("SELECT rowid,data FROM messages WHERE session=? AND id=?");
  const owning = db.prepare("SELECT 1 FROM sessions WHERE topic=? AND id=?");
  function read({ session, user, answer, turn }) {
    if (!owning.get(topic, session)) return;
    const row = message.get(session, user);
    const u = JSON.parse(row?.data ?? "null");
    const a = JSON.parse(message.get(session, answer)?.data ?? "null");
    if (!u || !visibleReply(a) || !u.turnId || u.turnId !== a.turnId || (turn && turn !== a.turnId) ||
        u.type !== "user" || u.inherited || u.delivery !== "completed") return;
    // 只选聊天里可见的两段文字。附件、引用、位置、批注和内部派工原文一律不拼入。
    let text = u.text;
    if (u.synthetic === "resume") {
      text = "【继续先前的任务】";
    } else if (u.internalDispatch) {
      if (!u.dispatch?.id || u.dispatch.id !== a.dispatch?.id) return;
      text = a.dispatch.kind === "final" ? "【派工最终汇总，无新增用户发言】" : "【派工请示，无新增用户发言】";
    } else if (u.synthetic) return;
    else if (!text?.trim() && (u.attachments?.length || u.notes || u.reading || u.quote)) {
      text = "【用户提交了材料，内容已省略】";
    }
    if (!eligibleText(text)) return;
    return { pair: { user: text, assistant: a.text },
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

module.exports = { openingBytes, excerpt, lastNight, schedule, eligibleText, visibleReply, extraction, batches };
