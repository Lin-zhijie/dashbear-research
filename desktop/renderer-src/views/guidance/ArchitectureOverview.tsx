import { L1Inspector } from "./L1Inspector.js";
import React, { useEffect, useMemo, useState } from "react";
import {
  type BranchState,
  OverviewColumn,
  OverviewEntry,
  OverviewHeader,
  OverviewMethods,
  OverviewStep,
  useOverviewDrawer,
} from "./OverviewParts.js";
import { renderMarkdown } from "@dashbear/document-kit";
import type {
  CustomL4Rule,
  CustomL4RuleInput,
  GuidanceAdminPayload,
  GuidanceCategoryView,
  GuidanceEntryView,
  GuidanceFlowNodeStat,
  GuidanceInstructionRule,
  L4RuleTrigger,
} from "../../types.js";
import { DiscoveryBanner } from "./DiscoveryBanner.js";
import { L3InstructionsPanel } from "./L3InstructionsPanel.js";
import { L4RulesPanel } from "./L4RulesPanel.js";
import {
  BUILTIN_PHILOSOPHY_ID,
  formatBytes,
  formatRelativeTime,
  getEntrySourceKind,
  getSourceLabel,
  isDashbearUsageCategory,
  isPersonalEntry,
  isWorkflowCategory,
  L4_TRIGGERS,
} from "./model.js";

export type OverviewNodeSelection =
  | { kind: "l1-agents" }
  | { kind: "entry"; entry: GuidanceEntryView }
  | { kind: "l3-guardrails"; autoFocusAdd?: boolean }
  | { kind: "l4-trigger"; triggerId: L4RuleTrigger; startCreating?: boolean }
  | { kind: "l4-custom"; rule: CustomL4Rule }
  | { kind: "l4-create" };

interface ArchitectureOverviewProps {
  mode: "overview" | "trace";
  coreData: GuidanceAdminPayload | null;
  coreCategories: GuidanceCategoryView[];
  coreEntries: GuidanceEntryView[];
  instructions: GuidanceInstructionRule[];
  instructionsLoading?: boolean;
  instructionsError?: string;
  l4Rules: CustomL4Rule[];
  l4Loading?: boolean;
  l4Error?: string;
  /** Trace stats keyed by entryId (used when mode === "trace") */
  nodeStats?: Record<string, GuidanceFlowNodeStat>;
  /** Summary bootstrap calls count (lights up L1 / L3 in trace mode) */
  bootstrapCalls?: number;
  /** Optional set of entry IDs highlighted from a selected timeline event */
  highlightedEntryIds?: Set<string> | null;
  /** Fetch full entry markdown body for the overview detail drawer */
  fetchEntryBody?: (entryId: string) => Promise<string>;
  onSaveInstructions?: (items: GuidanceInstructionRule[]) => Promise<void>;
  onResetInstructions?: () => Promise<void>;
  onUpsertL4Rule?: (rule: CustomL4RuleInput) => Promise<void>;
  onDeleteL4Rule?: (ruleId: string) => Promise<void>;
  onJumpToEntry: (entryId: string, openEditor?: boolean) => void;
  onAddExperience?: () => void;
  onPromoteToL3?: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onBindToL4?: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
}

function classifyHitState(stat?: GuidanceFlowNodeStat): "read" | "seen" | "idle" {
  if (!stat) return "idle";
  if (stat.contentReadCount > 0) return "read";
  if (stat.indexSeenCount > 0) return "seen";
  return "idle";
}

export const ArchitectureOverview: React.FC<ArchitectureOverviewProps> = ({
  mode,
  coreData,
  coreCategories,
  coreEntries,
  instructions,
  instructionsLoading = false,
  instructionsError,
  l4Rules,
  l4Loading = false,
  l4Error,
  nodeStats,
  bootstrapCalls = 0,
  highlightedEntryIds,
  fetchEntryBody,
  onSaveInstructions,
  onResetInstructions,
  onUpsertL4Rule,
  onDeleteL4Rule,
  onJumpToEntry,
  onAddExperience,
  onPromoteToL3,
  onBindToL4,
}) => {
  const [selection, setSelection] = useState<OverviewNodeSelection | null>(null);
  const [drawerBody, setDrawerBody] = useState<string>("");
  const [drawerLoading, setDrawerLoading] = useState(false);

  const activeEntries = useMemo(
    () => coreEntries.filter(e => e.status === "active"),
    [coreEntries],
  );

  const usageCatIds = useMemo(
    () => new Set(coreCategories.filter(isDashbearUsageCategory).map(c => c.id)),
    [coreCategories],
  );
  const workflowCatIds = useMemo(
    () => new Set(coreCategories.filter(isWorkflowCategory).map(c => c.id)),
    [coreCategories],
  );

  const philosophyEntry = useMemo(
    () => activeEntries.find(e => e.id === BUILTIN_PHILOSOPHY_ID) ?? null,
    [activeEntries],
  );

  const usageSubEntries = useMemo(
    () =>
      activeEntries.filter(
        e => e.id !== BUILTIN_PHILOSOPHY_ID && (usageCatIds.has(e.categoryId) || e.categorySlug === "dashbear_usage"),
      ),
    [activeEntries, usageCatIds],
  );

  const workflowEntries = useMemo(
    () =>
      activeEntries.filter(
        e => workflowCatIds.has(e.categoryId) || e.categorySlug === "workflow",
      ),
    [activeEntries, workflowCatIds],
  );

  const personalEntries = useMemo(
    () =>
      activeEntries.filter(
        e =>
          e.id !== BUILTIN_PHILOSOPHY_ID &&
          !usageCatIds.has(e.categoryId) &&
          e.categorySlug !== "dashbear_usage" &&
          !workflowCatIds.has(e.categoryId) &&
          e.categorySlug !== "workflow" &&
          isPersonalEntry(e, coreCategories),
      ),
    [activeEntries, usageCatIds, workflowCatIds, coreCategories],
  );

  const usageEntries = philosophyEntry ? [philosophyEntry, ...usageSubEntries] : usageSubEntries;
  const trace = mode === "trace";
  const branchState = (entries: GuidanceEntryView[]): BranchState => {
    if (entries.some(e => highlightedEntryIds?.has(e.id))) return "focus";
    if (entries.some(e => nodeStats?.[e.id]?.contentReadCount)) return "read";
    if (entries.some(e => nodeStats?.[e.id]?.indexSeenCount)) return "seen";
    return "idle";
  };

  useEffect(() => {
    if (trace || selection?.kind !== "entry") {
      setDrawerBody("");
      setDrawerLoading(false);
      return;
    }
    const entry = selection.entry;
    if (typeof entry.content === "string" && entry.content.trim().length > 0) {
      setDrawerBody(entry.content);
      setDrawerLoading(false);
      return;
    }
    if (entry.id === BUILTIN_PHILOSOPHY_ID && coreData?.philosophy) {
      setDrawerBody(coreData.philosophy);
      setDrawerLoading(false);
      return;
    }
    if (!fetchEntryBody) {
      setDrawerBody(entry.summary || "");
      return;
    }
    let alive = true;
    setDrawerLoading(true);
    void fetchEntryBody(entry.id)
      .then(body => {
        if (alive) setDrawerBody(body);
      })
      .catch(() => {
        if (alive) setDrawerBody(entry.summary || "未能加载完整正文。");
      })
      .finally(() => {
        if (alive) setDrawerLoading(false);
      });
    return () => { alive = false; };
  }, [selection, trace, coreData?.philosophy, fetchEntryBody]);

  const isSelectedEntry = (id: string) =>
    selection?.kind === "entry" && selection.entry.id === id;

  const renderEntryCard = (entry: GuidanceEntryView) => {
    const srcKind = getEntrySourceKind(entry);
    const bodyForSize = entry.content || (entry.id === BUILTIN_PHILOSOPHY_ID ? coreData?.philosophy : "") || "";
    if (!trace) {
      return (
        <OverviewEntry
          key={entry.id}
          title={entry.title}
          summary={entry.summary}
          content={bodyForSize}
          source={`${getSourceLabel(srcKind)} · ${entry.slug}`}
          selected={isSelectedEntry(entry.id)}
          onOpen={() => setSelection({ kind: "entry", entry })}
        />
      );
    }
    const stat = nodeStats?.[entry.id];
    const hitState = classifyHitState(stat);
    const isHighlighted = Boolean(highlightedEntryIds?.has(entry.id));
    const isDimmedByFilter = Boolean(highlightedEntryIds && highlightedEntryIds.size > 0 && !isHighlighted);
    return (
      <button
        key={entry.id}
        type="button"
        className={[
          "db-v-node",
          entry.id === BUILTIN_PHILOSOPHY_ID ? "is-heart" : "",
          `is-flow-${hitState}`,
          isHighlighted ? "is-event-focus" : "",
          isDimmedByFilter ? "is-event-dim" : "",
          isSelectedEntry(entry.id) ? "is-selected" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => setSelection({ kind: "entry", entry })}
      >
        <div className="db-v-node-top">
          <span className="db-v-node-title">{entry.title}</span>
          {hitState === "read" ? (
            <span className="db-v-hit-pill is-read">实读 {stat?.contentReadCount}</span>
          ) : hitState === "seen" ? (
            <span className="db-v-hit-pill is-seen">仅目录 {stat?.indexSeenCount}</span>
          ) : (
            <span className="db-v-hit-pill is-idle">未触达</span>
          )}
        </div>
        <div className="db-v-node-sub">
          <span className="db-v-node-slug">{entry.slug}</span>
          {bodyForSize && <span className="db-v-node-size">{formatBytes(bodyForSize)}</span>}
        </div>
        {entry.summary && <div className="db-v-node-summary">{entry.summary}</div>}
      </button>
    );
  };

  const activeInstructions = useMemo(() => {
    if (instructions.length > 0) return instructions.filter(r => r.enabled).map(r => r.text);
    return coreData?.instructions ?? [];
  }, [instructions, coreData?.instructions]);

  const hasDrawer = selection !== null && (!trace || selection.kind === "l1-agents");
  const drawer = useOverviewDrawer(hasDrawer, () => setSelection(null));
  const enabledL4Count = l4Rules.filter(r => r.enabled).length;

  return (
    <div {...drawer} className={`db-v-layout db-map-layout ${hasDrawer ? "has-drawer" : ""}`}>
      <div className="db-v-canvas">
        <div className="db-map">
          {!trace ? (
            <OverviewHeader title="DashBear 主干" active={activeEntries.length}
              playbooks={workflowEntries.length} rules={activeInstructions.length}>
              <span>自定义提示 <b>{enabledL4Count}</b> 条</span>
            </OverviewHeader>
          ) : (
            <div className="db-v-legend-bar">
              <span className="db-v-legend-title">AI 学习轨迹视图（基于真实指导检索日志点亮）</span>
              <div className="db-v-legend-items">
                <span className="db-v-legend-chip"><i className="is-flow-read" />正文实读（实线高亮）</span>
                <span className="db-v-legend-chip"><i className="is-flow-seen" />仅扫目录（虚线提示）</span>
                <span className="db-v-legend-chip"><i className="is-flow-idle" />未触达盲区</span>
                {highlightedEntryIds && highlightedEntryIds.size > 0 && (
                  <span className="db-v-legend-chip is-focus-badge">
                    已聚焦单次调用（{highlightedEntryIds.size} 条）
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Inline Inspector Bar in Trace Mode */}
          {mode === "trace" && selection?.kind === "entry" && (
            <div className="db-v-flow-inline-bar">
              <div className="db-v-flow-inline-info">
                <strong>{selection.entry.title}</strong>
                <span className="db-v-node-slug">{selection.entry.slug}</span>
                {(() => {
                  const st = nodeStats?.[selection.entry.id];
                  return (
                    <span className="db-v-flow-inline-metrics">
                      实读 {st?.contentReadCount ?? 0} 次 · 目录曝光 {st?.indexSeenCount ?? 0} 次 · 最近触达 {formatRelativeTime(st?.lastHitAt)}
                      {st?.callers?.length ? ` · 调用方：${st.callers.join(", ")}` : ""}
                    </span>
                  );
                })()}
              </div>
              <div className="db-v-flow-inline-actions">
                <button
                  type="button"
                  className="db-btn db-btn-primary"
                  onClick={() => onJumpToEntry(selection.entry.id, true)}
                >
                  去编辑条目
                </button>
                <button type="button" className="db-btn db-btn-ghost" onClick={() => setSelection(null)}>
                  关闭
                </button>
              </div>
            </div>
          )}

          <OverviewStep
            level={1}
            title={trace ? `AGENTS.md · 开局读取 ${bootstrapCalls} 次` : "AGENTS.md 主干启动入口"}
            detail={'research_get_guidance(category="bootstrap", topicId=...)'}
            hint="课题 Bot 开始实质工作时读取。点击核对共享文件。"
            selected={selection?.kind === "l1-agents"}
            read={trace && bootstrapCalls > 0}
            onOpen={() => setSelection({ kind: "l1-agents" })}
          />
          <OverviewMethods states={trace ? [usageEntries, workflowEntries, personalEntries].map(branchState) : undefined}>
            <OverviewColumn kind="standards" title="DashBear 规范" entries={usageEntries}
              renderEntry={renderEntryCard} trace={trace} empty="暂无启用的规范" />
            <OverviewColumn kind="playbooks" title="Playbook 剧本" entries={workflowEntries}
              renderEntry={renderEntryCard} trace={trace} empty="暂无启用的剧本" />
            <OverviewColumn kind="personal" title="我的经验" entries={personalEntries}
              renderEntry={renderEntryCard} trace={trace} empty="暂无启用的个人经验"
              onAdd={trace ? undefined : onAddExperience} />
          </OverviewMethods>
          <OverviewStep
            level={3}
            title="行为红线"
            detail={`共 ${activeInstructions.length} 条，启动时读取`}
            hint={activeInstructions.slice(0, 3).join("\n")}
            selected={selection?.kind === "l3-guardrails"}
            read={trace && bootstrapCalls > 0}
            onOpen={() => setSelection(trace && selection?.kind === "l3-guardrails" ? null : { kind: "l3-guardrails" })}
            actions={!trace && (
              <button type="button" className="db-btn db-g-mini-btn"
                onClick={() => setSelection({ kind: "l3-guardrails", autoFocusAdd: true })}>
                ＋ 新增红线
              </button>
            )}
          />
          {trace && selection?.kind === "l3-guardrails" && (
            <ol className="db-g-plugin-l3-list">
              {activeInstructions.map((line, i) => <li key={i}>{line}</li>)}
            </ol>
          )}
          <div className={`db-map-stem${trace && bootstrapCalls > 0 ? " is-read" : ""}`} />
          <section className="db-map-methods">
            <div className="db-map-section">
              <span className="db-map-level">L4</span>
              <strong>工具回执</strong>
              <small>按操作附加下一步提示</small>
              {!trace && (
                <button type="button" className="db-btn db-g-mini-btn" data-testid="l4-diy-add-btn"
                  onClick={() => setSelection({ kind: "l4-create" })}>
                  ＋ 新增 L4 提示
                </button>
              )}
            </div>
            <div className="db-v-pulse-grid">
              {L4_TRIGGERS.map(trig => {
                const matchedCustom = l4Rules.filter(r => r.trigger === trig.id && r.enabled);
                return (
                  <button
                    key={trig.id}
                    type="button"
                    className={`db-v-pulse-card ${selection?.kind === "l4-trigger" && selection.triggerId === trig.id ? "is-selected" : ""}`}
                    onClick={() => setSelection(trace && selection?.kind === "l4-trigger" && selection.triggerId === trig.id
                      ? null : { kind: "l4-trigger", triggerId: trig.id })}
                  >
                    <div className="db-v-pulse-head">
                      <code>{trig.title}</code>
                      <span className="db-g-badge is-muted">{trig.tag}</span>
                    </div>
                    <div className="db-v-pulse-sub">{trig.subtitle}</div>
                    {trace && selection?.kind === "l4-trigger" && selection.triggerId === trig.id && (
                      <div className="db-v-pulse-sub">{trig.detail}</div>
                    )}
                    {matchedCustom.length > 0 && (
                      <div className="db-v-pulse-custom-count">
                        + {matchedCustom.length} 条自定义提示已挂载
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* User Custom L4 Rules Strip right on L4 */}
            {l4Rules.length > 0 && (
              <div className="db-v-l4-custom-strip">
                <div className="db-v-branch-caption">已配置的自定义 L4 动作提示{!trace && "（点击直接编辑）"}</div>
                <div className="db-v-l4-custom-grid">
                  {l4Rules.map(rule => (
                    <button
                      key={rule.id}
                      type="button"
                      className={`db-v-l4-custom-chip ${rule.enabled ? "" : "is-disabled"} ${selection?.kind === "l4-custom" && selection.rule.id === rule.id ? "is-selected" : ""}`}
                      onClick={() => setSelection(trace && selection?.kind === "l4-custom" && selection.rule.id === rule.id
                        ? null : { kind: "l4-custom", rule })}
                    >
                      <span className="db-g-badge is-mono">{rule.trigger}</span>
                      <strong>{rule.title}</strong>
                      {!rule.enabled && <span className="db-g-badge is-disabled">停用</span>}
                    </button>
                  ))}
                </div>
                {trace && selection?.kind === "l4-custom" && <p>{selection.rule.hint}</p>}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Right Detail / Inline Edit Drawer in Overview Mode */}
      {selection?.kind === "l1-agents" ? <L1Inspector onClose={() => setSelection(null)} /> : mode === "overview" && selection && (
        <aside className="db-v-drawer" data-testid="overview-detail-drawer">
          <div className="db-v-drawer-head">
            <div className="db-v-drawer-title-col">
              <span className="db-v-drawer-layer">
                {selection.kind === "entry" && `L2 · ${selection.entry.categoryTitle || selection.entry.categoryId}`}
                {selection.kind === "l3-guardrails" && "L3 · 行为红线（可直接编辑）"}
                {(selection.kind === "l4-trigger" || selection.kind === "l4-custom" || selection.kind === "l4-create") &&
                  "L4 · 动作即时提示（可直接 DIY）"}
              </span>
              <h3>
                {selection.kind === "entry" && selection.entry.title}
                {selection.kind === "l3-guardrails" && "行为红线管理"}
                {selection.kind === "l4-trigger" && L4_TRIGGERS.find(t => t.id === selection.triggerId)?.title}
                {selection.kind === "l4-custom" && selection.rule.title}
                {selection.kind === "l4-create" && "新增自定义 L4 动作提示"}
              </h3>
            </div>
            <button type="button" className="db-btn db-btn-ghost" onClick={() => setSelection(null)}>
              关闭
            </button>
          </div>

          <div className="db-v-drawer-body">
            {selection.kind === "entry" && (
              <>
                <div className="db-v-drawer-badges">
                  <span className={`db-g-badge is-${getEntrySourceKind(selection.entry)}`}>
                    {getSourceLabel(getEntrySourceKind(selection.entry))}
                  </span>
                  <span className="db-g-badge is-mono">{selection.entry.slug}</span>
                  <span className="db-g-badge is-muted">
                    {formatBytes(drawerBody || selection.entry.summary || "")}
                  </span>
                </div>

                <DiscoveryBanner
                  entry={selection.entry}
                  l4Rules={l4Rules}
                  compact
                  onPromoteToL3={onPromoteToL3}
                  onBindToL4={onBindToL4}
                />

                {selection.entry.summary && (
                  <div className="db-v-drawer-summary">
                    <div className="db-v-drawer-label">AI 在目录中看到的选型说明</div>
                    <p>{selection.entry.summary}</p>
                  </div>
                )}

                <div className="db-v-drawer-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() => onJumpToEntry(selection.entry.id, true)}
                  >
                    去宽屏编辑器修改
                  </button>
                  <button
                    type="button"
                    className="db-btn"
                    onClick={() => onJumpToEntry(selection.entry.id, false)}
                  >
                    全文阅读
                  </button>
                </div>

                <div className="db-v-drawer-preview">
                  <div className="db-v-drawer-label">正文预览</div>
                  {drawerLoading ? (
                    <div className="db-empty"><span>正在加载正文…</span></div>
                  ) : (
                    <div
                      className="db-prose db-v-mini-prose"
                      dangerouslySetInnerHTML={{ __html: renderMarkdown(drawerBody || selection.entry.summary || "") }}
                    />
                  )}
                </div>
              </>
            )}

            {selection.kind === "l3-guardrails" && onSaveInstructions && onResetInstructions && (
              <L3InstructionsPanel
                items={instructions}
                loading={instructionsLoading}
                error={instructionsError}
                compact
                autoFocusAdd={selection.autoFocusAdd}
                onSaveItems={onSaveInstructions}
                onResetAll={onResetInstructions}
              />
            )}

            {(selection.kind === "l4-trigger" || selection.kind === "l4-custom" || selection.kind === "l4-create") &&
              onUpsertL4Rule &&
              onDeleteL4Rule && (
                <div className="db-v-drawer-section">
                  {selection.kind === "l4-trigger" && (
                    <p className="db-v-drawer-note">
                      {L4_TRIGGERS.find(t => t.id === selection.triggerId)?.detail}
                    </p>
                  )}
                  <L4RulesPanel
                    rules={l4Rules}
                    entries={coreEntries}
                    initialTrigger={
                      selection.kind === "l4-trigger"
                        ? selection.triggerId
                        : selection.kind === "l4-custom"
                          ? selection.rule.trigger
                          : undefined
                    }
                    editingRule={selection.kind === "l4-custom" ? selection.rule : null}
                    startCreating={selection.kind === "l4-create" || Boolean(selection.kind === "l4-trigger" && selection.startCreating)}
                    loading={l4Loading}
                    error={l4Error}
                    onUpsertRule={onUpsertL4Rule}
                    onDeleteRule={async id => {
                      await onDeleteL4Rule(id);
                      if (selection.kind === "l4-custom" && selection.rule.id === id) {
                        setSelection({ kind: "l4-trigger", triggerId: selection.rule.trigger });
                      }
                    }}
                  />
                </div>
              )}
          </div>
        </aside>
      )}
    </div>
  );
};
