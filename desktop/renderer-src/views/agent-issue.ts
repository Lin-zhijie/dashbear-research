// Only classify the latest CLI failure. Never mirror full API responses or
// terminal contents into a banner, as they can contain request details.
const problems = [
  [
    /context_length_exceeded|context (?:window|length).{0,60}(?:exceed|full|limit)|too many input tokens|prompt is too long/i,
    "会话超过模型的上下文限制",
    "请切回支持更长上下文的模型，或在原会话中压缩历史后再切换。",
  ],
  [
    /ECONNREFUSED|connection refused|连接被拒绝/i,
    "无法连接模型服务",
    "连接被拒绝（ECONNREFUSED）。请核对供应商地址、端口和代理服务是否已启动。",
  ],
  [
    /invalid.api.key|unauthorized|authentication[_ ]error|\b401\b|access token could not be refreshed|sign in again|not logged in/i,
    "模型服务认证失败",
    "请核对 API Key 或在终端重新登录。",
  ],
  [
    /insufficient_quota|credit balance|billing limit|quota exceeded|余额不足/i,
    "模型额度不足",
    "请核对供应商余额和可用额度。",
  ],
  [
    /model[_ ]not[_ ]found|issue with the selected model|(?:model|模型).{0,100}(?:not (?:found|available|supported)|does not exist|unavailable|无权|不存在|不可用)|unsupported model|access to (?:the )?model/i,
    "当前模型不可用",
    "请检查模型 ID、供应商协议和账号的模型访问权限。",
  ],
  [/\b403\b|forbidden|permission_denied/i, "模型服务拒绝访问", "请核对账号权限和供应商的访问限制。"],
  [/\b429\b|rate.limit|too many requests/i, "模型请求受到限流", "请稍后重试，或核对供应商速率限制。"],
  [
    /ENOTFOUND|ETIMEDOUT|ECONNRESET|timed? ?out|network error|connection (?:error|failed)|failed to fetch|error sending request/i,
    "模型服务连接异常",
    "请检查服务地址、网络和代理设置。",
  ],
  [
    /API Error|unexpected status|overloaded|service unavailable/i,
    "模型请求失败",
    "请核对模型和供应商配置，完整错误可在终端查看。",
  ],
] as const;

export function agentIssue(text: string) {
  const problem = problems.find(([pattern]) => pattern.test(text.slice(0, 1800)));
  if (!problem) return;
  const retry = text.match(/attempt\s+(\d+)\s*\/\s*(\d+)/i);
  return {
    title: problem[1],
    detail: problem[2],
    retry: retry
      ? "第 " + retry[1] + " / " + retry[2] + " 次尝试"
      : /retrying|重试中/i.test(text)
        ? "正在重试"
        : "",
  };
}

export function terminalIssue(text: string) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (/^[❯›]\s+\S/.test(line) && !/^› Ask Codex/.test(line)) break;
    if (
      /^(?:[■✻✽✶✳✢✱✴✹✷✸✦✺✲✵✧✼*]|(?:[●•⎿]\s*)?(?:API Error|Error:|Connection refused|unexpected status|Your access token|Invalid API key|There's an issue with the selected model))/i.test(
        line,
      )
    ) {
      const issue = agentIssue(lines.slice(i, i + 3).join(" "));
      if (issue) return issue;
    }
    if (/^[●•]\s+\S/.test(line)) break;
  }
}

export function messageIssue(m?: { role: string; text: string }) {
  if (
    !m ||
    (m.role !== "error" &&
      !(
        m.role === "assistant" &&
        /^(?:API Error|Error:|Connection refused|Invalid API key|unexpected status|Your access token|There's an issue with the selected model)/i.test(
          m.text.trim(),
        )
      ))
  )
    return;
  return agentIssue(m.text);
}
