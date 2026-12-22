// 会话批注独立于普通引用和课题阅读批注。只信本会话日志和附件索引，
// 绝不把请求携带的文件名、路径或图片字节解释为来源证明。
function checkedNotes(j, s, input, ids, verify = false) {
  if (input == null || (Array.isArray(input) && !input.length)) return;
  if (!Array.isArray(input) || input.length > 8) throw Error("一次最多发送 8 条批注");
  const seen = new Set();
  return input.map((n) => {
    if (
      !n ||
      (typeof n.messageId !== "string" && !(n.kind === "image" && n.messageId === undefined)) ||
      typeof n.comment !== "string" ||
      !n.comment.trim() ||
      n.comment.length > 2000
    )
      throw Error("请填写有效的批注意见");
    // 本次随稿上传的原图只按本条附件列表解析，不允许仅凭文件标识引用其它缓存。
    const row =
      n.messageId === undefined
        ? null
        : j.db.prepare("SELECT data FROM messages WHERE session=? AND id=?").get(s.sessionId, n.messageId);
    if (n.messageId !== undefined && !row) throw Error("批注来源不属于当前会话");
    const m = row && JSON.parse(row.data);
    const base = { messageId: n.messageId, comment: n.comment };
    if (n.kind === "text") {
      if (
        !["user", "assistant"].includes(m.type) ||
        !Number.isSafeInteger(n.start) ||
        n.start < 0 ||
        typeof n.text !== "string" ||
        !n.text.trim() ||
        n.text.length > 8000 ||
        m.text.slice(n.start, n.start + n.text.length) !== n.text
      )
        throw Error("批注选文与原消息不一致，请重新选择");
      return { ...base, kind: "text", start: n.start, text: n.text };
    }
    const file = m
      ? m.attachments?.find((f) => f.id === n.source?.id)
      : Array.isArray(ids) && ids.includes(n.source?.id)
        ? j.file(s, n.source.id)
        : null;
    if (
      n.kind !== "image" ||
      (m && !["user", "media"].includes(m.type)) ||
      !file ||
      !/^image\/(png|jpeg|webp|gif)$/.test(file.mime) ||
      !file.sha256 ||
      file.sha256 !== n.source.sha256 ||
      ![n.x, n.y].every((x) => Number.isFinite(x) && x >= 0 && x <= 1)
    )
      throw Error("图片批注来源或标记位置无效");
    let box;
    if (n.box !== undefined) {
      const { width, height } = n.box || {};
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0 ||
        width > 1 - n.x ||
        height > 1 - n.y
      )
        throw Error("批注框超出图片");
      box = { width, height };
    }
    if (typeof n.marked?.id !== "string") throw Error("缺少批注附图");
    const marked = j.file(s, n.marked.id);
    if (
      marked.id === file.id ||
      seen.has(marked.id) ||
      marked.mime !== "image/png" ||
      !marked.sha256 ||
      marked.sha256 !== n.marked.sha256
    )
      throw Error("批注附图不匹配");
    seen.add(marked.id);
    // 输入时只验证索引。用户明确发送时复核消息原件，附图由投递端读取并校验。
    if (verify) j.file(s, file.id, "read", file.sha256);
    return { ...base, kind: "image", source: file, x: n.x, y: n.y, box, marked };
  });
}
function notesPrompt(notes) {
  if (!notes) return "";
  return notes
    .map((n, i) => {
      const target =
        n.kind === "text"
          ? "原文（从第 " + (n.start + 1) + " 个 UTF-16 单元开始）\n> " + n.text.replaceAll("\n", "\n> ")
          : "图片 " +
            JSON.stringify(n.source.name) +
            "（左上为原点，向右 " +
            (100 * n.x).toFixed(2) +
            "%，向下 " +
            (100 * n.y).toFixed(2) +
            "%" +
            (n.box
              ? "，框宽 " + (100 * n.box.width).toFixed(2) + "%，高 " + (100 * n.box.height).toFixed(2) + "%"
              : "") +
            "），见附图 " +
            n.marked.name;
      return (
        "【会话批注 " +
        (i + 1) +
        (n.messageId ? " · 消息 " + n.messageId : " · 本条附件") +
        "】\n" +
        target +
        "\n我的批注：" +
        n.comment +
        "\n\n"
      );
    })
    .join("");
}
module.exports = { checkedNotes, notesPrompt };
