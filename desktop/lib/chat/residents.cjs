// 课题 Bot 的身份独立于主聊指针。历史页面会话保留原身份以继续处理未结派工。
function topicBot(s) {
  return s.role === "home" || s.role === "parallel";
}

function pageRole(pageId) {
  if (typeof pageId !== "string" || !pageId.startsWith("plugin:")) return;
  const id = pageId.slice(7);
  if (id && id !== "general" && id !== "core") return id;
}

function receiver(s) {
  return topicBot(s) ||
    (s.role === "subchat" && !!s.residentPage && !!s.roleId && pageRole(s.residentPage) === s.roleId);
}

module.exports = { receiver, topicBot };
