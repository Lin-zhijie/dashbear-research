import { isImeKey } from "../ime.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CachedCatalogModel,
  ChatProvider,
  ModelCatalogSnapshot,
  ModelPolicy,
  ModelRoute,
  PolicyRule,
  RunningSendMode,
} from "../chat-types.js";
import {
  ArrowUpIcon,
  ChevronRightIcon,
  CloseIcon,
  CpuIcon,
  RefreshIcon,
  SparklesIcon,
  UsersIcon,
} from "../icons.js";
import { ToolIcon } from "./ToolIcon.js";
import { providers } from "./sessions/logic.js";
import { recentModels, watchModelSettings } from "./sessions/modelCatalog.js";
import { useAutoModelDiscovery } from "./modelCatalogSync.js";
import "./model-policy.css";

const PROVIDER_LIST = Object.keys(providers) as ChatProvider[];

const EFFORT_LABELS: Record<string, string> = {
  none: "无 (none)",
  minimal: "最低 (minimal)",
  low: "低 (low)",
  medium: "中 (medium)",
  high: "高 (high)",
  xhigh: "超高 (xhigh)",
  max: "最高 (max)",
};
const DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"];

const ROLE_SLOTS = [
  { id: "core", name: "课题 Bot（主统筹）", hint: "拆解任务、方案决策与最终验收" },
  { id: "general", name: "通用执行子会话", hint: "常规代码实现、文档与实验脚本" },
  { id: "literature", name: "文献专家", hint: "文献检索、出处核验与长文精读" },
  { id: "diagram", name: "绘图专家", hint: "架构梳理、配色版式与科研图示" },
  { id: "news", name: "新闻专家", hint: "前沿线索追踪与信源整理" },
  { id: "fast", name: "快速核查（轻量档）", hint: "短平快探索、目录梳理与快速核对" },
];

const STRATEGY_TEMPLATES = [
  {
    id: "balanced",
    label: "省钱主力 + 旗舰把关",
    text:
      "- 复杂架构设计、论文核心把关与关键疑难排查：优先使用主力旗舰模型（高强度）。\n" +
      "- 常规代码实现、批量整理、测试与独立复核：优先派给性价比高的自定义供应商或快速模型。\n" +
      "- 轻量检索、文件盘点与快速查证：使用轻量模型与中/低推理强度，控制成本与等待时间。",
  },
  {
    id: "specialty",
    label: "按专长分流",
    text:
      "- 复杂工程实现与代码重构：优先派给 Codex。\n" +
      "- 长文精读、文献综述与严谨写作：优先派给 Claude Code。\n" +
      "- 界面视觉设计、绘图排版与多模态任务：优先派给 Antigravity。\n" +
      "- 可并行的独立子任务尽量同时派发多个子会话推进。",
  },
  {
    id: "flagship",
    label: "全速旗舰优先",
    text:
      "- 追求最高交付质量：核心分析、代码改动与关键审校均优先调用各助手的旗舰模型（high 档）。\n" +
      "- 仅在纯粹的格式转换、文件清单整理等简单机械任务中使用快速模型。",
  },
];

const EMPTY_POLICY: ModelPolicy = {
  version: 1,
  dispatch: {
    autoStart: true,
    wakeupParent: true,
    workerPermission: "inherit",
    botApproval: true,
    runningSendMode: "queue",
  },
  routing: { enabled: true, instructions: "", rules: [] },
  agentDefaults: {},
  rolePolicies: {},
  fallback: { mode: "prompt", order: [] },
};

const MANUAL_OPTION = "__manual__";
const CUSTOM_AGENTS: ChatProvider[] = ["codex", "claude"];

export type CustomProviderSource = {
  value: string;
  provider: ChatProvider;
  profileId: string;
  profileName: string;
  models: string[];
};

export function encodeModelChoice(profileId: string | undefined, model: string | undefined) {
  if (!model) return "";
  return profileId ? `p:${profileId}:${model}` : `o:${model}`;
}

export function decodeModelChoice(value: string): { profileId?: string; model?: string } {
  if (!value) return {};
  if (value.startsWith("p:")) {
    const second = value.indexOf(":", 2);
    if (second > 2) {
      const profileId = value.slice(2, second) || undefined;
      const model = value.slice(second + 1) || undefined;
      return { ...(profileId ? { profileId } : {}), ...(model ? { model } : {}) };
    }
  }
  if (value.startsWith("o:")) {
    const model = value.slice(2) || undefined;
    return model ? { model } : {};
  }
  return { model: value };
}

export function encodeSourceChoice(provider: ChatProvider, profileId?: string) {
  return profileId ? `profile:${provider}:${profileId}` : `agent:${provider}`;
}

export function decodeSourceChoice(value: string): { provider: ChatProvider; profileId?: string } {
  if (value.startsWith("profile:")) {
    const rest = value.slice("profile:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) {
      return {
        provider: rest.slice(0, sep) as ChatProvider,
        profileId: rest.slice(sep + 1) || undefined,
      };
    }
  }
  if (value.startsWith("agent:")) {
    return { provider: value.slice("agent:".length) as ChatProvider };
  }
  return { provider: value as ChatProvider };
}

export function buildCustomProviderSources(
  profiles: ModelCatalogSnapshot["profiles"] | undefined,
): CustomProviderSource[] {
  if (!Array.isArray(profiles) || !profiles.length) return [];
  const out: CustomProviderSource[] = [];
  for (const prof of profiles) {
    if (!prof?.id || !prof?.urls) continue;
    for (const agent of CUSTOM_AGENTS) {
      if (!prof.urls[agent]) continue;
      out.push({
        value: encodeSourceChoice(agent, prof.id),
        provider: agent,
        profileId: prof.id,
        profileName: prof.name || "内置供应商",
        models: Array.isArray(prof.models) ? prof.models : [],
      });
    }
  }
  return out;
}

function mergeCatalogModels(
  provider: ChatProvider,
  backendCatalog: ModelCatalogSnapshot | null,
): CachedCatalogModel[] {
  const out: CachedCatalogModel[] = [];
  const seen = new Set<string>();
  const push = (m: CachedCatalogModel) => {
    if (!m?.id) return;
    const key = `${m.profileId || ""}\0${m.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(m);
  };
  for (const m of backendCatalog?.byProvider?.[provider] || []) push(m);
  // 同时合并渲染层近期快照，确保刚在聊天页打开过的模型立即可选
  for (const m of recentModels(provider)?.models || []) {
    push({
      id: m.id,
      label: m.label || m.id,
      ...(m.group ? { group: m.group } : {}),
      ...(m.profileId ? { profileId: m.profileId } : {}),
      efforts: m.efforts || [],
    });
  }
  return out;
}

function SourceSelect({
  provider,
  profileId,
  customSources,
  allowEmpty,
  emptyLabel,
  className,
  ariaLabel,
  disabled,
  onChange,
}: {
  provider?: ChatProvider;
  profileId?: string;
  customSources: CustomProviderSource[];
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (next: { provider: ChatProvider; profileId?: string } | null) => void;
}) {
  const hasMatchedCustom =
    Boolean(provider && profileId) &&
    customSources.some((src) => src.provider === provider && src.profileId === profileId);
  const orphanedCustom = Boolean(provider && profileId && !hasMatchedCustom);
  const currentValue = !provider
    ? ""
    : profileId
      ? encodeSourceChoice(provider, profileId)
      : encodeSourceChoice(provider);

  return (
    <select
      className={className || "db-select mp-rule-agent-sel"}
      aria-label={ariaLabel}
      disabled={disabled}
      value={currentValue}
      onChange={(e) => {
        const val = e.target.value;
        if (!val) {
          onChange(null);
          return;
        }
        onChange(decodeSourceChoice(val));
      }}
    >
      {allowEmpty && <option value="">{emptyLabel || "跟随默认"}</option>}
      {orphanedCustom && (
        <option value={currentValue} disabled>
          已删除的内置供应商（{providers[provider!]}）
        </option>
      )}
      <optgroup label="官方 Agent CLI">
        {PROVIDER_LIST.map((p) => (
          <option key={`agent:${p}`} value={encodeSourceChoice(p)}>
            {providers[p]}（官方）
          </option>
        ))}
      </optgroup>
      {customSources.length > 0 && (
        <optgroup label="内置模型供应商（自配线路）">
          {customSources.map((src) => (
            <option key={src.value} value={src.value}>
              内置 · {src.profileName}（{providers[src.provider]}）
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

function ModelSelect({
  provider,
  profileId,
  scopedProfileId,
  scopedProfileName,
  model,
  effort,
  models,
  ariaLabel,
  probing,
  disabled,
  onEnsureModels,
  onChange,
}: {
  provider: ChatProvider;
  profileId?: string;
  scopedProfileId?: string;
  scopedProfileName?: string;
  model?: string;
  effort?: string;
  models: CachedCatalogModel[];
  ariaLabel: string;
  probing?: boolean;
  disabled?: boolean;
  onEnsureModels?: () => void;
  onChange: (next: { profileId?: string; model?: string; effort?: string }) => void;
}) {
  const scopedModels = useMemo(
    () => (scopedProfileId ? models.filter((m) => m.profileId === scopedProfileId) : []),
    [models, scopedProfileId],
  );
  const official = useMemo(
    () => (scopedProfileId ? [] : models.filter((m) => !m.profileId)),
    [models, scopedProfileId],
  );
  const customGroups = useMemo(() => {
    if (scopedProfileId) return [];
    const map = new Map<string, CachedCatalogModel[]>();
    for (const m of models) {
      if (!m.profileId) continue;
      const g = m.group || "内置供应商";
      const list = map.get(g) || [];
      list.push(m);
      map.set(g, list);
    }
    return [...map.entries()];
  }, [models, scopedProfileId]);

  const effectiveProfileId = scopedProfileId || profileId;
  const activePool = scopedProfileId ? scopedModels : models;
  const currentValue = encodeModelChoice(effectiveProfileId, model);
  const inCatalog = !model || activePool.some((m) => encodeModelChoice(m.profileId, m.id) === currentValue);
  const [manualOpen, setManualOpen] = useState(false);
  const showManual = manualOpen || (!inCatalog && !!model);

  const selectedMeta = useMemo(
    () => activePool.find((m) => encodeModelChoice(m.profileId, m.id) === currentValue),
    [activePool, currentValue],
  );
  const effortChoices = useMemo(() => {
    const raw = selectedMeta?.efforts?.length ? selectedMeta.efforts : DEFAULT_EFFORTS;
    const set = new Set(raw);
    if (effort) set.add(effort);
    return [...set];
  }, [selectedMeta, effort]);

  return (
    <div className="mp-picker-pair">
      <select
        className="db-select mp-model-sel"
        aria-label={`${ariaLabel}模型`}
        disabled={disabled}
        value={showManual ? MANUAL_OPTION : currentValue}
        onFocus={() => onEnsureModels?.()}
        onMouseDown={() => onEnsureModels?.()}
        onChange={(e) => {
          const val = e.target.value;
          if (val === MANUAL_OPTION) {
            setManualOpen(true);
            return;
          }
          setManualOpen(false);
          if (!val) {
            onChange({ ...(scopedProfileId ? { profileId: scopedProfileId } : {}), effort });
            return;
          }
          const decoded = decodeModelChoice(val);
          const resolvedProfileId = scopedProfileId || decoded.profileId;
          const meta = activePool.find((m) => encodeModelChoice(m.profileId, m.id) === val);
          const nextEffort =
            effort && (!meta?.efforts?.length || meta.efforts.includes(effort)) ? effort : undefined;
          onChange({
            ...(resolvedProfileId ? { profileId: resolvedProfileId } : {}),
            ...(decoded.model ? { model: decoded.model } : {}),
            effort: nextEffort,
          });
        }}
      >
        <option value="">
          {scopedProfileId
            ? `默认（跟随 ${scopedProfileName || "该供应商"} 首个模型）`
            : probing && official.length === 0
              ? `正在检测 ${providers[provider]} 可用模型…`
              : `默认（跟随 ${providers[provider]} 官方）`}
        </option>
        {scopedProfileId && scopedModels.length > 0 && (
          <optgroup label={`内置模型供应商 · ${scopedProfileName || scopedModels[0]?.group || "自配线路"}`}>
            {scopedModels.map((m) => (
              <option key={encodeModelChoice(m.profileId, m.id)} value={encodeModelChoice(m.profileId, m.id)}>
                {m.label}
              </option>
            ))}
          </optgroup>
        )}
        {!scopedProfileId &&
          customGroups.map(([groupName, list]) => (
            <optgroup key={groupName} label={`内置模型供应商 · ${groupName}`}>
              {list.map((m) => (
                <option key={encodeModelChoice(m.profileId, m.id)} value={encodeModelChoice(m.profileId, m.id)}>
                  [内置 · {groupName}] {m.label}
                </option>
              ))}
            </optgroup>
          ))}
        {!scopedProfileId && official.length > 0 && (
          <optgroup label={`官方模型 · ${providers[provider]}`}>
            {official.map((m) => (
              <option key={encodeModelChoice(undefined, m.id)} value={encodeModelChoice(undefined, m.id)}>
                {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
              </option>
            ))}
          </optgroup>
        )}
        <option value={MANUAL_OPTION}>手动输入其他模型 ID…</option>
      </select>

      {showManual && (
        <input
          className="db-input mp-manual-input"
          placeholder="输入模型 ID（回车保存）"
          aria-label={`${ariaLabel}自定义模型 ID`}
          disabled={disabled}
          value={model || ""}
          onChange={(e) =>
            onChange({
              ...(effectiveProfileId ? { profileId: effectiveProfileId } : {}),
              model: e.target.value.trim() || undefined,
              effort,
            })
          }
        />
      )}

      <select
        className="db-select mp-effort-sel"
        aria-label={`${ariaLabel}推理强度`}
        disabled={disabled}
        value={effort || ""}
        onChange={(e) =>
          onChange({
            ...(effectiveProfileId ? { profileId: effectiveProfileId } : {}),
            model,
            effort: e.target.value || undefined,
          })
        }
      >
        <option value="">默认强度</option>
        {effortChoices.map((lv) => (
          <option key={lv} value={lv}>
            {EFFORT_LABELS[lv] || lv}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ModelPolicyPanel() {
  const [policy, setPolicy] = useState<ModelPolicy>(EMPTY_POLICY);
  const [catalog, setCatalog] = useState<ModelCatalogSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [strategyDraft, setStrategyDraft] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [draftRoute, setDraftRoute] = useState<ModelRoute>({ provider: "codex", effort: "high" });
  const strategyRef = useRef<HTMLTextAreaElement>(null);

  const normalizePolicy = useCallback((pol: Partial<ModelPolicy> | null | undefined): ModelPolicy => ({
    ...EMPTY_POLICY,
    ...pol,
    dispatch: {
      autoStart: pol?.dispatch?.autoStart !== false,
      wakeupParent: pol?.dispatch?.wakeupParent !== false,
      workerPermission: pol?.dispatch?.workerPermission || "inherit",
      botApproval: pol?.dispatch?.botApproval !== false,
      runningSendMode: pol?.dispatch?.runningSendMode === "steer" ? "steer" : "queue",
    },
    routing: {
      enabled: pol?.routing?.enabled !== false,
      instructions: pol?.routing?.instructions || "",
      rules: Array.isArray(pol?.routing?.rules) ? pol.routing.rules : [],
    },
  }), []);

  const loadAll = useCallback(async () => {
    const [pol, cat] = await Promise.all([
      window.dashbear.chat.getModelPolicy().catch(() => EMPTY_POLICY),
      window.dashbear.chat.listModelCatalog().catch(() => ({ byProvider: {}, profiles: [] })),
    ]);
    const normalized = normalizePolicy(pol);
    setPolicy(normalized);
    setStrategyDraft(normalized.routing?.instructions || "");
    if (normalized.routing?.instructions) setNotesOpen(true);
    setCatalog(cat);
    if (Object.keys(normalized.rolePolicies || {}).length > 0) setRolesOpen(true);
    if ((normalized.fallback?.order || []).length > 0) setFallbackOpen(true);
    setLoaded(true);
  }, [normalizePolicy]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 当「模型供应商」页新增、修改或删除内置供应商后，自动同步最新目录与模型策略（清理已删除供应商的残留项）。
  useEffect(() => {
    const stop = watchModelSettings(() => {
      void Promise.all([
        window.dashbear.chat.listModelCatalog(),
        window.dashbear.chat.getModelPolicy(),
      ])
        .then(([cat, pol]) => {
          setCatalog(cat);
          if (pol) {
            const normalized = normalizePolicy(pol);
            setPolicy(normalized);
            setStrategyDraft(normalized.routing?.instructions || "");
          }
        })
        .catch(() => {});
    });
    return () => {
      stop();
    };
  }, []);

  const showToast = useCallback((note: string) => {
    setStatus(note);
    window.setTimeout(() => setStatus((prev) => (prev === note ? "" : prev)), 2400);
  }, []);

  async function commit(next: ModelPolicy, note = "已保存") {
    setPolicy(next);
    setSaving(true);
    try {
      const saved = await window.dashbear.chat.saveModelPolicy(next);
      setPolicy(saved);
      showToast(note);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const { probing, ensureProviderModels, refreshProviderModels } = useAutoModelDiscovery(
    catalog,
    setCatalog,
    showToast,
  );

  const modelsByProvider = useMemo(() => {
    const map = {} as Record<ChatProvider, CachedCatalogModel[]>;
    for (const p of PROVIDER_LIST) map[p] = mergeCatalogModels(p, catalog);
    return map;
  }, [catalog]);

  const customSources = useMemo(
    () => buildCustomProviderSources(catalog?.profiles),
    [catalog?.profiles],
  );

  const rules = policy.routing?.rules || [];

  function saveRules(nextRules: PolicyRule[], note = "策略已保存，下一轮生效") {
    void commit(
      {
        ...policy,
        routing: {
          enabled: policy.routing?.enabled !== false,
          instructions: policy.routing?.instructions || "",
          rules: nextRules,
        },
      },
      note,
    );
  }

  function addPolicyRule() {
    const preferredProvider =
      PROVIDER_LIST.find((p) => (modelsByProvider[p] || []).length > 0) || "codex";
    const firstModel = modelsByProvider[preferredProvider]?.[0];
    const nextRule: PolicyRule = {
      id: typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `rule-${Date.now()}`,
      enabled: true,
      provider: preferredProvider,
      ...(firstModel?.profileId ? { profileId: firstModel.profileId } : {}),
      ...(firstModel?.id ? { model: firstModel.id } : {}),
      tendency: "",
    };
    saveRules([...rules, nextRule], "已添加一条调用偏好");
  }

  function updatePolicyRule(id: string, patch: Partial<PolicyRule>, persist = true) {
    const nextRules = rules.map((r) => {
      if (r.id !== id) return r;
      const merged: PolicyRule = { ...r, ...patch };
      if (!merged.model) delete merged.model;
      if (!merged.profileId) delete merged.profileId;
      if (!merged.effort) delete merged.effort;
      return merged;
    });
    if (persist) {
      saveRules(nextRules);
    } else {
      setPolicy((prev) => ({
        ...prev,
        routing: {
          enabled: prev.routing?.enabled !== false,
          instructions: prev.routing?.instructions || "",
          rules: nextRules,
        },
      }));
    }
  }

  function removePolicyRule(id: string) {
    saveRules(rules.filter((r) => r.id !== id), "已移除该条策略");
  }

  function saveStrategy() {
    const trimmed = strategyDraft.replace(/\r\n?/g, "\n").trim();
    setStrategyDraft(trimmed);
    void commit(
      {
        ...policy,
        routing: {
          enabled: policy.routing?.enabled !== false,
          instructions: trimmed,
          rules,
        },
      },
      "补充策略已保存，下一轮对话自动生效",
    );
  }

  function updateAgentDefault(
    provider: ChatProvider,
    patch: Partial<NonNullable<ModelPolicy["agentDefaults"][ChatProvider]>>,
  ) {
    const prev = policy.agentDefaults[provider] || {};
    const merged = { ...prev, ...patch };
    if (!merged.model) delete merged.model;
    if (!merged.profileId) delete merged.profileId;
    if (!merged.effort) delete merged.effort;
    const nextDefaults = { ...policy.agentDefaults };
    if (!merged.model && !merged.profileId && !merged.effort && !Object.keys(merged.effortByModel || {}).length) {
      delete nextDefaults[provider];
    } else {
      nextDefaults[provider] = merged;
    }
    void commit({ ...policy, agentDefaults: nextDefaults });
  }

  function removeEffortMemory(provider: ChatProvider, modelId: string) {
    const prev = policy.agentDefaults[provider];
    if (!prev?.effortByModel) return;
    const map = { ...prev.effortByModel };
    delete map[modelId];
    updateAgentDefault(provider, { effortByModel: Object.keys(map).length ? map : undefined });
  }

  function updateRolePolicy(roleId: string, route: ModelRoute | null) {
    const nextRoles = { ...policy.rolePolicies };
    if (!route) delete nextRoles[roleId];
    else nextRoles[roleId] = route;
    void commit({ ...policy, rolePolicies: nextRoles });
  }

  function moveFallback(index: number, delta: -1 | 1) {
    const list = [...policy.fallback.order];
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target]!, list[index]!];
    void commit({ ...policy, fallback: { ...policy.fallback, order: list } }, "兜底顺序已更新");
  }

  function removeFallback(index: number) {
    const list = policy.fallback.order.filter((_, i) => i !== index);
    void commit({ ...policy, fallback: { ...policy.fallback, order: list } }, "已移除兜底线路");
  }

  function toggleFallbackAuto(index: number, checked: boolean) {
    const list = policy.fallback.order.map((item, i) =>
      i === index ? { ...item, ...(checked ? { autoSwitch: true } : { autoSwitch: undefined }) } : item,
    );
    void commit({ ...policy, fallback: { ...policy.fallback, order: list } });
  }

  function addFallback() {
    const route: ModelRoute = {
      provider: draftRoute.provider,
      ...(draftRoute.profileId ? { profileId: draftRoute.profileId } : {}),
      ...(draftRoute.model?.trim() ? { model: draftRoute.model.trim() } : {}),
      ...(draftRoute.effort ? { effort: draftRoute.effort } : {}),
    };
    const nextOrder = [...policy.fallback.order, route];
    void commit({ ...policy, fallback: { ...policy.fallback, order: nextOrder } }, "已加入兜底线路");
  }

  const profileName = useMemo(
    () => (id?: string) => (id ? `内置供应商 · ${catalog?.profiles.find((p) => p.id === id)?.name || "自配线路"}` : "官方直连"),
    [catalog],
  );

  const rawProfileName = useMemo(
    () => (id?: string) => (id ? catalog?.profiles.find((p) => p.id === id)?.name || "内置供应商" : ""),
    [catalog],
  );

  if (!loaded) {
    return <div className="mp-loading wb-muted">正在加载调度偏好与已缓存模型…</div>;
  }

  const routingEnabled = policy.routing?.enabled !== false;
  const strategyDirty = strategyDraft.replace(/\r\n?/g, "\n").trim() !== (policy.routing?.instructions || "");
  const roleCount = Object.keys(policy.rolePolicies || {}).length;
  const fallbackCount = (policy.fallback?.order || []).length;

  return (
    <section className="mp-root" aria-label="调度与偏好">
      {(saving || status) && (
        <div className="mp-toast-bar" role="status">
          <span className="mp-status">{saving ? "正在保存…" : status}</span>
        </div>
      )}

      {/* 1. 结构化模型调用偏好与策略（无序规则卡） */}
      <div className="mp-card mp-card-hero">
        <div className="mp-card-head">
          <div className="mp-card-title">
            <SparklesIcon size={15} />
            <div>
              <strong>模型调用倾向与策略</strong>
              <small>按需添加偏好的 Agent、模型与调用倾向，课题 Bot 与常驻专家按场景择优派工（非固定顺序）</small>
            </div>
          </div>
          <div className="mp-head-actions">
            <label className="mp-switch" title="开启后，课题 Bot 与常驻专家可按此策略自主指定子会话的助手、供应商与模型">
              <input
                type="checkbox"
                checked={routingEnabled}
                onChange={(e) =>
                  void commit({
                    ...policy,
                    routing: {
                      enabled: e.target.checked,
                      instructions: policy.routing?.instructions || "",
                      rules,
                    },
                  })
                }
              />
              <span>允许自主选型</span>
            </label>
            <button
              type="button"
              className="db-btn primary mp-add-rule-btn"
              disabled={!routingEnabled || saving}
              onClick={addPolicyRule}
            >
              ＋ 添加一条策略
            </button>
          </div>
        </div>

        {rules.length === 0 ? (
          <div className="mp-rules-empty">
            <p>还没有配置具体模型的调用倾向。点击右上角「＋ 添加一条策略」，为不同 Agent、官方模型或你自配的内部供应商写明擅长场景或禁用说明。</p>
          </div>
        ) : (
          <div className="mp-rules-list">
            {rules.map((rule) => {
              const list = modelsByProvider[rule.provider] || [];
              const isCustom = Boolean(rule.profileId);
              const customLabel = rawProfileName(rule.profileId);
              return (
                <div
                  key={rule.id}
                  className={`mp-rule-card ${isCustom ? "is-custom-provider" : "is-official-provider"} ${rule.enabled && routingEnabled ? "" : "is-muted"}`}
                >
                  <div className="mp-rule-top">
                    <label className="mp-rule-toggle" title={rule.enabled ? "已启用" : "已停用"}>
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        disabled={!routingEnabled}
                        onChange={(e) => updatePolicyRule(rule.id, { enabled: e.target.checked })}
                      />
                    </label>
                    <div className="mp-rule-agent-wrap">
                      <ToolIcon kind={rule.provider} />
                      <SourceSelect
                        provider={rule.provider}
                        profileId={rule.profileId}
                        customSources={customSources}
                        ariaLabel="选择官方 Agent 或内置模型供应商"
                        disabled={!routingEnabled}
                        onChange={(picked) => {
                          if (!picked) return;
                          ensureProviderModels(picked.provider);
                          const pool = modelsByProvider[picked.provider] || [];
                          const nextFirst = picked.profileId
                            ? pool.find((m) => m.profileId === picked.profileId)
                            : pool.find((m) => !m.profileId) || pool[0];
                          updatePolicyRule(rule.id, {
                            provider: picked.provider,
                            profileId: picked.profileId,
                            model: nextFirst?.id,
                            effort: undefined,
                          });
                        }}
                      />
                      <span
                        className={`mp-origin-badge ${isCustom ? "is-custom" : "is-official"}`}
                        title={
                          isCustom
                            ? `通过 ${providers[rule.provider]} 调用内置模型供应商「${customLabel}」`
                            : `直接使用 ${providers[rule.provider]} 官方线路`
                        }
                      >
                        {isCustom ? "内置供应商" : "官方"}
                      </span>
                    </div>
                    <div className="mp-rule-model-wrap">
                      <ModelSelect
                        provider={rule.provider}
                        profileId={rule.profileId}
                        scopedProfileId={rule.profileId}
                        scopedProfileName={customLabel}
                        model={rule.model}
                        effort={rule.effort}
                        models={list}
                        ariaLabel={`${isCustom ? `内置供应商 ${customLabel}` : providers[rule.provider]} 策略`}
                        probing={!!probing[rule.provider]}
                        disabled={!routingEnabled}
                        onEnsureModels={() => ensureProviderModels(rule.provider)}
                        onChange={(next) => updatePolicyRule(rule.id, next)}
                      />
                    </div>
                    <button
                      type="button"
                      className="mp-icon-btn is-danger"
                      title="删除这条策略"
                      aria-label="删除这条策略"
                      onClick={() => removePolicyRule(rule.id)}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>
                  <div className="mp-rule-tendency">
                    <input
                      type="text"
                      className="db-input mp-tendency-input"
                      maxLength={1000}
                      disabled={!routingEnabled}
                      placeholder="填写调用倾向或限制，例如：常规编码与批量整理优先使用；主线架构审查别用；额度紧张时停用…"
                      value={rule.tendency}
                      onChange={(e) => updatePolicyRule(rule.id, { tendency: e.target.value }, false)}
                      onBlur={(e) => {
                        const clean = e.target.value.trim();
                        if (clean !== (policy.routing?.rules?.find((x) => x.id === rule.id)?.tendency || "")) {
                          updatePolicyRule(rule.id, { tendency: clean }, true);
                        } else {
                          saveRules(rules, "调用倾向已保存");
                        }
                      }}
                      onKeyDown={(e) => {
                        if (!isImeKey(e) && e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="mp-subfold mp-notes-fold">
          <button
            type="button"
            className="mp-fold-trigger"
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen((v) => !v)}
          >
            <ChevronRightIcon size={13} className={notesOpen ? "is-open" : ""} />
            <strong>补充全局用人原则（可选）</strong>
            <span className="mp-count-tag">{policy.routing?.instructions ? "已填写" : "未填写"}</span>
            <small>与上方条目合并注入，适合写总体节奏或跨模型规则</small>
          </button>
          {notesOpen && (
            <div className="mp-fold-body">
              <div className="mp-toolbar-row">
                <span className="mp-mini-label">参考模板：</span>
                <div className="mp-pill-strip">
                  {STRATEGY_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className="mp-pill-btn"
                      onClick={() => setStrategyDraft(tpl.text)}
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                ref={strategyRef}
                className="mp-strategy-box"
                rows={4}
                maxLength={8000}
                disabled={!routingEnabled}
                placeholder="例如：优先并行拆分独立子任务；先用轻量模型初探，核心结论再交旗舰模型复核。"
                value={strategyDraft}
                onChange={(e) => setStrategyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    if (strategyDirty) saveStrategy();
                  }
                }}
              />
              <div className="mp-strategy-foot">
                <small className="wb-muted">
                  通过会话增量实时送达课题 Bot 与常驻专家（0 断线、不破坏缓存）。优先级：本轮口头点名 &gt; 课题 SOUL.md 限制 &gt; 以上策略 &gt; 默认配置。
                </small>
                <div className="mp-strategy-actions">
                  {strategyDraft && (
                    <button
                      type="button"
                      className="db-btn ghost"
                      disabled={saving}
                      onClick={() => {
                        setStrategyDraft("");
                        if (policy.routing?.instructions) {
                          void commit(
                            { ...policy, routing: { enabled: routingEnabled, instructions: "", rules } },
                            "已清空补充原则",
                          );
                        }
                      }}
                    >
                      清空
                    </button>
                  )}
                  <button
                    type="button"
                    className="db-btn primary"
                    disabled={saving || !strategyDirty}
                    onClick={saveStrategy}
                  >
                    保存补充
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 2. 主 Bot 派工、审批与输入交互偏好 */}
      <div className="mp-card">
        <div className="mp-card-title">
          <UsersIcon size={14} />
          <strong>派工协作与发送交互</strong>
        </div>
        <div className="mp-dispatch-perm">
          <div className="mp-dispatch-perm-copy">
            <strong>生成中按 Enter 的默认行为</strong>
            <small>回复尚未结束时直接发送新消息：默认排队续发；无论选哪项，Ctrl + Enter 始终立即引导发出</small>
          </div>
          <div className="mp-mode-seg" role="group" aria-label="生成中按 Enter 的默认行为">
            <button
              type="button"
              className={(policy.dispatch.runningSendMode || "queue") === "queue" ? "is-active" : ""}
              onClick={() =>
                void commit(
                  { ...policy, dispatch: { ...policy.dispatch, runningSendMode: "queue" as RunningSendMode } },
                  "默认：生成中 Enter 排队续发",
                )
              }
            >
              排队续发（默认）
            </button>
            <button
              type="button"
              className={policy.dispatch.runningSendMode === "steer" ? "is-active" : ""}
              onClick={() =>
                void commit(
                  { ...policy, dispatch: { ...policy.dispatch, runningSendMode: "steer" as RunningSendMode } },
                  "默认：生成中 Enter 立即引导",
                )
              }
            >
              立即引导插话
            </button>
          </div>
        </div>
        <div className="mp-toggles-grid">
          <label className="mp-toggle-row">
            <input
              type="checkbox"
              checked={policy.dispatch.autoStart}
              onChange={(e) =>
                void commit({
                  ...policy,
                  dispatch: { ...policy.dispatch, autoStart: e.target.checked },
                })
              }
            />
            <div>
              <strong>后台自动直启子会话（推荐）</strong>
              <small>关闭后改为弹出派工确认卡，点击确认后再启动。</small>
            </div>
          </label>
          <label className="mp-toggle-row">
            <input
              type="checkbox"
              checked={policy.dispatch.wakeupParent}
              onChange={(e) =>
                void commit({
                  ...policy,
                  dispatch: { ...policy.dispatch, wakeupParent: e.target.checked },
                })
              }
            />
            <div>
              <strong>子会话完工自动回报并唤醒主 Bot</strong>
              <small>主 Bot 发完派工即结束本轮，子会话完成后自动投递回执。</small>
            </div>
          </label>
          <label className="mp-toggle-row">
            <input
              type="checkbox"
              checked={policy.dispatch.botApproval !== false}
              onChange={(e) =>
                void commit({
                  ...policy,
                  dispatch: { ...policy.dispatch, botApproval: e.target.checked },
                })
              }
            />
            <div>
              <strong>课题 Bot 自动代审子会话权限（推荐）</strong>
              <small>子会话触发操作确认时先转呈课题 Bot 在任务边界内把关，高危操作仍提醒研究者确认。</small>
            </div>
          </label>
        </div>
        <div className="mp-dispatch-perm">
          <div className="mp-dispatch-perm-copy">
            <strong>派工子会话默认权限</strong>
            <small>新派出的独立执行子会话默认采用哪种沙箱与审批级别</small>
          </div>
          <select
            className="db-select mp-perm-sel"
            aria-label="派工子会话默认权限"
            value={policy.dispatch.workerPermission || "inherit"}
            onChange={(e) =>
              void commit({
                ...policy,
                dispatch: {
                  ...policy.dispatch,
                  workerPermission: e.target.value as ModelPolicy["dispatch"]["workerPermission"],
                },
              })
            }
          >
            <option value="inherit">跟随主聊天 / 发起会话（推荐）</option>
            <option value="autoReview">自动审查（工作区可写）</option>
            <option value="fullAccess">完全访问（不弹审批）</option>
            <option value="default">每次请求批准（最保守）</option>
          </select>
        </div>
      </div>

      {/* 3. 各 Agent 默认模型与强度（真实缓存模型下拉） */}
      <div className="mp-card">
        <div className="mp-card-head">
          <div className="mp-card-title">
            <CpuIcon size={14} />
            <div>
              <strong>各 Agent 默认模型与强度</strong>
              <small>新建会话或未指定具体模型时的基准选型；直接复用已缓存的真实模型列表</small>
            </div>
          </div>
        </div>
        <div className="mp-grid">
          {PROVIDER_LIST.map((p) => {
            const def = policy.agentDefaults[p] || {};
            const list = modelsByProvider[p] || [];
            const memories = Object.entries(def.effortByModel || {});
            const isProbing = !!probing[p];
            return (
              <div key={p} className="mp-row-card">
                <div className="mp-row-top">
                  <div className="mp-row-id">
                    <ToolIcon kind={p} />
                    <strong>{providers[p]}</strong>
                    <span className="mp-count-tag">
                      {list.length > 0 ? `${list.length} 个可选模型` : "尚未缓存模型"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`mp-refresh-btn ${isProbing ? "is-spinning" : ""}`}
                    disabled={isProbing}
                    title={`重新拉取 ${providers[p]} 的可用模型列表`}
                    onClick={() => void refreshProviderModels(p)}
                  >
                    <RefreshIcon size={12} />
                    <span>{isProbing ? "拉取中…" : "刷新模型"}</span>
                  </button>
                </div>
                <ModelSelect
                  provider={p}
                  profileId={def.profileId}
                  model={def.model}
                  effort={def.effort}
                  models={list}
                  ariaLabel={`${providers[p]} 默认`}
                  probing={isProbing}
                  onEnsureModels={() => ensureProviderModels(p)}
                  onChange={(next) => updateAgentDefault(p, next)}
                />
                {memories.length > 0 && (
                  <div className="mp-memories">
                    <span>已记住档位：</span>
                    {memories.map(([mId, eff]) => (
                      <span key={mId} className="mp-chip">
                        {mId} · {eff}
                        <button
                          type="button"
                          title="移除此模型的档位记忆"
                          aria-label={`移除 ${mId} 档位记忆`}
                          onClick={() => removeEffortMemory(p, mId)}
                        >
                          <CloseIcon size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 常用角色默认指定（可选折叠区） */}
        <div className="mp-subfold">
          <button
            type="button"
            className="mp-fold-trigger"
            aria-expanded={rolesOpen}
            onClick={() => setRolesOpen((v) => !v)}
          >
            <ChevronRightIcon size={13} className={rolesOpen ? "is-open" : ""} />
            <strong>常用角色默认指定（可选）</strong>
            <span className="mp-count-tag">{roleCount > 0 ? `已设 ${roleCount} 项` : "全部跟随默认"}</span>
            <small>当课题 Bot 派工未显式指定模型时，按角色使用的默认线路</small>
          </button>
          {rolesOpen && (
            <div className="mp-grid mp-fold-body">
              {ROLE_SLOTS.map((slot) => {
                const bound = policy.rolePolicies[slot.id];
                const slotProvider: ChatProvider = bound?.provider || "codex";
                const list = modelsByProvider[slotProvider] || [];
                return (
                  <div key={slot.id} className="mp-row-card mp-role-row">
                    <div className="mp-role-meta">
                      <strong>{slot.name}</strong>
                      <small>{slot.hint}</small>
                    </div>
                    <div className="mp-controls">
                      <SourceSelect
                        provider={bound?.provider}
                        profileId={bound?.profileId}
                        customSources={customSources}
                        allowEmpty
                        emptyLabel="跟随课题默认"
                        className="db-select mp-agent-sel"
                        ariaLabel={`${slot.name} 使用的助手或内置供应商`}
                        onChange={(picked) => {
                          if (!picked) {
                            updateRolePolicy(slot.id, null);
                            return;
                          }
                          ensureProviderModels(picked.provider);
                          const pool = modelsByProvider[picked.provider] || [];
                          const first = picked.profileId
                            ? pool.find((m) => m.profileId === picked.profileId)
                            : undefined;
                          updateRolePolicy(slot.id, {
                            provider: picked.provider,
                            ...(picked.profileId ? { profileId: picked.profileId } : {}),
                            ...(first?.id ? { model: first.id } : {}),
                          });
                        }}
                      />
                      {bound && (
                        <ModelSelect
                          provider={bound.provider}
                          profileId={bound.profileId}
                          scopedProfileId={bound.profileId}
                          scopedProfileName={rawProfileName(bound.profileId)}
                          model={bound.model}
                          effort={bound.effort}
                          models={list}
                          ariaLabel={slot.name}
                          probing={!!probing[bound.provider]}
                          onEnsureModels={() => ensureProviderModels(bound.provider)}
                          onChange={(next) =>
                            updateRolePolicy(slot.id, {
                              provider: bound.provider,
                              ...next,
                            })
                          }
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 4. 额度不足 / 限流时的兜底备选（可折叠，定位清晰） */}
      <div className="mp-card">
        <button
          type="button"
          className="mp-fold-trigger mp-fold-top"
          aria-expanded={fallbackOpen}
          onClick={() => setFallbackOpen((v) => !v)}
        >
          <ChevronRightIcon size={13} className={fallbackOpen ? "is-open" : ""} />
          <strong>额度不足 / 限流时的兜底备选（可选）</strong>
          <span className="mp-count-tag">{fallbackCount > 0 ? `${fallbackCount} 条备选` : "未配置"}</span>
          <small>仅在当前线路命中 429 限流、余额不足或中断时触发，不影响日常自由调度</small>
        </button>

        {fallbackOpen && (
          <div className="mp-fold-body">
            <div className="mp-fallback-head">
              <span className="wb-muted">触发兜底时的处理方式：</span>
              <div className="mp-mode-seg" role="group" aria-label="限流兜底方式">
                <button
                  type="button"
                  className={policy.fallback.mode === "prompt" ? "is-active" : ""}
                  onClick={() => void commit({ ...policy, fallback: { ...policy.fallback, mode: "prompt" } })}
                >
                  提示一键交接（推荐）
                </button>
                <button
                  type="button"
                  className={policy.fallback.mode === "auto" ? "is-active" : ""}
                  onClick={() => void commit({ ...policy, fallback: { ...policy.fallback, mode: "auto" } })}
                >
                  静默切换续跑
                </button>
              </div>
            </div>

            {policy.fallback.order.length === 0 ? (
              <div className="mp-empty">尚未添加兜底线路。需要时可在下方直接从已缓存模型中选择添加。</div>
            ) : (
              <div className="mp-fallback-list">
                {policy.fallback.order.map((item, idx) => (
                  <div
                    key={`${item.provider}-${item.profileId || ""}-${item.model || ""}-${idx}`}
                    className="mp-fallback-row"
                  >
                    <span className="mp-rank">#{idx + 1}</span>
                    <ToolIcon kind={item.provider} />
                    <div className="mp-fallback-info">
                      <strong>
                        {providers[item.provider]} · {item.model || "默认模型"}
                        <span className={`mp-origin-badge ${item.profileId ? "is-custom" : "is-official"}`} style={{ marginLeft: 6 }}>
                          {item.profileId ? "内置供应商" : "官方"}
                        </span>
                      </strong>
                      <small>
                        {profileName(item.profileId)}
                        {item.effort ? ` · ${EFFORT_LABELS[item.effort] || item.effort}` : ""}
                      </small>
                    </div>
                    <label className="mp-auto-check" title="勾选后命中此顺位将自动交接续跑">
                      <input
                        type="checkbox"
                        checked={policy.fallback.mode === "auto" || item.autoSwitch === true}
                        disabled={policy.fallback.mode === "auto"}
                        onChange={(e) => toggleFallbackAuto(idx, e.target.checked)}
                      />
                      <span>自动切</span>
                    </label>
                    <div className="mp-row-actions">
                      <button
                        type="button"
                        className="mp-icon-btn"
                        disabled={idx === 0}
                        title="上移"
                        onClick={() => moveFallback(idx, -1)}
                      >
                        <ArrowUpIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="mp-icon-btn"
                        disabled={idx === policy.fallback.order.length - 1}
                        title="下移"
                        onClick={() => moveFallback(idx, 1)}
                      >
                        <ArrowUpIcon size={12} className="mp-flip-y" />
                      </button>
                      <button
                        type="button"
                        className="mp-icon-btn is-danger"
                        title="移除"
                        onClick={() => removeFallback(idx)}
                      >
                        <CloseIcon size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="mp-add-fallback">
              <SourceSelect
                provider={draftRoute.provider}
                profileId={draftRoute.profileId}
                customSources={customSources}
                className="db-select mp-agent-sel"
                ariaLabel="新增兜底助手或内置供应商"
                onChange={(picked) => {
                  if (!picked) return;
                  ensureProviderModels(picked.provider);
                  const pool = modelsByProvider[picked.provider] || [];
                  const first = picked.profileId
                    ? pool.find((m) => m.profileId === picked.profileId)
                    : undefined;
                  setDraftRoute({
                    provider: picked.provider,
                    ...(picked.profileId ? { profileId: picked.profileId } : {}),
                    ...(first?.id ? { model: first.id } : {}),
                    effort: draftRoute.effort,
                  });
                }}
              />
              <ModelSelect
                provider={draftRoute.provider}
                profileId={draftRoute.profileId}
                scopedProfileId={draftRoute.profileId}
                scopedProfileName={rawProfileName(draftRoute.profileId)}
                model={draftRoute.model}
                effort={draftRoute.effort}
                models={modelsByProvider[draftRoute.provider] || []}
                ariaLabel="新增兜底"
                probing={!!probing[draftRoute.provider]}
                onEnsureModels={() => ensureProviderModels(draftRoute.provider)}
                onChange={(next) => setDraftRoute((prev) => ({ provider: prev.provider, ...next }))}
              />
              <button type="button" className="db-btn primary" onClick={addFallback}>
                添加备选
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
