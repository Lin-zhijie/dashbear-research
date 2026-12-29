import React, { useMemo, useState } from "react";
import type { CachedCatalogModel, ChatProvider, ModelCatalogSnapshot } from "../chat-types.js";
import { providers } from "./sessions/logic.js";
import { recentModels } from "./sessions/modelCatalog.js";
import "./model-policy.css";

export const PROVIDER_LIST = Object.keys(providers) as ChatProvider[];

const EFFORT_LABELS: Record<string, string> = {
  off: "关闭 (off)",
  ultra: "极高 (ultra)",
  none: "无 (none)",
  minimal: "最低 (minimal)",
  low: "低 (low)",
  medium: "中 (medium)",
  high: "高 (high)",
  xhigh: "超高 (xhigh)",
  max: "最高 (max)",
};
const DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"];

const CLAUDE_EFFORTS = [...DEFAULT_EFFORTS, "max"];
const MANUAL_OPTION = "__manual__";

export function mergeCatalogModels(
  provider: ChatProvider,
  backendCatalog: ModelCatalogSnapshot | null,
): CachedCatalogModel[] {
  const out: CachedCatalogModel[] = [];
  const seen = new Set<string>();
  const push = (m: CachedCatalogModel) => {
    if (!m?.id || seen.has(m.id)) return;
    seen.add(m.id);
    out.push(m);
  };
  for (const m of backendCatalog?.byProvider?.[provider] || []) push(m);
  // 同时合并渲染层近期快照，确保刚在聊天页打开过的模型立即可选
  for (const m of recentModels(provider)?.models || []) {
    push({
      id: m.id,
      label: m.label || m.id,
      ...(m.group ? { group: m.group } : {}),
      efforts: m.efforts || [],
    });
  }
  return out;
}

export function AgentSelect({
  provider,
  options = PROVIDER_LIST,
  allowEmpty,
  emptyLabel,
  className,
  ariaLabel,
  disabled,
  onChange,
}: {
  provider?: ChatProvider;
  options?: ChatProvider[];
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (next: ChatProvider | null) => void;
}) {
  return (
    <select
      className={className || "db-select mp-rule-agent-sel"}
      aria-label={ariaLabel}
      disabled={disabled}
      value={provider || ""}
      onChange={(e) => {
        const val = e.target.value;
        onChange(val ? (val as ChatProvider) : null);
      }}
    >
      {allowEmpty && <option value="">{emptyLabel || "跟随默认"}</option>}
      {provider && !options.includes(provider) && <option value={provider}>{provider}（不可用）</option>}
      {options.map((p) => (
        <option key={p} value={p}>
          {providers[p]}
        </option>
      ))}
    </select>
  );
}

export function ModelSelect({
  provider,
  model,
  effort,
  models,
  ariaLabel,
  catalogOnly = false,
  probing,
  disabled,
  onEnsureModels,
  onChange,
}: {
  provider: ChatProvider;
  model?: string;
  effort?: string;
  models: CachedCatalogModel[];
  ariaLabel: string;
  catalogOnly?: boolean;
  probing?: boolean;
  disabled?: boolean;
  onEnsureModels?: () => void;
  onChange: (next: { model?: string; effort?: string }) => void;
}) {
  const currentValue = model || "";
  const inCatalog = !model || models.some((m) => m.id === model);
  const [manualOpen, setManualOpen] = useState(false);
  const showManual = manualOpen || (!inCatalog && !!model);

  const selectedMeta = useMemo(
    () => models.find((m) => m.id === currentValue),
    [models, currentValue],
  );
  const effortChoices = useMemo(() => {
    const claude = catalogOnly && provider === "claude";
    const fallback = claude ? CLAUDE_EFFORTS : catalogOnly ? [] : DEFAULT_EFFORTS;
    const raw = selectedMeta?.efforts?.length ? selectedMeta.efforts : fallback;
    const set = new Set(claude ? raw.filter(level => CLAUDE_EFFORTS.includes(level)) : raw);
    if (effort) set.add(effort);
    return [...set];
  }, [selectedMeta, effort, catalogOnly, provider]);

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
            onChange({ effort: catalogOnly ? undefined : effort });
            return;
          }
          const meta = models.find((m) => m.id === val);
          const nextEffort =
            effort && (meta?.efforts?.length ? meta.efforts.includes(effort) : !catalogOnly) ? effort : undefined;
          onChange({
            model: val,
            effort: nextEffort,
          });
        }}
      >
        <option value="">
          {probing && models.length === 0
            ? `正在检测 ${providers[provider]} 可用模型…`
            : `默认（跟随 ${providers[provider]} 当前配置）`}
        </option>
        {models.length > 0 && (
          <optgroup label={`${providers[provider]} 可用模型`}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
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
          placeholder={catalogOnly ? "输入模型 ID" : "输入模型 ID（回车保存）"}
          aria-label={`${ariaLabel}自定义模型 ID`}
          disabled={disabled}
          value={model || ""}
          onChange={(e) =>
            onChange({
              model: e.target.value.trim() || undefined,
              effort: catalogOnly ? undefined : effort,
            })
          }
        />
      )}

      <select
        className="db-select mp-effort-sel"
        aria-label={`${ariaLabel}推理强度`}
        disabled={disabled || !effortChoices.length}
        value={effort || ""}
        onChange={(e) =>
          onChange({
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
