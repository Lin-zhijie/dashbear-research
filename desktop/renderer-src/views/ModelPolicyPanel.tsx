import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CachedCatalogModel,
  ChatProvider,
  ModelCatalogSnapshot,
  ModelPolicy,
  ModelRoute,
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
import { recentModels } from "./sessions/modelCatalog.js";
import "./model-policy.css";

const PROVIDER_LIST = Object.keys(providers) as ChatProvider[];

const EFFORT_LABELS: Record<string, string> = {
  low: "低 (low)",
  medium: "中 (medium)",
  high: "高 (high)",
  xhigh: "极高 (xhigh)",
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
  dispatch: { autoStart: true, wakeupParent: true, workerPermission: "inherit", botApproval: true },
  routing: { enabled: true, instructions: "" },
  agentDefaults: {},
  rolePolicies: {},
  fallback: { mode: "prompt", order: [] },
};

const MANUAL_OPTION = "__manual__";

function encodeModelChoice(profileId: string | undefined, model: string | undefined) {
  if (!model) return "";
  return `${profileId || ""}\0${model}`;
}

function decodeModelChoice(value: string): { profileId?: string; model?: string } {
  if (!value) return {};
  const sep = value.indexOf("\0");
  if (sep < 0) return { model: value };
  const profileId = value.slice(0, sep) || undefined;
  const model = value.slice(sep + 1) || undefined;
  return { ...(profileId ? { profileId } : {}), ...(model ? { model } : {}) };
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

function ModelSelect({
  provider,
  profileId,
  model,
  effort,
  models,
  ariaLabel,
  onChange,
}: {
  provider: ChatProvider;
  profileId?: string;
  model?: string;
  effort?: string;
  models: CachedCatalogModel[];
  ariaLabel: string;
  onChange: (next: { profileId?: string; model?: string; effort?: string }) => void;
}) {
  const official = useMemo(() => models.filter((m) => !m.profileId), [models]);
  const customGroups = useMemo(() => {
    const map = new Map<string, CachedCatalogModel[]>();
    for (const m of models) {
      if (!m.profileId) continue;
      const g = m.group || "自定义供应商";
      const list = map.get(g) || [];
      list.push(m);
      map.set(g, list);
    }
    return [...map.entries()];
  }, [models]);

  const currentValue = encodeModelChoice(profileId, model);
  const inCatalog = !model || models.some((m) => encodeModelChoice(m.profileId, m.id) === currentValue);
  const [manualOpen, setManualOpen] = useState(false);
  const showManual = manualOpen || (!inCatalog && !!model);

  const selectedMeta = useMemo(
    () => models.find((m) => encodeModelChoice(m.profileId, m.id) === currentValue),
    [models, currentValue],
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
        value={showManual ? MANUAL_OPTION : currentValue}
        onChange={(e) => {
          const val = e.target.value;
          if (val === MANUAL_OPTION) {
            setManualOpen(true);
            return;
          }
          setManualOpen(false);
          const decoded = decodeModelChoice(val);
          const meta = models.find((m) => encodeModelChoice(m.profileId, m.id) === val);
          const nextEffort =
            effort && (!meta?.efforts?.length || meta.efforts.includes(effort)) ? effort : undefined;
          onChange({ ...decoded, effort: nextEffort });
        }}
      >
        <option value="">默认（跟随 {providers[provider]}）</option>
        {official.length > 0 && (
          <optgroup label={`${providers[provider]} · 官方模型`}>
            {official.map((m) => (
              <option key={encodeModelChoice(undefined, m.id)} value={encodeModelChoice(undefined, m.id)}>
                {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
              </option>
            ))}
          </optgroup>
        )}
        {customGroups.map(([groupName, list]) => (
          <optgroup key={groupName} label={`自定义供应商 · ${groupName}`}>
            {list.map((m) => (
              <option key={encodeModelChoice(m.profileId, m.id)} value={encodeModelChoice(m.profileId, m.id)}>
                {m.label}
              </option>
            ))}
          </optgroup>
        ))}
        <option value={MANUAL_OPTION}>手动输入其他模型 ID…</option>
      </select>

      {showManual && (
        <input
          className="db-input mp-manual-input"
          placeholder="输入模型 ID（回车保存）"
          aria-label={`${ariaLabel}自定义模型 ID`}
          value={model || ""}
          onChange={(e) => onChange({ profileId, model: e.target.value.trim() || undefined, effort })}
        />
      )}

      <select
        className="db-select mp-effort-sel"
        aria-label={`${ariaLabel}推理强度`}
        value={effort || ""}
        onChange={(e) => onChange({ profileId, model, effort: e.target.value || undefined })}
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
  const [probing, setProbing] = useState<Partial<Record<ChatProvider, boolean>>>({});
  const [strategyDraft, setStrategyDraft] = useState("");
  const [rolesOpen, setRolesOpen] = useState(false);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [draftRoute, setDraftRoute] = useState<ModelRoute>({ provider: "codex", effort: "high" });
  const strategyRef = useRef<HTMLTextAreaElement>(null);

  const loadAll = useCallback(async () => {
    const [pol, cat] = await Promise.all([
      window.dashbear.chat.getModelPolicy().catch(() => EMPTY_POLICY),
      window.dashbear.chat.listModelCatalog().catch(() => ({ byProvider: {}, profiles: [] })),
    ]);
    const normalized: ModelPolicy = {
      ...EMPTY_POLICY,
      ...pol,
      dispatch: {
        autoStart: pol?.dispatch?.autoStart !== false,
        wakeupParent: pol?.dispatch?.wakeupParent !== false,
        workerPermission: pol?.dispatch?.workerPermission || "inherit",
        botApproval: pol?.dispatch?.botApproval !== false,
      },
      routing: {
        enabled: pol?.routing?.enabled !== false,
        instructions: pol?.routing?.instructions || "",
      },
    };
    setPolicy(normalized);
    setStrategyDraft(normalized.routing?.instructions || "");
    setCatalog(cat);
    if (Object.keys(normalized.rolePolicies || {}).length > 0) setRolesOpen(true);
    if ((normalized.fallback?.order || []).length > 0) setFallbackOpen(true);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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

  async function refreshProviderModels(p: ChatProvider) {
    setProbing((prev) => ({ ...prev, [p]: true }));
    try {
      const updated = await window.dashbear.chat.listModelCatalog({ provider: p, refresh: true });
      setCatalog(updated);
      const count = (updated.byProvider?.[p] || []).length;
      showToast(updated.error ? `${providers[p]}：${updated.error}` : `${providers[p]} 已更新 ${count} 个模型`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setProbing((prev) => ({ ...prev, [p]: false }));
    }
  }

  const modelsByProvider = useMemo(() => {
    const map = {} as Record<ChatProvider, CachedCatalogModel[]>;
    for (const p of PROVIDER_LIST) map[p] = mergeCatalogModels(p, catalog);
    return map;
  }, [catalog]);

  // 供「自由调度策略」快捷插入的本机真实线路/模型芯片
  const quickInsertChips = useMemo(() => {
    const chips: { key: string; label: string; insertText: string; isCustom?: boolean }[] = [];
    for (const p of PROVIDER_LIST) {
      const list = modelsByProvider[p] || [];
      const official = list.filter((m) => !m.profileId).slice(0, 3);
      for (const m of official) {
        chips.push({
          key: `${p}:${m.id}`,
          label: `${providers[p]} · ${m.id}`,
          insertText: `${providers[p]}（${p} / ${m.id}）`,
        });
      }
      const custom = list.filter((m) => !!m.profileId).slice(0, 4);
      for (const m of custom) {
        chips.push({
          key: `${p}:${m.profileId}:${m.id}`,
          label: `${m.group || "自定义"} · ${m.id}`,
          insertText: `${providers[p]}「${m.group || m.profileId}」（provider=${p}, profileId=${m.group || m.profileId}, model=${m.id}）`,
          isCustom: true,
        });
      }
    }
    return chips.slice(0, 14);
  }, [modelsByProvider]);

  function insertIntoStrategy(snippet: string) {
    const el = strategyRef.current;
    if (!el) {
      setStrategyDraft((prev) => (prev ? `${prev}\n${snippet}` : snippet));
      return;
    }
    const start = el.selectionStart ?? strategyDraft.length;
    const end = el.selectionEnd ?? strategyDraft.length;
    const next = strategyDraft.slice(0, start) + snippet + strategyDraft.slice(end);
    setStrategyDraft(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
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
        },
      },
      "调度策略已保存，下一轮对话自动生效",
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
    () => (id?: string) => (id ? catalog?.profiles.find((p) => p.id === id)?.name || "自定义供应商" : "官方 / CLI"),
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

      {/* 1. 自由调度策略（核心亮点：给课题 Bot 与常驻专家的用人指南） */}
      <div className="mp-card mp-card-hero">
        <div className="mp-card-head">
          <div className="mp-card-title">
            <SparklesIcon size={15} />
            <div>
              <strong>自由调度策略</strong>
              <small>写下你的用人思路，让课题 Bot 与页面常驻专家按任务轻重、专长或额度自主选配子会话模型</small>
            </div>
          </div>
          <label className="mp-switch" title="开启后，课题 Bot 与常驻专家可按此策略自主指定子会话的助手、供应商与模型">
            <input
              type="checkbox"
              checked={routingEnabled}
              onChange={(e) =>
                void commit({
                  ...policy,
                  routing: { enabled: e.target.checked, instructions: policy.routing?.instructions || "" },
                })
              }
            />
            <span>允许自主选型</span>
          </label>
        </div>

        <div className="mp-toolbar-row">
          <span className="mp-mini-label">快速范例：</span>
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

        {quickInsertChips.length > 0 && (
          <div className="mp-toolbar-row">
            <span className="mp-mini-label">插入模型：</span>
            <div className="mp-pill-strip">
              {quickInsertChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className={`mp-pill-btn mp-model-chip ${chip.isCustom ? "is-custom" : ""}`}
                  title={`点击插入：${chip.insertText}`}
                  onClick={() => insertIntoStrategy(chip.insertText)}
                >
                  + {chip.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <textarea
          ref={strategyRef}
          className="mp-strategy-box"
          rows={5}
          maxLength={8000}
          disabled={!routingEnabled}
          placeholder={
            "例如：\n" +
            "- 核心架构、疑难排查与论文把关：优先用 Codex 的旗舰模型（高强度）。\n" +
            "- 常规编码、批量整理与独立复核：优先派给自定义供应商的高性价比模型。\n" +
            "- 简单资料查找或快速核对：用轻量模型即可。"
          }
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
            通过会话增量实时送达课题 Bot 与常驻专家（0 断线、不破坏缓存，压缩后自动重灌）。优先级：本轮口头点名 &gt; 课题 SOUL.md 限制 &gt; 此策略 &gt; 下方默认配置。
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
                      { ...policy, routing: { enabled: routingEnabled, instructions: "" } },
                      "已清空自定义调度策略",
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
              保存策略
            </button>
          </div>
        </div>
      </div>

      {/* 2. 主 Bot 派工与自动回报 */}
      <div className="mp-card">
        <div className="mp-card-title">
          <UsersIcon size={14} />
          <strong>派工与自动回报</strong>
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
            <strong>派工子会话默认权限（Codex）</strong>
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
                      <select
                        className="db-select mp-agent-sel"
                        aria-label={`${slot.name} 使用的助手`}
                        value={bound ? bound.provider : ""}
                        onChange={(e) => {
                          const val = e.target.value as ChatProvider | "";
                          if (!val) updateRolePolicy(slot.id, null);
                          else updateRolePolicy(slot.id, { provider: val });
                        }}
                      >
                        <option value="">跟随课题默认</option>
                        {PROVIDER_LIST.map((p) => (
                          <option key={p} value={p}>
                            {providers[p]}
                          </option>
                        ))}
                      </select>
                      {bound && (
                        <ModelSelect
                          provider={bound.provider}
                          profileId={bound.profileId}
                          model={bound.model}
                          effort={bound.effort}
                          models={list}
                          ariaLabel={slot.name}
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
              <select
                className="db-select mp-agent-sel"
                aria-label="新增兜底助手"
                value={draftRoute.provider}
                onChange={(e) => {
                  const provider = e.target.value as ChatProvider;
                  setDraftRoute({ provider, effort: draftRoute.effort });
                }}
              >
                {PROVIDER_LIST.map((p) => (
                  <option key={p} value={p}>
                    {providers[p]}
                  </option>
                ))}
              </select>
              <ModelSelect
                provider={draftRoute.provider}
                profileId={draftRoute.profileId}
                model={draftRoute.model}
                effort={draftRoute.effort}
                models={modelsByProvider[draftRoute.provider] || []}
                ariaLabel="新增兜底"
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
