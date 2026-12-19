import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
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

interface ConnectorEdge {
  id: string;
  from: string;
  to: string;
  state: "arch" | "read" | "seen" | "idle" | "focus";
}

interface ComputedPath {
  id: string;
  d: string;
  state: ConnectorEdge["state"];
}

interface ArchitectureOverviewProps {
  mode: "overview" | "trace";
  coreData: GuidanceAdminPayload | null;
  coreCategories: GuidanceCategoryView[];
  coreEntries: GuidanceEntryView[];
  pluginSnapshots: PluginGuidanceSnapshot[];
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
  onJumpToPlugin?: (pluginId: string) => void;
  onSwitchRoot?: (rootId: string) => void;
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
  pluginSnapshots,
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
  onJumpToPlugin,
  onSwitchRoot,
  onPromoteToL3,
  onBindToL4,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 });
  const [paths, setPaths] = useState<ComputedPath[]>([]);
  const [selection, setSelection] = useState<OverviewNodeSelection | null>(null);
  const [drawerBody, setDrawerBody] = useState<string>("");
  const [drawerLoading, setDrawerLoading] = useState(false);

  const registerNode = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) nodeRefs.current.set(id, el);
    else nodeRefs.current.delete(id);
  }, []);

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

  const branchState = useCallback(
    (entries: GuidanceEntryView[]): ConnectorEdge["state"] => {
      if (mode === "overview") return "arch";
      if (highlightedEntryIds && entries.some(e => highlightedEntryIds.has(e.id))) return "focus";
      if (entries.some(e => (nodeStats?.[e.id]?.contentReadCount ?? 0) > 0)) return "read";
      if (entries.some(e => (nodeStats?.[e.id]?.indexSeenCount ?? 0) > 0)) return "seen";
      return "idle";
    },
    [mode, nodeStats, highlightedEntryIds],
  );

  const edges: ConnectorEdge[] = useMemo(() => {
    const usageAll = philosophyEntry ? [philosophyEntry, ...usageSubEntries] : usageSubEntries;
    const stateUsage = branchState(usageAll);
    const stateWorkflow = branchState(workflowEntries);
    const statePersonal = branchState(personalEntries);
    const l3State: ConnectorEdge["state"] =
      mode === "overview" ? "arch" : bootstrapCalls > 0 ? "read" : "idle";

    return [
      ...(mode === "overview"
        ? [{ id: "root-l1", from: "root-core", to: "l1-agents", state: "arch" as const }]
        : []),
      { id: "l1-usage", from: "l1-agents", to: "branch-usage", state: stateUsage },
      { id: "l1-workflow", from: "l1-agents", to: "branch-workflow", state: stateWorkflow },
      { id: "l1-personal", from: "l1-agents", to: "branch-personal", state: statePersonal },
      { id: "usage-l3", from: "branch-usage", to: "l3-guardrails", state: stateUsage },
      { id: "workflow-l3", from: "branch-workflow", to: "l3-guardrails", state: stateWorkflow },
      { id: "personal-l3", from: "branch-personal", to: "l3-guardrails", state: statePersonal },
      ...L4_TRIGGERS.map(t => ({
        id: `l3-${t.id}`,
        from: "l3-guardrails",
        to: `l4-${t.id}`,
        state: l3State,
      })),
    ];
  }, [branchState, philosophyEntry, usageSubEntries, workflowEntries, personalEntries, mode, bootstrapCalls]);

  const recomputePaths = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    setSvgSize({ width: stage.scrollWidth, height: stage.scrollHeight });

    const nextPaths: ComputedPath[] = [];
    for (const edge of edges) {
      const fromEl = nodeRefs.current.get(edge.from);
      const toEl = nodeRefs.current.get(edge.to);
      if (!fromEl || !toEl) continue;
      const r1 = fromEl.getBoundingClientRect();
      const r2 = toEl.getBoundingClientRect();
      const x1 = r1.left - stageRect.left + r1.width / 2;
      const y1 = r1.bottom - stageRect.top;
      const x2 = r2.left - stageRect.left + r2.width / 2;
      const y2 = r2.top - stageRect.top;
      const midY = y1 + (y2 - y1) * 0.52;
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      nextPaths.push({ id: edge.id, d, state: edge.state });
    }
    setPaths(nextPaths);
  }, [edges]);

  useLayoutEffect(() => {
    recomputePaths();
  }, [recomputePaths, coreEntries.length, pluginSnapshots.length, l4Rules.length, instructions.length, selection]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => recomputePaths());
    observer.observe(stage);
    const raf = window.requestAnimationFrame(recomputePaths);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(raf);
    };
  }, [recomputePaths]);

  useEffect(() => {
    if (!selection || selection.kind !== "entry") {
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
  }, [selection, coreData?.philosophy, fetchEntryBody]);

  const isSelectedEntry = (id: string) =>
    selection?.kind === "entry" && selection.entry.id === id;

  const renderEntryCard = (entry: GuidanceEntryView, isPrimaryCore = false) => {
    const srcKind = getEntrySourceKind(entry);
    const stat = nodeStats?.[entry.id];
    const hitState = mode === "trace" ? classifyHitState(stat) : "arch";
    const isHighlighted = Boolean(highlightedEntryIds?.has(entry.id));
    const isDimmedByFilter = Boolean(highlightedEntryIds && highlightedEntryIds.size > 0 && !isHighlighted);
    const bodyForSize =
      entry.content || (entry.id === BUILTIN_PHILOSOPHY_ID ? coreData?.philosophy : "") || "";

    return (
      <button
        key={entry.id}
        type="button"
        className={[
          "db-v-node",
          isPrimaryCore ? "is-heart" : "",
          mode === "trace" ? `is-flow-${hitState}` : "",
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
          {mode === "trace" ? (
            stat && stat.contentReadCount > 0 ? (
              <span className="db-v-hit-pill is-read">实读 {stat.contentReadCount}</span>
            ) : stat && stat.indexSeenCount > 0 ? (
              <span className="db-v-hit-pill is-seen">仅目录 {stat.indexSeenCount}</span>
            ) : (
              <span className="db-v-hit-pill is-idle">未触达</span>
            )
          ) : (
            <span className={`db-g-src-tag is-${srcKind}`}>{getSourceLabel(srcKind)}</span>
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

  const philosophySize = coreData?.philosophy ? formatBytes(coreData.philosophy) : null;
  const enabledL4Count = l4Rules.filter(r => r.enabled).length;

  return (
    <div className={`db-v-layout ${mode === "overview" && selection ? "has-drawer" : ""}`}>
      <div className="db-v-canvas">
        {/* Legend Bar */}
        <div className="db-v-legend-bar">
          {mode === "overview" ? (
            <>
              <span className="db-v-legend-title">四层指导全景（点击任意节点预览或直接编辑）</span>
              <div className="db-v-legend-items">
                <span className="db-v-legend-chip">行动总纲 {philosophySize ?? "—"}</span>
                <span className="db-v-legend-chip">L2 启用 {activeEntries.length} 条</span>
                <span className="db-v-legend-chip">L3 红线 {activeInstructions.length} 条</span>
                <span className="db-v-legend-chip">L4 自定义 {enabledL4Count} 条</span>
              </div>
            </>
          ) : (
            <>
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
            </>
          )}
        </div>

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

        {/* 4-Layer Architecture Stage */}
        <div className="db-v-graph-stage" ref={stageRef}>
          <svg
            className="db-v-svg-layer"
            width={svgSize.width}
            height={svgSize.height}
            aria-hidden="true"
          >
            {paths.map(p => (
              <path key={p.id} d={p.d} className={`db-v-edge is-${p.state}`} fill="none" />
            ))}
          </svg>

          {/* Multi-Root Selector Layer BEFORE L1 (Overview Mode) */}
          {mode === "overview" && (
            <section className="db-v-layer db-v-root-layer">
              <div className="db-v-layer-tag">
                ROOT · 独立指导根节点（默认主干，每挂载一个插件自动新增同级 Root，点击切换完整四层树）
              </div>
              <div className="db-v-root-row">
                <button
                  type="button"
                  ref={registerNode("root-core")}
                  className="db-v-root-card is-active-root"
                  data-testid="graph-root-core"
                  onClick={() => onSwitchRoot?.("core")}
                >
                  <span className="db-v-root-badge">主干 Root</span>
                  <strong>DashBear 主干</strong>
                  <span className="db-v-root-meta">{activeEntries.length} 条启用指导</span>
                </button>
                {pluginSnapshots.map(snap => (
                  <button
                    key={snap.pluginId}
                    type="button"
                    ref={registerNode(`root-${snap.pluginId}`)}
                    className="db-v-root-card"
                    data-testid={`graph-root-${snap.pluginId}`}
                    onClick={() => (onSwitchRoot ? onSwitchRoot(snap.pluginId) : onJumpToPlugin?.(snap.pluginId))}
                  >
                    <span className="db-v-root-badge is-plugin">插件 Root</span>
                    <strong>{snap.pluginTitle}</strong>
                    <span className="db-v-root-meta">{snap.entries.length} 条独立四层指导</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* L1: Entry Discovery */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">L1 · 主干入口发现（AGENTS.md）</div>
            <div className="db-v-layer-center">
              <button
                type="button"
                ref={registerNode("l1-agents")}
                className={[
                  "db-v-source-card",
                  mode === "trace" && bootstrapCalls > 0 ? "is-flow-read" : "",
                  selection?.kind === "l1-agents" ? "is-selected" : "",
                ].filter(Boolean).join(" ")}
                onClick={() => setSelection({ kind: "l1-agents" })}
              >
                <div className="db-v-source-head">
                  <strong>AGENTS.md（主干开局发现入口）</strong>
                  <span className="db-g-badge is-builtin">
                    {mode === "trace" ? `开局读取 ${bootstrapCalls} 次` : "开局入口"}
                  </span>
                </div>
                <div className="db-v-source-desc">
                  AI 进入课题首轮先读 <code>research_get_guidance(category="bootstrap", topicId=...)</code>；各已挂载插件拥有独立 Root 四层树（点击上方插件 Root 切换管理）。
                </div>
              </button>
            </div>
          </section>

          {/* L2: 3 Pure Core Branches */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">
              L2 · 主干指导与方法（均通过 <code>research_get_guidance</code> 读取：规范 / Playbook / 我的经验）
            </div>
            <div className="db-v-branches-3grid">
              {/* Branch 1: DashBear Standards */}
              <div className="db-v-artery" ref={registerNode("branch-usage")}>
                <div className="db-v-artery-head">
                  <div>
                    <span className="db-v-artery-code">主干规范</span>
                    <h4>DashBear 规范</h4>
                  </div>
                  <span className="db-g-cat-count">
                    {(philosophyEntry ? 1 : 0) + usageSubEntries.length}
                  </span>
                </div>
                <div className="db-v-artery-body">
                  {philosophyEntry && (
                    <div className="db-v-heart-wrap">
                      <div className="db-v-heart-caption">
                        开局直达总纲 {philosophySize ? `· ${philosophySize}` : ""}
                      </div>
                      {renderEntryCard(philosophyEntry, true)}
                    </div>
                  )}
                  {usageSubEntries.length > 0 && (
                    <div className="db-v-branch-list">
                      <div className="db-v-branch-caption">专题规范</div>
                      {usageSubEntries.map(entry => renderEntryCard(entry, false))}
                    </div>
                  )}
                  {!philosophyEntry && usageSubEntries.length === 0 && (
                    <div className="db-v-empty-artery">暂无启用规范条目</div>
                  )}
                </div>
              </div>

              {/* Branch 2: Playbook Library */}
              <div className="db-v-artery" ref={registerNode("branch-workflow")}>
                <div className="db-v-artery-head">
                  <div>
                    <span className="db-v-artery-code">分步剧本</span>
                    <h4>Playbook 剧本</h4>
                  </div>
                  <span className="db-g-cat-count">{workflowEntries.length}</span>
                </div>
                <div className="db-v-artery-body">
                  {workflowEntries.length > 0 ? (
                    <div className="db-v-branch-list">
                      <div className="db-v-branch-caption">动作强拉动 / 按场景匹配</div>
                      {workflowEntries.map(entry => renderEntryCard(entry, false))}
                    </div>
                  ) : (
                    <div className="db-v-empty-artery">暂无启用 Playbook</div>
                  )}
                </div>
              </div>

              {/* Branch 3: Personal Experience */}
              <div className="db-v-artery" ref={registerNode("branch-personal")}>
                <div className="db-v-artery-head">
                  <div>
                    <span className="db-v-artery-code">个人定制</span>
                    <h4>我的经验</h4>
                  </div>
                  <span className="db-g-cat-count">{personalEntries.length}</span>
                </div>
                <div className="db-v-artery-body">
                  {personalEntries.length > 0 ? (
                    <div className="db-v-branch-list">
                      <div className="db-v-branch-caption">目录最前排优先曝光</div>
                      {personalEntries.map(entry => renderEntryCard(entry, false))}
                    </div>
                  ) : (
                    <div className="db-v-empty-artery">
                      暂无个人经验，点击右上角「+ 教 AI 一条规矩」即可添加
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* L3: Editable Behavior Guardrails */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">L3 · 行为红线（Instructions）</div>
            <div className="db-v-layer-center">
              <div
                ref={registerNode("l3-guardrails")}
                role="button"
                tabIndex={0}
                className={[
                  "db-v-guardrail-card",
                  mode === "trace" && bootstrapCalls > 0 ? "is-flow-read" : "",
                  selection?.kind === "l3-guardrails" ? "is-selected" : "",
                ].filter(Boolean).join(" ")}
                onClick={() => setSelection({ kind: "l3-guardrails", autoFocusAdd: false })}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelection({ kind: "l3-guardrails", autoFocusAdd: false });
                  }
                }}
              >
                <div className="db-v-source-head">
                  <div className="db-v-inline-title">
                    <strong>行为红线（{activeInstructions.length} 条生效）</strong>
                    <span className="db-g-badge is-always">每次开局 100% 直达</span>
                  </div>
                  {mode === "overview" && (
                    <div className="db-v-card-inline-actions" onClick={e => e.stopPropagation()}>
                      <button
                        type="button"
                        className="db-btn db-g-mini-btn"
                        onClick={() => setSelection({ kind: "l3-guardrails", autoFocusAdd: false })}
                      >
                        编辑红线
                      </button>
                      <button
                        type="button"
                        className="db-btn db-btn-primary db-g-mini-btn"
                        onClick={() => setSelection({ kind: "l3-guardrails", autoFocusAdd: true })}
                      >
                        + 新增红线
                      </button>
                    </div>
                  )}
                </div>
                <div className="db-v-guardrail-preview">
                  {activeInstructions.length > 0 ? (
                    activeInstructions.slice(0, 3).map((line, i) => (
                      <div key={i} className="db-v-guardrail-line">
                        <span>{i + 1}.</span>
                        <span>{line}</span>
                      </div>
                    ))
                  ) : (
                    <div className="db-v-guardrail-line">暂未配置生效的行为红线</div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* L4: Just-in-Time Action Hints + User Custom L4 Rules */}
          <section className="db-v-layer">
            <div className="db-v-layer-header-row">
              <div className="db-v-layer-tag">
                L4 · 动作即时提示（Just-in-Time）
                <span className="db-g-badge is-l4" style={{ marginLeft: 8 }}>动作触发强拉动</span>
              </div>
              {mode === "overview" && (
                <button
                  type="button"
                  className="db-btn db-btn-primary db-g-mini-btn"
                  data-testid="l4-diy-add-btn"
                  onClick={() => setSelection({ kind: "l4-create" })}
                >
                  + 新增 L4 提示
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
                    ref={registerNode(`l4-${trig.id}`)}
                    className={`db-v-pulse-card ${selection?.kind === "l4-trigger" && selection.triggerId === trig.id ? "is-selected" : ""}`}
                    onClick={() => setSelection({ kind: "l4-trigger", triggerId: trig.id })}
                  >
                    <div className="db-v-pulse-head">
                      <code>{trig.title}</code>
                      <span className="db-g-badge is-muted">{trig.tag}</span>
                    </div>
                    <div className="db-v-pulse-sub">{trig.subtitle}</div>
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
                <div className="db-v-branch-caption">已配置的自定义 L4 动作提示（点击直接编辑）</div>
                <div className="db-v-l4-custom-grid">
                  {l4Rules.map(rule => (
                    <button
                      key={rule.id}
                      type="button"
                      className={`db-v-l4-custom-chip ${rule.enabled ? "" : "is-disabled"} ${selection?.kind === "l4-custom" && selection.rule.id === rule.id ? "is-selected" : ""}`}
                      onClick={() => setSelection({ kind: "l4-custom", rule })}
                    >
                      <span className="db-g-badge is-mono">{rule.trigger}</span>
                      <strong>{rule.title}</strong>
                      {!rule.enabled && <span className="db-g-badge is-disabled">停用</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Right Detail / Inline Edit Drawer in Overview Mode */}
      {mode === "overview" && selection && (
        <aside className="db-v-drawer" data-testid="overview-detail-drawer">
          <div className="db-v-drawer-head">
            <div className="db-v-drawer-title-col">
              <span className="db-v-drawer-layer">
                {selection.kind === "l1-agents" && "L1 · 主干入口发现"}
                {selection.kind === "entry" && `L2 · ${selection.entry.categoryTitle || selection.entry.categoryId}`}
                {selection.kind === "l3-guardrails" && "L3 · 行为红线（可直接编辑）"}
                {(selection.kind === "l4-trigger" || selection.kind === "l4-custom" || selection.kind === "l4-create") &&
                  "L4 · 动作即时提示（可直接 DIY）"}
              </span>
              <h3>
                {selection.kind === "l1-agents" && "AGENTS.md 主干开局入口"}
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
            {selection.kind === "l1-agents" && (
              <div className="db-v-drawer-section">
                <p>
                  每个课题工作区根目录的 <code>AGENTS.md</code> 受管区块由内核自动维护，告诉 Claude Code / Codex / Cursor 等客户端在首轮对话先调用主干 Bootstrap（自动附带课题 ID 实现轨迹隔离），并列出已挂载插件的独立入口。
                </p>
                <div className="db-v-drawer-kv">
                  <span>主干行动总纲</span>
                  <strong>{philosophyEntry?.title ?? "work-philosophy"}（{philosophySize ?? "—"}）</strong>
                </div>
                <div className="db-v-drawer-kv">
                  <span>已挂载插件</span>
                  <strong>
                    {pluginSnapshots.length > 0
                      ? pluginSnapshots.map(s => s.pluginTitle).join("、")
                      : "暂无启用插件"}
                  </strong>
                </div>
                {philosophyEntry && (
                  <div className="db-v-drawer-actions">
                    <button
                      type="button"
                      className="db-btn db-btn-primary"
                      onClick={() => onJumpToEntry(philosophyEntry.id, true)}
                    >
                      编辑核心行动总纲
                    </button>
                  </div>
                )}
              </div>
            )}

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
