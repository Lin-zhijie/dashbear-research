// 模型调用偏好、自由调度策略、角色默认（不含任何明文密钥）。
const { createHash } = require("node:crypto");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { providers } = require("./transport.cjs");

const DEFAULT_POLICY = Object.freeze({
  version: 1,
  dispatch: {
    autoStart: true,
    wakeupParent: true,
    workerPermission: "inherit",
    botApproval: true,
    runningSendMode: "queue",
  },
  routing: {
    enabled: true,
    instructions: "",
    rules: [],
  },
  agentDefaults: {},
  rolePolicies: {},
  fallback: {
    mode: "prompt",
    order: [],
  },
});

function cleanStr(v, max = 256) {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s && s.length <= max && !/[\0\r\n]/.test(s) ? s : undefined;
}

function cleanMultiline(v, max = 8000) {
  if (typeof v !== "string") return "";
  const s = v.replace(/\r\n?/g, "\n").trim();
  if (!s || s.includes("\0")) return "";
  return s.length > max ? s.slice(0, max) : s;
}

function sanitizeRoute(raw) {
  if (!raw || typeof raw !== "object") return null;
  const provider = providers.includes(raw.provider) ? raw.provider : undefined;
  if (!provider) return null;
  const model = cleanStr(raw.model, 256);
  const effort = cleanStr(raw.effort, 64);
  const autoSwitch = raw.autoSwitch === true;
  return {
    provider,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(autoSwitch ? { autoSwitch: true } : {}),
  };
}

function sanitizeRule(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const provider = providers.includes(raw.provider) ? raw.provider : undefined;
  if (!provider) return null;
  const id = cleanStr(raw.id, 64) || `rule-${idx + 1}`;
  const model = cleanStr(raw.model, 256);
  const effort = cleanStr(raw.effort, 64);
  const tendency = cleanMultiline(raw.tendency, 1000);
  return {
    id,
    enabled: raw.enabled !== false,
    provider,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    tendency,
  };
}

function sanitizePolicy(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const validWorkerPerm = ["inherit", "autoReview", "fullAccess", "default"].includes(
    input.dispatch?.workerPermission,
  )
    ? input.dispatch.workerPermission
    : "inherit";
  const runningSendMode = input.dispatch?.runningSendMode === "steer" ? "steer" : "queue";
  const dispatch = {
    autoStart: input.dispatch?.autoStart !== false,
    wakeupParent: input.dispatch?.wakeupParent !== false,
    workerPermission: validWorkerPerm,
    botApproval: input.dispatch?.botApproval !== false,
    runningSendMode,
  };
  const rules = Array.isArray(input.routing?.rules)
    ? input.routing.rules.map((r, i) => sanitizeRule(r, i)).filter(Boolean).slice(0, 32)
    : [];
  const routing = {
    enabled: input.routing?.enabled !== false,
    instructions: cleanMultiline(input.routing?.instructions, 8000),
    rules,
  };
  const agentDefaults = {};
  if (input.agentDefaults && typeof input.agentDefaults === "object") {
    for (const p of providers) {
      const entry = input.agentDefaults[p];
      if (!entry || typeof entry !== "object") continue;
      const model = cleanStr(entry.model, 256);
      const effort = cleanStr(entry.effort, 64);
      const effortByModel = {};
      if (entry.effortByModel && typeof entry.effortByModel === "object") {
        let count = 0;
        for (const [m, e] of Object.entries(entry.effortByModel)) {
          if (count >= 64) break;
          const mk = cleanStr(m, 256);
          const ev = cleanStr(e, 64);
          if (mk && ev) {
            effortByModel[mk] = ev;
            count++;
          }
        }
      }
      if (model || effort || Object.keys(effortByModel).length) {
        agentDefaults[p] = {
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(Object.keys(effortByModel).length ? { effortByModel } : {}),
        };
      }
    }
  }
  const rolePolicies = {};
  if (input.rolePolicies && typeof input.rolePolicies === "object") {
    for (const [roleKey, entry] of Object.entries(input.rolePolicies)) {
      if (!/^[\w-]{1,64}$/.test(roleKey)) continue;
      const clean = sanitizeRoute(entry);
      if (clean) {
        delete clean.autoSwitch;
        rolePolicies[roleKey] = clean;
      }
    }
  }
  // 兼容保存旧版偏好。运行时不再消费备选线路，也不自动替换用户选择。
  const fallbackMode = input.fallback?.mode === "auto" ? "auto" : "prompt";
  const fallbackOrder = Array.isArray(input.fallback?.order)
    ? input.fallback.order.map(sanitizeRoute).filter(Boolean).slice(0, 16)
    : [];
  return {
    version: 1,
    dispatch,
    routing,
    agentDefaults,
    rolePolicies,
    fallback: {
      mode: fallbackMode,
      order: fallbackOrder,
    },
  };
}

function policyFile(dir) {
  return path.join(dir, "model-policy.json");
}

function readPolicySync(dir, { defaultAutoStart = true } = {}) {
  try {
    const raw = JSON.parse(fsSync.readFileSync(policyFile(dir), "utf8"));
    return sanitizePolicy(raw);
  } catch {
    return sanitizePolicy({
      ...DEFAULT_POLICY,
      dispatch: { ...DEFAULT_POLICY.dispatch, autoStart: defaultAutoStart },
    });
  }
}

async function writePolicy(dir, next) {
  const clean = sanitizePolicy(next);
  const file = policyFile(dir);
  const tmp = file + ".tmp";
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(clean, null, 2), "utf8");
  await fs.rename(tmp, file);
  return clean;
}

/**
 * 四层解析新建会话/派工/常驻专家的默认线路：
 * L4: explicit（本次显式传入，如用户在新建弹窗手动选的）
 * L3: rolePolicies[tier === "fast" ? "fast" : roleId]（全局角色/任务定位槽）
 * L2: topicBot（本课题 Bot 默认线路）
 * L1: agentDefaults[provider]（各 Agent 全局默认模型与强度 + effortByModel 记忆）
 */
function resolveSelection(policy, { explicit, roleId, tier, topicBot, availableProviders } = {}) {
  const p = sanitizePolicy(policy);
  const hasExplicitRoute = !!(explicit && (explicit.provider || explicit.model));
  const roleSlot =
    (tier === "fast" && p.rolePolicies.fast) ||
    (roleId && p.rolePolicies[roleId]) ||
    undefined;

  const base = hasExplicitRoute
    ? {
        provider: explicit.provider || roleSlot?.provider || topicBot?.provider || "codex",
        model: explicit.model,
        effort: explicit.effort,
      }
    : roleSlot
      ? { ...roleSlot }
      : {
          provider: topicBot?.provider || "codex",
          model: topicBot?.model,
          effort: topicBot?.effort,
        };

  if (availableProviders && !availableProviders.has(base.provider)) {
    const replacement = [topicBot?.provider, ...availableProviders].find(id => availableProviders.has(id));
    if (!replacement) throw Error("未发现本机 CLI，请在「Agent 管理」重新检测。");
    base.provider = replacement;
    base.model = replacement === topicBot?.provider ? topicBot.model : undefined;
    base.effort = replacement === topicBot?.provider ? topicBot.effort : undefined;
  }
  const agentDef = p.agentDefaults[base.provider];
  if (!base.model && agentDef?.model) {
    base.model = agentDef.model;
  }
  if (!base.effort && agentDef) {
    if (base.model && agentDef.effortByModel?.[base.model]) {
      base.effort = agentDef.effortByModel[base.model];
    } else if (!base.model || base.model === agentDef.model) {
      if (agentDef.effort) base.effort = agentDef.effort;
    }
  }
  return {
    provider: base.provider,
    ...(base.model ? { model: base.model } : {}),
    ...(base.effort ? { effort: base.effort } : {}),
  };
}

function rememberModelEffort(policy, provider, model, effort) {
  if (!providers.includes(provider) || !model || !effort) return null;
  const p = sanitizePolicy(policy);
  const current = p.agentDefaults[provider] || {};
  const map = { ...(current.effortByModel || {}) };
  if (map[model] === effort) return null;
  map[model] = effort;
  return {
    ...p,
    agentDefaults: {
      ...p.agentDefaults,
      [provider]: { ...current, effortByModel: map },
    },
  };
}

/**
 * 派工时解析主 Bot / 常驻专家显式点名的模型线路，并带优雅容错回退。
 * 当主 Bot 点名的 Agent 不可用时，不报错阻塞任务，自动回退至角色/Agent 默认线路并返回原因。
 */
function resolveDispatchSelection(
  policy,
  { roleId, tier, topicBot, requested, availableProviders } = {},
) {
  const p = sanitizePolicy(policy);
  const fallbackBase = resolveSelection(p, { roleId, tier, topicBot, availableProviders });
  const hasRequest = !!(requested && (requested.provider || requested.model || requested.effort));
  if (!hasRequest || !p.routing.enabled) {
    return { route: fallbackBase };
  }

  const rawProvider = cleanStr(requested.provider, 64)?.toLowerCase();
  const rawModel = cleanStr(requested.model, 256);
  const rawEffort = cleanStr(requested.effort, 64);

  let provider = rawProvider;
  if (provider && !providers.includes(provider)) {
    return {
      route: fallbackBase,
      fallbackReason: `请求的助手「${rawProvider}」不受支持，已自动回退至默认线路`,
    };
  }

  provider = provider || fallbackBase.provider;
  if (availableProviders instanceof Set && availableProviders.size > 0 && !availableProviders.has(provider)) {
    return {
      route: fallbackBase,
      fallbackReason: `所选助手「${provider}」当前未就绪，已自动回退至默认线路`,
    };
  }

  const explicit = {
    provider,
    ...(rawModel ? { model: rawModel } : {}),
    ...(rawEffort ? { effort: rawEffort } : {}),
  };
  const route = resolveSelection(p, { explicit, roleId, tier, topicBot });
  return { route, requestedApplied: true };
}

const PROVIDER_LABELS = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
  mcode: "MiniMax Code",
  dsh: "DSH",
  opencode: "OpenCode",
};

/**
 * 为有权派工的席位（课题 Bot 与页面常驻 Bot）组装紧凑的「可用模型池与调度策略」增量块（绝不含密钥）。
 */
function buildRoutingContext({ policy, providerStatuses = [], catalogsByProvider = {} } = {}) {
  const p = sanitizePolicy(policy);
  const lines = [];

  // 1. 可用 Agent 与已缓存模型池摘要
  const readySet = new Set(
    providerStatuses.filter((item) => item && item.available).map((item) => item.provider),
  );
  const poolLines = [];
  for (const prov of providers) {
    if (!readySet.has(prov)) continue;
    const models = (catalogsByProvider[prov] || [])
      .filter((m) => m && m.id)
      .slice(0, 8)
      .map((m) => m.id);
    const def = p.agentDefaults[prov];
    const defNote = def?.model ? ` [默认: ${def.model}${def.effort ? `/${def.effort}` : ""}]` : "";
    if (models.length || readySet.has(prov) || defNote) {
      poolLines.push(`- \`${prov}\`（${PROVIDER_LABELS[prov] || prov}）${defNote}${models.length ? `：${models.join(", ")}` : ""}`);
    }
  }

  const activeRules = (p.routing.rules || []).filter((r) => r.enabled && readySet.has(r.provider));
  const compiledRules = activeRules.map((r) => {
    const provLabel = PROVIDER_LABELS[r.provider] || r.provider;
    const params = [
      `provider=${r.provider}`,
      ...(r.model ? [`model="${r.model}"`] : []),
      ...(r.effort ? [`effort="${r.effort}"`] : []),
    ].join(", ");
    const tendency = r.tendency || "按场景按需调用";
    return `- ${provLabel}${r.model ? ` / ${r.model}` : ""}${r.effort ? `（${r.effort}）` : ""} [${params}]：${tendency}`;
  });
  const hasRules = Boolean(p.routing.enabled && compiledRules.length > 0);
  const hasStrategy = Boolean(p.routing.enabled && p.routing.instructions);
  const brief = policyBrief(p, {}, readySet);
  if (!hasRules && !hasStrategy && !brief && !poolLines.length) {
    return { key: "empty", text: "", empty: true };
  }

  if (poolLines.length) {
    lines.push("当前本机可用助手与模型池：\n" + poolLines.join("\n"));
  }
  if (brief) {
    lines.push(brief);
  }
  if (hasRules || hasStrategy) {
    const sections = [];
    if (hasRules) sections.push(compiledRules.join("\n"));
    if (hasStrategy) sections.push(p.routing.instructions);
    lines.push(
      "研究者自定义模型调用倾向与策略（非强制顺序，按任务场景择优选用；优先级：本轮用户口头点名 > 课题 SOUL.md 显式限制 > 以下倾向 > 角色/助手默认）：\n" +
        sections.join("\n\n"),
    );
  }
  if (p.routing.enabled) {
    lines.push(
      "派工选型用法：调用 `dashbear_propose_expert` 时，可直接传入可选参数 `provider`、`model`、`effort` 按上述策略精准选配子会话；留空时由宿主按角色/默认配置自动兜底。",
    );
  }

  const text = lines.join("\n\n");
  const key = createHash("sha256").update(text).digest("hex").slice(0, 16);
  return { key, text, empty: false };
}

/** 为主 Bot 生成精简的 1-2 行模型偏好提示（绝不含密钥），动态兼容任意已注册插件角色。 */
function policyBrief(policy, roleNames = {}, readySet) {
  const p = sanitizePolicy(policy);
  const parts = [];
  const builtinNames = { core: "课题Bot", general: "通用执行", fast: "快速核查" };
  const mergedNames = { ...builtinNames, ...(roleNames && typeof roleNames === "object" ? roleNames : {}) };
  for (const [k, r] of Object.entries(p.rolePolicies || {})) {
    if (!r || typeof r !== "object" || !r.provider || (readySet && !readySet.has(r.provider))) continue;
    const label = mergedNames[k] || k;
    parts.push(`${label}=${r.provider}/${r.model || "默认"}${r.effort ? `(${r.effort})` : ""}`);
  }
  return parts.length ? `当前角色默认指定：${parts.join("，")}。` : "";
}

module.exports = {
  DEFAULT_POLICY,
  sanitizePolicy,
  readPolicySync,
  writePolicy,
  resolveSelection,
  resolveDispatchSelection,
  rememberModelEffort,
  buildRoutingContext,
  policyBrief,
};
