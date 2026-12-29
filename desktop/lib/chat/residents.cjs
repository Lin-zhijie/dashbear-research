// 常驻是专业插件页的会话用途。文件页与任务页不设常驻 AI；独立执行会话、旁问和分支都不继承接待职责。
const { defaultPermissionFor } = require("./codex-permissions.cjs");

function pageRole(pageId) {
  if (typeof pageId !== "string" || !pageId.startsWith("plugin:")) return;
  const id = pageId.slice(7);
  if (id && id !== "general" && id !== "core") return id;
}

function receiver(s) {
  return s.role === "home" ||
    (s.role === "subchat" && !!s.residentPage && !!s.roleId && pageRole(s.residentPage) === s.roleId);
}

// 唯一写入 residentPage 的入口。复用已有快照时不唤醒模型，插件停用后仍能回看。
async function open(host, bot, { topicId, pageId }) {
  const roleId = pageRole(pageId);
  if (bot.topicId !== topicId || !roleId) throw Error("无效的常驻页面");
  const { j } = host;
  const roles = await host.roles.list(true);
  if (host.closed) throw Error("聊天宿主已退出");
  return j.transaction(() => {
    const previous = j.db
      .prepare("SELECT id FROM sessions WHERE topic=? AND json_extract(data,'$.residentPage')=?")
      .get(topicId, pageId);
    const home = j.session({ topicId, sessionId: bot.homeChatId });
    if (previous) {
      const s = j.session({ topicId, sessionId: previous.id });
      if (s.cwd !== home.cwd || s.role !== "subchat" || !receiver(s) || s.roleId !== roleId)
        throw Error("页面与原常驻身份不匹配");
      return j.public(s);
    }
    const role = roles.find((item) => item.id === roleId);
    if (!role?.available || !role.pluginRoot)
      throw Error(role?.reason || "当前页面没有可用的常驻专家");
    const resolved = require("./model-policy.cjs").resolveSelection(host.policy, { roleId, topicBot: bot });
    const { permission, workMode } = bot;
    const s = j.create(topicId, home.cwd, role.name, {
      ...resolved,
      permission:
        resolved.provider === bot.provider && permission
          ? permission
          : defaultPermissionFor(resolved.provider),
      workMode: resolved.provider === bot.provider ? workMode : undefined,
      ...host.roles.snapshot(role),
      residentPage: pageId,
      linkedRuns: [],
    });
    j.update(s);
    return j.public(s);
  });
}

module.exports = { open, receiver };
