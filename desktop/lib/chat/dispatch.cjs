// 派工的归属只来自宿主。首条派工通知的消息 ID 贯穿各次执行、交接和核验，
// 另用每次执行的票据区分同一子会话的返工，迟到的旧回报不能结清新一轮。
const { randomUUID } = require("node:crypto");
const { topicBot } = require("./residents.cjs");

function anchor(j, parent, id) {
  const row = j.db.prepare("SELECT data FROM messages WHERE session=? AND id=?").get(parent.sessionId, id);
  const m = row && JSON.parse(row.data);
  return m?.dispatch?.kind === "assignment" && m.dispatch.id === id ? m : undefined;
}

function state(j, parent, id, value) {
  const m = anchor(j, parent, id);
  if (m && m.dispatch.state !== value)
    j.message(parent, { dispatch: { ...m.dispatch, state: value } }, m);
}

// 首次派工和核验后的续派都在同一条里。没有开启自动交接的派工沿用原显示。
function assign(host, parent, child, notice) {
  const j = host.j;
  if (!topicBot(parent) || host.policy?.dispatch?.wakeupParent === false) {
    if (notice) j.message(parent, notice);
    return;
  }
  // 子会话的归属和父级通知在同一事务中记录。
  return j.transaction(() => recordAssignment(j, parent, child, notice));
}

function recordAssignment(j, parent, child, notice) {
  const current = parent.dispatchTurn;
  const id = current?.id || randomUUID();
  parent.dispatchTurn ??= { id, origin: "user" };
  const link = { id, ticket: randomUUID() };
  (parent.dispatchOpen ??= {})[child.sessionId] = link;
  child.dispatchLink = link;
  j.save(child);
  if (current && current.origin !== "user") state(j, parent, id, "running");
  j.message(parent, {
    ...(notice || {
      type: "notice",
      text: "已续派给「" + child.title + "」",
      dispatchedSessionId: child.sessionId,
      expertProposal: { roleId: child.roleId || "general", task: child.title },
    }),
    ...(!current ? { id } : {}),
    dispatch: { id, kind: "assignment", ...(!current ? { state: "running" } : {}) },
  });
}

function source(child) {
  const link = child.dispatchLink;
  return link ? { dispatchId: link.id, dispatchTicket: link.ticket } : {};
}

function pending(parent, id) {
  return Object.values(parent.dispatchOpen || {}).some(link => link.id === id) ||
    !!parent.reportQueue?.some(item => item.dispatchId === id);
}

function release(parent, report) {
  const link = parent.dispatchOpen?.[report.sourceSessionId];
  if (link && link.id === report.dispatchId && link.ticket === report.dispatchTicket) {
    delete parent.dispatchOpen[report.sourceSessionId];
    if (!Object.keys(parent.dispatchOpen).length) delete parent.dispatchOpen;
    return true;
  }
  return false;
}

// 在用户行与出队的同一事务中接收。未知来源、旧记录或缺失锚点不折叠。
function begin(j, parent, reports, decisionId) {
  if (!topicBot(parent)) return;
  delete parent.dispatchTurn;
  if (!reports?.length) {
    if (decisionId && anchor(j, parent, decisionId)) {
      parent.dispatchTurn = { id: decisionId, origin: "decision" };
      state(j, parent, decisionId, "running");
    }
    return;
  }
  const id = reports[0].dispatchId;
  if (!id || !reports.every(m => m.dispatchId === id) || !anchor(j, parent, id)) return;
  const kind = reports.some(m => m.kind === "approval") ? "approval" :
    reports.some(m => m.kind === "question") ? "question" : "report";
  for (const report of reports) if (report.kind === "report" && !report.followup) release(parent, report);
  // 恢复连接失败的执行者没有回报。只在准备结批时核对本批是否仍有失败的执行者。
  const failed = reports.some(m => m.failed) || (!pending(parent, id) && !!j.db.prepare(
    "SELECT 1 FROM sessions WHERE topic=? AND json_extract(data,'$.workerState')='failed' " +
    "AND json_extract(data,'$.parentSessionId')=? AND json_extract(data,'$.dispatchLink.id')=? " +
    "AND NOT coalesce(json_extract(data,'$.archived'),0) LIMIT 1"
  ).get(parent.topicId, parent.sessionId, id));
  const reviews = reports.filter(m => m.sourceRequestId).map(m => [m.sourceSessionId, m.sourceRequestId]);
  parent.dispatchTurn = { id, origin: "report", failed, reviews };
  state(j, parent, id, "running");
  return { id, kind, state: "running" };
}

function guidance(s) {
  const t = s.dispatchTurn;
  if (t?.origin !== "report") return "";
  const status = pending(s, t.id)
    ? "同批还有执行或回报未交接。请核验、代答或续派，普通进展写入派工过程，无需向研究者逐条报备。"
    : t.failed ? "本批有执行者中断。请说明已核验的结果和未完成的部分，不得报告全部完成。"
    : "本批回报已收齐。核验后请给研究者一份完整的最终汇报；如需返工，先续派，留待下一次收齐时汇总。";
  return "【宿主派工进度】" + status +
    "需要研究者决定、授权或补充信息时，请用 dashbear_ask_user 提问，不能代替用户作决定。\n\n";
}

// 仅为不能发决策卡的客户端兜底。执行者间也会提问，问号本身不能说明在等用户。
function asksUser(text = "") {
  return /(?:(?:请|需要|等待|希望|请问)(?:您|你|主人|研究者|用户)(?:的|先|来|帮忙|再)?|^(?:(?:主人|研究者)[，,]\s*)?请)(?:确认|决定|选择|授权|批准|拍板|提供|补充|指定|回复|告知)/mu.test(text) ||
    /\b(?:please (?:confirm|choose|approve|provide)|need your (?:input|approval|decision))\b/iu.test(text);
}

// 一份报告可能拆成多段。只外显结尾连续的明确答复，末段由 Live 连同用时一起落盘。
function showAnswerParts(host, s, answer, dispatch) {
  if (answer?.dispatch?.kind !== "work" || answer.phase !== "final_answer") return;
  const parts = [];
  for (const m of host.live.get(s.sessionId)?.items.values() ?? []) {
    if (m === answer) {
      for (const part of parts) host.j.message(s, { dispatch }, part);
      break;
    }
    if (m.type === "assistant" && m.phase === "final_answer" && m.dispatch?.kind === "work") parts.push(m);
    else parts.length = 0;
  }
}

function finish(host, s, answer) {
  const t = s.dispatchTurn;
  if (!t) return;
  delete s.dispatchTurn;
  const { id, origin } = t;
  const decision = s.pendingDecision?.dispatchId === id;
  const review = t.reviews?.some(([worker, request]) => host.live.get(worker)?.requests.get(request)?.reviewing);
  const more = pending(s, id);
  const interrupted = t.failed || (!more && !decision && !review && !answer?.text?.trim());
  const directReply = more && t.human && !!answer;
  const attention = decision || review || interrupted || (more && t.decision) ||
    (origin === "report" && (directReply || asksUser(answer?.text)));
  const status = decision || review ? "waiting" : more ? "running" : interrupted ? "interrupted" : "completed";
  if (interrupted && !decision && !review && !answer?.text?.trim())
    host.j.message(s, { type: "notice", text: "派工尚未收到完整汇报，请核对执行结果。" });
  state(host.j, s, id, status);
  // 首答和真人插话后的回复始终外显。只将确认为中间交接的正文和提醒消音。
  const kind = attention ? "attention" : !more ? "final" : origin === "report" ? "work" : undefined;
  const dispatch = kind && { id, kind, ...(kind !== "work" ? { state: status } : {}) };
  if (dispatch && kind !== "work") showAnswerParts(host, s, answer, dispatch);
  return {
    quiet: decision || review || (!attention && more),
    promoteRequest: review,
    ...(dispatch ? { dispatch } : {}),
  };
}

// 旧页、搜索窗口和尾页不一定含首条通知。一次主键查询补齐涉及批次的当前状态。
function history(j, sessionId, messages) {
  const missing = new Set();
  for (const m of messages) if (m.dispatch && !m.inherited) missing.add(m.dispatch.id);
  if (!missing.size) return messages;
  for (const m of messages) missing.delete(m.id);
  if (!missing.size) return messages;
  const states = new Map(j.db.prepare(
    "SELECT id,json_extract(data,'$.dispatch.state') AS state FROM messages " +
    "WHERE session=? AND id IN (SELECT value FROM json_each(?))",
  ).all(sessionId, JSON.stringify([...missing])).map(row => [row.id, row.state]));
  for (const m of messages) {
    const value = m.dispatch && states.get(m.dispatch.id);
    if (value) m.dispatch.state = value;
  }
  return messages;
}

function interrupt(j, s) {
  const t = s.dispatchTurn;
  if (!t) return;
  state(j, s, t.id, "interrupted");
  delete s.dispatchTurn;
}

function parentOf(j, child) {
  if (!child.dispatchLink?.id || !child.dispatchLink.ticket || !child.parentSessionId) return;
  const row = j.db.prepare("SELECT 1 FROM sessions WHERE topic=? AND id=?").get(child.topicId, child.parentSessionId);
  if (row) return j.session({ topicId: child.topicId, sessionId: child.parentSessionId });
}

// 重启只释放了父级的待交接记录，子会话仍持有原批次和执行票据。
// 批量恢复先占回各自的位置，避免快任务先报完；连接准备成功后才改动派工条。
function resume(host, child, reserve = false) {
  const j = host.j, link = child.dispatchLink;
  if (!link || host.policy?.dispatch?.wakeupParent === false) return true;
  const parent = parentOf(j, child);
  if (!parent || parent.archived || child.archived || !child.reportToParent || !topicBot(parent)) return false;
  const open = parent.dispatchOpen?.[child.sessionId];
  if (open && (open.id !== link.id || open.ticket !== link.ticket)) return false;
  const status = anchor(j, parent, link.id)?.dispatch.state;
  if (!["interrupted", "running", "waiting"].includes(status)) return false;
  if (open && (reserve || status !== "interrupted")) return true;
  j.transaction(() => {
    (parent.dispatchOpen ??= {})[child.sessionId] = link;
    if (reserve) j.save(parent);
    else {
      if (status === "interrupted") state(j, parent, link.id, "running");
      j.update(parent);
    }
  });
  return true;
}

function abandon(j, child) {
  const s = parentOf(j, child);
  if (!s) return;
  if (release(s, { ...source(child), sourceSessionId: child.sessionId })) {
    if (!pending(s, child.dispatchLink.id)) {
      if (s.dispatchTurn?.id === child.dispatchLink.id) s.dispatchTurn.failed = true;
      state(j, s, child.dispatchLink.id, "interrupted");
    }
    j.update(s);
  }
}

module.exports = { assign, source, begin, finish, interrupt, resume, abandon, guidance, history };
