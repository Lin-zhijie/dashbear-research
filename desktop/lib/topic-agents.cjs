// 仅供旧 Node 调用方兼容。Electron 的读写通过内核管理通道完成。
const { MAX_CONTENT_CHARS, readTopicAgents, writeTopicAgents, topicAgentsPath, contentHash } =
  require("../../shared/agent-attachments.cjs");
module.exports = { MAX_CONTENT_CHARS, readTopicAgents, writeTopicAgents, topicAgentsPath, contentHash };
