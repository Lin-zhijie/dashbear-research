// 页面只提供有界的数据。身份与收件人以宿主会话为准，插件永远不能直接发送消息。
const { createHash } = require("node:crypto");
function checked(value, max, optional = false) {
  if (optional && (value == null || value === "")) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw Error("请重新选择当前页面的材料");
  return value.trim();
}
function context(page, c) {
  if (!/^(tasks|files|plugin:[\w.-]{1,150})$/.test(checked(page, 160))) throw Error("页面不可用");
  const path = checked(c?.path, 2048, true)?.replaceAll("\\", "/");
  if (path && (/^(?:\/|[a-z]:)/i.test(path) || path.split("/").includes("..")))
    throw Error("只能引用课题内的材料");
  const runId = checked(c?.runId, 140, true);
  if (runId && (page !== "tasks" || !/^run_[a-zA-Z0-9_-]+$/.test(runId))) throw Error("无效任务引用");
  return {
    key: checked(c?.key, 2048), title: checked(c.title, 512), path, runId,
    revision: checked(c.revision, 160, true), detail: checked(c.detail, 1200, true),
    selection: checked(c.selection, 12000, true), dirty: c.dirty === true,
  };
}
function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function prompt(c, kind, text) {
  const data = { 标题: c.title, 对象: c.key, 课题内路径: c.path, 任务: c.runId, 版本: c.revision,
    说明: c.detail, 选区: c.selection, 未保存: c.dirty || undefined };
  if (kind === "consult") {
    return [
      "【本轮为事实咨询】请仅核实并回答下列问题，不要修改文件、不要转询或派工。",
      "【引用对象】" + JSON.stringify(data),
      "咨询问题：", text,
    ].filter(Boolean).join("\n");
  }
  if (kind === "dispatch") {
    return [
      "【本轮为派发给你的独立执行任务】请直接处理下列任务并按执行者职责交付。",
      "【关联对象】" + JSON.stringify(data),
      "任务要求：", text,
    ].filter(Boolean).join("\n");
  }
  return [
    "【页面提问】研究者正在当前页面针对以下对象提问（标明未保存时磁盘可能不同）。",
    "【页面引用】" + JSON.stringify(data),
    "本轮要求：", text,
  ].filter(Boolean).join("\n");
}
module.exports = { context, checked, fingerprint, prompt };
