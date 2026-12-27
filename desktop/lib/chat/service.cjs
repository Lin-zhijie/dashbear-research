// 服务状态与科研任务分开保存。仅解释原协议的显式信号，不根据报错正文或上下文占用推算额度。
function acpModes(data, provider) {
  if (!["opencode", "agy", "mcode"].includes(provider)) return [];
  const config = data.configOptions?.find((c) => c.id === "mode" && c.category === "mode");
  const values = config?.options?.map((o) => o.value) || data.modes?.availableModes?.map((m) => m.id) || [];
  const normal = provider === "opencode" ? "build" : "default";
  return values.includes("plan") && values.includes(normal) ? [normal, "plan"] : [];
}
function reset(time) {
  return Number.isFinite(time) && time > 0 && time < 1e11 ? Math.trunc(time * 1000) : undefined;
}
function limits(provider, raw) {
  if (!raw) return;
  const windows = [];
  let blocked = false;
  if (provider === "claude") {
    if (!["allowed", "allowed_warning", "rejected"].includes(raw.status)) return;
    blocked = raw.status === "rejected";
    windows.push({
      name: "服务窗口",
      percent:
        Number.isFinite(raw.utilization) && raw.utilization >= 0
          ? Math.round(raw.utilization * 100)
          : undefined,
      reset: reset(raw.resetsAt),
    });
  } else if (provider === "codex") {
    for (const key of ["primary", "secondary"]) {
      const w = raw[key];
      if (!w || !Number.isFinite(w.usedPercent) || w.usedPercent < 0) continue;
      windows.push({
        name:
          w.windowDurationMins > 0 ? w.windowDurationMins + " 分钟" : key === "primary" ? "主窗口" : "次窗口",
        percent: w.usedPercent,
        reset: reset(w.resetsAt),
      });
    }
    if (!windows.length) return;
    blocked = windows.some((w) => w.percent >= 100);
  } else return;
  return { windows, blocked, observedAt: Date.now() };
}
function reason(error, provider) {
  if (provider === "agy" && error?.code === 400) return "invalid_request";
  // ACP 的认证码只在 ACP 端解释。输出上限与上下文已满需要不同的处理动作。
  if (["agy", "mcode", "opencode", "dsh"].includes(provider) && error?.code === -32000) return "auth";
  if (error?.acpStop === "cancelled") return "stopped";
  if (
    ["max_tokens", "max_turn_requests"].includes(error?.acpStop) ||
    error?.assistantError === "max_output_tokens"
  )
    return "output";
  if (error?.assistantError === "rate_limit") return "quota";
  if (error?.assistantError === "billing_error") return "billing";
  if (
    [
      "authentication_failed",
      "oauth_org_not_allowed",
      "account_on_hold",
      "verification_required",
      "cloud_credential_error",
    ].includes(error?.assistantError)
  )
    return "auth";
  const info = error?.codexErrorInfo;
  const code = typeof info === "string" ? info : Object.keys(info || {})[0];
  if (["usageLimitExceeded", "rateLimitExceeded"].includes(code) || error?.code === 429) return "quota";
  if (code === "contextWindowExceeded") return "context";
  if (code === "unauthorized" || error?.code === 401) return "auth";
  return "disconnect";
}
// 用户主动刷新只读当前服务。新连接不加载线程也不发起轮次；暂停必须在仍绑定的原连接执行。
async function service(host, s, d, live) {
  if (s.provider !== "codex" || s.profileId) throw Error("当前线路不支持原生状态查询");
  if (d.action === "pauseGoal") {
    const goal = s.goal;
    if (
      !goal ||
      goal.status !== "active" ||
      goal.updatedAt !== d.updatedAt ||
      !live ||
      live.closed ||
      !s.nativeId ||
      live.adapter.id !== s.nativeId
    )
      throw Error("目标或连接已变化，请重新核对");
    await live.adapter.pauseGoal(goal);
    return;
  }
  if (d.action !== "refresh") throw Error("未知状态操作");
  // 忙碌时不占用回答审批所需的会话锁。
  if (s.status !== "idle") throw Error("请在本轮结束后刷新");
  const probe =
    live && !live.closed
      ? null
      : host.factory(
          { ...s, discovery: true, nativeId: undefined },
          host.dir,
          () => {},
          () => Promise.reject(Error("只读查询不回答审批")),
        );
  try {
    const adapter = probe || live.adapter;
    const value = await adapter.readLimits();
    if (!value) throw Error("服务未返回可用的限额窗口");
    s.serviceLimit = value;
    host.j.update(s);
    return value;
  } finally {
    await probe?.close();
  }
}
module.exports = { acpModes, limits, reason, service };
