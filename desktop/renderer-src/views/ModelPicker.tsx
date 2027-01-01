import React from "react";
import type { CachedCatalogModel, ChatProvider, ModelCatalogSnapshot } from "../chat-types.js";
import { providers } from "./sessions/logic.js";
import { recentModels } from "./sessions/modelCatalog.js";
import "./model-policy.css";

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
  // A fresh directory supersedes previous selections, including a now-empty directory.
  if (backendCatalog) return out;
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
  options,
  allowEmpty,
  emptyLabel,
  className,
  ariaLabel,
  disabled,
  onChange,
}: {
  provider?: ChatProvider | undefined;
  options: ChatProvider[];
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
      value={provider && options.includes(provider) ? provider : ""}
      onChange={(e) => {
        const val = e.target.value;
        onChange(val ? (val as ChatProvider) : null);
      }}
    >
      {allowEmpty && <option value="">{emptyLabel || "跟随默认"}</option>}
      {!allowEmpty && (!provider || !options.includes(provider)) && <option value="" disabled>请选择本机 Agent</option>}
      {options.map((p) => (
        <option key={p} value={p}>
          {providers[p]}
        </option>
      ))}
    </select>
  );
}

function modelName(model: CachedCatalogModel) {
  return model.label && model.label !== model.id ? `${model.label} (${model.id})` : model.id;
}

export function ModelSelect({
  compact,
  provider,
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
  model?: string | undefined;
  effort?: string | undefined;
  compact?: boolean;
  models: CachedCatalogModel[];
  ariaLabel: string;
  probing?: boolean;
  disabled?: boolean;
  onEnsureModels?: () => void;
  onChange: (next: { model?: string; effort?: string }) => void;
}) {
  const currentValue = model || "";
  const inCatalog = !model || models.some((m) => m.id === model);
  const selectedMeta = models.find(item => item.id === currentValue);
  // 策略列表只简写名称唯一的模型，同名的不同路由仍需显示 ID。
  const names = new Map<string, number>();
  if (compact) {
    for (const m of models) names.set(m.label, (names.get(m.label) || 0) + 1);
  }
  const effortChoices = [...new Set(selectedMeta?.efforts?.filter(Boolean) ?? [])];
  const selectedEffort = effort && effortChoices.includes(effort) ? effort : "";

  return (
    <div className="mp-picker-pair">
      <select
        className="db-select mp-model-sel"
        title={compact && selectedMeta ? modelName(selectedMeta) : undefined}
        aria-label={`${ariaLabel}模型`}
        disabled={disabled}
        value={inCatalog ? currentValue : "__unavailable__"}
        onFocus={() => onEnsureModels?.()}
        onMouseDown={() => onEnsureModels?.()}
        onChange={(e) => {
          const val = e.target.value;
          if (!val) { onChange({ model: "", effort: "" }); return; }
          const meta = models.find((m) => m.id === val);
          const nextEffort =
            effort && meta?.efforts?.includes(effort) ? effort : "";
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
              <option key={m.id} value={m.id} title={compact ? modelName(m) : undefined}>
                {m.label && names.get(m.label) === 1 ? m.label : modelName(m)}
              </option>
            ))}
          </optgroup>
        )}
        {!inCatalog && <option disabled value="__unavailable__">{probing ? "正在核对原模型…" : "原模型不在当前目录"}</option>}
      </select>

      <select
        className="db-select mp-effort-sel"
        aria-label={`${ariaLabel}推理强度`}
        disabled={disabled || !effortChoices.length}
        value={selectedEffort}
        onChange={(e) =>
          onChange({
            model: currentValue,
            effort: e.target.value,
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
