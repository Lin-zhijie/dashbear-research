const { run } = require("./command-runner.cjs");

const TOKEN_ENV = "DASHBEAR_KERNEL_TOKEN";

async function persistentTokenMatches(token) {
  if (process.platform !== "win32") return false;
  const result = await run("reg.exe", ["query", "HKCU\\Environment", "/v", TOKEN_ENV], {
    timeoutMs: 2_000,
  });
  return result.code === 0 && result.stdout.includes(token);
}

async function writePersistentToken(token) {
  if (process.platform !== "win32") {
    return { ok: false, message: "当前平台不自动设置用户环境变量" };
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `[Environment]::SetEnvironmentVariable('${TOKEN_ENV}', $env:DASHBEAR_REGISTRATION_TOKEN, 'User')`,
  ].join("; ");
  const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { DASHBEAR_REGISTRATION_TOKEN: token },
  });
  if (result.code !== 0) {
    return { ok: false, message: result.stderr.trim() || "写入用户环境变量失败" };
  }
  process.env[TOKEN_ENV] = token;
  return { ok: true, message: "已更新用户环境变量" };
}

/**
 * 保证用户级环境变量里是当前内核 token。
 *
 * CLI 和各客户端共享该变量。断开任何单个客户端都不清除它。
 */
async function ensurePersistentToken(token) {
  if (process.env.DASHBEAR_DEV_PROFILE) throw Error("开发模式不写入系统用户令牌。");
  const alreadyPersisted = process.env[TOKEN_ENV] === token
    || await persistentTokenMatches(token);
  if (alreadyPersisted) {
    process.env[TOKEN_ENV] = token;
    return { ok: true, alreadyPersisted: true, message: "用户 token 已在当前进程中生效" };
  }
  const written = await writePersistentToken(token);
  return { ...written, alreadyPersisted: false };
}

module.exports = {
  TOKEN_ENV,
  ensurePersistentToken,
  persistentTokenMatches,
};
