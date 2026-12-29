// 请求批准和只读都从只读沙箱开始。后者还会在宿主拒绝一次性写入授权。
const ask = { sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user" };
const policies = {
  default: ask,
  autoReview: { sandbox: "workspace-write", approvalPolicy: "on-request", approvalsReviewer: "auto_review" },
  fullAccess: { sandbox: "danger-full-access", approvalPolicy: "never" },
  readOnly: ask,
};

const providerPermissions = {
  codex: Object.keys(policies),
  agy: ["default", "autoReview", "fullAccess"],
  mcode: ["default", "autoReview", "fullAccess"],
  claude: ["default", "autoReview", "fullAccess"],
  dsh: ["default", "fullAccess"],
  opencode: ["default", "fullAccess"],
};

function permissionsFor(provider) {
  return providerPermissions[provider] || ["default"];
}

function defaultPermissionFor(provider) {
  const offered = permissionsFor(provider);
  return offered.includes("fullAccess") ? "fullAccess" : (offered[0] || "default");
}

function threadPolicy(permission = "default") {
  if (!Object.hasOwn(policies, permission)) throw Error("未知的 Codex 权限模式");
  return policies[permission];
}

function turnPolicy(permission, reply) {
  const { sandbox, ...approval } = threadPolicy(permission);
  const actual = reply.sandbox?.type;
  if (sandbox === "danger-full-access") {
    if (actual !== "dangerFullAccess" || reply.approvalPolicy !== "never")
      throw Error("Codex 未确认完全访问，未发送消息。请检查当前服务的权限设置。");
    return { ...approval, sandboxPolicy: { type: "dangerFullAccess" } };
  }
  if (sandbox === "workspace-write") {
    if (reply.approvalsReviewer !== "auto_review" || reply.approvalPolicy !== "on-request" ||
        !["workspaceWrite", "readOnly"].includes(actual))
      throw Error("Codex 未确认自动审查，未发送消息。请检查客户端版本或改选「请求批准」。");
    // 沿用已确认的工作区目录、联网范围或主机施加的只读限制。
    return approval;
  }
  // 旧版服务可能省略回执字段。明确拒绝与所选权限冲突的回执。
  if ((actual && actual !== "readOnly") ||
      (reply.approvalPolicy && reply.approvalPolicy !== approval.approvalPolicy) ||
      (reply.approvalsReviewer && reply.approvalsReviewer !== approval.approvalsReviewer))
    throw Error("Codex 返回的权限与所选模式不符，未发送消息。请检查当前服务的权限设置。");
  return { ...approval, sandboxPolicy: { type: "readOnly", networkAccess: false } };
}

module.exports = { permissionsFor, defaultPermissionFor, threadPolicy, turnPolicy };
