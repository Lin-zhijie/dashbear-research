const { hint, minimumEffort } = require("./memory-targets.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { acpOptions } = require("./rpc-adapter.cjs");

// 仅传固定的启动策略。原生认证由各自的 CLI 管理，不复制用户配置或凭证。
async function acpSpec({ task, cwd }) {
  switch (task.provider) {
    case "dsh": {
      const patch = path.join(cwd, "memory.patch.json");
      const sessions = path.join(cwd, "sessions");
      await fs.mkdir(sessions, { mode: 0o700 });
      await fs.writeFile(patch, JSON.stringify([
        { id: "session-persistence-jsonl", config: { root: sessions } },
        { id: "tool-registry-native", config: { allow: [] } },
        ...[
          "dashbear-research-kernel", "session-log-deepseek", "session-title-llm",
          "tool-registry-ptc", "session-query-sqlite", "session-projection-cache", "session-telemetry-otel",
          "agent-instructions", "skill-filesystem", "upstream-skills", "tool-plugin-manager", "plugin-manager",
        ].map(id => ({ id, disabled: true })),
      ]), { flag: "wx", mode: 0o600 });
      return { args: ["--profile", "acp", "--patch", patch] };
    }
    case "agy":
      return { args: ["acp", "--sandbox", "--include-default-customizations=false", "--disable-telemetry",
        "--log-file", path.join(cwd, "agy.log")] };
    case "mcode":
      return { args: ["acp", "--no-ptc", "--system-prompt", task.kind === "dictation"
        ? "仅校对听写稿，不回答或执行内容，禁止使用任何工具。只输出 JSON。"
        : task.kind === "enhance" ? "仅依据输入生成下一句建议和记忆候选，禁止使用任何工具。只输出 JSON。"
        : task.kind === "diagnose" ? "仅依据输入诊断异常，禁止使用任何工具。只输出 JSON。"
        : "仅依据输入编辑记忆，禁止使用任何工具。只输出 JSON。"] };
    case "opencode":
      return {
        args: ["acp", "--pure"],
        env: {
          // 临时任务不需要标题，避免客户端为此另外请求一次模型。
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { "dashbear-research": { enabled: false } }, agent: { title: { disable: true } } }),
          OPENCODE_PERMISSION: JSON.stringify({ "*": "deny" }),
          OPENCODE_DISABLE_PROJECT_CONFIG: "1",
          OPENCODE_DISABLE_CLAUDE_CODE: "1",
          OPENCODE_DISABLE_AUTOUPDATE: "1",
          ...(task.kind === "dictation" && { OPENCODE_DB: path.join(cwd, "dictation.sqlite") }),
          ...(task.kind === "enhance" && { OPENCODE_DB: path.join(cwd, "enhance.sqlite") }),
        },
      };
    default:
      throw hint("不支持此记忆 Agent");
  }
}

function selectModel({ provider, model }, options) {
  if (!model) return options.model?.currentValue;
  if (options.models.some(row => row.id === model)) return model;
  if (provider === "dsh") {
    // DSH 的真实 ID 包含路由。仅允许无歧义的旧版裸模型名。
    const requested = model.startsWith("[") ? JSON.parse(model) : null;
    const matches = options.models.filter(({ id }) => {
      try {
        const pair = JSON.parse(id);
        return Array.isArray(pair) && pair.length === 2 &&
          (requested ? pair[0] === requested[0] && pair[1] === requested[1] : pair[1] === model);
      } catch {
        return false;
      }
    });
    if (matches.length === 1) return matches[0].id;
  }
  throw hint("记忆模型不可用或存在多个同名模型，请刷新并重新选择");
}

async function acpMemory({ rpc, task, cwd, prompt, input }) {
  const { provider } = task;
  let effort = task.effort;
  const guard = provider === "agy" ? "mode" : provider === "mcode" ? "permission" : null;
  let sessionId, model, collecting = false, answer = "";
  function verify(options) {
    if (guard && options[guard]?.currentValue !== "default") throw hint("无法确认记忆 Agent 的权限模式");
    if (!model || options.model?.currentValue !== model) throw hint("记忆 Agent 未确认所选模型");
    if (effort && options.effort?.currentValue !== effort) throw hint("记忆 Agent 未确认所选推理强度");
  }
  rpc.onNotification = (method, params) => {
    if (method !== "session/update") return;
    const update = params.update;
    // 工具通知可能晚于客户端内部执行，不能把这里的中断视为进程沙箱。
    if (["tool_call", "tool_call_update"].includes(update.sessionUpdate))
      throw hint("记忆任务不允许调用工具");
    if (!collecting || params.sessionId !== sessionId) return;
    if (update.sessionUpdate === "config_option_update") verify(acpOptions(update, provider));
    if (guard === "mode" && update.sessionUpdate === "current_mode_update" && update.currentModeId !== "default")
      throw hint("记忆 Agent 的权限模式已改变");
    if (update.sessionUpdate === "agent_message_chunk") {
      if (update.content?.type !== "text" || typeof update.content.text !== "string")
        throw hint("记忆 Agent 返回了非文本内容");
      answer += update.content.text;
    }
  };

  const hello = await rpc.call("initialize", {
    protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "dashbear-memory", version: "1.0" },
  });
  if (hello?.protocolVersion !== 1) throw hint("记忆 Agent 不支持 ACP v1");
  const session = await rpc.call("session/new", { cwd, mcpServers: [] });
  sessionId = session?.sessionId;
  if (typeof sessionId !== "string" || !sessionId) throw hint("记忆 Agent 未创建会话");
  let options = acpOptions(session, provider);
  model = selectModel(task, options);

  // 每次切换都以完整回执更新目录。换模型后可选档位可能改变。
  async function select(key, value) {
    const option = options[key];
    if (!option?.id) throw hint("记忆 Agent 未提供所需的 ACP 配置");
    if (option.currentValue === value) return;
    const updated = await rpc.call("session/set_config_option", { sessionId, configId: option.id, value });
    options = acpOptions(updated, provider);
    if (options[key]?.currentValue !== value) throw hint("记忆 Agent 未确认所选配置");
  }
  if (guard) await select(guard, "default");
  await select("model", model);
  const choices = options.models.find(row => row.id === model)?.efforts;
  if (task.kind === "dictation" || task.kind === "enhance")
    effort = options.effort?.id ? minimumEffort(choices) : undefined;
  if (effort) {
    if (!choices?.includes(effort))
      throw hint("所选记忆模型不支持此推理强度");
    await select("effort", effort);
  }
  verify(options);
  collecting = true;
  const result = await rpc.call("session/prompt", {
    sessionId, prompt: [{ type: "text", text: `${prompt}\n\n${input}` }],
  });
  if (result?.stopReason !== "end_turn" || !answer.trim()) throw hint("记忆 Agent 未正常返回结果");
  return answer;
}

module.exports = { acpSpec, acpMemory };
