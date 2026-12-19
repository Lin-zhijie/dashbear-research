import React, { useEffect, useMemo, useState } from "react";
import type {
  CustomL4RuleInput,
  GuidanceEntryView,
  L4RuleTrigger,
} from "../../types.js";
import { L4_TRIGGERS } from "./model.js";

export type QuickTeachIntent = "personal" | "l3" | "l4" | "playbook";

export interface QuickTeachPreset {
  intent?: QuickTeachIntent;
  title?: string;
  content?: string;
  bindEntryId?: string;
  trigger?: L4RuleTrigger;
}

interface QuickTeachModalProps {
  open: boolean;
  preset?: QuickTeachPreset | null;
  entries: GuidanceEntryView[];
  onClose: () => void;
  onSavePersonal: (input: { title: string; content: string }) => Promise<void>;
  onAddL3Rule: (text: string) => Promise<void>;
  onAddL4Rule: (rule: CustomL4RuleInput) => Promise<void>;
  onLaunchPlaybookEditor: (title: string, idea: string) => void;
}

const INTENT_OPTIONS: Array<{
  id: QuickTeachIntent;
  title: string;
  desc: string;
  discoveryChannel: string;
}> = [
  {
    id: "personal",
    title: "作为个人经验记住（遇到相关场景参考）",
    desc: "自动存入「我的经验」并提取摘要与触发词，排在目录最前面供 AI 优先查阅。",
    discoveryChannel: "L2「我的经验」目录优先曝光（AI 按触发词按需读取正文）",
  },
  {
    id: "l3",
    title: "设为 L3 必守红线（每次会话 100% 必读、绝不能犯）",
    desc: "直接写入 L3 行为红线，无需检索匹配，AI 每次开局必定读到。",
    discoveryChannel: "L3 行为红线（每次开局 bootstrap 100% 直达上下文）",
  },
  {
    id: "l4",
    title: "设为 L4 动作提醒（创建/接手任务或应用补丁时当场弹出）",
    desc: "绑定到具体工作动作，AI 执行该动作时当场在回执里看到提醒（可顺带强拉动条目）。",
    discoveryChannel: "L4 动作即时提示（工具回执 / README 骨架当场弹出并强拉动）",
  },
  {
    id: "playbook",
    title: "写成一套任务 Playbook（分步执行约束）",
    desc: "自动生成「适用与例外 → 分步约束 → 交付自查 3 问」骨架并在宽屏剧本编辑器打开。",
    discoveryChannel: "L2「Playbook 剧本」宽屏编辑（可绑定 workflow 实现动作强拉动）",
  },
];

export const QuickTeachModal: React.FC<QuickTeachModalProps> = ({
  open,
  preset,
  entries,
  onClose,
  onSavePersonal,
  onAddL3Rule,
  onAddL4Rule,
  onLaunchPlaybookEditor,
}) => {
  const [intent, setIntent] = useState<QuickTeachIntent>("personal");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [trigger, setTrigger] = useState<L4RuleTrigger>("create_run");
  const [bindEntryId, setBindEntryId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setIntent(preset?.intent ?? "personal");
    setTitle(preset?.title ?? "");
    setContent(preset?.content ?? "");
    setTrigger(preset?.trigger ?? "create_run");
    setBindEntryId(preset?.bindEntryId ?? "");
    setError("");
  }, [open, preset]);

  const activeIntentMeta = useMemo(
    () => INTENT_OPTIONS.find(o => o.id === intent) ?? INTENT_OPTIONS[0],
    [intent],
  );

  const liveDiscoveryChannel = useMemo(() => {
    if (intent === "l4") {
      const trigMeta = L4_TRIGGERS.find(t => t.id === trigger);
      const entryTitle = bindEntryId ? entries.find(e => e.id === bindEntryId)?.title : null;
      return `L4「${trigMeta?.title ?? trigger}」动作回执当场弹出${entryTitle ? ` + 强拉动《${entryTitle}》` : ""}`;
    }
    return activeIntentMeta.discoveryChannel;
  }, [intent, trigger, bindEntryId, entries, activeIntentMeta]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedContent = content.trim();
    const trimmedTitle = title.trim();

    if (intent === "l3") {
      const ruleText = trimmedContent || trimmedTitle;
      if (!ruleText) {
        setError("请写下你想让 AI 每次必守的红线内容");
        return;
      }
      setSaving(true);
      setError("");
      try {
        await onAddL3Rule(ruleText);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
      return;
    }

    if (intent === "l4") {
      const ruleTitle = trimmedTitle || trimmedContent.slice(0, 28);
      const ruleHint = trimmedContent || trimmedTitle;
      if (!ruleHint) {
        setError("请填写希望 AI 在执行该动作时看到的提醒内容");
        return;
      }
      setSaving(true);
      setError("");
      try {
        await onAddL4Rule({
          title: ruleTitle,
          trigger,
          runTypes: [],
          workflows: [],
          hint: ruleHint,
          recommendedEntryIds: bindEntryId ? [bindEntryId] : [],
          enabled: true,
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
      return;
    }

    if (intent === "playbook") {
      if (!trimmedTitle && !trimmedContent) {
        setError("请至少填写剧本主题或核心要求");
        return;
      }
      onClose();
      onLaunchPlaybookEditor(trimmedTitle || trimmedContent.slice(0, 24), trimmedContent);
      return;
    }

    // intent === "personal"
    if (!trimmedTitle && !trimmedContent) {
      setError("请填写你想让 AI 记住的经验内容");
      return;
    }
    const finalTitle = trimmedTitle || trimmedContent.split(/\r?\n/)[0].slice(0, 32);
    const finalBody = trimmedContent || trimmedTitle;
    setSaving(true);
    setError("");
    try {
      await onSavePersonal({ title: finalTitle, content: finalBody });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const activeEntries = entries.filter(e => e.status === "active");

  return (
    <div className="db-modal-backdrop" onClick={onClose}>
      <div
        className="db-modal db-g-quick-teach-modal"
        role="dialog"
        aria-label="教 AI 一条规矩"
        data-testid="quick-teach-modal"
        onClick={e => e.stopPropagation()}
      >
        <div className="db-g-modal-head">
          <div>
            <h3>教 AI 一条规矩</h3>
            <p className="db-g-drawer-sub">不用纠结该放哪里——写下你的要求，再选一条最贴近你意图的方式即可</p>
          </div>
          <button type="button" className="db-btn db-btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <form className="db-g-qt-form" onSubmit={e => void handleSubmit(e)}>
          {intent !== "l3" && (
            <div className="db-field">
              <label>
                {intent === "playbook"
                  ? "剧本名称"
                  : intent === "l4"
                    ? "提醒标题"
                    : "一句话标题（可选，留空自动提取）"}
              </label>
              <input
                className="db-input"
                placeholder={
                  intent === "playbook"
                    ? "例如：消融实验设计与结果复核 Playbook"
                    : intent === "l4"
                      ? "例如：改代码前先核对接口兼容性"
                      : "例如：实验图表配色与标注偏好"
                }
                value={title}
                onChange={e => setTitle(e.target.value)}
              />
            </div>
          )}

          <div className="db-field">
            <label>你想让 AI 记住什么 / 怎么做？</label>
            <textarea
              className="db-textarea"
              rows={4}
              autoFocus
              placeholder={
                intent === "l3"
                  ? "直接写一句必守红线，例如：严禁在未运行真实测试的情况下宣称验证通过。"
                  : "用自然语言写清你的要求、偏好或避坑规则，支持 Markdown…"
              }
              value={content}
              onChange={e => setContent(e.target.value)}
            />
          </div>

          <div className="db-field">
            <label>希望 AI 怎样记住并触发它？</label>
            <div className="db-g-qt-options" role="radiogroup" aria-label="存放方式">
              {INTENT_OPTIONS.map(opt => {
                const selected = intent === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`db-g-qt-option ${selected ? "is-selected" : ""}`}
                    onClick={() => setIntent(opt.id)}
                  >
                    <span className={`db-g-qt-radio ${selected ? "is-selected" : ""}`} />
                    <div className="db-g-qt-option-copy">
                      <strong>{opt.title}</strong>
                      <span>{opt.desc}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {intent === "l4" && (
            <div className="db-g-qt-l4-extra">
              <div className="db-g-form-row">
                <div className="db-field" style={{ flex: 1 }}>
                  <label>在哪个动作时当场弹出？</label>
                  <select
                    className="db-select"
                    style={{ width: "100%" }}
                    value={trigger}
                    onChange={e => setTrigger(e.target.value as L4RuleTrigger)}
                  >
                    {L4_TRIGGERS.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.title}（{t.tag}）
                      </option>
                    ))}
                  </select>
                </div>
                <div className="db-field" style={{ flex: 1 }}>
                  <label>顺带点名强拉动一条指导文档（可选）</label>
                  <select
                    className="db-select"
                    style={{ width: "100%" }}
                    value={bindEntryId}
                    onChange={e => setBindEntryId(e.target.value)}
                  >
                    <option value="">不额外绑定条目（仅弹出上述提醒）</option>
                    {activeEntries.map(entry => (
                      <option key={entry.id} value={entry.id}>
                        {entry.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* Live Discovery Preview */}
          <div className="db-g-qt-preview" data-testid="quick-teach-preview">
            <span>保存后，AI 将通过</span>
            <strong>[{liveDiscoveryChannel}]</strong>
            <span>学到这条规矩。</span>
          </div>

          {error && <div className="db-g-form-error">{error}</div>}

          <div className="db-g-modal-actions">
            <button type="button" className="db-btn" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="db-btn db-btn-primary" disabled={saving}>
              {saving
                ? "保存中…"
                : intent === "playbook"
                  ? "打开宽屏 Playbook 编辑器 →"
                  : "保存并立即生效"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
