import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PluginGuidanceEntryFull, PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { renderMarkdown } from "@dashbear/document-kit";
import {
  extractPluginEntryExtended,
  extractPluginSnapshotExtended,
  formatBytes,
  isPluginPlaybookEntry,
} from "./model.js";

type PluginNodeSelection =
  | { kind: "l1-plugin" }
  | { kind: "bootstrap" }
  | { kind: "entry"; entry: PluginGuidanceEntryFull }
  | { kind: "l3-instructions" }
  | { kind: "l4-action"; id: string; title: string; subtitle: string; detail: string };

interface ComputedPath {
  id: string;
  d: string;
}

interface PluginL4ActionCard {
  id: string;
  title: string;
  tag: string;
  subtitle: string;
  detail: string;
}

function getPluginL4Actions(snapshot: PluginGuidanceSnapshot): PluginL4ActionCard[] {
  if (snapshot.pluginId === "literature") {
    return [
      {
        id: "lit-prepare",
        title: "library prepare",
        tag: "精读前准备",
        subtitle: "散放 PDF 自动归位单篇目录，返回权威落盘路径",
        detail: "开始精读前调用 dashbear-literature library prepare KEY，按返回 directory 读取 paper.pdf、补齐 record.json 并落盘 report-ai.md，禁止向共享分组目录写报告。",
      },
      {
        id: "lit-download",
        title: "download / add",
        tag: "下载 ≠ 入库",
        subtitle: "区分单次文件下载与正式入库登记，防身份误判",
        detail: "单次 download 只表示获取了文件，不代表已入库；长期资产通过 add / import 正式收录，缺全文时用 add --metadata-only 登记待下载。",
      },
      {
        id: "lit-corpus",
        title: "corpus / list",
        tag: "查重复用",
        subtitle: "动手检索下载前先扫描磁盘真实语料现状",
        detail: "以工作区 literature/papers/** 为唯一真值，优先复用已有 PDF 与 AI 报告；仅看摘要时只写 record.json.summary，严禁生成占位精读。",
      },
      {
        id: "lit-briefing",
        title: "briefings / Run",
        tag: "资产归属分流",
        subtitle: "领域简报归 literature/briefings，课题取舍回 Run",
        detail: "跨任务复用的领域综述与路线对比落入 literature/briefings/<slug>.md；单次课题的立项取舍留在当前 Run 主报告并相对链接引用，不复制全文。",
      },
    ];
  }
  return [
    {
      id: "plugin-bootstrap-l4",
      title: snapshot.bootstrapTool || `${snapshot.pluginId}_get_guidance`,
      tag: "领域入口",
      subtitle: "进入该插件工作域时先拉取插件独立指导与约束",
      detail: "嵌入大 DashBear 与独立小核模式下共用同一套插件四层协议与用户覆写层。",
    },
    {
      id: "plugin-runtime-l4",
      title: "插件工具回执",
      tag: "节点提醒",
      subtitle: "插件业务工具在返回体中附带真实落盘路径与缺口提示",
      detail: "所有领域资产以工作区文件目录为唯一真值，过程判断归属当前任务。",
    },
  ];
}

interface PluginArchitectureOverviewProps {
  snapshot: PluginGuidanceSnapshot;
  allPlugins: PluginGuidanceSnapshot[];
  coreEntriesCount: number;
  onSwitchRoot: (rootId: string) => void;
  onJumpToPluginTab: (tab: "usage" | "playbooks" | "personal", itemId?: string) => void;
}

export const PluginArchitectureOverview: React.FC<PluginArchitectureOverviewProps> = ({
  snapshot,
  allPlugins,
  coreEntriesCount,
  onSwitchRoot,
  onJumpToPluginTab,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 });
  const [paths, setPaths] = useState<ComputedPath[]>([]);
  const [selection, setSelection] = useState<PluginNodeSelection | null>(null);

  useEffect(() => {
    setSelection(null);
  }, [snapshot.pluginId]);

  const registerNode = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) nodeRefs.current.set(id, el);
    else nodeRefs.current.delete(id);
  }, []);

  const snapExt = useMemo(() => extractPluginSnapshotExtended(snapshot), [snapshot]);

  const activeEntries = useMemo(
    () =>
      snapshot.entries.filter(e => {
        const ext = extractPluginEntryExtended(e);
        return ext.status === "active";
      }),
    [snapshot.entries],
  );

  const playbookEntries = useMemo(
    () => activeEntries.filter(e => isPluginPlaybookEntry(e, snapshot.categories)),
    [activeEntries, snapshot.categories],
  );

  const personalEntries = useMemo(
    () =>
      activeEntries.filter(e => {
        const ext = extractPluginEntryExtended(e);
        return !ext.builtin;
      }),
    [activeEntries],
  );

  const domainEntries = useMemo(() => {
    const playbookIds = new Set(playbookEntries.map(e => e.id));
    const personalIds = new Set(personalEntries.map(e => e.id));
    return activeEntries.filter(e => !playbookIds.has(e.id) && !personalIds.has(e.id));
  }, [activeEntries, playbookEntries, personalEntries]);

  const l4Actions = useMemo(() => getPluginL4Actions(snapshot), [snapshot]);
  const instructions = useMemo(
    () => (Array.isArray(snapshot.instructions) ? snapshot.instructions : []),
    [snapshot.instructions],
  );

  const activeRootNodeId = `root-${snapshot.pluginId}`;

  const edges = useMemo(
    () => [
      { id: "root-l1", from: activeRootNodeId, to: "p-l1" },
      { id: "l1-domain", from: "p-l1", to: "p-branch-domain" },
      { id: "l1-playbook", from: "p-l1", to: "p-branch-playbook" },
      { id: "l1-personal", from: "p-l1", to: "p-branch-personal" },
      { id: "domain-l3", from: "p-branch-domain", to: "p-l3" },
      { id: "playbook-l3", from: "p-branch-playbook", to: "p-l3" },
      { id: "personal-l3", from: "p-branch-personal", to: "p-l3" },
      ...l4Actions.map(a => ({ id: `l3-${a.id}`, from: "p-l3", to: `p-l4-${a.id}` })),
    ],
    [activeRootNodeId, l4Actions],
  );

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
      nextPaths.push({ id: edge.id, d });
    }
    setPaths(nextPaths);
  }, [edges]);

  useLayoutEffect(() => {
    recomputePaths();
  }, [recomputePaths, activeEntries.length, allPlugins.length, selection]);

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

  const renderEntryCard = (entry: PluginGuidanceEntryFull) => {
    const ext = extractPluginEntryExtended(entry);
    const srcKind = !ext.builtin ? "custom" : ext.overridden ? "overridden" : "builtin";
    const srcLabel = !ext.builtin ? "自建" : ext.overridden ? "已覆写" : "内置";
    const isSelected = selection?.kind === "entry" && selection.entry.id === entry.id;
    return (
      <button
        key={entry.id}
        type="button"
        className={`db-v-node ${isSelected ? "is-selected" : ""}`}
        onClick={() => setSelection({ kind: "entry", entry })}
      >
        <div className="db-v-node-top">
          <span className="db-v-node-title">{entry.title}</span>
          <span className={`db-g-src-tag is-${srcKind}`}>{srcLabel}</span>
        </div>
        <div className="db-v-node-sub">
          <span className="db-v-node-slug">{entry.slug || entry.id}</span>
          {entry.content && <span className="db-v-node-size">{formatBytes(entry.content)}</span>}
        </div>
        {entry.summary && <div className="db-v-node-summary">{entry.summary}</div>}
      </button>
    );
  };

  const resolveTabForPluginEntry = (entry: PluginGuidanceEntryFull): "usage" | "playbooks" | "personal" => {
    const ext = extractPluginEntryExtended(entry);
    if (!ext.builtin) return "personal";
    if (isPluginPlaybookEntry(entry, snapshot.categories)) return "playbooks";
    return "usage";
  };

  return (
    <div className={`db-v-layout ${selection ? "has-drawer" : ""}`} data-testid="plugin-architecture-overview">
      <div className="db-v-canvas">
        <div className="db-v-legend-bar">
          <span className="db-v-legend-title">
            {snapshot.pluginTitle} · 独立四层指导全景（点击上方 Root 可切换主干或其他插件）
          </span>
          <div className="db-v-legend-items">
            <span className="db-v-legend-chip">哲学 {formatBytes(snapshot.philosophy || "")}</span>
            <span className="db-v-legend-chip">L2 启用 {activeEntries.length} 条</span>
            <span className="db-v-legend-chip">Playbook {playbookEntries.length} 条</span>
            <span className="db-v-legend-chip">L3 红线 {instructions.length} 条</span>
          </div>
        </div>

        <div className="db-v-graph-stage" ref={stageRef}>
          <svg
            className="db-v-svg-layer"
            width={svgSize.width}
            height={svgSize.height}
            aria-hidden="true"
          >
            {paths.map(p => (
              <path key={p.id} d={p.d} className="db-v-edge is-arch" fill="none" />
            ))}
          </svg>

          {/* Multi-Root Selector Layer BEFORE L1 */}
          <section className="db-v-layer db-v-root-layer">
            <div className="db-v-layer-tag">
              ROOT · 独立指导根节点（主干与每个插件各拥一棵完整四层树，点击切换）
            </div>
            <div className="db-v-root-row">
              <button
                type="button"
                ref={registerNode("root-core")}
                className="db-v-root-card"
                data-testid="graph-root-core"
                onClick={() => onSwitchRoot("core")}
              >
                <span className="db-v-root-badge">主干 Root</span>
                <strong>DashBear 主干</strong>
                <span className="db-v-root-meta">{coreEntriesCount} 条主干指导</span>
              </button>
              {allPlugins.map(plug => {
                const isCurrent = plug.pluginId === snapshot.pluginId;
                return (
                  <button
                    key={plug.pluginId}
                    type="button"
                    ref={registerNode(`root-${plug.pluginId}`)}
                    className={`db-v-root-card ${isCurrent ? "is-active-root" : ""}`}
                    data-testid={`graph-root-${plug.pluginId}`}
                    onClick={() => onSwitchRoot(plug.pluginId)}
                  >
                    <span className="db-v-root-badge is-plugin">插件 Root</span>
                    <strong>{plug.pluginTitle}</strong>
                    <span className="db-v-root-meta">{plug.entries.length} 条领域指导</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Plugin L1 */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">L1 · 插件入口发现（AGENTS.md 插件联邦触发段）</div>
            <div className="db-v-layer-center">
              <button
                type="button"
                ref={registerNode("p-l1")}
                className={`db-v-source-card ${selection?.kind === "l1-plugin" ? "is-selected" : ""}`}
                onClick={() => setSelection({ kind: "l1-plugin" })}
              >
                <div className="db-v-source-head">
                  <strong>{snapshot.pluginTitle} · 独立启动入口</strong>
                  <span className="db-g-badge is-plugin">命中领域必读</span>
                </div>
                <div className="db-v-source-desc">
                  AI 涉及本插件领域时，按 <code>AGENTS.md</code> 联邦段先调用{" "}
                  <code>{snapshot.bootstrapTool || `${snapshot.pluginId}_get_guidance(category="bootstrap")`}</code>
                  ，独立小核与嵌入大 DashBear 共用同一份四层指导与本地覆写层。
                </div>
              </button>
            </div>
          </section>

          {/* Plugin L2: Symmetric 3-Branch Grid */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">
              L2 · 插件指导与方法（均通过{" "}
              <code>{(snapshot.bootstrapTool || `${snapshot.pluginId}_get_guidance`).split("(")[0]}</code>{" "}
              读取：领域规范 / Playbook / 我的插件经验）
            </div>
            <div className="db-v-branches-3grid">
              {/* Branch 1: Philosophy & Domain Standards */}
              <div className="db-v-artery" ref={registerNode("p-branch-domain")}>
                <div className="db-v-artery-head">
                  <div>
                    <span className="db-v-artery-code">领域规范</span>
                    <h4>插件哲学与领域指南</h4>
                  </div>
                  <span className="db-g-cat-count">{1 + domainEntries.length}</span>
                </div>
                <div className="db-v-artery-body">
                  <div className="db-v-heart-wrap">
                    <div className="db-v-heart-caption">
                      开局直达插件哲学 · {formatBytes(snapshot.philosophy || "")}
                    </div>
                    <button
                      type="button"
                      className={`db-v-node is-heart ${selection?.kind === "bootstrap" ? "is-selected" : ""}`}
                      onClick={() => setSelection({ kind: "bootstrap" })}
                    >
                      <div className="db-v-node-top">
                        <span className="db-v-node-title">{snapshot.pluginTitle} · Bootstrap 哲学</span>
                        <span className={`db-g-src-tag is-${snapExt.overriddenPhilosophy ? "overridden" : "builtin"}`}>
                          {snapExt.overriddenPhilosophy ? "已覆写" : "内置"}
                        </span>
                      </div>
                      <div className="db-v-node-sub">
                        <span className="db-v-node-slug">{snapshot.bootstrapTool}</span>
                        <span className="db-v-node-size">{formatBytes(snapshot.philosophy || "")}</span>
                      </div>
                    </button>
                  </div>
                  {domainEntries.length > 0 && (
                    <div className="db-v-branch-list">
                      <div className="db-v-branch-caption">领域方法与学科子包</div>
                      {domainEntries.map(renderEntryCard)}
                    </div>
                  )}
                </div>
              </div>

              {/* Branch 2: Plugin Playbooks */}
              <div className="db-v-artery" ref={registerNode("p-branch-playbook")}>
                <div className="db-v-artery-head">
                  <div>
                    <span className="db-v-artery-code">分步剧本</span>
                    <h4>插件 Playbook 剧本</h4>
                  </div>
                  <span className="db-g-cat-count">{playbookEntries.length}</span>
                </div>
                <div className="db-v-artery-body">
                  {playbookEntries.length > 0 ? (
                    <div className="db-v-branch-list">
                      <div className="db-v-branch-caption">端到端领域任务流程</div>
                      {playbookEntries.map(renderEntryCard)}
                    </div>
                  ) : (
                    <div className="db-v-empty-artery">
                      暂无插件 Playbook，可切到「Playbook 剧本」页新建
                    </div>
                  )}
                </div>
              </div>

              {/* Branch 3: Plugin Personal Experience */}
              <div className="db-v-artery" ref={registerNode("p-branch-personal")}>
                <div className="db-v-artery-head">
                  <div>
                    <span className="db-v-artery-code">个人定制</span>
                    <h4>我的插件经验</h4>
                  </div>
                  <span className="db-g-cat-count">{personalEntries.length}</span>
                </div>
                <div className="db-v-artery-body">
                  {personalEntries.length > 0 ? (
                    <div className="db-v-branch-list">
                      <div className="db-v-branch-caption">用户自定义领域经验</div>
                      {personalEntries.map(renderEntryCard)}
                    </div>
                  ) : (
                    <div className="db-v-empty-artery">
                      暂无自建条目，切到「我的经验」页即可为本插件新增自定义指导
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Plugin L3 */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">L3 · 插件行为红线（{snapshot.pluginTitle} Instructions）</div>
            <div className="db-v-layer-center">
              <div
                ref={registerNode("p-l3")}
                role="button"
                tabIndex={0}
                className={`db-v-guardrail-card ${selection?.kind === "l3-instructions" ? "is-selected" : ""}`}
                onClick={() => setSelection({ kind: "l3-instructions" })}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelection({ kind: "l3-instructions" });
                  }
                }}
              >
                <div className="db-v-source-head">
                  <div className="db-v-inline-title">
                    <strong>{snapshot.pluginTitle} · 行为红线（{instructions.length} 条）</strong>
                    <span className="db-g-badge is-always">调用插件 Bootstrap 直达</span>
                  </div>
                </div>
                <div className="db-v-guardrail-preview">
                  {instructions.length > 0 ? (
                    instructions.slice(0, 3).map((line, i) => (
                      <div key={i} className="db-v-guardrail-line">
                        <span>{i + 1}.</span>
                        <span>{line}</span>
                      </div>
                    ))
                  ) : (
                    <div className="db-v-guardrail-line">该插件暂未声明独立 L3 红线</div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Plugin L4 */}
          <section className="db-v-layer">
            <div className="db-v-layer-tag">L4 · 插件动作即时提示（工具与 CLI 回执）</div>
            <div className="db-v-pulse-grid">
              {l4Actions.map(action => (
                <button
                  key={action.id}
                  type="button"
                  ref={registerNode(`p-l4-${action.id}`)}
                  className={`db-v-pulse-card ${selection?.kind === "l4-action" && selection.id === action.id ? "is-selected" : ""}`}
                  onClick={() =>
                    setSelection({
                      kind: "l4-action",
                      id: action.id,
                      title: action.title,
                      subtitle: action.subtitle,
                      detail: action.detail,
                    })
                  }
                >
                  <div className="db-v-pulse-head">
                    <code>{action.title}</code>
                    <span className="db-g-badge is-muted">{action.tag}</span>
                  </div>
                  <div className="db-v-pulse-sub">{action.subtitle}</div>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Right Detail Drawer */}
      {selection && (
        <aside className="db-v-drawer" data-testid="plugin-overview-drawer">
          <div className="db-v-drawer-head">
            <div className="db-v-drawer-title-col">
              <span className="db-v-drawer-layer">
                {selection.kind === "l1-plugin" && "L1 · 插件入口发现"}
                {selection.kind === "bootstrap" && "L2 · 插件独立 Bootstrap 哲学"}
                {selection.kind === "entry" && `L2 · ${snapshot.pluginTitle} 指导条目`}
                {selection.kind === "l3-instructions" && "L3 · 插件行为红线"}
                {selection.kind === "l4-action" && "L4 · 插件动作即时提示"}
              </span>
              <h3>
                {selection.kind === "l1-plugin" && `${snapshot.pluginTitle} 入口`}
                {selection.kind === "bootstrap" && `${snapshot.pluginTitle} · 独立哲学`}
                {selection.kind === "entry" && selection.entry.title}
                {selection.kind === "l3-instructions" && "行为红线清单"}
                {selection.kind === "l4-action" && selection.title}
              </h3>
            </div>
            <button type="button" className="db-btn db-btn-ghost" onClick={() => setSelection(null)}>
              关闭
            </button>
          </div>

          <div className="db-v-drawer-body">
            {selection.kind === "l1-plugin" && (
              <div className="db-v-drawer-section">
                <p>
                  每个已挂载插件在课题 <code>AGENTS.md</code> 受管区块中自动渲染独立的触发场景、资产目录与启动命令{" "}
                  <code>{snapshot.bootstrapTool}</code>，与主干四层彻底解耦。
                </p>
                <div className="db-v-drawer-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() => onJumpToPluginTab("usage", "__bootstrap__")}
                  >
                    编辑插件 Bootstrap 哲学
                  </button>
                </div>
              </div>
            )}

            {selection.kind === "bootstrap" && (
              <div className="db-v-drawer-section">
                <div className="db-v-drawer-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() => onJumpToPluginTab("usage", "__bootstrap__")}
                  >
                    去宽屏编辑器修改 / 覆写
                  </button>
                </div>
                <div className="db-v-drawer-preview">
                  <div className="db-v-drawer-label">正文预览</div>
                  <div
                    className="db-prose db-v-mini-prose"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(snapshot.philosophy || "") }}
                  />
                </div>
              </div>
            )}

            {selection.kind === "entry" && (
              <div className="db-v-drawer-section">
                {selection.entry.summary && (
                  <div className="db-v-drawer-summary">
                    <div className="db-v-drawer-label">AI 在插件目录中看到的选型说明</div>
                    <p>{selection.entry.summary}</p>
                  </div>
                )}
                <div className="db-v-drawer-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() =>
                      onJumpToPluginTab(resolveTabForPluginEntry(selection.entry), selection.entry.id)
                    }
                  >
                    去宽屏编辑器修改 / 覆写
                  </button>
                </div>
                <div className="db-v-drawer-preview">
                  <div className="db-v-drawer-label">正文预览</div>
                  <div
                    className="db-prose db-v-mini-prose"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(selection.entry.content || "") }}
                  />
                </div>
              </div>
            )}

            {selection.kind === "l3-instructions" && (
              <div className="db-v-drawer-section">
                <p className="db-v-drawer-note">
                  以下行为红线由 <code>{snapshot.pluginTitle}</code> 在 <code>bootstrap.instructions</code> 中直接随开局下发给 AI：
                </p>
                <ol className="db-g-plugin-l3-list">
                  {instructions.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ol>
              </div>
            )}

            {selection.kind === "l4-action" && (
              <div className="db-v-drawer-section">
                <p><strong>{selection.subtitle}</strong></p>
                <p>{selection.detail}</p>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};
