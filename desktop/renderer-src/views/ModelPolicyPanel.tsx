import { isImeKey } from "../ime.js";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type {
  CachedCatalogModel,
  ChatProvider,
  ChatRole,
  ModelCatalogSnapshot,
  ModelPolicy,
  ModelRoute,
  PolicyRule,
  RunningSendMode,
} from "../chat-types.js";
import { CloseIcon, PlusIcon, RefreshIcon } from "../icons.js";
import { ToolIcon } from "./ToolIcon.js";
import { SettingGroup, SettingRow } from "./SettingRow.js";
import { useLocalAgents } from "./localAgents.js";
import { providers } from "./sessions/logic.js";
import { watchModelSettings } from "./sessions/modelCatalog.js";
import { useAutoModelDiscovery } from "./modelCatalogSync.js";
import { AgentSelect, mergeCatalogModels, ModelSelect } from "./ModelPicker.js";

const BUILTIN_ROLE_LEAD = [
  { id: "core", name: "课题 Bot（主统筹）", hint: "拆解任务、方案决策与最终验收" },
  { id: "general", name: "通用执行子会话", hint: "常规代码实现、文档与实验脚本" },
];

const BUILTIN_ROLE_TAIL = [
  { id: "fast", name: "快速核查（轻量档）", hint: "短平快探索、目录梳理与快速核对" },
];

const STRATEGY_TEMPLATES = [
  {
    id: "balanced",
    label: "省钱主力 + 旗舰把关",
    text:
      "- 复杂架构设计、论文核心把关与关键疑难排查：优先使用主力旗舰模型（高强度）。\n" +
      "- 常规代码实现、批量整理、测试与独立复核：优先派给性价比高或响应更快的模型。\n" +
      "- 轻量检索、文件盘点与快速查证：使用轻量模型与中/低推理强度，控制成本与等待时间。",
  },
  {
    id: "specialty",
    label: "按专长分流",
    text:
      "- 复杂工程实现与代码重构：优先选择擅长代码的模型。\n" +
      "- 长文精读、文献综述与严谨写作：优先选择擅长长文本的模型。\n" +
      "- 界面视觉设计、绘图排版与多模态任务：优先选择支持图像的模型。\n" +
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

export function ModelPolicyPanel({ onEdit }: { onEdit?: (state: "clean" | "dirty" | "saving") => void } = {}) {
  const [policy, setPolicy] = useState<ModelPolicy>(EMPTY_POLICY);
  const [catalog, setCatalog] = useState<ModelCatalogSnapshot | null>(null);
  const [roles, setRoles] = useState<ChatRole[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [strategyDraft, setStrategyDraft] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);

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
    const [pol, cat, roleList] = await Promise.all([
      window.dashbear.chat.getModelPolicy().catch(() => EMPTY_POLICY),
      window.dashbear.chat.listModelCatalog().catch(() => ({ byProvider: {} })),
      typeof window.dashbear.chat.listRoles === "function"
        ? window.dashbear.chat.listRoles({}).catch(() => [] as ChatRole[])
        : Promise.resolve([] as ChatRole[]),
    ]);
    const normalized = normalizePolicy(pol);
    setPolicy(normalized);
    setStrategyDraft(normalized.routing?.instructions || "");
    if (normalized.routing?.instructions) setNotesOpen(true);
    setCatalog(cat);
    setRoles(Array.isArray(roleList) ? roleList : []);
    if (Object.keys(normalized.rolePolicies || {}).length > 0) setRolesOpen(true);
    setLoaded(true);
  }, [normalizePolicy]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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

  const { ids: available, pending: detecting, failed: scanFailed } = useLocalAgents();
  const modelsByProvider = useMemo(() => {
    const map = {} as Record<ChatProvider, CachedCatalogModel[]>;
    for (const p of available) map[p] = mergeCatalogModels(p, catalog);
    return map;
  }, [catalog, available]);

  const roleSlots = useMemo(() => {
    const reserved = new Set(["core", "general", "fast"]);
    const pluginSlots = roles
      .filter((r) => r && !reserved.has(r.id))
      .map((r) => ({ id: r.id, name: r.name, hint: r.description }));
    const known = new Set([...reserved, ...pluginSlots.map((s) => s.id)]);
    const extraSaved = Object.keys(policy.rolePolicies || {})
      .filter((id) => !known.has(id))
      .map((id) => ({ id, name: id, hint: "已保存自定义角色偏好" }));
    return [...BUILTIN_ROLE_LEAD, ...pluginSlots, ...extraSaved, ...BUILTIN_ROLE_TAIL];
  }, [roles, policy.rolePolicies]);

  const rules = policy.routing?.rules || [];

  const visibleRules = rules.filter(rule => available.includes(rule.provider));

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
      available.find((p) => (modelsByProvider[p] || []).length > 0) || available[0];
    if (!preferredProvider) return;
    const firstModel = modelsByProvider[preferredProvider]?.[0];
    const nextRule: PolicyRule = {
      id: typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `rule-${Date.now()}`,
      enabled: true,
      provider: preferredProvider,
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
    if (!merged.effort) delete merged.effort;
    const nextDefaults = { ...policy.agentDefaults };
    if (!merged.model && !merged.effort && !Object.keys(merged.effortByModel || {}).length) {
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

  const strategyDirty = strategyDraft.replace(/\r\n?/g, "\n").trim() !== (policy.routing?.instructions || "");
  useLayoutEffect(() => {
    onEdit?.(saving ? "saving" : strategyDirty ? "dirty" : "clean");
  }, [onEdit, saving, strategyDirty]);

  if (!loaded) {
    return <div className="mp-loading wb-muted">正在加载调度偏好与已缓存模型…</div>;
  }

  function setDispatch<K extends keyof ModelPolicy["dispatch"]>(key: K, value: ModelPolicy["dispatch"][K]) {
    void commit({ ...policy, dispatch: { ...policy.dispatch, [key]: value } });
  }

  const routingEnabled = policy.routing?.enabled !== false;
  const roleCount = Object.values(policy.rolePolicies || {}).filter(slot => slot && available.includes(slot.provider)).length;

  return (
    <section className="mp-root" aria-label="调度与偏好">
      {(saving || status) && (
        <div className="mp-toast-bar" role="status">
          <span className="mp-status">{saving ? "正在保存…" : status}</span>
        </div>
      )}

      <SettingGroup title="派工与消息">
        <SettingRow data-setting-anchor="policy-send" label="生成中按 Enter"
          description="选择回复尚未结束时，新消息何时发出。"
          help="默认排队，等当前回复结束后再发送。选择立即引导会直接补充到当前轮次。Ctrl + Enter 始终立即引导。">
          <select className="db-select" aria-label="生成中按 Enter 的默认行为"
            value={policy.dispatch.runningSendMode || "queue"}
            onChange={e => setDispatch("runningSendMode", e.target.value as RunningSendMode)}>
            <option value="queue">排队续发（默认）</option>
            <option value="steer">立即引导</option>
          </select>
        </SettingRow>
        <SettingRow data-setting-anchor="policy-autostart" label="自动启动子会话"
          description="开启后，派工无需逐次确认。"
          help="关闭后，工作台会先显示派工确认卡，等你确认后再启动子会话。">
          <input type="checkbox" className="db-setting-toggle" role="switch" aria-label="自动启动子会话"
            checked={policy.dispatch.autoStart} onChange={e => setDispatch("autoStart", e.target.checked)} />
        </SettingRow>
        <SettingRow data-setting-anchor="policy-wakeup" label="完工后唤醒主 Bot"
          description="子会话完成任务后，自动回报结果并唤醒主 Bot。"
          help="主 Bot 派工后可以结束本轮，收到子会话的回执后再继续。">
          <input type="checkbox" className="db-setting-toggle" role="switch" aria-label="完工后唤醒主 Bot"
            checked={policy.dispatch.wakeupParent} onChange={e => setDispatch("wakeupParent", e.target.checked)} />
        </SettingRow>
        <SettingRow data-setting-anchor="policy-approval" label="派工 Bot 代审权限"
          description="Bot 在任务范围内答疑和审批，敏感请求仍由你确认。"
          help="派工 Bot 会回答执行者的问题并审查操作。敏感表单和未解决的请求会交给你。">
          <input type="checkbox" className="db-setting-toggle" role="switch" aria-label="派工 Bot 代审权限"
            checked={policy.dispatch.botApproval !== false} onChange={e => setDispatch("botApproval", e.target.checked)} />
        </SettingRow>
        <SettingRow data-setting-anchor="policy-permission" label="子会话默认权限"
          description="设置新派出的子会话可访问的范围和审批方式。"
          help="推荐跟随发起会话。完全访问模式不会弹出审批请求。">
          <select className="db-select" aria-label="派工子会话默认权限"
            value={policy.dispatch.workerPermission || "inherit"}
            onChange={e => setDispatch("workerPermission", e.target.value as ModelPolicy["dispatch"]["workerPermission"])}>
            <option value="inherit">跟随发起会话（推荐）</option>
            <option value="autoReview">自动审查（工作区可写）</option>
            <option value="fullAccess">完全访问（不弹审批）</option>
            <option value="default">每次请求批准</option>
          </select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="模型调度">
        <SettingRow data-setting-anchor="policy-routing" label="自主选择模型"
          description="允许课题 Bot 按任务选择子会话的 Agent 和模型。"
          help="课题 Bot 会结合调用策略和全局原则选择模型，策略的排列顺序不代表优先级。">
          <input type="checkbox" className="db-setting-toggle" role="switch" aria-label="自主选择模型"
            checked={routingEnabled}
            onChange={e => void commit({
              ...policy,
              routing: { enabled: e.target.checked, instructions: policy.routing?.instructions || "", rules },
            })} />
        </SettingRow>
        <SettingRow data-setting-anchor="policy-rules" label="调用策略"
          description={available.length ? "为不同模型指定优先使用或避开的场景。" :
            <span aria-live="polite">{detecting ? "正在检测本机 CLI…" : scanFailed ? "检测未完成，请在「Agent 管理」重试。" : "未发现本机 CLI，可在「Agent 管理」重新检测。"}</span>}
          help="每条策略可单独停用。填写调用倾向后按 Enter 或移开焦点即可保存，下一轮生效。">
          <button type="button" className="db-btn" disabled={!routingEnabled || saving || !available.length}
            onClick={addPolicyRule}><PlusIcon size={14} />添加策略</button>
        </SettingRow>
        {visibleRules.map((rule, index) => (
          <div key={rule.id} className="mp-rule-editor" role="group" aria-label={`策略 ${index + 1}`}
            data-enabled={routingEnabled && rule.enabled}>
            <div className="mp-rule-agent">
              <ToolIcon kind={rule.provider} />
              <AgentSelect options={available}
                provider={rule.provider}
                ariaLabel={`策略 ${index + 1} 的 Agent`}
                disabled={!routingEnabled}
                onChange={(picked) => {
                  if (!picked) return;
                  ensureProviderModels(picked);
                  const pool = modelsByProvider[picked] || [];
                  updatePolicyRule(rule.id, {
                    provider: picked,
                    model: pool[0]?.id || "",
                    effort: "",
                  });
                }}
              />
            </div>
            <ModelSelect compact
              provider={rule.provider}
              model={rule.model}
              effort={rule.effort}
              models={modelsByProvider[rule.provider] || []}
              ariaLabel={`策略 ${index + 1} 的 ${providers[rule.provider]}`}
              probing={!!probing[rule.provider]}
              disabled={!routingEnabled}
              onEnsureModels={() => ensureProviderModels(rule.provider)}
              onChange={(next) => updatePolicyRule(rule.id, next)}
            />
            <input type="checkbox" className="db-setting-toggle" role="switch" aria-label={`启用策略 ${index + 1}`}
              checked={rule.enabled} disabled={!routingEnabled}
              onChange={e => updatePolicyRule(rule.id, { enabled: e.target.checked })} />
            <button
              type="button"
              className="mp-icon-btn is-danger"
              title="删除这条策略"
              aria-label={`删除策略 ${index + 1}`}
              onClick={() => removePolicyRule(rule.id)}
            >
              <CloseIcon size={14} />
            </button>
            <textarea
              rows={1}
              className="db-textarea mp-tendency-input"
              maxLength={1000}
              disabled={!routingEnabled}
              aria-label={`策略 ${index + 1} 的调用倾向`}
              placeholder="例如，优先处理常规编码，不用于架构审查"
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
        ))}
        <SettingRow data-setting-anchor="policy-strategy" label="全局用人原则"
          description="补充适用于所有模型的派工规则。"
          help="本轮点名优先，其次是课题 SOUL.md 的限制、调用策略和默认配置。选择模板会替换草稿，保存后下一轮生效。">
          <button type="button" className="db-btn" aria-expanded={notesOpen} onClick={() => setNotesOpen(v => !v)}>
            {notesOpen ? "收起" : policy.routing?.instructions ? "编辑原则" : "添加原则"}
          </button>
        </SettingRow>
        {notesOpen && (
          <div className="mp-notes">
            <div className="mp-templates">
              {STRATEGY_TEMPLATES.map(tpl => (
                <button key={tpl.id} type="button" className="db-btn" disabled={!routingEnabled}
                  onClick={() => setStrategyDraft(tpl.text)}>{tpl.label}</button>
              ))}
            </div>
            <textarea
              aria-label="全局用人原则"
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
            <div className="mp-strategy-actions">
              {strategyDraft && (
                <button
                  type="button"
                  className="db-btn db-btn-ghost"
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
                className="db-btn db-btn-primary"
                disabled={saving || !strategyDirty}
                onClick={saveStrategy}
              >
                保存原则
              </button>
            </div>
          </div>
        )}
      </SettingGroup>

      <SettingGroup title="默认模型与推理强度" data-setting-anchor="policy-defaults">
        {available.map((p) => {
          const def = policy.agentDefaults[p] || {};
          const list = modelsByProvider[p] || [];
          const memories = Object.entries(def.effortByModel || {}).filter(([id, level]) =>
            list.some(m => m.id === id && m.efforts?.includes(level)));
          const isProbing = !!probing[p];
          return (
            <SettingRow key={p} className="mp-default" label={providers[p]}
              description={list.length ? `${list.length} 个可选模型` : "尚未缓存模型"}
              help="新会话未指定模型时使用此配置。刷新可重新获取该 Agent 的可用模型。">
              <div className="mp-pickers">
                <ModelSelect
                  provider={p}
                  model={def.model}
                  effort={def.effort}
                  models={list}
                  ariaLabel={`${providers[p]} 默认`}
                  probing={isProbing}
                  onEnsureModels={() => ensureProviderModels(p)}
                  onChange={(next) => updateAgentDefault(p, next)}
                />
                <button type="button" className={`mp-icon-btn ${isProbing ? "is-spinning" : ""}`}
                  disabled={isProbing} title={isProbing ? "正在刷新…" : "刷新模型"}
                  aria-label={`刷新 ${providers[p]} 的模型列表`} onClick={() => void refreshProviderModels(p)}>
                  <RefreshIcon size={14} />
                </button>
              </div>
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
            </SettingRow>
          );
        })}
        <SettingRow data-setting-anchor="policy-roles" label="角色默认模型"
          description={roleCount ? `已为 ${roleCount} 个角色指定偏好。` : "未指定时跟随课题设置。"}
          help="课题 Bot 派工时，如果没有明确指定模型，会按角色选择 Agent、模型和推理强度。">
          <button type="button" className="db-btn" aria-expanded={rolesOpen} onClick={() => setRolesOpen(v => !v)}>
            {rolesOpen ? "收起" : "按角色设置"}
          </button>
        </SettingRow>
        {rolesOpen && roleSlots.map((slot) => {
          const saved = policy.rolePolicies[slot.id];
          const bound = saved && available.includes(saved.provider) ? saved : undefined;
          const list = bound ? modelsByProvider[bound.provider] || [] : [];
          return (
            <SettingRow key={slot.id} className="mp-role" label={slot.name} description={slot.hint}>
              <div className="mp-pickers">
                <AgentSelect options={available}
                  provider={bound?.provider}
                  allowEmpty
                  emptyLabel={saved && !bound && !detecting ? "原选择不可用" : "跟随课题默认"}
                  className="db-select mp-agent-sel"
                  ariaLabel={`${slot.name} 使用的助手`}
                  onChange={(picked) => {
                    if (!picked) {
                      updateRolePolicy(slot.id, null);
                      return;
                    }
                    ensureProviderModels(picked);
                    updateRolePolicy(slot.id, { provider: picked });
                  }}
                />
                {saved && !bound && !detecting && <button type="button" className="db-btn db-btn-ghost"
                  onClick={() => updateRolePolicy(slot.id, null)}>恢复默认</button>}
                {bound && (
                  <ModelSelect
                    provider={bound.provider}
                    model={bound.model}
                    effort={bound.effort}
                    models={list}
                    ariaLabel={slot.name}
                    probing={!!probing[bound.provider]}
                    onEnsureModels={() => ensureProviderModels(bound.provider)}
                    onChange={(next) =>
                      updateRolePolicy(slot.id, {
                        provider: bound.provider,
                        ...(next.model ? { model: next.model } : {}),
                        ...(next.effort ? { effort: next.effort } : {}),
                      })
                    }
                  />
                )}
              </div>
            </SettingRow>
          );
        })}
      </SettingGroup>
    </section>
  );
}
