const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { parse } = require("smol-toml");
const json = require("jsonc-parser");
const { powershell, ps, read, writeAtomic } = require("./workbench-tools.cjs");
const hash = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const nameOf = (a) => (a === "codex" ? "Codex" : "Claude");
function target(agent) {
  if (agent === "codex")
    return path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
  if (agent === "claude")
    return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "settings.json");
  throw Error("请选择 Codex 或 Claude Code");
}
async function inspect(agent) {
  if (process.platform !== "win32") throw Error("当前仅支持在 Windows 上核对桌面端。");
  // Match desktop executables by distribution paths, not just their CLI names.
  const raw = await powershell(
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter \"Name='Codex.exe' OR Name='ChatGPT.exe' OR Name='Claude.exe'\" | Select-Object Name,ExecutablePath)",
  );
  const rows = JSON.parse(raw);
  return rows.some(({ Name, ExecutablePath: f }) => {
    if (!(agent === "codex" ? /^(codex|chatgpt)\.exe$/i : /^claude\.exe$/i).test(Name)) return false;
    if (!f) throw Error("无法核实进程归属");
    if (
      /\\(?:\.local\\bin|\.local\\share\\claude\\versions|node_modules\\.+|resources|WinGet\\Packages\\(?:OpenAI\.Codex|Anthropic\.ClaudeCode)[^\\]*|\.codex\\bin)\\(?:codex|claude)\.exe$/i.test(
        f,
      )
    )
      return false;
    return true;
  });
}
// Presets contain only public routing information. A key is shared between
// protocols only when the two endpoints have the same origin.
const miniMaxCN = { name: "MiniMax（国内）", codex: "https://api.minimaxi.com/v1", claude: "https://api.minimaxi.com/anthropic" };
const presets = [
  { name: "DeepSeek", codex: "https://api.deepseek.com", claude: "https://api.deepseek.com/anthropic" },
  { name: "OpenAI", codex: "https://api.openai.com/v1" },
  { name: "Anthropic", claude: "https://api.anthropic.com" },
  miniMaxCN,
  { name: "MiniMax（国际）", claude: "https://api.minimax.io/anthropic" },
  { name: "智谱 GLM", claude: "https://open.bigmodel.cn/api/anthropic" },
  { name: "Kimi（国内）", claude: "https://api.moonshot.cn/anthropic" },
  { name: "Kimi（国际）", claude: "https://api.moonshot.ai/anthropic" },
  { name: "阿里云百炼", claude: "https://dashscope.aliyuncs.com/apps/anthropic" },
];
function endpoint(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Error("请填写有效的 HTTPS Base URL");
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    throw Error("请填写不含凭据、参数或片段的 HTTPS Base URL");
  return u.href.replace(/\/+$/, "");
}
function routes(d) {
  const urls = {};
  for (const agent of ["codex", "claude"]) {
    const value = d.urls ? d.urls[agent] : d.agent === agent ? d.url : "";
    if (value) urls[agent] = endpoint(value);
  }
  if (!urls.codex && !urls.claude) throw Error("请至少填写一个 CLI 的服务地址");
  if (urls.codex && urls.claude && new URL(urls.codex).origin !== new URL(urls.claude).origin)
    throw Error("不同站点请分别添加供应商和密钥");
  return urls;
}
function checkKey(key) {
  if (typeof key !== "string" || !key.trim() || key.length > 8192 || /\s/.test(key))
    throw Error("请填写 API Key");
  return key;
}
const validModel = (v) =>
  typeof v === "string" && v.length > 0 && v.length <= 128 && !/[\s\x00-\x1f\x7f]/.test(v);
function modelList(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 1000 || !values.every(validModel))
    throw Error("请添加有效的模型 ID（最多 1000 个）");
  return [...new Set(values)];
}
function validate(d) {
  target(d.agent);
  const urls = routes(d);
  const models = modelList(d.models ?? [d.model?.trim()]);
  if (!d.name?.trim() || d.name.length > 80 || /[\r\n\0]/.test(d.name)) throw Error("请填写供应商名称");
  checkKey(d.key);
  const agent = urls[d.agent] ? d.agent : urls.codex ? "codex" : "claude";
  return { agent, id: randomUUID(), name: d.name.trim(), url: urls[agent], urls, model: models[0], models };
}
function profile(v) {
  const urls = routes(v);
  // Older domestic presets saved only the Anthropic URL. Reuse that exact
  // origin in memory, never infer support from display names or proxies.
  if (!urls.codex && urls.claude === miniMaxCN.claude) urls.codex = miniMaxCN.codex;
  const models = modelList(v.models ?? [v.model]);
  return { id: v.id, name: v.name, agent: v.agent, url: urls[v.agent], urls, models, model: models[0] };
}
function listEndpoint(urls) {
  if (urls.codex) return [urls.codex + "/models", false];
  const url = urls.claude;
  if (url === "https://api.deepseek.com/anthropic") return ["https://api.deepseek.com/models", false];
  if (/^https:\/\/api\.(?:moonshot\.(?:cn|ai)|minimaxi\.com|minimax\.io)\/anthropic$/.test(url))
    return [new URL("/v1/models", url).href, false];
  if (url === "https://open.bigmodel.cn/api/anthropic")
    return ["https://open.bigmodel.cn/api/paas/v4/models", false];
  if (url === "https://dashscope.aliyuncs.com/apps/anthropic")
    return ["https://dashscope.aliyuncs.com/compatible-mode/v1/models", false];
  return [url + (/\/v1$/.test(url) ? "/models" : "/v1/models"), true];
}
async function fetchModels(urls, key) {
  const [url, anthropic] = listEndpoint(urls);
  const headers = anthropic
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { Authorization: "Bearer " + key };
  let res, body;
  try {
    res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(10000) });
    if (res.ok) body = await res.json();
    else await res.body?.cancel();
  } catch {
    throw Error("未能读取模型列表，请检查地址与网络，或手动添加模型。");
  }
  if (!res.ok)
    throw Error("获取模型失败（HTTP " + res.status + "）。请核对 API Key 和接口权限，或手动添加。");
  const rows = Array.isArray(body) ? body : (body?.data ?? body?.models);
  const ids = Array.isArray(rows)
    ? [
        ...new Set(
          rows
            .map((x) => (typeof x === "string" ? x : x?.id))
            .filter((id) => validModel(id) && !id.includes(key)),
        ),
      ]
    : [];
  if (!ids.length) throw Error("没有返回可识别的模型 ID，请手动添加。");
  return ids.slice(0, 1000);
}
async function testEndpoint(urls, key) {
  const [url, anthropic] = listEndpoint(urls);
  const headers = anthropic
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { Authorization: "Bearer " + key };
  const started = performance.now();
  const displayUrl = (() => {
    try {
      const parsed = new URL(url);
      return parsed.origin + parsed.pathname;
    } catch {
      return url;
    }
  })();
  const ms = () => Math.max(1, Math.round(performance.now() - started));
  let res;
  try {
    res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(10000) });
  } catch (err) {
    const timeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      ok: false,
      latencyMs: ms(),
      endpoint: displayUrl,
      message: timeout ? "连接超时（10s），请检查网络或代理" : "无法连接服务，请检查 Base URL 与网络",
    };
  }
  const latencyMs = ms();
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const detail =
      res.status === 401 || res.status === 403
        ? "API Key 无效或无权限"
        : res.status === 404 || res.status === 405
          ? "未提供模型列表接口，可尝试实际对话验证"
          : res.status === 429
            ? "请求过于频繁或额度受限"
            : res.status >= 500
              ? "服务端暂时异常"
              : "请求被拒绝";
    return {
      ok: false,
      status: res.status,
      latencyMs,
      endpoint: displayUrl,
      message: `HTTP ${res.status} · ${detail}`,
    };
  }
  let modelCount;
  try {
    const body = await res.json();
    const rows = Array.isArray(body) ? body : (body?.data ?? body?.models);
    if (Array.isArray(rows)) modelCount = rows.length;
  } catch {}
  return {
    ok: true,
    status: res.status,
    latencyMs,
    endpoint: displayUrl,
    ...(typeof modelCount === "number" ? { modelCount } : {}),
    message:
      typeof modelCount === "number"
        ? `连通正常 · ${latencyMs} ms · 检测到 ${modelCount} 个模型`
        : `连通正常 · ${latencyMs} ms`,
  };
}
// Windows DPAPI protects only the key entered for this profile. The CLI invokes
// its documented credential helper. No token in argv, config or plaintext file.
const unwrap =
  "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';Add-Type -AssemblyName System.Security;[Console]::Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($env:APPDATA+'\\DashBearProviders\\PROFILE.bin'),$null,'CurrentUser')))";
const keyFile = (id) => path.join(process.env.APPDATA, "DashBearProviders", id + ".bin");
function helper(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("无效的供应商记录");
  const script = unwrap.replace("PROFILE", id);
  return {
    command: ps,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
  };
}
async function protect(id, key) {
  const enc = await new Promise((resolve, reject) => {
    const child = execFile(
      ps,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String([Console]::In.ReadToEnd()),$null,'CurrentUser'))",
      ],
      { windowsHide: true, timeout: 10000 },
      (err, out) =>
        err || !out.trim() ? reject(Error("无法加密 API Key")) : resolve(Buffer.from(out.trim(), "base64")),
    );
    child.stdin.on("error", reject);
    child.stdin.end(Buffer.from(key).toString("base64"));
  });
  await writeAtomic(keyFile(id), enc);
}
// Only expose display fields, never the full file, auth headers or URL parameters.
const claudeOverride =
  /^(?:ANTHROPIC_(?:BASE_URL|API_KEY|AUTH_TOKEN|MODEL|CUSTOM_HEADERS|DEFAULT_(?:OPUS|SONNET|HAIKU)_MODEL(?:_NAME|_DESCRIPTION)?|SMALL_FAST_MODEL)|CLAUDE_CODE_(?:SUBAGENT_MODEL|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY))$/;
function claudeConfig(raw) {
  const errors = [];
  const obj = json.parse(raw || "{}", errors);
  if (
    errors.length ||
    !obj ||
    typeof obj !== "object" ||
    Array.isArray(obj) ||
    (Object.hasOwn(obj, "env") && (!obj.env || typeof obj.env !== "object" || Array.isArray(obj.env)))
  )
    throw Error("Claude 配置格式错误");
  return obj;
}
function claudeFields(cfg) {
  const fields = [];
  for (const key of ["model", "apiKeyHelper"]) if (Object.hasOwn(cfg, key)) fields.push([[key], cfg[key]]);
  for (const key of Object.keys(cfg.env || {})
    .filter((k) => claudeOverride.test(k))
    .sort())
    fields.push([["env", key], cfg.env[key]]);
  return fields;
}
// Only routing fields are owned across switches. The one-use confirmation
// below still binds to the entire live file, including unrelated edits.
function configChanged(agent, current, dest, raw, items) {
  if (!current) return false;
  if (current.path !== dest) return true;
  if (current.hash === hash(raw)) return false;
  if (agent !== "claude" || raw === null) return true;
  try {
    const cfg = claudeConfig(raw);
    const live = hash(claudeFields(cfg));
    if (current.routeHash) return current.routeHash !== live;
    // Pre-upgrade records only have a whole-file hash. Reconstruct the
    // provider's expected fields locally without reading any stored key.
    if (current.id === "official") return live !== hash([]);
    const saved = items.find((v) => v.id === current.id);
    if (!saved) return true;
    const p = profile(saved);
    if (!p.urls.claude || !p.models.includes(cfg.model)) return true;
    const expected = render("{}", { agent, id: p.id, model: cfg.model, url: p.urls.claude });
    return live !== hash(claudeFields(claudeConfig(expected)));
  } catch {
    return true;
  }
}
// Remove only user-level routing overrides, never the login store or unrelated settings.
function clearClaudeRoute(raw) {
  const obj = claudeConfig(raw);
  let text = raw || "{}";
  const remove = (key) => {
    text = json.applyEdits(text, json.modify(text, key, undefined, {}));
  };
  for (const key of ["model", "apiKeyHelper"]) if (Object.hasOwn(obj, key)) remove([key]);
  for (const key of Object.keys(obj.env || {})) if (claudeOverride.test(key)) remove(["env", key]);
  if (
    json.parse(text)?.apiKeyHelper ||
    Object.keys(json.parse(text)?.env ?? {}).some((k) => claudeOverride.test(k))
  )
    throw Error("无法清除旧的服务覆盖");
  return text;
}
// Rebuild the restore point on top of the latest settings rather than
// replacing new hooks, plugins or other environment variables with old ones.
function mergeClaudeBackup(raw, backup) {
  const before = claudeConfig(backup);
  let text = clearClaudeRoute(raw);
  const env = claudeConfig(text).env;
  if (!before.env && env && !Object.keys(env).length)
    text = json.applyEdits(text, json.modify(text, ["env"], undefined, {}));
  const fields = claudeFields(before);
  for (const [key, value] of fields) {
    text = json.applyEdits(
      text,
      json.modify(text, key, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }),
    );
  }
  const merged = claudeConfig(text);
  if (hash(claudeFields(merged)) !== hash(fields)) throw Error("无法合并原有模型配置");
  return backup === null && !Object.keys(merged).length ? null : text;
}
function officialRoute(a, original) {
  if (!original || !describeModel(a, original).custom) return original;
  if (a === "claude") return clearClaudeRoute(original);
  const expected = parse(original);
  let text = original;
  for (const k of ["model", "model_provider", "openai_base_url"]) {
    if (!Object.hasOwn(expected, k)) continue;
    const key = new RegExp("^[ \\t]*" + k + "[ \\t]*=[^\\r\\n]*(?:\\r?\\n|$)", "m");
    text = text.replace(key, "");
    delete expected[k];
  }
  if (!require("node:util").isDeepStrictEqual(structuredClone(parse(text)), structuredClone(expected)))
    throw Error("无法安全恢复官方路由");
  return text;
}
function describeModel(agent, raw) {
  const errors = [];
  let cfg;
  try {
    cfg = agent === "codex" ? parse(raw ?? "") : json.parse(raw || "{}", errors);
  } catch {
    throw Error("配置解析失败");
  }
  if (errors.length || !cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw Error("配置解析失败");
  const provider = agent === "codex" ? cfg.model_provider : undefined;
  const route =
    agent === "codex"
      ? (cfg.model_providers?.[provider]?.base_url ?? cfg.openai_base_url)
      : cfg.env?.ANTHROPIC_BASE_URL;
  let endpoint = "";
  if (route) {
    try {
      const url = new URL(route);
      endpoint = /^https?:$/.test(url.protocol) ? url.origin : "自定义地址";
    } catch {
      endpoint = "自定义地址";
    }
  }
  return {
    model: typeof cfg.model === "string" ? cfg.model : "",
    provider: typeof provider === "string" ? provider : "",
    endpoint,
    custom:
      agent === "codex"
        ? !!route || (!!provider && provider !== "openai")
        : !!cfg.apiKeyHelper ||
          Object.keys(cfg.env || {}).some((k) => claudeOverride.test(k) && k !== "ANTHROPIC_MODEL"),
    override: agent === "claude" && !!(cfg.env?.ANTHROPIC_MODEL || process.env.ANTHROPIC_MODEL),
  };
}

function render(original, p, { ignoreProcessEnv = false } = {}) {
  const q = JSON.stringify;
  const raw = original ?? "";
  if (p.agent === "claude") {
    const errors = [];
    const obj = json.parse(raw || "{}", errors);
    if (errors.length || !obj || Array.isArray(obj) || typeof obj !== "object")
      throw Error("Claude Code 配置解析失败");
    const auth = helper(p.id);
    if (["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].some((k) => obj.env?.[k] || (!ignoreProcessEnv && process.env[k])))
      throw Error("已有 Anthropic 凭据覆盖，未更改地址。请先在原渠道处理。");
    const changes = [
      [["env", "ANTHROPIC_BASE_URL"], p.url],
      [["model"], p.model],
      [["apiKeyHelper"], '"' + auth.command.replaceAll("\\", "/") + '" ' + auth.args.join(" ")],
    ];
    return changes.reduce(
      (s, [k, v]) =>
        json.applyEdits(s, json.modify(s, k, v, { formattingOptions: { insertSpaces: true, tabSize: 2 } })),
      raw || "{}",
    );
  }
  const old = parse(raw),
    id = "dashbear_" + p.id.replaceAll("-", "");
  let next = raw;
  const entries = [
    ["model", p.model],
    ["model_provider", id],
  ];
  for (const [k, v] of entries) {
    const key = new RegExp(
      "^([ \\t]*" + k + '[ \\t]*=[ \\t]*)(?:"(?:[^"\\\\]|\\\\.)*"|\\x27[^\\x27]*\\x27)([ \\t]*(?:#.*)?)$',
      "m",
    );
    if (!Object.hasOwn(old, k)) next = k + " = " + q(v) + "\n" + next;
    else {
      if (!key.test(next)) throw Error("无法无损修改 " + k + "，已保留原文件");
      next = next.replace(key, (_, a, b) => a + q(v) + b);
    }
  }
  const auth = helper(p.id);
  next +=
    "\n[model_providers." +
    id +
    "]\nname = " +
    q(p.name) +
    "\nbase_url = " +
    q(p.url) +
    '\nwire_api = "responses"\n' +
    "[model_providers." +
    id +
    ".auth]\ncommand = " +
    q(auth.command) +
    "\nargs = " +
    q(auth.args) +
    "\n";
  const after = parse(next);
  const expected = {
    ...old,
    model: p.model,
    model_provider: id,
    model_providers: {
      ...old.model_providers,
      [id]: {
        name: p.name,
        base_url: p.url,
        wire_api: "responses",
        auth,
      },
    },
  };
  if (!require("node:util").isDeepStrictEqual(structuredClone(after), structuredClone(expected)))
    throw Error("配置包含不支持的结构，未修改");
  return next;
}
function sanitizeSessionEnv(agent, envObj, provider) {
  if (!envObj || typeof envObj !== "object" || !provider || provider === "current") return envObj;
  if (agent === "claude") {
    for (const k of Object.keys(envObj)) {
      if (claudeOverride.test(k.toUpperCase())) delete envObj[k];
    }
  } else if (agent === "codex" && provider !== "official") {
    for (const k of Object.keys(envObj)) {
      if (k.toUpperCase() === "OPENAI_BASE_URL") delete envObj[k];
    }
  }
  return envObj;
}
function codexAppServerArgs(selected) {
  const id = "dashbear_" + selected.id.replaceAll("-", "");
  const auth = helper(selected.id);
  const q = JSON.stringify;
  return [
    "-c", "model_provider=" + q(id),
    "-c", `model_providers.${id}.name=` + q(selected.name),
    "-c", `model_providers.${id}.base_url=` + q(selected.urls.codex),
    "-c", `model_providers.${id}.wire_api="responses"`,
    "-c", `model_providers.${id}.auth.command=` + q(auth.command),
    "-c", `model_providers.${id}.auth.args=` + q(auth.args),
  ];
}
// Per-process overlays are content addressed and contain a reference to the
// existing DPAPI helper only. Never mutate global settings or export a key
// through the environment, IPC, shell arguments or a transcript.
async function sessionRoute(
  dir,
  agent,
  profiles,
  provider,
  model,
  location = target,
  { isolatedEnv = false, codexMode = "cli" } = {},
) {
  const globalPath = location(agent);
  if (provider === "current") return [];
  if (!provider) throw Error("请明确选择服务商或当前 CLI 配置");
  if (typeof model !== "string" || (model && !/^[a-z0-9][a-z0-9_./:+@[\]-]{0,127}$/i.test(model)))
    throw Error("模型 ID 格式不支持");
  const official = provider === "official";
  const selected = profiles.find((p) => p.id === provider);
  if (!official && (!selected?.urls[agent] || !selected.models.includes(model)))
    throw Error("该供应商未提供所选 CLI 或模型，请重新选择。");
  const raw = await read(globalPath, null);
  const args = model ? ["--model", model] : [];
  if (agent === "claude") {
    if (!isolatedEnv && Object.keys(process.env).some((k) => claudeOverride.test(k.toUpperCase()) && process.env[k]))
      throw Error("已有 Claude 凭据或路由覆盖，请先核对环境与设置。");
    let userCfg = null;
    try {
      userCfg = claudeConfig(raw);
    } catch {
      userCfg = null;
    }
    // Isolate ~/.claude/settings.json whenever user-level settings carry any
    // routing/credential/model override (or cannot be parsed), so per-session
    // routes never leak tokens or model aliases from global Claude settings.
    const userHasConflict =
      !userCfg ||
      !!userCfg.apiKeyHelper ||
      Object.keys(userCfg.env || {}).some((k) => claudeOverride.test(k.toUpperCase()) && userCfg.env[k]);
    if (official) {
      if (!userHasConflict) return args;
      return ["--setting-sources", "project,local", ...args];
    }
    const body = render(
      "",
      { ...selected, agent, model, url: selected.urls[agent] },
      { ignoreProcessEnv: isolatedEnv },
    );
    const name = "dashbear-" + hash(body).slice(0, 24);
    const file = path.join(dir, "profiles", name + ".json");
    if ((await read(file, null)) !== body) await writeAtomic(file, body);
    const route = ["--settings", file];
    if (userHasConflict) route.push("--setting-sources", "project,local");
    return [...route, ...args];
  }
  const global = describeModel(agent, raw);
  if (official) {
    const cfg = parse(raw ?? "");
    if ((!isolatedEnv && process.env.OPENAI_BASE_URL) || cfg.openai_base_url || cfg.model_providers?.openai)
      throw Error("请先核对官方服务地址覆盖。");
    if (global.custom && !model) throw Error("当前默认模型来自其他供应商，请填入官方模型 ID。");
    return ["-c", "model_provider=openai", ...args];
  }
  // Codex CLI forbids --profile on `codex app-server`; pass per-process -c
  // provider config referencing only the DPAPI helper (no plaintext secret).
  if (codexMode === "app-server") {
    return [...codexAppServerArgs(selected), ...args];
  }
  const body = render("", { ...selected, agent, model, url: selected.urls[agent] });
  const name = "dashbear-" + hash(body).slice(0, 24);
  const file = path.join(path.dirname(globalPath), name + ".config.toml");
  if ((await read(file, null)) !== body) await writeAtomic(file, body);
  return ["--profile", name, ...args];
}

function makeProviders(dir, storage, check = inspect, location = target, seal = protect) {
  const file = path.join(dir, "providers.json");
  const load = async () => JSON.parse(await read(file, '{"items":[],"active":{}}'));
  const save = (data) => writeAtomic(file, JSON.stringify(data));
  const preview = new Map();
  async function guard(a) {
    try {
      return (await check(a)) ? nameOf(a) + " 桌面端仍在运行，请退出，包括托盘。" : "";
    } catch {
      return "无法确认 " + nameOf(a) + " 桌面端已退出，请重新检测。";
    }
  }
  function encryptionReady() {
    if (
      !storage.isEncryptionAvailable() ||
      (process.platform === "linux" && storage.getSelectedStorageBackend?.() === "basic_text")
    )
      throw Error("本机加密存储不可用");
  }
  async function run(action, d) {
    const data = await load();
    if (action === "list")
      return {
        presets,
        items: data.items.map(profile),
        active: Object.fromEntries(Object.entries(data.active).map(([k, v]) => [k, v.id])),
      };
    if (action === "models" || action === "test") {
      let urls, key;
      if (!d.id) {
        urls = routes(d);
        key = checkKey(d.key);
      } else {
        const existing = data.items.find((item) => item.id === d.id);
        if (!existing || !/^[0-9a-f-]{36}$/.test(existing.id)) throw Error("供应商不存在");
        urls = routes(existing);
        try {
          key = checkKey(await powershell(unwrap.replace("PROFILE", existing.id)));
        } catch {
          throw Error("无法读取已保存的密钥，请重新添加供应商。");
        }
      }
      return action === "test" ? testEndpoint(urls, key) : fetchModels(urls, key);
    }
    if (action === "edit") {
      const item = data.items.find((v) => v.id === d.id);
      if (!item) throw Error("供应商不存在");
      const models = modelList(d.models);
      if (!d.name?.trim() || d.name.length > 80 || /[\r\n\0]/.test(d.name)) throw Error("请填写供应商名称");
      for (const [agent, state] of Object.entries(data.active)) {
        if (state.id !== item.id) continue;
        const model = describeModel(agent, await read(location(agent), null)).model;
        if (!models.includes(model)) throw Error("当前正在使用 " + model + "，请先切换到其他模型。");
      }
      Object.assign(item, { name: d.name.trim(), model: models[0], models });
      await save(data);
      return profile(item);
    }
    if (action === "save") {
      const p = validate(d);
      encryptionReady();
      if (process.platform !== "win32") throw Error("当前只支持 Windows 凭据存储");
      await seal(p.id, d.key);
      data.items.push(p);
      try {
        await save(data);
      } catch (e) {
        await fs.rm(keyFile(p.id), { force: true });
        throw e;
      }
      return p;
    }
    const a = d.agent;
    target(a);
    const current = data.active[a];
    if (action === "settings") {
      const dest = location(a);
      const raw = await read(dest, null);
      let fields;
      try {
        fields = describeModel(a, raw);
      } catch {
        throw Error("无法解析现有配置，请检查 " + dest);
      }
      return {
        ...fields,
        path: dest,
        changed: configChanged(a, current, dest, raw, data.items),
      };
    }
    const official = d.id === "official";
    const record = data.items.find((v) => v.id === d.id);
    const item = record && profile(record);
    if (item && !/^[0-9a-f-]{36}$/.test(item.id)) throw Error("供应商 ID 无效，请检查本机配置。");
    if (action === "delete" && item) {
      if (Object.values(data.active).some((state) => state.id === item.id))
        throw Error("请先切换正在使用该供应商的 CLI");
      data.items = data.items.filter((v) => v.id !== item.id);
      await save(data);
      await fs.rm(keyFile(item.id), { force: true });
      await require("./chat/model-policy.cjs").prunePolicyFile(dir, data.items).catch(() => {});
      return;
    }
    if (!["preview", "apply"].includes(action)) throw Error("不支持此操作");
    const model = item ? (d.model ?? item.model) : "";
    if (item && (!item.urls[a] || !item.models.includes(model))) throw Error("该供应商未提供所选 CLI 或模型");
    const p = item && { ...item, agent: a, url: item.urls[a], model };
    if (!official && !p && !(current && d.id === "restore")) throw Error("供应商不存在");
    const dest = location(a);
    if (!path.isAbsolute(dest)) throw Error("配置目录必须是绝对路径");
    const raw = await read(dest, null);
    if (configChanged(a, current, dest, raw, data.items))
      throw Error("检测到外部修改，请核对共享配置，未覆盖文件。");
    if (
      (official || p) &&
      a === "claude" &&
      Object.keys(process.env).some((k) => claudeOverride.test(k) && process.env[k])
    )
      throw Error("检测到外部 Claude 环境变量覆盖，请先在原渠道处理。");
    const fingerprint = hash([a, d.id, model, raw, dest, p, current]);
    if (action === "preview") {
      const warning = await guard(a);
      const ticket = randomUUID();
      preview.clear();
      if (!warning) preview.set(ticket, { fingerprint, expires: Date.now() + 120000 });
      return {
        ticket,
        warning,
        path: dest,
        current: [
          data.items.find((i) => i.id === current?.id)?.name ||
            (describeModel(a, raw).custom ? "原有配置" : "官方登录"),
          describeModel(a, raw).model,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    const ticket = preview.get(d.ticket);
    preview.delete(d.ticket);
    if (
      action !== "apply" ||
      d.consent !== true ||
      !ticket ||
      ticket.expires < Date.now() ||
      ticket.fingerprint !== fingerprint
    )
      throw Error("请重新预览并确认本次切换");
    encryptionReady();
    const backup = current ? JSON.parse(storage.decryptString(Buffer.from(current.backup, "base64"))) : raw;
    let original = backup;
    let next;
    try {
      if (a === "claude" && current && current.hash !== hash(raw)) original = mergeClaudeBackup(raw, backup);
      next = official
        ? officialRoute(a, original)
        : p
          ? render(a === "claude" ? clearClaudeRoute(original) : original, p)
          : original;
    } catch {
      throw Error("无法安全合并配置，请检查现有格式、模型设置或凭据冲突。");
    }
    const warning = await guard(a);
    if (warning) throw Error(warning);
    if ((await read(dest, null)) !== raw) throw Error("配置刚刚发生变化，请重新预览。");
    const update = async (value) => (value === null ? fs.unlink(dest) : writeAtomic(dest, value));
    if (p || (official && next !== original))
      data.active[a] = {
        id: d.id,
        path: dest,
        hash: hash(next),
        ...(a === "claude" ? { routeHash: hash(claudeFields(claudeConfig(next))) } : {}),
        backup:
          current && original === backup
            ? current.backup
            : storage.encryptString(JSON.stringify(original)).toString("base64"),
      };
    else delete data.active[a];
    await update(next);
    try {
      if ((await read(dest, null)) !== next) throw Error("共享文件被并发修改，请核对结果");
      await save(data);
    } catch (e) {
      if ((await read(dest, null)) === next) await update(raw);
      throw e;
    }
    return (await guard(a))
      ? "写入后检测到进程变化，请复查共享配置。"
      : "配置已写入。请新开会话核验，桌面端效果未验证。";
  }
  let queue = Promise.resolve();
  return (action, d) => {
    if (action === "models" || action === "test") return run(action, d);
    const r = queue.then(() => run(action, d));
    queue = r.catch(() => {});
    return r;
  };
}
module.exports = {
  sessionRoute,
  sanitizeSessionEnv,
  makeProviders,
  render,
  validate,
  inspect,
  describeModel,
  testEndpoint,
};
