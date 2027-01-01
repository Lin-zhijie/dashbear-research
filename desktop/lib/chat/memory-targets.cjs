// 只列出有后台协议适配器的客户端。
const supportedMemoryProviders = Object.freeze(["codex", "claude", "agy", "mcode", "dsh", "opencode"]);
// 主动听写与自动体验增强的工具策略不同，后者仍要求客户端能够关闭工具。
const supportedEnhancementProviders = Object.freeze(["codex", "claude", "dsh", "opencode"]);

// 只提交客户端给出的原始值。没有可识别的可选档位时，保留临时会话的原生默认值。
function minimumEffort(choices = []) {
  for (const level of ["none", "off", "disabled", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]) {
    const selected = choices.find(value => typeof value === "string" && value.toLowerCase() === level);
    if (selected) return selected;
  }
}

function validateTarget(target, required = true) {
  if (!target || typeof target !== "object" || Array.isArray(target)) throw Error("请核对后台 CLI 配置");
  const { provider, model, effort } = target;
  if (![provider, model, effort].every(value => typeof value === "string"))
    throw Error("请核对后台 CLI、模型与推理强度");
  if (!provider) {
    if (required || model || effort) throw Error("请先选择后台 Agent 使用的本机 CLI");
    return { provider, model, effort };
  }
  if (!supportedMemoryProviders.includes(provider)) throw Error("该 CLI 尚不能用于后台任务");
  // Claude 的模型通过命令行参数传递。其余值通过协议发送，保留客户端实际返回的标识。
  const token = text => text.length <= 256 && text.trim() === text && text.isWellFormed() &&
    !/[\p{Cc}\u2028\u2029]/u.test(text) && !text.startsWith("-");
  if (model && (!token(model) ||
      (provider === "claude" && !/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]{0,127}$/.test(model))))
    throw Error("请核对模型 ID");
  if (provider === "dsh" && model.startsWith("[")) {
    let pair;
    try { pair = JSON.parse(model); } catch {}
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(id => typeof id === "string" && id && token(id)))
      throw Error("请核对 DeepSeek Harness 模型 ID");
  }
  // ACP 档位由当前会话目录决定，Codex 也会随版本增加档位。运行前由适配器再确认。
  if (effort && (!token(effort) || effort.length > 64 ||
      (provider === "claude" && !["low", "medium", "high", "xhigh", "max"].includes(effort)) ||
      (provider === "codex" && !/^[a-z][a-z0-9_-]*$/.test(effort))))
    throw Error("请核对推理强度");
  return { provider, model, effort };
}

// 只传固定的本地文案；CLI 的错误可能回显认证信息或完整对话。
function hint(message) {
  return Object.assign(Error(message), { memoryHint: message });
}

module.exports = { supportedMemoryProviders, supportedEnhancementProviders, minimumEffort, validateTarget, hint };
