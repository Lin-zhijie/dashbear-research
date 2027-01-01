// 派工的归属只来自宿主。首条派工通知的消息 ID 贯穿各次执行、交接和核验，
// 另用每次执行的票据区分同一子会话的返工，迟到的旧回报不能结清新一轮。
const { randomUUID } = require("node:crypto");
const { topicBot } = require("./residents.cjs");

function anchor(j, parent, id) {
  const row = j.db.prepare("SELECT data FROM messages WHERE session=? AND id=?").get(parent.sessionId, id);
  const m = row && JSON.parse(row.data);
  return m?.dispatch?.kind === "assignment" && m.dispatch.id === id ? m : undefined;
}

function state(j, parent, id, value, terminalId, summaryInterrupted) {
  const m = anchor(j, parent, id);
  if (!m) return;
  const title = m.dispatch.title || shortTitle(m.expertProposal?.task);
  const info = { state: value, ...(title && { title }), ...(terminalId && { terminalId }),
    ...(summaryInterrupted && { summaryInterrupted: true }) };
  if (m.dispatch.state !== value || m.dispatch.terminalId !== terminalId)
    j.message(parent, { dispatch: { id, kind: "assignment", ...info } }, m);
  return info;
}

function shortTitle(text) {
  return Array.from((text || "").trim().replace(/\s+/g, " ")).slice(0, 32).join("");
}

function internalBusy(s) {
  return s.status === "replying" && s.dispatchTurn?.origin === "report" && !s.dispatchTurn.human &&
    !s.dispatchTurn.decision && !s.pendingDecision && !s.pendingCount && !s.steerOp;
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
    dispatch: { id, kind: "assignment", ...(!current ? {
      state: "running", title: shortTitle(child.title || notice?.expertProposal?.task),
    } : {}) },
  });
  if (!current) j.update(parent);
}

function source(child) {
  const link = child.dispatchLink;
  return link ? { dispatchId: link.id, dispatchTicket: link.ticket, sourceTurnId: child.turnId } : {};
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
function answerParts(host, s, answer) {
  if (answer?.dispatch?.kind !== "work" || answer.phase !== "final_answer") return [];
  const parts = [];
  for (const m of host.live.get(s.sessionId)?.items.values() ?? []) {
    if (m === answer) return parts;
    if (m.type === "assistant" && m.phase === "final_answer" && m.dispatch?.kind === "work") parts.push(m);
    else parts.length = 0;
  }
  return [];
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
  // 首答和真人插话后的回复始终外显。只将确认为中间交接的正文和提醒消音。
  const kind = attention ? "attention" : !more ? "final" : origin === "report" ? "work" : undefined;
  const parts = kind === "final" || kind === "attention" ? answerParts(host, s, answer) : [];
  const missing = status === "interrupted" && !answer?.text?.trim();
  const terminalId = missing ? randomUUID() :
    status === "completed" || status === "interrupted" ? parts[0]?.id || answer?.id : undefined;
  const info = state(host.j, s, id, status, terminalId);
  const dispatch = kind && { id, kind, ...(kind !== "work" && info) };
  if (missing)
    host.j.message(s, { id: terminalId, type: "notice", dispatch, text: "派工尚未收到完整汇报，请核对执行结果。" });
  for (const part of parts) host.j.message(s, { dispatch }, part);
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
  const states = new Map();
  for (const m of messages) if (!m.inherited && missing.delete(m.id)) states.set(m.id, m.dispatch);
  if (missing.size) {
    const rows = j.db.prepare(
      "SELECT m.id,json_extract(m.data,'$.dispatch') AS info, " +
      "substr(json_extract(m.data,'$.expertProposal.task'),1,80) AS task " +
      "FROM json_each(?) AS batch CROSS JOIN messages m ON m.id=batch.value WHERE m.session=?",
    ).all(JSON.stringify([...missing]), sessionId);
    for (const row of rows) if (row.info) {
      const info = JSON.parse(row.info);
      info.title ||= shortTitle(row.task);
      states.set(row.id, info);
    }
  }
  // 旧版终稿已各自记下交付时状态。早先的请示不能替代交付。
  const legacy = new Set();
  for (const m of messages) {
    if (m.inherited || !m.dispatch) continue;
    const info = states.get(m.dispatch.id);
    if (info?.state !== "completed" || info.terminalId) continue;
    if (m.id === info.id) {
      info.title ||= shortTitle(m.expertProposal?.task);
      legacy.add(m.id);
    }
    if (m.type === "assistant" && m.text?.trim() && m.dispatch.state === "completed" &&
        ["final", "attention"].includes(m.dispatch.kind)) {
      info.terminalId = m === messages[0] && m.phase === "final_answer" ? firstPart(j, sessionId, m) : m.id;
      legacy.delete(info.id);
    }
  }
  // 仅旧派工起点和结论分属不同页时，从本页末向后沿 history(session) 找齐即停，不重写历史。
  if (legacy.size) {
    const later = j.db.prepare(
      "SELECT id,json_extract(data,'$.dispatch.id') AS batch FROM messages " +
      "WHERE session=? AND rowid>(SELECT rowid FROM messages WHERE id=?) " +
      "AND json_extract(data,'$.dispatch.state')='completed' AND json_extract(data,'$.type')='assistant' " +
      "AND json_extract(data,'$.dispatch.kind') IN ('final','attention') " +
      "AND length(trim(json_extract(data,'$.text')))>0 ORDER BY rowid",
    ).iterate(sessionId, messages.at(-1).id);
    for (const row of later) {
      if (legacy.delete(row.batch)) states.get(row.batch).terminalId = row.id;
      if (!legacy.size) break;
    }
  }
  for (const m of messages) {
    const info = !m.inherited && m.dispatch && states.get(m.dispatch.id);
    if (!info?.state || info === m.dispatch) continue;
    if (info.state === "completed" && !info.terminalId && m.dispatch.kind === "attention") continue;
    for (const key of ["state", "title", "terminalId", "summaryInterrupted"]) {
      if (info[key] !== undefined) m.dispatch[key] = info[key];
      else delete m.dispatch[key];
    }
  }
  return messages;
}

// history(session) 可直接从页首反向读取，碰到首个不连续的片段立即停止。
function firstPart(j, sessionId, m) {
  let id = m.id;
  const previous = j.db.prepare(
    "SELECT data FROM messages WHERE session=? AND rowid<(SELECT rowid FROM messages WHERE id=?) ORDER BY rowid DESC",
  ).iterate(sessionId, id);
  for (const row of previous) {
    const prev = JSON.parse(row.data);
    if (prev.turnId !== m.turnId || prev.type !== "assistant" || prev.phase !== "final_answer" ||
        prev.dispatch?.id !== m.dispatch.id || prev.dispatch.kind !== m.dispatch.kind ||
        prev.dispatch.state !== "completed") break;
    id = prev.id;
  }
  return id;
}

function interrupted(j, s, id, summary) {
  const terminalId = randomUUID();
  const info = state(j, s, id, "interrupted", terminalId, summary);
  if (info) j.message(s, {
    id: terminalId, type: "notice", dispatch: { id, kind: "work", ...info },
    text: summary ? "汇报中断，尚未交付核验结果。" : "派工中断，请核对执行结果。",
  });
}

function currentReport(s, item, j) {
  if (!item.dispatchId || !item.dispatchTicket) return true;
  const link = s.dispatchOpen?.[item.sourceSessionId];
  if (link) return link.id === item.dispatchId && link.ticket === item.dispatchTicket;
  // 交接后研究者仍能在原执行会话追问。只接收该会话新一轮的真实回报，不能复用旧轮回报。
  if (!item.sourceTurnId) return false;
  const child = j.session({ topicId: s.topicId, sessionId: item.sourceSessionId });
  return !child.archived && child.parentSessionId === s.sessionId && child.reportToParent &&
    child.dispatchLink?.id === item.dispatchId && child.dispatchLink.ticket === item.dispatchTicket &&
    child.turnId === item.sourceTurnId && child.lastReportedTurnId !== item.sourceTurnId;
}

// 停轮重发只中止当前回答。票据还必须对应同一名仍在执行、恢复、待审或正在交接的执行者。
function continuing(host, s, id) {
  if (s.reportQueue?.some(item => item.dispatchId === id)) return true;
  for (const [sessionId, link] of Object.entries(s.dispatchOpen || {})) {
    if (link.id !== id) continue;
    let child;
    try { child = host.j.session({ topicId: s.topicId, sessionId }); } catch { continue; }
    if (child.archived || child.userOwned || !child.reportToParent || child.parentSessionId !== s.sessionId ||
        child.dispatchLink?.id !== id || child.dispatchLink.ticket !== link.ticket) continue;
    if (host.live.get(sessionId)?.active() || host.resumingWorkers.has(sessionId) ||
        (child.workerState === "running" && host.locks.has(sessionId)) ||
        (child.turnId && child.lastReportedTurnId !== child.turnId &&
          host.reportingGuards.get(sessionId) === child.turnId)) return true;
  }
  return false;
}

function interrupt(j, s, replacingHost) {
  const t = s.dispatchTurn;
  if (!t) return;
  delete s.dispatchTurn;
  if (replacingHost && s.pendingDecision?.dispatchId === t.id) state(j, s, t.id, "waiting");
  else if (replacingHost && continuing(replacingHost, s, t.id)) state(j, s, t.id, "running");
  else interrupted(j, s, t.id, t.origin === "report" && !t.failed && !pending(s, t.id));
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
      if (anchor(j, s, child.dispatchLink.id)?.dispatch.state !== "interrupted")
        interrupted(j, s, child.dispatchLink.id);
    }
    j.update(s);
  }
}

module.exports = { assign, source, begin, finish, interrupt, resume, abandon, guidance, history, internalBusy, currentReport };
