const { discoverAgents } = require("./agent-discovery.cjs");
const { getRuntimeCredentials } = require("./config.cjs");
const { probeMcpReadiness } = require("./mcp-readiness.cjs");
const codex = require("./codex-registration.cjs");
const dsh = require("./dsh-registration.cjs");
const antigravity = require("./antigravity-registration.cjs");
const { inspectJsonAgent, setJsonAgent } = require("./json-agent-registration.cjs");

function createAgentConnections(projectRoot, options = {}) {
  const discover = options.discover ?? discoverAgents;
  const credentials = options.credentials ?? (() => getRuntimeCredentials({ agentOnly: true }));
  const probe = options.probe ?? probeMcpReadiness;
  const adapters = {
    codex: {
      inspect: (c, cli) => codex.inspectCodexRegistration(projectRoot, cli, c),
      enable: cli => codex.registerWithCodex(projectRoot, cli),
      disable: cli => codex.unregisterFromCodex(projectRoot, cli),
    },
    dsh: { inspect: dsh.inspectDshRegistration, enable: dsh.registerWithDsh, disable: dsh.unregisterFromDsh },
    antigravity: { inspect: antigravity.inspectAntigravityRegistration, enable: antigravity.registerWithAntigravity,
      disable: antigravity.unregisterFromAntigravity },
  };

  async function inspect(agent, context) {
    const { name, id, source, evidence, config } = agent;
    const base = { name, id, source, evidence, config };
    if (agent.format === "stdio" && !agent.command) return { ...base, kind: "blocked", hint: "未找到本机 Node.js，无法启动 DashBear 的 MCP 转接程序。" };
    if (agent.format && !config) return { ...base, kind: "blocked", hint: "客户端配置目录无效，请核对后重新检测。" };
    if (id === "codex" && (!agent.cli || process.env.DASHBEAR_AUTO_REGISTER_CODEX === "0")) {
      return { ...base, kind: "blocked", hint: "请安装或启用 Codex CLI，再重新检测。" };
    }
    try {
      const result = agent.format ? await inspectJsonAgent(agent, context) : await adapters[id].inspect(context, agent.cli);
      if (result.foreign || result.blocked) {
        return { ...base, kind: "blocked", hint: result.blocked || "存在手动维护的同名条目，请在客户端处理。" };
      }
      return { ...base, kind: "switch", registered: result.registered, needsHeader: result.needsHeader };
    } catch {
      return { ...base, kind: "blocked", hint: "无法读取当前配置，请检查文件权限或客户端命令后重试。" };
    }
  }

  async function scan() {
    const auth = await credentials();
    // One independent protocol check for this endpoint. A client configuration is not a live session.
    const [found, connectivity] = await Promise.all([discover(), probe(auth.endpoint, auth.token)]);
    const agents = await Promise.all(found.map(agent => inspect(agent, { ...auth, connectivity })));
    return { agents, connectivity, checkedAt: new Date().toISOString() };
  }

  async function setEnabled(id, enabled) {
    if (typeof enabled !== "boolean") throw Error("开启状态无效。");
    const agent = (await discover()).find(item => item.id === id);
    if (!agent) throw Error("未发现该客户端，请重新检测。");
    const auth = await credentials();
    const before = await inspect(agent, { ...auth, connectivity: { ready: false } });
    if (before.kind !== "switch") throw Error(before.hint);
    if (before.registered === enabled && !before.needsHeader) return;
    const result = agent.format
      ? await setJsonAgent(agent, enabled, auth, options.ensure)
      : await adapters[id][enabled ? "enable" : "disable"](agent.cli);
    if (result.registered !== enabled || result.foreign || result.blocked || result.needsHeader) {
      throw Error("客户端没有确认变更，请检查配置后重试。");
    }
    if (enabled && result.envUpdated === false) return "已登记，请为客户端设置 DASHBEAR_KERNEL_TOKEN 并重启。";
    if (id === "claude-desktop") return "请完全退出并重启 Claude Desktop，以更新工具列表。";
    if (id === "alma") return "请在 Alma 中刷新 MCP 服务或重启 Alma。";
    if (id === "windsurf") return "请在 Cascade 中刷新 MCP 服务。若刚设置环境变量，请重启 Windsurf。";
  }
  return { scan, setEnabled };
}
module.exports = { createAgentConnections };
