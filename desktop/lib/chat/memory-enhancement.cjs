const { supportedEnhancementProviders, minimumEffort, hint } = require("./memory-targets.cjs");
const { prompts } = require("./memory-prompts.cjs");

const sessions = new Map();
const idleMs = 10 * 60_000;
const tokenBudget = 4096;
let generation = new AbortController();

// 没有通用分词器。预留固定指令和协议空间，按转义后 UTF-8 字节估算，续轮优先采用实际用量。
const estimate = text => Math.ceil(Buffer.byteLength(text) / 2);
function inputFor({ history = [], turns }, continuing) {
  const { openingBytes, eligibleText } = require("./memory-maintenance.cjs");
  const valid = row => eligibleText(row?.user) && eligibleText(row?.assistant);
  if (turns?.length !== 1 || !valid(turns[0])) throw hint("缺少有效的本轮问答");
  const { id, user, assistant } = turns[0];
  if (typeof id !== "string" || !id || id.length > 128) throw hint("缺少有效的问答来源");
  const turn = { id, user, assistant };
  const prior = continuing ? [] : history.slice(-2).filter(valid)
    .map(({ user, assistant }) => ({ user, assistant }));
  openingBytes(prior, turn, 2 * (tokenBudget - 1024) - 64);
  return JSON.stringify({ ...(prior.length && { history: prior }), turns: [turn] });
}

const fingerprint = text => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");

function suggestionsFor(items, recent) {
  if (!Array.isArray(items) || items.length > 3) return [];
  const { eligibleText } = require("./memory-maintenance.cjs");
  const kinds = new Set(["ask", "advance", "verify"]);
  const seen = new Set(recent);
  const result = [];
  for (const item of items) {
    if (!kinds.has(item?.kind) || Object.keys(item).length !== 2 || !eligibleText(item.text) ||
        !item.text.isWellFormed() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(item.text)) continue;
    const text = item.text.trim();
    if ([...text].length > 40) continue;
    const key = fingerprint(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kinds.delete(item.kind);
    result.push({ kind: item.kind, text });
  }
  return result;
}

function release(entry) {
  if (entry.closing) return entry.closing;
  if (sessions.get(entry.key) === entry) sessions.delete(entry.key);
  clearTimeout(entry.timer);
  entry.closing = entry.client.then(client => client.close(), () => {});
  return entry.closing;
}

async function resetEnhancementSessions(scope) {
  if (scope) {
    // 清空某个课题的上下文，不中断其他课题尚在生成的建议。
    await Promise.allSettled([...sessions.values()].filter(entry => entry.scope === scope).map(release));
    return;
  }
  const old = generation;
  generation = new AbortController();
  old.abort();
  await Promise.allSettled([...sessions.values()].map(release));
}

async function runEnhancement(source, { openEnhancement, isolatedProposal, validateChanges }) {
  if (!supportedEnhancementProviders.includes(source.provider)) throw hint("所选后台 Agent 无法关闭工具");
  const signal = source.signal ? AbortSignal.any([source.signal, generation.signal]) : generation.signal;
  signal.throwIfAborted();
  const task = { ...source, signal, effort: "", usage: undefined };
  // 拒绝空泛的接话和模型照抄的格式占位符。其余判断依赖本轮上下文。
  const recent = new Set(["继续", "请继续", "继续吧", "下一步呢", "然后呢", "还有吗", "继续推进", "继续下一步",
    "推进请求", "具体追问", "核验请求", "continue", "pleasecontinue", "whatsnext"]);
  for (const row of [...(task.history ?? []).slice(-2), ...task.turns]) {
    for (const text of [row?.user, row?.assistant]) {
      if (typeof text === "string") recent.add(fingerprint(text));
    }
  }
  let shown = [], confirmed = false, inconsistent = false;
  function publish(value) {
    // 输入框失效不能影响记忆提炼。
    try { task.onSuggestion?.(value); } catch {}
  }
  task.preview = items => {
    if (signal.aborted || inconsistent) return;
    const next = suggestionsFor(items, recent);
    // 已展示的顺序不能被另一份答复替换。只追加完整候选，冲突时统一撤回。
    if (shown.some(({ kind, text }, i) => next[i]?.kind !== kind || next[i].text !== text)) {
      inconsistent = true;
      publish([]);
    } else if (next.length > shown.length) {
      shown = next;
      publish(next.map(item => ({ ...item })));
    }
  };
  const key = task.provider === "codex" && task.sessionKey
    ? JSON.stringify([task.dir, task.model, task.sessionKey]) : null;
  let entry = key && sessions.get(key);
  if (entry?.busy) throw hint("后台会话正在使用");
  let input = inputFor(task, !!entry);
  if (entry && entry.used + estimate(input) + 64 > tokenBudget) {
    release(entry).catch(() => {});
    entry = null;
    input = inputFor(task, false);
  }

  let accepted = false;
  try {
    let proposal;
    if (key) {
      if (!entry) {
        entry = { key, scope: task.scope, used: 1024 };
        const owned = entry;
        entry.client = openEnhancement(task, () => {
          if (!owned.busy) release(owned).catch(() => {});
        });
        sessions.set(key, entry);
      }
      entry.busy = true;
      clearTimeout(entry.timer);
      const client = await entry.client;
      signal.throwIfAborted();
      const output = await client.run(task, input);
      entry.used = task.usage ?? entry.used + estimate(input) + estimate(output) + 64;
      try { proposal = JSON.parse(output); } catch { throw hint("后台提案不是有效的 JSON"); }
    } else {
      proposal = await isolatedProposal(task, prompts.enhance, input);
    }
    signal.throwIfAborted();
    const { suggestions, ...memory } = proposal ?? {};
    task.preview(suggestions);
    signal.throwIfAborted();
    confirmed = true;
    const changes = validateChanges(memory, task);
    accepted = true;
    return changes;
  } finally {
    if (shown.length && !confirmed && !inconsistent) publish([]);
    if (entry) {
      entry.busy = false;
      if (!accepted || entry.closing || entry.used >= tokenBudget) await release(entry);
      else entry.timer = setTimeout(() => release(entry).catch(() => {}), idleMs).unref();
    }
  }
}

module.exports = { minimumEffort, runEnhancement, resetEnhancementSessions };
