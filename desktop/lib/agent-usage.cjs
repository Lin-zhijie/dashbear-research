// 本机已接入 Agent CLI 的账号计费与额度聚合器（只读，绝不回传或打印任何凭证/令牌）。
// 协议参考 Orca src/main/rate-limits/providers/，MIT © 2026 Lovecast Inc.，详见 THIRD_PARTY_NOTICES.md。
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const readline = require("node:readline");
const { invocation } = require("./chat/transport.cjs");

const CACHE_TTL_MS = 60_000;
const HTTP_TIMEOUT_MS = 10_000;
const CODEX_TIMEOUT_MS = 12_000;
const AGY_VERSION_TIMEOUT_MS = 5_000;
const AGY_USAGE_TIMEOUT_MS = 25_000;

const PROVIDER_META = [
  { id: "codex", name: "Codex" },
  { id: "claude", name: "Claude Code" },
  { id: "agy", name: "Antigravity" },
  { id: "mcode", name: "MiniMax Code" },
  { id: "opencode", name: "OpenCode" },
  { id: "dsh", name: "DSH" },
];

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(stripBom(raw));
  } catch {
    return null;
  }
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function clampPercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function parseResetMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? Math.trunc(value * 1000) : Math.trunc(value);
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms > 0 ? ms : undefined;
  }
  return undefined;
}

function formatWindowName(minutes, fallback) {
  if (minutes === 300) return "5 小时";
  if (minutes === 10080) return "每周";
  if (minutes && minutes > 0) {
    if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
    if (minutes % 60 === 0) return `${minutes / 60} 小时`;
    return `${minutes} 分钟`;
  }
  return fallback;
}

function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function versionGte(actual, target) {
  if (!actual) return false;
  for (let i = 0; i < 3; i++) {
    if (actual[i] !== target[i]) return actual[i] > target[i];
  }
  return true;
}

function runExecFile(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 512 * 1024, ...options }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error?.code ?? 0,
        killed: Boolean(error?.killed),
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
        error: error ? error.message : null,
      });
    });
  });
}

function parseCodexRateLimits(raw, updatedAt = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const windows = [];
  for (const [key, fallback] of [
    ["primary", "主窗口"],
    ["secondary", "次窗口"],
  ]) {
    const w = raw[key];
    if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) continue;
    const usedPercent = clampPercent(w.usedPercent);
    if (usedPercent === null) continue;
    windows.push({
      id: key,
      name: formatWindowName(w.windowDurationMins, fallback),
      usedPercent,
      remainingPercent: 100 - usedPercent,
      windowMinutes: Number.isFinite(w.windowDurationMins) ? w.windowDurationMins : undefined,
      resetsAt: parseResetMs(w.resetsAt),
    });
  }
  const creditsRaw = raw.credits;
  let balance = null;
  if (creditsRaw && typeof creditsRaw === "object") {
    if (creditsRaw.unlimited === true) {
      balance = { kind: "unlimited", label: "无限额度" };
    } else if (typeof creditsRaw.balance === "string" || typeof creditsRaw.balance === "number") {
      const n = Number(creditsRaw.balance);
      if (Number.isFinite(n)) {
        balance = { kind: "credits", amount: n, label: `Credits ${n.toFixed(2).replace(/\.00$/, "")}` };
      }
    }
  }
  const planType = typeof raw.planType === "string" && raw.planType.trim() ? raw.planType.trim() : undefined;
  return {
    windows,
    planType,
    balance,
    updatedAt,
  };
}

function parseClaudePlanType(subscription, rateLimitTier) {
  const plan = typeof subscription === "string" ? subscription.trim() : "";
  if (!plan) return undefined;
  const mult = typeof rateLimitTier === "string" ? /(?:^|_)max_(\d+x)$/i.exec(rateLimitTier.trim())?.[1] : null;
  return plan.toLowerCase() === "max" && mult ? `max_${mult.toLowerCase()}` : plan;
}

function parseClaudeUsageResponse(data, planType, updatedAt = Date.now()) {
  if (!data || typeof data !== "object") return null;
  const windows = [];
  const pushWindow = (id, name, input, windowMinutes) => {
    if (!input || typeof input !== "object") return;
    const rawPct =
      typeof input.utilization === "number"
        ? input.utilization
        : typeof input.used_percentage === "number"
          ? input.used_percentage
          : typeof input.percent === "number"
            ? input.percent
            : null;
    const usedPercent = clampPercent(rawPct);
    if (usedPercent === null) return;
    windows.push({
      id,
      name,
      usedPercent,
      remainingPercent: 100 - usedPercent,
      windowMinutes,
      resetsAt: parseResetMs(input.resets_at ?? input.resetsAt),
    });
  };
  pushWindow("five_hour", "5 小时", data.five_hour, 300);
  pushWindow("seven_day", "每周", data.seven_day, 10080);
  const fable = data.fable_weekly || data.fable_seven_day || data.seven_day_fable;
  if (fable) pushWindow("fable_weekly", "Fable 周额度", fable, 10080);

  let extra = null;
  const ex = data.extra_usage;
  if (ex && typeof ex === "object" && ex.is_enabled === true) {
    const used = Number(ex.used_credits);
    const limit = Number(ex.monthly_limit);
    const cur = typeof ex.currency === "string" && ex.currency.trim() ? ex.currency.trim().toUpperCase() : "USD";
    if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) {
      extra = {
        kind: "extra_usage",
        currencyCode: cur,
        used: used / 100,
        limit: limit / 100,
        usedPercent: clampPercent(Number.isFinite(Number(ex.utilization)) ? Number(ex.utilization) : (used / limit) * 100),
      };
    }
  }
  return { windows, planType, extra, updatedAt };
}

function parseAntigravityUsageJson(stdout, updatedAt = Date.now()) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let envelope = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === "object") {
        envelope = parsed;
        break;
      }
    } catch {}
  }
  if (!envelope) return null;
  const groups = envelope?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const windows = [];
  for (const group of groups) {
    const groupName = typeof group?.name === "string" && group.name.trim() ? group.name.trim() : "配额池";
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    for (const b of buckets) {
      if (b?.disabled === true) continue;
      if (typeof b?.remaining_fraction !== "number" || !Number.isFinite(b.remaining_fraction)) continue;
      const usedPercent = clampPercent((1 - b.remaining_fraction) * 100);
      if (usedPercent === null) continue;
      const winMins = b.window === "weekly" ? 10080 : b.window === "5h" ? 300 : undefined;
      const shortWin = b.window === "weekly" ? "每周" : b.window === "5h" ? "5 小时" : (b.name || "窗口");
      windows.push({
        id: String(b.id || `${groupName}-${shortWin}`),
        group: groupName,
        name: shortWin,
        usedPercent,
        remainingPercent: 100 - usedPercent,
        windowMinutes: winMins,
        resetsAt: parseResetMs(b.reset_time),
      });
    }
  }
  return { windows, updatedAt };
}

function parseDeepSeekBalance(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.balance_infos)) return null;
  const balances = [];
  for (const row of payload.balance_infos) {
    const code = typeof row?.currency === "string" ? row.currency.trim().toUpperCase() : "";
    const total = Number(row?.total_balance);
    const granted = Number(row?.granted_balance);
    const toppedUp = Number(row?.topped_up_balance);
    if (!/^[A-Z]{3}$/.test(code) || !Number.isFinite(total)) continue;
    balances.push({
      currencyCode: code,
      total,
      granted: Number.isFinite(granted) ? granted : 0,
      toppedUp: Number.isFinite(toppedUp) ? toppedUp : 0,
    });
  }
  if (!balances.length) return null;
  const order = (c) => (c === "USD" ? 0 : c === "CNY" ? 1 : 2);
  balances.sort((a, b) => order(a.currencyCode) - order(b.currencyCode));
  return { available: Boolean(payload.is_available), balances };
}

function parseOpenCodeGoUsage(payload, updatedAt = Date.now()) {
  if (!payload || typeof payload !== "object") return null;
  const windows = [];
  const candidates = [
    ["rolling", "5 小时", payload.rolling || payload.five_hour || payload.session, 300],
    ["weekly", "每周", payload.weekly || payload.seven_day, 10080],
    ["monthly", "每月", payload.monthly, 43200],
  ];
  for (const [id, name, raw, mins] of candidates) {
    if (!raw || typeof raw !== "object") continue;
    const pct =
      typeof raw.usedPercent === "number"
        ? raw.usedPercent
        : typeof raw.used_percentage === "number"
          ? raw.used_percentage
          : typeof raw.percent === "number"
            ? raw.percent
            : typeof raw.utilization === "number"
              ? raw.utilization * (raw.utilization <= 1 ? 100 : 1)
              : null;
    const usedPercent = clampPercent(pct);
    if (usedPercent === null) continue;
    windows.push({
      id,
      name,
      usedPercent,
      remainingPercent: 100 - usedPercent,
      windowMinutes: mins,
      resetsAt: parseResetMs(raw.resetsAt ?? raw.resets_at ?? raw.resetAt ?? raw.reset_at),
    });
  }
  return windows.length ? { windows, updatedAt } : null;
}

async function queryCodexRateLimits(inv) {
  return new Promise((resolve, reject) => {
    const child = spawn(inv.file, [...inv.prefix, "app-server"], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      env: inv.env,
    });
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error("Codex 额度查询超时")), CODEX_TIMEOUT_MS);
    child.on("error", (err) => finish(err));
    child.on("exit", (code) => {
      if (!done) finish(new Error(`Codex app-server 已退出（${code ?? "?"}）`));
    });

    const rl = readline.createInterface({ input: child.stdout });
    const send = (msg) => {
      if (!done && child.stdin.writable) {
        child.stdin.write(JSON.stringify(msg) + "\n");
      }
    };
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (msg.id === 1) {
        if (msg.error) return finish(new Error(msg.error.message || "Codex 初始化失败"));
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "account/rateLimits/read", params: {} });
      } else if (msg.id === 2) {
        if (msg.error) return finish(new Error(msg.error.message || "Codex 额度读取失败"));
        finish(null, msg.result?.rateLimits ?? null);
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "dashbear-usage", title: "DashBear", version: "0.1.4" } },
    });
  });
}

async function fetchCodexUsage(workbenchDir) {
  const base = { provider: "codex", name: "Codex", windows: [], updatedAt: Date.now() };
  let inv;
  try {
    inv = await invocation("codex", workbenchDir);
  } catch (err) {
    return { ...base, installed: false, status: "unavailable", message: err.message };
  }
  if (!inv?.file) return { ...base, installed: false, status: "unavailable", message: "未安装 Codex CLI" };

  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const authPath = path.join(codexHome, "auth.json");
  if (!(await pathExists(authPath))) {
    return { ...base, installed: true, status: "unavailable", message: "未检测到登录凭证（请先 codex login）" };
  }
  try {
    const raw = await queryCodexRateLimits(inv);
    const parsed = parseCodexRateLimits(raw);
    if (!parsed || (!parsed.windows.length && !parsed.balance)) {
      return { ...base, installed: true, status: "unavailable", message: "当前账号未返回可用额度窗口" };
    }
    return {
      ...base,
      installed: true,
      status: "ok",
      planType: parsed.planType,
      windows: parsed.windows,
      balance: parsed.balance,
      updatedAt: parsed.updatedAt,
    };
  } catch (err) {
    return { ...base, installed: true, status: "error", message: err.message || "Codex 额度查询失败" };
  }
}

async function fetchClaudeUsage(workbenchDir) {
  const base = { provider: "claude", name: "Claude Code", windows: [], updatedAt: Date.now() };
  let inv;
  try {
    inv = await invocation("claude", workbenchDir);
  } catch {
    inv = null;
  }
  const installed = Boolean(inv?.file);
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  const creds = await readJsonSafe(path.join(configDir, ".credentials.json"));
  const oauth = creds?.claudeAiOauth;
  const planType = parseClaudePlanType(oauth?.subscriptionType, oauth?.rateLimitTier);
  const token = typeof oauth?.accessToken === "string" ? oauth.accessToken.trim() : "";
  if (!token) {
    if (!installed) return { ...base, installed: false, status: "unavailable", message: "未安装 Claude Code CLI" };
    return {
      ...base,
      installed: true,
      status: "unavailable",
      planType,
      message: "未检测到 OAuth 登录凭证（API Key 模式不提供订阅窗口）",
    };
  }
  try {
    const resp = await fetch("https://api.anthropic.com/api/oauth/usage", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1.0",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (resp.status === 401 || resp.status === 403) {
      return {
        ...base,
        installed: true,
        status: "error",
        planType,
        message: "登录凭证已失效，请在 Claude Code 中重新登录",
      };
    }
    if (!resp.ok) {
      return {
        ...base,
        installed: true,
        status: "error",
        planType,
        message: `额度接口返回 HTTP ${resp.status}`,
      };
    }
    const data = await resp.json();
    const parsed = parseClaudeUsageResponse(data, planType);
    if (!parsed || (!parsed.windows.length && !parsed.extra)) {
      return { ...base, installed: true, status: "unavailable", planType, message: "未返回可用的额度窗口" };
    }
    return {
      ...base,
      installed: true,
      status: "ok",
      planType: parsed.planType,
      windows: parsed.windows,
      extraUsage: parsed.extra,
      updatedAt: parsed.updatedAt,
    };
  } catch (err) {
    return { ...base, installed: true, status: "error", planType, message: err?.message || "网络请求失败" };
  }
}

async function fetchAntigravityUsage(workbenchDir) {
  const base = { provider: "agy", name: "Antigravity", windows: [], updatedAt: Date.now() };
  let inv;
  try {
    inv = await invocation("agy", workbenchDir);
  } catch (err) {
    return { ...base, installed: false, status: "unavailable", message: err.message };
  }
  if (!inv?.file) return { ...base, installed: false, status: "unavailable", message: "未安装 Antigravity CLI" };

  const probeEnv = { ...inv.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  const verRes = await runExecFile(inv.file, [...inv.prefix, "--version"], {
    timeout: AGY_VERSION_TIMEOUT_MS,
    env: probeEnv,
  });
  const ver = parseVersion(verRes.stdout || verRes.stderr);
  if (ver && !versionGte(ver, [1, 1, 11])) {
    return { ...base, installed: true, status: "unavailable", message: "agy 版本过旧，请升级至 1.5.22+" };
  }
  const args = versionGte(ver, [1, 5, 22])
    ? [...inv.prefix, "usage", "--output-format", "json"]
    : [...inv.prefix, "-p", "/usage", "--output-format", "json", "--print-timeout", "20s"];
  const res = await runExecFile(inv.file, args, {
    timeout: AGY_USAGE_TIMEOUT_MS,
    env: probeEnv,
  });
  if (!res.ok) {
    return {
      ...base,
      installed: true,
      status: "error",
      message: res.killed ? "Antigravity 额度查询超时" : "Antigravity 额度查询失败（请确认已登录）",
    };
  }
  const parsed = parseAntigravityUsageJson(res.stdout);
  if (!parsed || !parsed.windows.length) {
    return { ...base, installed: true, status: "unavailable", message: "未返回可用的 Antigravity 额度池" };
  }
  return {
    ...base,
    installed: true,
    status: "ok",
    windows: parsed.windows,
    updatedAt: parsed.updatedAt,
  };
}

function parseMiniMaxRemainsResponse(payload, updatedAt = Date.now()) {
  if (!payload || typeof payload !== "object") return { error: "MiniMax 返回格式无效" };
  const code = payload.base_resp?.status_code;
  if (code !== undefined && code !== 0) {
    if (code === 1004) return { error: "MiniMax 登录凭证已失效，请在 mcode 中重新登录" };
    return { error: String(payload.base_resp?.status_msg || "MiniMax 额度查询失败") };
  }
  const items = Array.isArray(payload.model_remains) ? payload.model_remains : [];
  if (!items.length) return { error: "MiniMax 未返回可用额度池" };
  const chosen = items.find((it) => it?.model_name === "general") || items[0];
  const windows = [];
  if (typeof chosen.current_interval_remaining_percent === "number" && Number.isFinite(chosen.current_interval_remaining_percent)) {
    const rem = clampPercent(chosen.current_interval_remaining_percent);
    if (rem !== null) {
      windows.push({
        id: "interval",
        name: "5 小时",
        usedPercent: 100 - rem,
        remainingPercent: rem,
        windowMinutes: 300,
        resetsAt: parseResetMs(chosen.end_time),
      });
    }
  }
  if (typeof chosen.current_weekly_remaining_percent === "number" && Number.isFinite(chosen.current_weekly_remaining_percent)) {
    const rem = clampPercent(chosen.current_weekly_remaining_percent);
    if (rem !== null) {
      const weeklyReset =
        parseResetMs(chosen.weekly_end_time) ||
        (typeof chosen.weekly_remains_time === "number" && chosen.weekly_remains_time > 0
          ? updatedAt + chosen.weekly_remains_time
          : undefined);
      windows.push({
        id: "weekly",
        name: "每周",
        usedPercent: 100 - rem,
        remainingPercent: rem,
        windowMinutes: 10080,
        resetsAt: weeklyReset,
      });
    }
  }
  if (!windows.length) return { error: "MiniMax 未返回可用的百分比窗口" };
  return { windows, planType: "Coding Plan", updatedAt };
}

async function readMiniMaxCredentials() {
  const home = os.homedir();
  const candidates = [
    { file: path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public", "auth.json"), region: "cn" },
    { file: path.join(home, ".minimax", "auth", "prod", "overseas", "mcode-public", "auth.json"), region: "overseas" },
    { file: path.join(home, ".minimax", "auth", "prod", "global", "mcode-public", "auth.json"), region: "overseas" },
  ];
  for (const c of candidates) {
    const data = await readJsonSafe(c.file);
    const records = data?.records;
    if (!records || typeof records !== "object") continue;
    const list = Object.values(records).filter((r) => r && typeof r.accessToken === "string" && r.accessToken.trim());
    if (!list.length) continue;
    // Prefer the newest non-expired token if multiple records exist
    list.sort((a, b) => Number(b.expiresAtMs || 0) - Number(a.expiresAtMs || 0));
    return {
      token: list[0].accessToken.trim(),
      endpoint:
        c.region === "cn"
          ? "https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains"
          : "https://platform.minimax.io/v1/api/openplatform/coding_plan/remains",
    };
  }
  // Fallback to explicit env var if provided
  const envKey = (process.env.MINIMAX_API_KEY || "").trim();
  if (envKey) {
    const isCn = /minimaxi\.com/i.test(process.env.MINIMAX_BASE_URL || "");
    return {
      token: envKey,
      endpoint: isCn
        ? "https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains"
        : "https://platform.minimax.io/v1/api/openplatform/coding_plan/remains",
    };
  }
  return null;
}

async function readDeepSeekApiKey(dshHome) {
  const envKey = (process.env.DEEPSEEK_API_KEY || "").trim();
  if (envKey && !/[\r\n]/.test(envKey)) return envKey;
  const credsPath = path.join(dshHome, ".credentials.yaml");
  try {
    const txt = await fs.readFile(credsPath, "utf8");
    const match = /^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^"'\s\r\n#]+)["']?/m.exec(txt);
    const val = match?.[1]?.trim() || "";
    if (val && !/[\r\n]/.test(val)) return val;
  } catch {}
  return "";
}

async function readDshLocalSpend(dshHome) {
  const ledger = await readJsonSafe(path.join(dshHome, "billing", "ledger.json"));
  const cost = Number(ledger?.totals?.cost);
  if (!Number.isFinite(cost) || cost <= 0) return null;
  const currencyCode =
    typeof ledger?.currency === "string" && /^[A-Z]{3}$/i.test(ledger.currency.trim())
      ? ledger.currency.trim().toUpperCase()
      : "CNY";
  return { currencyCode, totalCost: cost };
}

async function fetchMiniMaxUsage(workbenchDir) {
  const base = { provider: "mcode", name: "MiniMax Code", windows: [], updatedAt: Date.now() };
  let inv;
  try {
    inv = await invocation("mcode", workbenchDir);
  } catch {
    inv = null;
  }
  const installed = Boolean(inv?.file);
  const creds = await readMiniMaxCredentials();
  if (!creds) {
    if (!installed) return { ...base, installed: false, status: "unavailable", message: "未安装 MiniMax Code CLI" };
    return { ...base, installed: true, status: "unavailable", message: "未检测到 MiniMax 登录凭证（请先 mcode login）" };
  }
  try {
    const resp = await fetch(creds.endpoint, {
      method: "GET",
      headers: { Authorization: `Bearer ${creds.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (resp.status === 401 || resp.status === 403) {
      return { ...base, installed, status: "error", message: "MiniMax 登录凭证已失效，请重新登录 mcode" };
    }
    if (!resp.ok) {
      return { ...base, installed, status: "error", message: `MiniMax 额度接口返回 HTTP ${resp.status}` };
    }
    const parsed = parseMiniMaxRemainsResponse(await resp.json());
    if (parsed.error) {
      return { ...base, installed, status: "error", message: parsed.error };
    }
    return {
      ...base,
      installed: true,
      status: "ok",
      planType: parsed.planType,
      windows: parsed.windows,
      updatedAt: parsed.updatedAt,
    };
  } catch (err) {
    return { ...base, installed, status: "error", message: err?.message || "MiniMax 额度请求失败" };
  }
}

async function fetchOpenCodeUsage(workbenchDir) {
  const base = { provider: "opencode", name: "OpenCode", windows: [], updatedAt: Date.now() };
  let inv;
  try {
    inv = await invocation("opencode", workbenchDir);
  } catch {
    inv = null;
  }
  const installed = Boolean(inv?.file);
  const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  const authCandidates = [
    path.join(xdgData, "opencode", "auth.json"),
    process.env.APPDATA ? path.join(process.env.APPDATA, "opencode", "auth.json") : "",
  ].filter(Boolean);
  let apiKey = (process.env.OPENCODE_API_KEY || "").trim();
  if (!apiKey) {
    for (const file of authCandidates) {
      const auth = await readJsonSafe(file);
      const key = auth?.opencode?.key || auth?.["opencode-go"]?.key;
      if (typeof key === "string" && key.trim()) {
        apiKey = key.trim();
        break;
      }
    }
  }
  if (!apiKey) {
    if (!installed) return { ...base, installed: false, status: "unavailable", message: "未安装 OpenCode CLI" };
    return { ...base, installed: true, status: "unavailable", message: "未检测到 OpenCode Go 订阅凭证" };
  }
  try {
    const resp = await fetch("https://opencode.ai/zen/go/v1/usage", {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (resp.status === 401 || resp.status === 403) {
      return { ...base, installed: true, status: "unavailable", message: "未开通 OpenCode Go 或凭证无效" };
    }
    if (!resp.ok) {
      return { ...base, installed: true, status: "error", message: `OpenCode 额度接口返回 HTTP ${resp.status}` };
    }
    const parsed = parseOpenCodeGoUsage(await resp.json());
    if (!parsed) return { ...base, installed: true, status: "unavailable", message: "未返回可用的 OpenCode 额度窗口" };
    return { ...base, installed: true, status: "ok", windows: parsed.windows, updatedAt: parsed.updatedAt };
  } catch (err) {
    return { ...base, installed: true, status: "error", message: err?.message || "网络请求失败" };
  }
}

async function fetchDeepSeekUsage(workbenchDir) {
  const base = { provider: "dsh", name: "DSH", windows: [], updatedAt: Date.now() };
  let inv;
  try {
    inv = await invocation("dsh", workbenchDir);
  } catch {
    inv = null;
  }
  const installed = Boolean(inv?.file);
  const dshHome = process.env.DASHBEAR_DSH_HOME || process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const [apiKey, localSpend] = await Promise.all([
    readDeepSeekApiKey(dshHome),
    readDshLocalSpend(dshHome),
  ]);
  if (!apiKey) {
    if (localSpend) {
      return {
        ...base,
        installed: true,
        status: "ok",
        planType: "API",
        localSpend,
        message: "未找到 DEEPSEEK_API_KEY，仅展示本机账本累计消耗",
      };
    }
    return {
      ...base,
      installed,
      status: "unavailable",
      message: installed ? "未检测到 DEEPSEEK_API_KEY（环境变量或 ~/.dsh/.credentials.yaml）" : "未安装 DSH CLI",
    };
  }
  try {
    const resp = await fetch("https://api.deepseek.com/user/balance", {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (resp.status === 401 || resp.status === 403) {
      return {
        ...base,
        installed: true,
        status: "error",
        planType: "API",
        localSpend,
        message: "DeepSeek API Key 无效或已过期",
      };
    }
    if (!resp.ok) {
      return {
        ...base,
        installed: true,
        status: "error",
        planType: "API",
        localSpend,
        message: `DeepSeek 余额接口返回 HTTP ${resp.status}`,
      };
    }
    const parsed = parseDeepSeekBalance(await resp.json());
    if (!parsed) {
      return {
        ...base,
        installed: true,
        status: localSpend ? "ok" : "unavailable",
        planType: "API",
        localSpend,
        message: "未返回可用的余额信息",
      };
    }
    return {
      ...base,
      installed: true,
      status: "ok",
      planType: "API",
      prepaidBalances: parsed.balances,
      localSpend,
      updatedAt: Date.now(),
    };
  } catch (err) {
    return {
      ...base,
      installed: true,
      status: "error",
      planType: "API",
      localSpend,
      message: err?.message || "网络请求失败",
    };
  }
}

function createAgentUsageService(workbenchDir) {
  let cache = null;
  let inFlight = null;

  async function refresh() {
    const items = await Promise.all([
      fetchCodexUsage(workbenchDir),
      fetchClaudeUsage(workbenchDir),
      fetchAntigravityUsage(workbenchDir),
      fetchMiniMaxUsage(workbenchDir),
      fetchOpenCodeUsage(workbenchDir),
      fetchDeepSeekUsage(workbenchDir),
    ]);
    const snapshot = {
      items,
      checkedAt: Date.now(),
    };
    cache = snapshot;
    return snapshot;
  }

  async function getUsage({ force = false } = {}) {
    if (!force && cache && Date.now() - cache.checkedAt < CACHE_TTL_MS) {
      return cache;
    }
    if (!inFlight) {
      inFlight = refresh().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  return { getUsage };
}

module.exports = {
  PROVIDER_META,
  parseCodexRateLimits,
  parseClaudeUsageResponse,
  parseAntigravityUsageJson,
  parseMiniMaxRemainsResponse,
  parseDeepSeekBalance,
  parseOpenCodeGoUsage,
  createAgentUsageService,
};
