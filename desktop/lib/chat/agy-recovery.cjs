// Antigravity 可能把错误单独当作正文发送，随后仍返回 end_turn。
const invalidArgument = "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.";
const agyTextErrorPattern = /^⚠\s+([A-Z][A-Z0-9_]{2,})\s+\(code\s+([45]\d{2})\)(?::\s+[^\r\n]+)?$/;

function parseAgyTextError(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed || /[\r\n]/.test(trimmed)) return;
  const match = agyTextErrorPattern.exec(trimmed);
  if (!match) return;
  return { message: trimmed, status: match[1], code: Number(match[2]) };
}

function rejectedAgyThread(journal, session) {
  if (session.provider !== "agy" || !session.nativeId || !session.turnId || session.status !== "idle") return;
  const [last, previous] = journal.db.prepare(
    "SELECT data FROM messages WHERE session=? ORDER BY rowid DESC LIMIT 2",
  ).all(session.sessionId).map(row => JSON.parse(row.data));
  if (!last || last.turnId !== session.turnId || last.inherited) return;
  // 兼容旧版把完整错误行记为成功回复的情况，普通解释与工具结果不触发重建。
  if (last.type === "assistant" && last.settled && last.text?.trim() === invalidArgument) return session.nativeId;
  if (last.type === "notice" && last.recovery === "invalid_request" &&
      previous?.type === "error" && previous.turnId === last.turnId) return session.nativeId;
}

function acceptAgyThread(journal, session, connection, id) {
  const previous = connection.repairFrom;
  if (typeof id !== "string" || !id.trim() || id === previous || session.nativeId !== previous || session.provider !== "agy") {
    throw Error("Antigravity 未返回独立的新会话，消息未投递。");
  }
  delete connection.nativeId;
  delete connection.repairFrom;
  session.pendingHandoff = { ...session.pendingHandoff, recovery: "agy", fromNativeId: previous };
  session.usage = null;
  delete session.checkpoint;
  delete session.nativePrefixVersion;
  delete session.deliveredMemory;
  delete session.deliveredSystemVersion;
  delete session.deliveredSoulKey;
  delete session.deliveredPolicyKey;
  delete session.deliveredExpertsHash;
  delete session.deliveredLinksHash;
  delete session.deliveredManifestHash;
  delete session.deliveredLabelsHash;
  journal.message(session, {
    type: "notice",
    text: "已用原模型重建 Antigravity 上下文。保留本地记录，以历史摘要接续，未重发上一轮。",
  });
}

module.exports = { invalidArgument, parseAgyTextError, rejectedAgyThread, acceptAgyThread };
