// 子任务索引只读取当前会话已经公开的卡片。原生标识可能在其它聊天、轮次或复跑中复用，
// 因此事件一律挂在本机卡片消息 ID 上，不拿名称或原生 ID 当作历史游标。
function list(j, s) {
  const rows = j.db.prepare(
    // 只投影层级元数据，不向渲染进程传回所有摘要或子历史。
    "SELECT json_remove(data,'$.agent.entries','$.text') data FROM messages WHERE session=? AND json_extract(data,'$.type')='agent' ORDER BY rowid DESC",
  );
  const items = [],
    byId = new Map();
  const key = (turn, kind, id) => JSON.stringify([turn, kind, id]);
  for (const { data } of rows.iterate(s.sessionId)) {
    const { id, turnId, createdAt, agent: a } = JSON.parse(data);
    if (!a?.id) continue;
    const item = {
      id,
      turnId,
      createdAt,
      agentId: a.id,
      name: a.name,
      status: a.status,
      taskId: a.taskId,
      runId: a.runId,
      requestId: a.requestId,
      parent: a.parentTaskId || a.parent,
      viaTask: !!a.parentTaskId,
      parentAgent: a.parent,
      unresolved: !!a.parentConflict,
    };
    items.push(item);
    if (!turnId) continue;
    for (const [kind, value] of [
      ["agent", a.id],
      ["task", a.taskId],
    ]) {
      if (!value) continue;
      const k = key(turnId, kind, value);
      byId.set(k, byId.has(k) ? null : id);
    }
  }
  for (const item of items) {
    if (!item.parent || item.unresolved) continue;
    const target = byId.get(key(item.turnId, item.viaTask ? "task" : "agent", item.parent));
    if (
      target &&
      target !== item.id &&
      (!item.viaTask || !item.parentAgent || byId.get(key(item.turnId, "agent", item.parentAgent)) === target)
    )
      item.parentId = target;
    else item.unresolved = true;
  }
  // 环上所有成员均不声称有确定父级。其余节点仍可保留直接父级。
  const index = new Map(items.map((m) => [m.id, m])),
    done = new Set();
  for (const item of items) {
    const path = new Set();
    let cursor = item;
    while (cursor && !done.has(cursor)) {
      if (path.has(cursor)) {
        while (cursor?.parentId) {
          const next = index.get(cursor.parentId);
          delete cursor.parentId;
          cursor.unresolved = true;
          cursor = next;
        }
        break;
      }
      path.add(cursor);
      cursor = index.get(cursor.parentId);
    }
    for (const row of path) done.add(row);
  }
  return items;
}
function append(j, s, message, previous, event) {
  const a = message.agent,
    r = message.request;
  const id = r?.agentMessageId || (a && message.id);
  if (!id || (a && !a.recorded) || (!event && !r && a.status === previous?.agent?.status)) return;
  // 旧卡片的待答项可能在重开时过期。不能让这一条通知覆盖仅存的旧摘要。
  if (
    r &&
    !j.db
      .prepare("SELECT 1 FROM messages WHERE session=? AND id=? AND json_extract(data,'$.agent.recorded')=1")
      .get(s.sessionId, id)
  )
    return;
  const insert = j.db.prepare("INSERT INTO child_events(session,card,data) VALUES(?,?,?)");
  const detail = r ? r.title : event?.text || "";
  const time = Date.now();
  // 分块保存已脱敏的完整公开文本，避免单个大事件让一页失去上限。
  for (let i = 0; i < detail.length || i === 0; ) {
    let end = Math.min(i + 8192, detail.length);
    if (end < detail.length && /[\uD800-\uDBFF]/.test(detail[end - 1])) end--;
    insert.run(
      s.sessionId,
      id,
      JSON.stringify({
        time,
        text: detail.slice(i, end),
        continued: i > 0 || event?.chunk || undefined,
        status: a?.status,
        request: r?.state,
        requestId: r?.requestId,
      }),
    );
    if (end === detail.length) break;
    i = end;
  }
}
function history(j, s, { card, before, after }) {
  if (typeof card !== "string" || !card || (before != null && after != null)) throw Error("无效子任务位置");
  const row = j.db.prepare("SELECT data FROM messages WHERE session=? AND id=?").get(s.sessionId, card);
  const m = row && JSON.parse(row.data);
  if (m?.type !== "agent" || !m.agent) throw Error("本会话没有这项子任务");
  const cursor = before ?? after,
    forward = after != null;
  if (
    cursor != null &&
    (!Number.isSafeInteger(cursor) ||
      !j.db
        .prepare("SELECT 1 FROM child_events WHERE session=? AND card=? AND seq=?")
        .get(s.sessionId, card, cursor))
  )
    throw Error("子任务历史位置已失效");
  const rows = j.db
    .prepare(
      "SELECT seq,data FROM child_events WHERE session=? AND card=? " +
        (cursor == null ? "" : forward ? "AND seq>? " : "AND seq<? ") +
        "ORDER BY seq " +
        (forward ? "ASC" : "DESC") +
        " LIMIT 51",
    )
    .all(s.sessionId, card, ...(cursor == null ? [] : [cursor]));
  const events = rows.slice(0, 50).map(({ seq, data }) => ({ seq, ...JSON.parse(data) }));
  if (!forward) events.reverse();
  const legacy = !m.agent.recorded;
  if (legacy && !rows.length && cursor == null)
    events.push(...(m.agent.entries || []).map((text, i) => ({ seq: i + 1, text })));
  return {
    events,
    earlier: forward || rows.length > 50,
    later: forward ? rows.length > 50 : cursor != null,
    legacy,
    omitted: m.agent.omitted,
    status: m.agent.status,
    requestId: m.agent.requestId,
  };
}
module.exports = { append, list, history };
