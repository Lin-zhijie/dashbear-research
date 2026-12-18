const { discoverAgents } = require("./agent-discovery.cjs");
const { getRuntimeCredentials } = require("./config.cjs");
const { probeMcpReadiness } = require("./mcp-readiness.cjs");
const codex = require("./codex-registration.cjs");
const dsh = require("./dsh-registration.cjs");
const antigravity = require("./antigravity-registration.cjs");
const mcode = require("./mcode-registration.cjs");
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
    mcode: { inspect: mcode.inspectMcodeRegistration },
  };

  async function inspect(agent, context) {
    const { name, id, source, evidence, config } = agent;
    const base = { name, id, source, evidence, config };
    if (agent.manual) return { ...base, kind: "manual", hint: agent.manual };
    if (id === "codex" && (!agent.cli || process.env.DASHBEAR_AUTO_REGISTER_CODEX === "0")) {
      return { ...base, kind: "blocked", hint: "请安装或启用 Codex CLI，再重新检测。" };
    }
    try {
      const result = agent.format ? await inspectJsonAgent(agent, context) : await adapters[id].inspect(context, agent.cli);
      const registered = result.registered;
      if (id === "mcode") {
        const needsHeader = registered && result.headerState !== "token";
        return { ...base, kind: "manual", registered, needsHeader,
          hint: needsHeader ? "认证信息需要更新。请重新复制片段，在 MiniMax Code 中替换后复查。"
            : registered ? "已登记。请在 MiniMax Code 的 MCP 服务页停用或移除，再点重新检测。"
            : result.manualIssue === "invalid" ? "配置无法解析，请先在 MiniMax Code 修复。"
            : result.manualIssue === "conflict" ? "已存在同名服务，请在 MiniMax Code 核对地址和传输方式。"
            : result.manualIssue === "disabled" ? "已停用。请在 MiniMax Code 的 MCP 服务页开启后重新检测。"
            : "复制含本机凭据的片段，在 MiniMax Code → MCP 服务 → JSON 中粘贴保存，再点重新检测。关闭也在客户端完成。" };
      }
      if (result.foreign || result.blocked) {
        return { ...base, kind: "blocked", hint: result.blocked || "存在手动维护的同名条目，请在客户端处理。" };
      }
      return { ...base, kind: "switch", registered };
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
    if (before.registered === enabled) return;
    const result = agent.format
      ? await setJsonAgent(agent, enabled, auth, options.ensure)
      : await adapters[id][enabled ? "enable" : "disable"](agent.cli);
    if (result.registered !== enabled || result.foreign || result.blocked) {
      throw Error("客户端没有确认变更，请检查配置后重试。");
    }
    if (enabled && result.envUpdated === false) return "已登记，请为客户端设置 DASHBEAR_KERNEL_TOKEN 并重启。";
  }
  return { scan, setEnabled };
}
module.exports = { createAgentConnections };
