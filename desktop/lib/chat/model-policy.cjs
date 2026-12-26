// 模型调用偏好、自由调度策略、角色默认与限流兜底引擎（不含任何明文密钥，自定义供应商通过 profileId 关联）。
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
  const profileId =
    cleanStr(raw.profileId, 64) && ["codex", "claude"].includes(provider) && /^[\da-f-]{36}$/i.test(raw.profileId)
      ? raw.profileId
      : undefined;
  const effort = cleanStr(raw.effort, 64);
  const autoSwitch = raw.autoSwitch === true;
  return {
    provider,
    ...(model ? { model } : {}),
    ...(profileId ? { profileId } : {}),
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
  const profileId =
    cleanStr(raw.profileId, 64) && ["codex", "claude"].includes(provider) && /^[\da-f-]{36}$/i.test(raw.profileId)
      ? raw.profileId
      : undefined;
  const effort = cleanStr(raw.effort, 64);
  const tendency = cleanMultiline(raw.tendency, 1000);
  return {
    id,
    enabled: raw.enabled !== false,
    provider,
    ...(model ? { model } : {}),
    ...(profileId ? { profileId } : {}),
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
      const profileId =
        cleanStr(entry.profileId, 64) && ["codex", "claude"].includes(p) && /^[\da-f-]{36}$/i.test(entry.profileId)
          ? entry.profileId
          : undefined;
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
      if (model || profileId || effort || Object.keys(effortByModel).length) {
        agentDefaults[p] = {
          ...(model ? { model } : {}),
          ...(profileId ? { profileId } : {}),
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

function isProfileAvailable(provider, profileId, validProfiles) {
  if (!profileId) return true;
  if (!Array.isArray(validProfiles)) return false;
  return validProfiles.some((item) => item && item.id === profileId && Boolean(item.urls?.[provider]));
}

/**
 * 根据当前仍存在的内置供应商列表清理失效的 profileId 关联：
 * - routing.rules：直接删除关联已删除供应商的规则项
 * - fallback.order：直接删除关联已删除供应商的兜底项
 * - rolePolicies：删除关联已删除供应商的角色指定（回退为跟随默认）
 * - agentDefaults：清除失效的 profileId/model/effort，保留其余模型的档位记忆
 */
function pruneDeletedProfiles(policy, validProfiles = []) {
  const p = sanitizePolicy(policy);
  let changed = false;

  const rules = (p.routing.rules || []).filter((rule) => {
    const keep = isProfileAvailable(rule.provider, rule.profileId, validProfiles);
    if (!keep) changed = true;
    return keep;
  });

  const fallbackOrder = (p.fallback.order || []).filter((route) => {
    const keep = isProfileAvailable(route.provider, route.profileId, validProfiles);
    if (!keep) changed = true;
    return keep;
  });

  const rolePolicies = {};
  for (const [roleKey, route] of Object.entries(p.rolePolicies || {})) {
    if (isProfileAvailable(route.provider, route.profileId, validProfiles)) {
      rolePolicies[roleKey] = route;
    } else {
      changed = true;
    }
  }

  const agentDefaults = {};
  for (const [prov, entry] of Object.entries(p.agentDefaults || {})) {
    if (!entry) continue;
    if (entry.profileId && !isProfileAvailable(prov, entry.profileId, validProfiles)) {
      changed = true;
      const effortByModel = entry.effortByModel && Object.keys(entry.effortByModel).length ? entry.effortByModel : undefined;
      if (effortByModel) agentDefaults[prov] = { effortByModel };
    } else {
      agentDefaults[prov] = entry;
    }
  }

  if (!changed) return { policy: p, changed: false };
  return {
    changed: true,
    policy: sanitizePolicy({
      ...p,
      routing: { ...p.routing, rules },
      agentDefaults,
      rolePolicies,
      fallback: { ...p.fallback, order: fallbackOrder },
    }),
  };
}

async function prunePolicyFile(dir, validProfiles = []) {
  const file = policyFile(dir);
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return { changed: false, policy: null };
  }
  const { policy: next, changed } = pruneDeletedProfiles(raw, validProfiles);
  if (!changed) return { changed: false, policy: next };
  const saved = await writePolicy(dir, next);
  return { changed: true, policy: saved };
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
function resolveSelection(policy, { explicit, roleId, tier, topicBot } = {}) {
  const p = sanitizePolicy(policy);
  const hasExplicitRoute = !!(explicit && (explicit.provider || explicit.model || explicit.profileId));
  const roleSlot =
    (tier === "fast" && p.rolePolicies.fast) ||
    (roleId && p.rolePolicies[roleId]) ||
    undefined;

  const base = hasExplicitRoute
    ? {
        provider: explicit.provider || roleSlot?.provider || topicBot?.provider || "codex",
        model: explicit.model,
        profileId: explicit.profileId,
        effort: explicit.effort,
      }
    : roleSlot
      ? { ...roleSlot }
      : {
          provider: topicBot?.provider || "codex",
          model: topicBot?.model,
          profileId: topicBot?.profileId,
          effort: topicBot?.effort,
        };

  const agentDef = p.agentDefaults[base.provider];
  if (!base.model && !base.profileId && agentDef) {
    if (agentDef.model) base.model = agentDef.model;
    if (agentDef.profileId) base.profileId = agentDef.profileId;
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
    ...(base.profileId ? { profileId: base.profileId } : {}),
    ...(base.effort ? { effort: base.effort } : {}),
  };
}

function sameRoute(a, b) {
  return (
    a?.provider === b?.provider &&
    (a?.profileId || "") === (b?.profileId || "") &&
    (a?.model || "") === (b?.model || "")
  );
}

/** 给出当前线路限流/不可用时的下一个顺位候选，以及是否允许自动静默切换。 */
function nextFallbackRoute(policy, current) {
  const p = sanitizePolicy(policy);
  const list = p.fallback.order;
  if (!list.length) return null;
  const idx = list.findIndex((item) => sameRoute(item, current));
  const candidates = idx >= 0 ? [...list.slice(idx + 1), ...list.slice(0, idx)] : list;
  const target = candidates.find((item) => !sameRoute(item, current));
  if (!target) return null;
  return {
    route: target,
    auto: p.fallback.mode === "auto" || target.autoSwitch === true,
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
 * 当主 Bot 点名的 Agent 或供应商不可用时，不报错阻塞任务，自动回退至角色/Agent 默认线路并返回原因。
 */
function resolveDispatchSelection(
  policy,
  { roleId, tier, topicBot, requested, profiles = [], availableProviders } = {},
) {
  const p = sanitizePolicy(policy);
  const fallbackBase = resolveSelection(p, { roleId, tier, topicBot });
  const hasRequest = !!(
    requested &&
    (requested.provider || requested.profileId || requested.model || requested.effort)
  );
  if (!hasRequest || !p.routing.enabled) {
    return { route: fallbackBase };
  }

  const rawProvider = cleanStr(requested.provider, 64)?.toLowerCase();
  const rawProfile = cleanStr(requested.profileId, 160);
  const rawModel = cleanStr(requested.model, 256);
  const rawEffort = cleanStr(requested.effort, 64);

  // 1. 解析目标 Agent
  let provider = rawProvider;
  if (provider && !providers.includes(provider)) {
    return {
      route: fallbackBase,
      fallbackReason: `请求的助手「${rawProvider}」不受支持，已自动回退至默认线路`,
    };
  }

  // 2. 若传了 profileId（支持传 UUID 或供应商显示名称），尝试匹配已配置的合法供应商
  let matchedProfile;
  if (rawProfile) {
    const lower = rawProfile.toLowerCase();
    const candidates = profiles.filter(
      (item) =>
        item &&
        (item.id === rawProfile || (typeof item.name === "string" && item.name.trim().toLowerCase() === lower)),
    );
    if (provider) {
      matchedProfile = candidates.find((item) => !!item.urls?.[provider]);
    } else {
      matchedProfile = candidates.find((item) => item.urls?.codex || item.urls?.claude);
      if (matchedProfile) {
        const hasAvail = availableProviders instanceof Set && availableProviders.size > 0;
        const codexOk = !!matchedProfile.urls?.codex && (!hasAvail || availableProviders.has("codex"));
        const claudeOk = !!matchedProfile.urls?.claude && (!hasAvail || availableProviders.has("claude"));
        provider = codexOk
          ? "codex"
          : claudeOk
            ? "claude"
            : matchedProfile.urls?.codex
              ? "codex"
              : "claude";
      }
    }
    if (!matchedProfile) {
      return {
        route: fallbackBase,
        fallbackReason: `所选自定义供应商「${rawProfile}」未配置或不支持目标助手，已自动回退至默认线路`,
      };
    }
    if (!["codex", "claude"].includes(provider || fallbackBase.provider)) {
      return {
        route: fallbackBase,
        fallbackReason: `助手「${provider || fallbackBase.provider}」不支持自定义供应商，已自动回退至默认线路`,
      };
    }
  }

  provider = provider || fallbackBase.provider;
  if (availableProviders instanceof Set && availableProviders.size > 0 && !availableProviders.has(provider)) {
    return {
      route: fallbackBase,
      fallbackReason: `所选助手「${provider}」当前未就绪，已自动回退至默认线路`,
    };
  }

  let resolvedModel = rawModel;
  let fallbackReason;
  if (matchedProfile) {
    const profileModels = Array.isArray(matchedProfile.models) ? matchedProfile.models : [];
    if (!resolvedModel) {
      resolvedModel = profileModels[0];
    } else if (!profileModels.includes(resolvedModel)) {
      const ci = profileModels.find((m) => m.toLowerCase() === resolvedModel.toLowerCase());
      if (ci) {
        resolvedModel = ci;
      } else if (profileModels[0]) {
        fallbackReason = `供应商「${matchedProfile.name}」未登记模型「${resolvedModel}」，已自动改用「${profileModels[0]}」`;
        resolvedModel = profileModels[0];
      } else {
        return {
          route: fallbackBase,
          fallbackReason: `供应商「${matchedProfile.name}」未配置可用模型，已自动回退至默认线路`,
        };
      }
    }
  }

  const explicit = {
    provider,
    ...(matchedProfile ? { profileId: matchedProfile.id } : {}),
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(rawEffort ? { effort: rawEffort } : {}),
  };
  const route = resolveSelection(p, { explicit, roleId, tier, topicBot });
  return { route, requestedApplied: true, ...(fallbackReason ? { fallbackReason } : {}) };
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
function buildRoutingContext({ policy, providerStatuses = [], catalogsByProvider = {}, profiles = [] } = {}) {
  const p = sanitizePolicy(policy);
  const lines = [];

  // 1. 可用 Agent 与已缓存模型池摘要
  const readySet = new Set(
    providerStatuses.filter((item) => item && item.available).map((item) => item.provider),
  );
  const poolLines = [];
  for (const prov of providers) {
    if (readySet.size > 0 && !readySet.has(prov)) continue;
    const officialModels = (catalogsByProvider[prov] || [])
      .filter((m) => m && !m.profileId && m.id)
      .slice(0, 8)
      .map((m) => m.id);
    const customProfiles = profiles.filter((prof) => prof && prof.urls?.[prov]);
    const parts = [];
    if (officialModels.length) parts.push(`官方: ${officialModels.join(", ")}`);
    for (const prof of customProfiles.slice(0, 6)) {
      const mList = Array.isArray(prof.models) && prof.models.length ? prof.models.slice(0, 4).join(", ") : "默认模型";
      parts.push(`供应商「${prof.name}」(profileId="${prof.id}"): ${mList}`);
    }
    const def = p.agentDefaults[prov];
    const defNote = def?.model ? ` [默认: ${def.model}${def.effort ? `/${def.effort}` : ""}]` : "";
    if (parts.length || readySet.has(prov) || defNote) {
      poolLines.push(`- \`${prov}\`（${PROVIDER_LABELS[prov] || prov}）${defNote}${parts.length ? `：${parts.join("；")}` : ""}`);
    }
  }

  const activeRules = (p.routing.rules || []).filter(
    (r) => r.enabled && isProfileAvailable(r.provider, r.profileId, profiles),
  );
  const compiledRules = activeRules.map((r) => {
    const provLabel = PROVIDER_LABELS[r.provider] || r.provider;
    const prof = r.profileId ? profiles.find((x) => x && x.id === r.profileId) : null;
    const targetName = prof ? `${provLabel} · 内部供应商「${prof.name}」` : provLabel;
    const params = [
      `provider=${r.provider}`,
      ...(r.profileId ? [`profileId="${r.profileId}"`] : []),
      ...(r.model ? [`model="${r.model}"`] : []),
      ...(r.effort ? [`effort="${r.effort}"`] : []),
    ].join(", ");
    const tendency = r.tendency || "按场景按需调用";
    return `- ${targetName}${r.model ? ` / ${r.model}` : ""}${r.effort ? `（${r.effort}）` : ""} [${params}]：${tendency}`;
  });
  const hasRules = Boolean(p.routing.enabled && compiledRules.length > 0);
  const hasStrategy = Boolean(p.routing.enabled && p.routing.instructions);
  const hasCustomProfiles = profiles.length > 0;
  const brief = policyBrief(p);
  if (!hasRules && !hasStrategy && !hasCustomProfiles && !brief && !poolLines.length) {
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
      "派工选型用法：调用 `dashbear_propose_expert` 时，可直接传入可选参数 `provider`、`profileId`（自定义供应商 ID 或名称）、`model`、`effort` 按上述策略精准选配子会话；留空时由宿主按角色/默认配置自动兜底。",
    );
  }

  const text = lines.join("\n\n");
  const key = createHash("sha256").update(text).digest("hex").slice(0, 16);
  return { key, text, empty: false };
}

/** 为主 Bot 生成精简的 1-2 行模型偏好提示（绝不含密钥），动态兼容任意已注册插件角色。 */
function policyBrief(policy, roleNames = {}) {
  const p = sanitizePolicy(policy);
  const parts = [];
  const builtinNames = { core: "课题Bot", general: "通用执行", fast: "快速核查" };
  const mergedNames = { ...builtinNames, ...(roleNames && typeof roleNames === "object" ? roleNames : {}) };
  for (const [k, r] of Object.entries(p.rolePolicies || {})) {
    if (!r || typeof r !== "object" || !r.provider) continue;
    const label = mergedNames[k] || k;
    parts.push(`${label}=${r.provider}/${r.model || "默认"}${r.effort ? `(${r.effort})` : ""}`);
  }
  return parts.length ? `当前角色默认指定：${parts.join("，")}。` : "";
}

module.exports = {
  DEFAULT_POLICY,
  sanitizePolicy,
  pruneDeletedProfiles,
  prunePolicyFile,
  readPolicySync,
  writePolicy,
  resolveSelection,
  resolveDispatchSelection,
  nextFallbackRoute,
  rememberModelEffort,
  buildRoutingContext,
  policyBrief,
};
