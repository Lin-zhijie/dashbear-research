import React, { useEffect, useState } from "react";
import type {
  CustomL4Rule,
  CustomL4RuleInput,
  GuidanceEntryView,
  L4RuleTrigger,
} from "../../types.js";
import { L4_TRIGGERS } from "./model.js";
import { TagInput } from "./TagInput.js";

interface L4RulesPanelProps {
  rules: CustomL4Rule[];
  entries: GuidanceEntryView[];
  initialTrigger?: L4RuleTrigger;
  editingRule?: CustomL4Rule | null;
  startCreating?: boolean;
  loading?: boolean;
  error?: string;
  onUpsertRule: (rule: CustomL4RuleInput) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
}

const RUN_TYPE_OPTIONS = [
  { id: "explore", label: "explore（调研/分析/实验）" },
  { id: "change", label: "change（代码/配置正式改动）" },
  { id: "daily", label: "daily（日常维护/问答）" },
];

export const L4RulesPanel: React.FC<L4RulesPanelProps> = ({
  rules,
  entries,
  initialTrigger,
  editingRule,
  startCreating = false,
  loading = false,
  error,
  onUpsertRule,
  onDeleteRule,
}) => {
  const [formOpen, setFormOpen] = useState(startCreating || Boolean(editingRule));
  const [ruleId, setRuleId] = useState<string | undefined>(editingRule?.id);
  const [title, setTitle] = useState(editingRule?.title ?? "");
  const [trigger, setTrigger] = useState<L4RuleTrigger>(
    editingRule?.trigger ?? initialTrigger ?? "create_run",
  );
  const [runTypes, setRunTypes] = useState<string[]>(editingRule?.runTypes ?? []);
  const [workflows, setWorkflows] = useState<string[]>(editingRule?.workflows ?? []);
  const [hint, setHint] = useState(editingRule?.hint ?? "");
  const [recommendedEntryIds, setRecommendedEntryIds] = useState<string[]>(
    editingRule?.recommendedEntryIds ?? [],
  );
  const [enabled, setEnabled] = useState(editingRule?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    if (editingRule) {
      setFormOpen(true);
      setRuleId(editingRule.id);
      setTitle(editingRule.title);
      setTrigger(editingRule.trigger);
      setRunTypes([...editingRule.runTypes]);
      setWorkflows([...editingRule.workflows]);
      setHint(editingRule.hint);
      setRecommendedEntryIds([...editingRule.recommendedEntryIds]);
      setEnabled(editingRule.enabled);
      setFormError("");
    } else if (startCreating) {
      setFormOpen(true);
      setRuleId(undefined);
      setTitle("");
      setTrigger(initialTrigger ?? "create_run");
      setRunTypes([]);
      setWorkflows([]);
      setHint("");
      setRecommendedEntryIds([]);
      setEnabled(true);
      setFormError("");
    }
  }, [editingRule, startCreating, initialTrigger]);

  const openBlank = (trig?: L4RuleTrigger) => {
    setFormOpen(true);
    setRuleId(undefined);
    setTitle("");
    setTrigger(trig ?? initialTrigger ?? "create_run");
    setRunTypes([]);
    setWorkflows([]);
    setHint("");
    setRecommendedEntryIds([]);
    setEnabled(true);
    setFormError("");
  };

  const openEdit = (rule: CustomL4Rule) => {
    setFormOpen(true);
    setRuleId(rule.id);
    setTitle(rule.title);
    setTrigger(rule.trigger);
    setRunTypes([...rule.runTypes]);
    setWorkflows([...rule.workflows]);
    setHint(rule.hint);
    setRecommendedEntryIds([...rule.recommendedEntryIds]);
    setEnabled(rule.enabled);
    setFormError("");
  };

  const toggleRunType = (rt: string) => {
    setRunTypes(prev => (prev.includes(rt) ? prev.filter(x => x !== rt) : [...prev, rt]));
  };

  const toggleRecommendedEntry = (id: string) => {
    setRecommendedEntryIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError("请填写规则名称");
      return;
    }
    if (!hint.trim()) {
      setFormError("请填写触发时给 AI 的提醒内容");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      await onUpsertRule({
        ...(ruleId ? { id: ruleId } : {}),
        title: title.trim(),
        trigger,
        runTypes,
        workflows,
        hint: hint.trim(),
        recommendedEntryIds,
        enabled,
      });
      setFormOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (rule: CustomL4Rule) => {
    setSaving(true);
    try {
      await onUpsertRule({
        id: rule.id,
        title: rule.title,
        trigger: rule.trigger,
        runTypes: rule.runTypes,
        workflows: rule.workflows,
        hint: rule.hint,
        recommendedEntryIds: rule.recommendedEntryIds,
        enabled: !rule.enabled,
      });
    } finally {
      setSaving(false);
    }
  };

  const activeEntries = entries.filter(e => e.status === "active");
  const filteredRules = initialTrigger ? rules.filter(r => r.trigger === initialTrigger) : rules;

  return (
    <div className="db-g-l4-panel" data-testid="guidance-l4-panel">
      <div className="db-g-l4-head">
        <div>
          <strong>自定义 L4 动作即时提示</strong>
          <span className="db-g-hint-inline">
            （在对应工具回执或 README 骨架中当场提醒 AI，并可点名要求 AI 先读指定经验/Playbook）
          </span>
        </div>
        <button
          type="button"
          className="db-btn db-btn-primary"
          disabled={saving}
          onClick={() => (formOpen ? setFormOpen(false) : openBlank(initialTrigger))}
        >
          {formOpen ? "收起表单" : "+ 新增 L4 提示"}
        </button>
      </div>

      {error && (
        <div className="db-f-notice" style={{ margin: "0 0 10px" }}>
          <span>{error}</span>
        </div>
      )}

      {formOpen && (
        <form className="db-g-l4-form" onSubmit={e => void handleSubmit(e)}>
          <div className="db-g-form-row">
            <div className="db-field" style={{ flex: 2 }}>
              <label>提醒名称</label>
              <input
                className="db-input"
                autoFocus
                placeholder="例如：代码改动前必须核对单测与边界条件"
                value={title}
                onChange={e => setTitle(e.target.value)}
              />
            </div>
            <div className="db-field" style={{ flex: 1 }}>
              <label>触发动作（L4 时机）</label>
              <select
                className="db-select"
                style={{ width: "100%" }}
                value={trigger}
                onChange={e => setTrigger(e.target.value as L4RuleTrigger)}
              >
                {L4_TRIGGERS.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.title} · {t.tag}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="db-field">
            <label>当场弹给 AI 的提示文案</label>
            <textarea
              className="db-textarea"
              rows={3}
              placeholder="写清希望 AI 在执行该动作时立刻注意或遵守的要求…"
              value={hint}
              onChange={e => setHint(e.target.value)}
            />
          </div>

          <div className="db-field">
            <label>限定 Run 类型（不勾选表示所有类型都生效）</label>
            <div className="db-g-check-row">
              {RUN_TYPE_OPTIONS.map(opt => (
                <label key={opt.id} className="db-g-inline-check">
                  <input
                    type="checkbox"
                    checked={runTypes.includes(opt.id)}
                    onChange={() => toggleRunType(opt.id)}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="db-field">
            <label>限定 Workflow 标签（可选，留空表示不限）</label>
            <TagInput
              values={workflows}
              onChange={setWorkflows}
              placeholder="例如：experiment-study, code-change"
              ariaLabel="限定 Workflow"
            />
          </div>

          {activeEntries.length > 0 && (
            <div className="db-field">
              <label>顺带点名强拉动的指导条目（AI 回执将生成 nextRead 指令）</label>
              <div className="db-g-entry-picker">
                {activeEntries.map(entry => {
                  const picked = recommendedEntryIds.includes(entry.id);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`db-g-pick-chip ${picked ? "is-picked" : ""}`}
                      onClick={() => toggleRecommendedEntry(entry.id)}
                    >
                      <span>{picked ? "✓ " : "+ "}{entry.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {formError && <div className="db-g-form-error">{formError}</div>}

          <div className="db-g-modal-actions">
            <button type="button" className="db-btn" disabled={saving} onClick={() => setFormOpen(false)}>
              取消
            </button>
            <button type="submit" className="db-btn db-btn-primary" disabled={saving}>
              {saving ? "保存中…" : ruleId ? "保存修改" : "保存 L4 提示"}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="db-empty"><span>正在加载 L4 规则…</span></div>
      ) : filteredRules.length === 0 ? (
        <div className="db-g-l4-empty">
          <span>
            {initialTrigger
              ? `尚未为 ${initialTrigger} 添加自定义提示。点击上方「+ 新增 L4 提示」即可定制。`
              : "尚未添加自定义 L4 动作提醒。"}
          </span>
        </div>
      ) : (
        <div className="db-g-l4-list">
          {filteredRules.map(rule => {
            const triggerInfo = L4_TRIGGERS.find(t => t.id === rule.trigger);
            return (
              <div key={rule.id} className={`db-g-l4-card ${rule.enabled ? "" : "is-disabled"}`}>
                <div className="db-g-l4-card-head">
                  <div className="db-g-l4-card-title">
                    <strong>{rule.title}</strong>
                    <span className="db-g-badge is-mono">{rule.trigger}</span>
                    {triggerInfo && <span className="db-g-badge is-muted">{triggerInfo.tag}</span>}
                    {!rule.enabled && <span className="db-g-badge is-disabled">已停用</span>}
                  </div>
                  <div className="db-g-inline-btns">
                    <button
                      type="button"
                      className="db-g-link-btn"
                      disabled={saving}
                      onClick={() => void handleToggleEnabled(rule)}
                    >
                      {rule.enabled ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      className="db-g-link-btn"
                      disabled={saving}
                      onClick={() => openEdit(rule)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="db-g-link-btn is-danger"
                      disabled={saving}
                      onClick={() => void onDeleteRule(rule.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                <p className="db-g-l4-card-hint">{rule.hint}</p>
                {(rule.runTypes.length > 0 || rule.workflows.length > 0 || rule.recommendedEntryIds.length > 0) && (
                  <div className="db-g-chips-row">
                    {rule.runTypes.map(rt => (
                      <span key={rt} className="db-g-chip">类型:{rt}</span>
                    ))}
                    {rule.workflows.map(wf => (
                      <span key={wf} className="db-g-chip is-trigger">workflow:{wf}</span>
                    ))}
                    {rule.recommendedEntryIds.map(eid => {
                      const found = entries.find(e => e.id === eid);
                      return (
                        <span key={eid} className="db-g-chip is-cat">
                          拉动：{found?.title ?? eid}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
