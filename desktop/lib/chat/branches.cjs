// 来源由宿主从投影推导。原生复制失败不换路线，允许用户重新确认公开文本副本。
const { randomUUID } = require("node:crypto");
const { emptyDraft } = require("./journal.cjs");
function plan(j, s, d, copying = false) {
  if (s.status !== "idle" || s.archived || s.role === "worker")
    throw Error("请先停止或等待当前轮结束，恢复可写会话");
  // 先定位原消息。边界和尾部资格留在 SQLite 中核验，不把锚点之后的正文传回宿主。
  const id = s.sessionId;
  const row = j.db.prepare("SELECT rowid,data FROM messages WHERE session=? AND id=?").get(id, d.messageId);
  const floor =
    j.db
      .prepare(
        `SELECT rowid FROM messages WHERE session=? AND
    (json_extract(data,'$.boundary')=1 OR (json_extract(data,'$.type')='notice' AND
    json_extract(data,'$.text')='已清空模型上下文，以上记录仅供查阅')) ORDER BY rowid DESC LIMIT 1`,
      )
      .get(id)?.rowid || 0;
  if (!row || row.rowid <= floor) throw Error("消息不存在或在清空边界之前");
  const anchor = JSON.parse(row.data),
    rewind = anchor.type === "user";
  if (anchor.steer) throw Error("轮内插话不能作为开轮回退点");
  if (
    !rewind &&
    (anchor.type !== "assistant" ||
      anchor.settled === false ||
      !anchor.turnId ||
      j.db
        .prepare(
          `SELECT 1 FROM messages WHERE session=? AND rowid>? AND json_extract(data,'$.turnId')=? AND
        (json_extract(data,'$.type') IN ('assistant','error') OR (json_extract(data,'$.type')='notice' AND
        (instr(json_extract(data,'$.text'),'连接已结束') OR instr(json_extract(data,'$.text'),'连接中断')))) LIMIT 1`,
        )
        .get(id, row.rowid, anchor.turnId))
  )
    throw Error("只可从已结束的助手轮末分支");

  // 打开确认框仅累计轮数、附件数和截断标记。实际创建才保留需复制的行，
  // 排除子代理、请求、工具和媒体，原用户消息在回退时只进入草稿。
  const prefix = [];
  let history = "",
    count = 0,
    turn = Number(rewind),
    attachments = 0,
    hasUser = false;
  const rows = j.db.prepare(`SELECT data FROM messages WHERE session=? AND rowid>? AND rowid<=?
    AND json_extract(data,'$.type') IN ('user','assistant') ORDER BY rowid`);
  for (const record of rows.iterate(id, floor, row.rowid - Number(rewind))) {
    const m = JSON.parse(record.data);
    if (["unknown", "dismissed", "stored"].includes(m.delivery)) continue;
    if (m.type === "user" && !m.steer) {
      turn++;
      if (m.turnId === anchor.turnId) hasUser = true;
    }
    const omitted = !!(m.omitted || m.reading || m.notes?.length || m.attachments?.length);
    if (omitted) attachments++;
    const line =
      (count ? "\n" : "") +
      (m.type === "user" ? "用户" : "助手") +
      "：" +
      (m.quote ? "【引用 " + m.quote.text + "】" : "") +
      m.text +
      (omitted ? " [未携带附件或批注]" : "");
    count += line.length;
    if (copying) {
      history = (history + line).slice(-32000);
      prefix.push(m);
    }
  }
  if (!rewind && !hasUser) throw Error("只可从已结束的助手轮末分支");
  const tip = !j.db
    .prepare(
      "SELECT 1 FROM messages WHERE session=? AND rowid>? AND json_extract(data,'$.type')='user' LIMIT 1",
    )
    .get(id, row.rowid);
  if (d.aside && (rewind || anchor.inherited || !tip || anchor.turnId !== s.turnId))
    throw Error("旁问需要当前会话最近一次已结束的回答");
  let mode = "public";
  // 独立角色的分支不继承客户端缓存的身份、原工作目录或工具绑定。
  if (!rewind && s.nativeId && !anchor.inherited && !s.roleId && s.role!=="home") {
    if (s.nativeFork === "native" && anchor.checkpoint) mode = "native";
    if (s.nativeFork === "tip" && tip && s.turnId === anchor.turnId) mode = "tip";
  }
  const truncated = count > 32000;
  const seed = require("./message-format.cjs").branchSeed(history,truncated);
  const offer = {
    mode,
    rewind,
    truncated,
    turn,
    attachments,
    anchor: anchor.id,
  };
  return { offer, seed, prefix, anchor };
}
async function branch(host, s, d, selection) {
  const j = host.j;
  const question = d.aside ? d.question : undefined;
  if (
    d.aside &&
    (d.mode !== "public" ||
      typeof question !== "string" ||
      !question.trim() ||
      question.length > 100000 ||
      /^\s*\//.test(question))
  )
    throw Error("请填写旁问正文，不能使用命令");
  const hash = JSON.stringify(d.aside ? ["aside", d.messageId, question] : ["branch", d.messageId, d.mode]);
  const receipt = j.operation(s, d.clientOperationId, hash);
  if (receipt) return receipt;
  const { offer, seed, prefix, anchor } = plan(j, s, d, true);
  if (d.mode !== offer.mode && d.mode !== "public") throw Error("分支条件已改变，请重新确认");
  let nativeId;
  if (d.mode !== "public") {
    const adapter = host.factory(
      { ...s },
      host.dir,
      () => {},
      () => Promise.reject(Error("复制时不接受审批")),
    );
    try {
      nativeId = await adapter.fork(anchor.checkpoint);
      if (
        typeof nativeId !== "string" ||
        !nativeId.trim() ||
        nativeId === s.nativeId ||
        j.db.prepare("SELECT 1 FROM sessions WHERE json_extract(data,'$.nativeId')=?").get(nativeId)
      )
        throw Error("未获得独立原生会话");
    } finally {
      await adapter.close();
    }
  }
  if (host.closed) throw Error("宿主退出中，请核对分支状态");
  // 先原子登记派生身份、公开前缀、首问草稿及父回执。进程中断后只在子会话恢复。
  const first = randomUUID();
  const { linkedRuns, currentRunId } = require("./assignment.cjs").project(s);
  const result = j.transaction(() => {
    const title = s.role === "home" ? j.bot(s.topicId).title : s.title;
    const source = { ...offer, mode: d.mode, title, aside: !!d.aside };
    const child = j.create(
      s.topicId,
      s.cwd,
      (d.aside
        ? "旁问 · " + question.trim().slice(0, 38)
        : (offer.rewind ? "回退 · " : "分支 · ") + title
      ).slice(0, 160),
      {
        ...selection(s, {}),
        ...(s.roleId && s.role==="subchat" ? {
          roleId:s.roleId, roleName:s.roleName, iconKey:s.iconKey, roleSource:s.roleSource,
          residentDir: s.residentDir,
        } : {}),
        ...(s.role === "subchat" ? { linkedRuns, currentRunId } : {}),
        ...(d.aside && s.provider === "codex" ? { permission: "readOnly" } : {}),
        source,
        parentSessionId: s.sessionId,
        nativeId,
        ...(nativeId && s.nativeTools ? { nativeTools: true } : {}),
        seed: nativeId ? undefined : seed,
      },
    );
    const links = new Map(prefix.map((m) => [m.id, randomUUID()]));
    const quoteOf = (m) =>
      m.quote && { ...m.quote, messageId: links.get(m.quote.messageId) || m.quote.messageId };
    // 只写可读文本。审批、工具、可写附件和服务检查点不跨线。
    const write = j.db.prepare("INSERT INTO messages VALUES(?,?,?)");
    for (const m of prefix) {
      const copy = {
        type: m.type,
        id: links.get(m.id),
        turnId: m.turnId,
        createdAt: m.createdAt,
        text: m.text,
        inherited: true,
        steer: m.steer,
        quote: quoteOf(m),
        omitted: !!(m.omitted || m.reading || m.notes?.length || m.attachments?.length),
        settled: m.settled,
      };
      write.run(child.sessionId, copy.id, JSON.stringify(copy));
    }
    child.preview = prefix.at(-1)?.text.slice(-100) || "";
    if (offer.rewind) child.draft = { text: anchor.text, attachmentIds: [], quote: quoteOf(anchor) };
    if (d.aside) child.draft = { text: question, clientOperationId: first, attachmentIds: [] };
    if (
      d.slash &&
      (d.aside
        ? s.draft.text === d.command &&
          /^\/(?:b|bt|btw(?:\s.*)?)?$/s.test(d.command) &&
          !s.draft.clientOperationId &&
          !s.draft.attachmentIds.length &&
          !s.draft.notes?.length &&
          !s.draft.quote
        : !s.draft.notes?.length && s.draft.text === "/fork")
    ) {
      s.draft = emptyDraft();
      j.update(s);
    }
    j.update(child);
    const result = { sessionId: child.sessionId };
    j.operation(s, d.clientOperationId, hash, result);
    return result;
  });
  if (d.aside) {
    try {
      await host.call("sendMessage", {
        topicId: s.topicId,
        ...result,
        clientOperationId: first,
        text: question,
      });
    } catch {
      return { ...result, firstFailed: true };
    }
  }
  return result;
}
module.exports = { plan, branch };
