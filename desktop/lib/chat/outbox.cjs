// 用户明确授权的待发项属于会话，不依赖页面是否挂载。队首出队必须和用户行在同一事务。
const { randomUUID, createHash } = require("node:crypto");
const { paneLocation, paneBlock } = require("./pane-location.cjs");
const { emptyDraft } = require("./journal.cjs");
const dispatch = require("./dispatch.cjs");
const { timeout } = require("./transport.cjs");
const digest = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function validate(text, ids, reading) {
  if (typeof text !== "string" || (!text.trim() && !ids.length && !reading) || text.length > 1000000)
    throw Error("请检查待发内容");
  if (/^\s*\//.test(text)) throw Error("命令请直接在输入框执行，不能排队或插话");
}
function clearMatching(s, item) {
  const draft = s.draft;
  const draftIds = Array.isArray(draft.attachmentIds) ? draft.attachmentIds : [];
  const itemIds = Array.isArray(item.attachmentIds) ? item.attachmentIds : [];
  const idsMatched =
    JSON.stringify(draftIds) === JSON.stringify(itemIds) ||
    (Boolean(item.confirmedReading) &&
      itemIds.length >= draftIds.length &&
      draftIds.every((id, idx) => itemIds[idx] === id));
  if (
    !draft.clientOperationId &&
    !draft.notes?.length &&
    draft.text === item.text &&
    JSON.stringify(draft.quote) === JSON.stringify(item.quote) &&
    idsMatched
  )
    s.draft = emptyDraft();
}
function hold(s, reason) {
  if (s.outbox?.items.length) s.outbox.paused = reason;
}
function take(s, id) {
  const box = s.outbox;
  const index = box.items.findIndex((item) => item.clientOperationId === id);
  if (index < 0) throw Error("待发项已变化");
  box.items.splice(index, 1);
  box.version = randomUUID();
  if (!box.items.length) delete s.outbox;
}
function reportSourceId(item) {
  if (typeof item?.sourceSessionId === "string" && item.sourceSessionId) return item.sourceSessionId;
  const match = /sessionId:\s*([0-9a-f-]{36})/i.exec(String(item?.text || ""));
  return match ? match[1] : "";
}
// 系统自动回报独立于用户待发队列：只读展示，按子会话去重，空闲时自动合并为单次交接并跳过已归档子会话的过期回报。
function enqueueReport(host, s, entry) {
  const j = host.j;
  const id = entry.id || randomUUID();
  const kind = entry.kind === "approval" || entry.kind === "question" ? entry.kind : "report";
  const sourceSessionId = typeof entry.sourceSessionId === "string" && entry.sourceSessionId
    ? entry.sourceSessionId
    : reportSourceId(entry);
  const record = {
    id,
    kind,
    title: String(entry.title || "子会话").slice(0, 120),
    ...(sourceSessionId ? { sourceSessionId } : {}),
    ...(entry.dispatchId ? { dispatchId: entry.dispatchId, dispatchTicket: entry.dispatchTicket } : {}),
    ...(entry.failed ? { failed: true } : {}),
    ...(entry.followup ? { followup: true } : {}),
    ...(entry.sourceRequestId ? { sourceRequestId: entry.sourceRequestId } : {}),
    ...(entry.preview ? { preview: String(entry.preview).replace(/\s+/g, " ").trim().slice(0, 200) } : {}),
    text: entry.text,
    createdAt: Date.now(),
  };
  return j.transaction(() => {
    const list = (s.reportQueue ??= []);
    if (list.some((item) => item.id === id)) return false;
    // 同一子会话的普通完成/报错回报只保留最新一条，避免重复刷屏唤醒父 Bot。
    if (kind === "report" && sourceSessionId) {
      const existingIdx = list.findIndex((item) => item.kind === "report" && item.dispatchId === entry.dispatchId && reportSourceId(item) === sourceSessionId);
      if (existingIdx >= 0) {
        list[existingIdx] = record;
        j.update(s);
        return true;
      }
    }
    // 32 是每轮交接上限。不能挤掉尚未投递的回报，尤其是权限请求。
    list.push(record);
    j.update(s);
    return true;
  });
}
function takeReport(s, idOrIds) {
  const list = s.reportQueue;
  if (!list) return;
  const targets = Array.isArray(idOrIds) ? new Set(idOrIds) : new Set([idOrIds]);
  for (let i = list.length - 1; i >= 0; i--) {
    if (targets.has(list[i].id)) list.splice(i, 1);
  }
  if (!list.length) delete s.reportQueue;
}
function purgeReportsForSession(host, s, sourceSessionId) {
  const list = s.reportQueue;
  if (!list?.length) return 0;
  const targetSet = Array.isArray(sourceSessionId)
    ? new Set(sourceSessionId.filter(Boolean))
    : typeof sourceSessionId === "string" && sourceSessionId
      ? new Set([sourceSessionId])
      : null;
  const pruneArchived = sourceSessionId === "__archived__";
  if (!targetSet && !pruneArchived) return 0;
  let removed = 0;
  host.j.transaction(() => {
    for (let i = list.length - 1; i >= 0; i--) {
      const sid = reportSourceId(list[i]);
      let drop = false;
      if (targetSet && sid && targetSet.has(sid)) {
        drop = true;
      } else if (pruneArchived && sid && typeof host.j?.session === "function") {
        try {
          if (host.j.session({ topicId: s.topicId, sessionId: sid })?.archived) drop = true;
        } catch {}
      }
      if (drop) {
        list.splice(i, 1);
        removed++;
      }
    }
    if (!list.length) delete s.reportQueue;
    if (removed > 0) host.j.update(s);
  });
  return removed;
}
function formatBatchedReports(items) {
  const header =
    `【子会话批量回报（共 ${items.length} 条）】以下 ${items.length} 条后台子会话回报在上一轮期间同时到达，` +
    "已自动合并为单次交接，请核验这一批结果，仍有执行者工作时只记录过程，全部收齐后再统一汇报：";
  return [
    header,
    ...items.map(
      (item, index) =>
        `### ${index + 1}. ${item.kind === "approval" ? "【权限代审】" : item.kind === "question" ? "【执行提问】" : "【执行回报】"}${item.title}\n\n${item.text}`,
    ),
  ].join("\n\n---\n\n");
}
async function advanceReport(host, s, bot) {
  if (!s.reportQueue?.length || s.status !== "idle" || s.archived || s.deliveryOp) return;
  // 投递前自动剔除已归档子会话的过期回报，避免已经收回的旧派工再次唤醒父 Bot。
  if (typeof host.j?.session === "function") {
    purgeReportsForSession(host, s, "__archived__");
  }
  if (!s.reportQueue?.length) return;
  // 分开不同来源，防止另一项任务的结论被错误归并。单次交接限制总量。
  const items = [];
  let size = 0;
  for (const item of s.reportQueue) {
    if (item.dispatchId !== s.reportQueue[0].dispatchId) continue;
    if (items.length >= 32 || size + item.text.length > 900000) break;
    items.push(item);
    size += item.text.length;
  }
  const isBatch = items.length > 1;
  await host.send(
    s,
    {
      text: isBatch ? formatBatchedReports(items) : items[0].text,
      clientOperationId: items[0].id,
      reportIds: items.map((item) => item.id),
      internalDispatch: true,
      bypassOutbox: true,
    },
    bot,
    false,
    true,
    items,
  );
}
function change(host, s, d, quote) {
  const j = host.j;
  const hash = digest([
    "outbox",
    d.action,
    d.id,
    d.to,
    d.text,
    d.attachmentIds,
    d.quote,
    d.confirmedReading,
    d.version,
    d.turnId,
    ...(d.waitingForDispatch ? ["waitingForDispatch"] : []),
  ]);
  const prior = j.operation(s, d.clientOperationId, hash);
  if (prior) return prior;
  const result = j.transaction(() => {
    const box = (s.outbox ??= { version: 0, items: [], paused: "" });
    const list = box.items;
    if (d.version !== box.version) throw Error("队列已变化，请重新核对");
    const index = list.findIndex((item) => item.clientOperationId === d.id);
    const item = list[index];
    if (!item && !["add", "clear", "pause", "resume", "once"].includes(d.action))
      throw Error("待发项已撤回或投递");
    if (s.deliveryOp && s.status === "idle") throw Error("请先处理尚未投递的原消息");
    let id;
    switch (d.action) {
      case "add": {
        if (s.turnId !== d.turnId || s.status === "idle") throw Error("当前轮已结束，请重新确认发送");
        if (d.waitingForDispatch && (!dispatch.internalBusy(s) || d.internalDispatch || list.length || box.paused))
          throw Error("内部核验或待发状态已变化，请重新确认发送");
        if (list.length >= 20) throw Error("最多 20 条待发消息");
        const attachmentIds = d.attachmentIds || [];
        validate(d.text, attachmentIds, d.confirmedReading);
        j.attachments(s, attachmentIds);
        const attachments = attachmentIds.map((fid) => j.file(s, fid, "claim"));
        id = randomUUID();
        const next = {
          text: d.text,
          ...(d.internalDispatch ? { internalDispatch: true } : {}),
          ...(d.waitingForDispatch ? { waitingForDispatch: true } : {}),
          paneLocation: paneLocation(d.paneLocation),
          attachmentIds,
          attachments,
          quote: quote(j, s, d.quote),
          ...(d.confirmedReading !== undefined ? { confirmedReading: d.confirmedReading } : {}),
          clientOperationId: id,
        };
        list.push(next);
        host.pages?.queued(s, d.clientOperationId, id);
        clearMatching(s, next);
        break;
      }
      case "move":
        if (!Number.isInteger(d.to) || d.to < 0 || d.to >= list.length) throw Error("目标位置无效");
        if (item.waitingForDispatch || list[d.to].waitingForDispatch) throw Error("不能更改已受理消息的位置");
        list.splice(index, 1);
        list.splice(d.to, 0, item);
        break;
      case "edit":
        validate(d.text, item.attachmentIds);
        host.pages?.detached(s, d.id);
        item.text = d.text;
        delete item.internalDispatch;
        break;
      case "remove":
        host.pages?.detached(s, d.id);
        list.splice(index, 1);
        break;
      case "clear":
        for (const queued of list.splice(list[0]?.waitingForDispatch ? 1 : 0))
          host.pages?.detached(s, queued.clientOperationId);
        break;
      case "pause":
        box.paused = "已暂停";
        break;
      case "once":
      case "resume":
        if (!list.length) throw Error("没有待发项");
        if (d.action === "once" && s.status !== "idle") throw Error("请等待当前轮完成");
        box.paused = "";
        box.once = d.action === "once";
        break;
      default:
        throw Error("未知队列操作");
    }
    box.version = randomUUID();
    if (!list.length) delete s.outbox;
    const receipt = { sessionId: s.sessionId, queuedId: id };
    j.operation(s, d.clientOperationId, hash, receipt);
    j.update(s);
    return receipt;
  });
  if (["add", "edit"].includes(d.action) && !d.internalDispatch) host.memory?.spoken(s);
  if (["resume", "once"].includes(d.action)) host.advance(s);
  return result;
}
function ready(s) {
  return !!s.outbox?.items.length && !s.outbox.paused;
}
// 真人消息按原顺序优先。队列暂停不妨碍独立的后台交接。
async function advance(host, s, bot) {
  if (s.status !== "idle" || s.archived || s.deliveryOp) return;
  if (!ready(s)) return advanceReport(host, s, bot);
  const box = s.outbox;
  const [head] = box.items;
  const version = box.version;
  let checking = 0;
  try {
    // 原始索引和入队时保存的摘要必须相符。保留附件序号，避免把文件名或路径写进错误。
    for (const [i, id] of head.attachmentIds.entries()) {
      checking = i + 1;
      host.j.file(s, id, "read", head.attachments[i]?.sha256 ?? null);
    }
    checking = 0;
    await host.send(s, head, bot, true);
  } catch (error) {
    // 事务可能已取走队首，或准备期间队列已改变。此时由原行的回执或新状态负责。
    const current = s.outbox;
    const item = current?.items[0];
    if (!item || current.version !== version || item.clientOperationId !== head.clientOperationId) return;
    const issue = error?.attachmentIssue;
    item.failure = checking
      ? {
          attachment: checking,
          reason: ["missing", "changed", "unverified"].includes(issue) ? issue : "unavailable",
        }
      : { reason: "prepare" };
    current.paused ||= "已暂停";
    current.version = randomUUID();
    host.j.update(s);
    if (s.reportQueue?.length) host.advance(s);
  }
}
// 与普通轮次分开登记，绝不改写主轮回执。进入调用区间后失败不降级为下一轮。
async function steer(host, s, d, quote, bot) {
  const j = host.j,
    live = host.live.get(s.sessionId);
  const queued = d.id ? s.outbox?.items.find((x) => x.clientOperationId === d.id) : undefined;
  const hash = digest(["steer", d.turnId, d.id, d.text, d.quote, d.attachmentIds, d.confirmedReading]);
  const prev = j.operation(s, d.clientOperationId, hash);
  if (prev) return prev;
  if (d.id && (!queued || d.version !== s.outbox.version)) throw Error("队列已变化");
  if (s.outbox?.items[0]?.waitingForDispatch) {
    if (!queued?.waitingForDispatch || !d.forceInterrupt || d.internalDispatch ||
        !live?.active() || !dispatch.internalBusy(s) || d.turnId !== s.turnId || s.outbox.paused)
      throw Error("核验状态已变化，请核对已受理的消息");
  }
  const isNativeSteerable = () =>
    !d.forceInterrupt &&
    Boolean(
      live?.active() &&
        s.status === "replying" &&
        s.turnId === d.turnId &&
        s.canSteer &&
        live.adapter.canSteer?.() &&
        !s.steerOp,
    );
  // Codex 首轮 turn/start 刚发出尚未回包时微等片刻，避免刚发消息紧接着插话被误判为杀进程重连。
  if (
    !isNativeSteerable() &&
    !d.forceInterrupt &&
    live?.active() &&
    live.adapter.codex &&
    s.status === "replying" &&
    s.turnId === d.turnId &&
    !s.steerOp
  ) {
    const deadline = Date.now() + 600;
    while (!isNativeSteerable() && Date.now() < deadline && live.active() && s.turnId === d.turnId) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }
  const nativeSteerable = isNativeSteerable();
  if (!nativeSteerable) {
    // 若客户端不支持原生轮内插话（或调用方强制打断）且允许中断重发，则安全停轮后立即投递此条消息（保留其余队列）。
    if ((d.fallbackInterrupt || d.forceInterrupt) && s.status !== "idle" && s.turnId === d.turnId) {
      const item = queued || d;
      const ids = item.attachmentIds || [];
      validate(item.text, ids, item.confirmedReading);
      if (queued) for (const [i, id] of ids.entries())
        j.file(s, id, "read", item.attachments[i]?.sha256 ?? null);
      const citation = quote(j, s, item.quote);
      // 若上一条消息在 AI 尚未产生任何回复或工具输出前就被紧接着打断补充，
      // 自动携带上一条正文与附图一并交给模型，避免第一条及截图丢失。
      let carryover = null;
      const hadOutput = Boolean(live?.lastAnswer || live?.pending || live?.items?.size);
      if (!d.internalDispatch && !hadOutput && s.deliveryOp) {
        const prevReceipt = j.receipt(s, s.deliveryOp);
        if (prevReceipt?.turnId === s.turnId && prevReceipt.messageId) {
          const row = j.db
            .prepare("SELECT data FROM messages WHERE session=? AND id=?")
            .get(s.sessionId, prevReceipt.messageId);
          if (row) {
            const prevMsg = JSON.parse(row.data);
            if (prevMsg.type === "user" && !prevMsg.synthetic && !prevMsg.internalDispatch && !prevMsg.dispatch) {
              const prevAttachmentIds = Array.isArray(prevMsg.attachments)
                ? prevMsg.attachments.map((f) => f?.id).filter((id) => typeof id === "string")
                : [];
              const prevEntry = {
                text: typeof prevMsg.text === "string" ? prevMsg.text : "",
                reading: typeof prevMsg.reading === "string" ? prevMsg.reading : undefined,
                quote: prevMsg.quote,
                paneLocation: paneLocation(prevMsg.paneLocation),
                attachmentIds: prevAttachmentIds,
              };
              const priorChain = Array.isArray(live?.carryover) ? live.carryover : [];
              carryover = [...priorChain, prevEntry];
            }
          }
        }
      }
      const payload = {
        text: item.text,
        paneLocation: paneLocation(item.paneLocation),
        attachmentIds: ids,
        quote: citation,
        ...(item.confirmedReading !== undefined ? { confirmedReading: item.confirmedReading } : {}),
        clientOperationId: queued ? d.id : d.clientOperationId,
        ...(queued && d.clientOperationId !== d.id ? { steerIntent: { id: d.clientOperationId, hash } } : {}),
        bypassOutbox: true,
        replacingTurn: true,
        ...(carryover ? { carryover } : {}),
        ...(d.internalDispatch || item.internalDispatch ? { internalDispatch: true } : {}),
      };
      if (!queued && !d.internalDispatch) host.memory?.spoken(s);
      if (live && !live.closed) {
        await live.interruptForSteer({ mergedIntoNext: Boolean(carryover) });
      }
      try {
        return await host.send(s, payload, bot, !!queued);
      } catch (error) {
        if (s.status !== "idle" || (queued && s.outbox?.items.includes(queued))) {
          j.transaction(() => {
            if (queued) hold(s, "未能立即投递，请确认后继续");
            s.status = "idle";
            j.update(s);
          });
        }
        throw error;
      }
    }
    throw Error("当前轮无法插话，未发送");
  }
  const item = queued || d,
    ids = item.attachmentIds || [],
    citation = quote(j, s, item.quote);
  validate(item.text, ids, item.confirmedReading);
  const files = j.attachments(s, ids);
  for (const id of ids) j.file(s, id, "read");
  const readingBlock = item.confirmedReading
    ? item.confirmedReading + (item.text?.trim() ? "\n\n## 补充要求\n\n" + item.text.trim() : "")
    : item.text;
  const position = !d.internalDispatch && !d.decisionAnswer ? paneLocation(item.paneLocation) : undefined;
  const body =
    paneBlock(position) +
    (citation ? "引用会话消息：\n> " + citation.text.replaceAll("\n", "\n> ") + "\n\n" : "") +
    readingBlock +
    files
      .filter((f) => !f.image)
      .map((f) => "\n本机附件 " + JSON.stringify(f.name) + " " + f.path)
      .join("");
  live.flush();
  live.last = null;
  j.transaction(() => {
    if (queued) {
      host.pages?.detached(s, d.id);
      take(s, d.id);
    }
    else clearMatching(s, { ...d, attachmentIds: ids, quote: citation });
    const human = !d.internalDispatch && !item.internalDispatch;
    if (s.dispatchTurn && human) s.dispatchTurn.human = true;
    s.steerOp = d.clientOperationId;
    const row = j.message(s, {
      type: "user",
      text: item.text,
      ...(position ? { paneLocation: position } : {}),
      ...(item.confirmedReading !== undefined ? { reading: item.confirmedReading } : {}),
      attachments: ids.map((id) => j.file(s, id, "claim")),
      quote: citation,
      steer: true,
      internalDispatch: !!(d.internalDispatch || item.internalDispatch),
      clientOperationId: d.clientOperationId,
      delivery: "dispatching",
    });
    j.operation(s, d.clientOperationId, hash, {
      sessionId: s.sessionId,
      turnId: s.turnId,
      messageId: row.id,
      delivery: "dispatching",
      steer: true,
    });
    if (human) {
      // 有的客户端在插话后复用消息键。保留已落盘的内部往返，下一段从新消息开始。
      live.paneOrigin = row.id;
      live.lastAnswer = null;
      for (const key of live.items?.keys() ?? []) if (key.startsWith("text:")) live.items.delete(key);
      const revision = host.memory?.candidateRevision(s, item.text);
      live.memoryCandidate = revision ? { user: row.id, revision } : undefined;
    }
    j.update(s);
  });
  if (!queued && !d.internalDispatch) host.memory?.spoken(s);
  try {
    await timeout(live.adapter.steer(body, files, d.clientOperationId), 8000);
    if (s.steerOp === d.clientOperationId) return j.delivery(s, "dispatching", "completed", "steerOp");
  } catch {
    if (s.steerOp === d.clientOperationId) {
      hold(s, "插话结果未知，请先核对");
      return j.delivery(s, "dispatching", "unknown", "steerOp");
    }
  }
  return j.receipt(s, d.clientOperationId);
}
module.exports = {
  ready,
  change,
  advance,
  steer,
  hold,
  take,
  enqueueReport,
  takeReport,
  purgeReportsForSession,
  advanceReport,
};
