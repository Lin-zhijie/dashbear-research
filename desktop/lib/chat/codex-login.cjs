// Codex 持有登录与刷新锁。只向已核对的本机 Codex 进程提交短期登录，
// 不读写 auth.json，不通过命令行、环境变量、聊天事件或日志传递登录材料。
const fs = require("node:fs");
const path = require("node:path");
const { connect } = require("./transport.cjs");
const { prepareCodexHome, codexHomeArgs } = require("./codex-home.cjs");

const unavailable = () => Error("无法复用日常 Codex 登录，请检查官方 CLI、账号及连接。");
const certificates = new Map();
const refreshing = new Map();

async function checkBinary(file) {
  const real = fs.realpathSync.native(file);
  if (process.platform !== "win32") {
    // Unix 的 npm 可执行入口通常是指向 @openai/codex/bin/codex.js 的链接。
    if (!real.endsWith("/@openai/codex/bin/codex.js") &&
        !/\/@openai\/codex-[^/]+\/vendor\/[^/]+\/(?:bin|codex)\/codex$/.test(real)) throw unavailable();
    return;
  }
  if (path.basename(real).toLowerCase() !== "codex.exe") throw unavailable();
  const { mtimeMs, ctimeMs, ino, size } = fs.statSync(real);
  const key = JSON.stringify([real, mtimeMs, ctimeMs, ino, size]);
  if (!certificates.has(key)) {
    const { powershell } = require("../workbench-tools.cjs");
    const check = powershell(
      '$env:PSModulePath="$PSHOME\\Modules";$s=Get-AuthenticodeSignature -LiteralPath $env:DASHBEAR_SIGNED_CLI;' +
      "if ($s.Status -eq 'Valid') { $s.SignerCertificate.GetNameInfo('SimpleName',$false) }",
      { env: { ...process.env, DASHBEAR_SIGNED_CLI: real } },
    ).then(publisher => {
      if (!["OpenAI OpCo, LLC", "OpenAI, L.L.C."].includes(publisher)) throw unavailable();
    }).catch(() => { certificates.delete(key); throw unavailable(); });
    certificates.set(key, check);
  }
  return certificates.get(key);
}

function officialRoute(config, env) {
  if (!config) return false;
  const profile = config.profiles?.[config.profile];
  const allowed = (value, url) => !value || value === url || value === url + "/";
  return [config, profile].every(layer => !layer ||
    ((!layer.model_provider || layer.model_provider === "openai") &&
     !layer.model_providers?.openai &&
     allowed(layer.openai_base_url, "https://api.openai.com/v1") &&
     allowed(layer.chatgpt_base_url, "https://chatgpt.com/backend-api") &&
     !layer.experimental_realtime_ws_base_url && !layer.experimental_realtime_webrtc_call_base_url)) &&
    allowed(env.OPENAI_BASE_URL, "https://api.openai.com/v1") &&
    !env.CODEX_REFRESH_TOKEN_URL_OVERRIDE && !env.CODEX_AUTHAPI_BASE_URL;
}

const probeArgs = ["features.apps=false", "features.plugins=false", "features.hooks=false",
  "features.memories=false", "check_for_update_on_startup=false", "analytics.enabled=false"]
  .flatMap(option => ["-c", option]);

async function openProfile(file, env, dir, args) {
  const rpc = connect({ file, env: { ...env, CODEX_HOME: dir }, args: [...args, ...probeArgs, "app-server", "--listen", "stdio://"] },
    dir, frame => {
      if (frame.id != null) rpc.answer(frame.id, null, { code: -32601, message: "Unsupported request" });
    }, () => {});
  try {
    const hello = await rpc.call("initialize", {
      clientInfo: { name: "dashbear", title: "DashBear", version: "1.0" },
      capabilities: { experimentalApi: true },
    });
    rpc.notify("initialized");
    if (!hello.codexHome || path.relative(path.toNamespacedPath(dir), path.toNamespacedPath(hello.codexHome)))
      throw unavailable();
    return rpc;
  } catch {
    await rpc.close();
    throw unavailable();
  }
}

// 探测进程只用日常目录自己的数据库，不创建或恢复线程。刷新交给原登录后端（含系统钥匙串）。
async function sourceStatus({ file, env, codexProfile }, refreshToken) {
  await checkBinary(file);
  const original = { ...env };
  delete original.CODEX_SQLITE_HOME;
  if (codexProfile.sqliteHome) original.CODEX_SQLITE_HOME = codexProfile.sqliteHome;
  const rpc = await openProfile(file, original, codexProfile.sourceHome, []);
  try {
    const { config } = await rpc.call("config/read", { includeLayers: false });
    if (!officialRoute(config, original)) throw unavailable();
    return await rpc.call("getAuthStatus", { includeToken: true, refreshToken }, 7500);
  } finally {
    await rpc.close();
  }
}

function chatgptLogin(status) {
  if (!["chatgpt", "chatgptAuthTokens"].includes(status.authMethod)) throw unavailable();
  const accessToken = status.authToken;
  const payload = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"));
  const claims = payload["https://api.openai.com/auth"];
  if (!claims?.chatgpt_account_id) throw unavailable();
  return {
    owner: claims.chatgpt_user_id || claims.user_id || payload.sub,
    accessToken, chatgptAccountId: claims.chatgpt_account_id,
    chatgptPlanType: claims.chatgpt_plan_type || null,
  };
}

async function loginCodex(spec, rpc, config, verify = false) {
  const { codexProfile: profile, env, file } = spec;
  if (!profile) return;
  if (config?.cli_auth_credentials_store !== "ephemeral" || !config.sqlite_home ||
      path.relative(path.toNamespacedPath(profile.targetHome), path.toNamespacedPath(config.sqlite_home)))
    throw Error("Codex 未确认独立数据库或临时登录设置。");
  if (!officialRoute(config, env)) return;
  if (!verify && profile.store === "file" && !fs.existsSync(path.join(profile.sourceHome, "auth.json"))) return;
  try {
    const status = await sourceStatus(spec, false);
    if (!status.authToken) return;
    const apiKey = status.authMethod === "apikey";
    const { owner, ...tokens } = apiKey ? {} : chatgptLogin(status);
    const type = apiKey ? "apiKey" : "chatgptAuthTokens";
    const result = await rpc.call("account/login/start", apiKey ?
      { type, apiKey: status.authToken } : { type, ...tokens });
    if (result.type !== type) throw unavailable();
    if (verify) {
      const echo = await rpc.call("getAuthStatus", { includeToken: true, refreshToken: false }, 30000);
      if (echo.authToken !== status.authToken) throw unavailable();
      return { ok: true, type: apiKey ? "apiKey" : "chatgpt" };
    }
    if (apiKey) return;
    const accountId = tokens.chatgptAccountId;
    return async previousAccountId => {
      if (previousAccountId && previousAccountId !== accountId) throw unavailable();
      const key = JSON.stringify([file, profile.sourceHome, owner, accountId]);
      if (!refreshing.has(key))
        refreshing.set(key, sourceStatus(spec, true).finally(() => refreshing.delete(key)));
      const { owner: next, ...updated } = chatgptLogin(await refreshing.get(key));
      if (!owner || next !== owner || updated.chatgptAccountId !== accountId) throw unavailable();
      return updated;
    };
  } catch {
    throw unavailable();
  }
}

async function verifyCodexLogin({ sourceHome, targetHome, file, env = process.env }) {
  const codexProfile = prepareCodexHome({ sourceHome, targetHome });
  codexProfile.sqliteHome = env.CODEX_SQLITE_HOME;
  const isolated = { ...env, CODEX_HOME: targetHome, CODEX_SQLITE_HOME: targetHome };
  await checkBinary(file);
  const rpc = await openProfile(file, isolated, targetHome, codexHomeArgs(targetHome));
  try {
    const { config } = await rpc.call("config/read", { includeLayers: false });
    const report = await loginCodex({ file, env: isolated, codexProfile }, rpc, config, true);
    if (!report?.ok) throw unavailable();
    return report;
  } finally {
    await rpc.close();
  }
}
module.exports = { loginCodex, verifyCodexLogin, officialRoute };
