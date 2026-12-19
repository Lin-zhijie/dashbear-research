import React, { useEffect, useMemo, useState } from "react";
import type { PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { SearchIcon } from "../../icons.js";
import type {
  CustomL4Rule,
  GuidanceCategoryView,
  GuidanceEntryView,
  GuidanceSaveEntryInput,
  PluginGuidanceSavePayload,
} from "../../types.js";
import { EntryEditorWorkspace } from "./EntryEditorWorkspace.js";
import { PluginEntryWorkspace, type PluginNewDraft } from "./PluginEntryWorkspace.js";
import {
  createPlaybookDraft,
  extractPluginEntryExtended,
  getEntrySourceKind,
  getSourceLabel,
  isPluginPlaybookCategory,
  isPluginPlaybookEntry,
  isWorkflowCategory,
  resolvePlaybookWorkflowMeta,
  WORKFLOW_CAT_ID,
  type EntryDraft,
} from "./model.js";

interface PlaybookLibraryViewProps {
  coreCategories: GuidanceCategoryView[];
  coreEntries: GuidanceEntryView[];
  selectedEntryId: string;
  onSelectEntryId: (id: string) => void;
  entryBody: string;
  entryLoading: boolean;
  l4Rules: CustomL4Rule[];
  externalDraft: EntryDraft | null;
  externalDraftSeq: number;
  startInEditSeq: number;
  onClearExternalDraft: () => void;
  onLaunchDraft: (draft: EntryDraft) => void;
  onSaveEntry: (payload: GuidanceSaveEntryInput) => Promise<GuidanceEntryView | null>;
  onResetEntry: (entryId: string) => Promise<void>;
  pluginSnapshots: PluginGuidanceSnapshot[];
  activeScope: "core" | "plugins";
  onChangeScope: (scope: "core" | "plugins") => void;
  activePluginId: string;
  onSelectPluginId: (id: string) => void;
  selectedPluginItem: string;
  onSelectPluginItem: (id: string) => void;
  onSavePluginEntry: (pluginId: string, payload: PluginGuidanceSavePayload) => Promise<void>;
  onResetPluginEntry: (pluginId: string, payload: { entryId?: string; isBootstrapPhilosophy?: boolean }) => Promise<void>;
  onPromoteToL3: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onBindToL4: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const PlaybookLibraryView: React.FC<PlaybookLibraryViewProps> = ({
  coreCategories,
  coreEntries,
  selectedEntryId,
  onSelectEntryId,
  entryBody,
  entryLoading,
  l4Rules,
  externalDraft,
  externalDraftSeq,
  startInEditSeq,
  onClearExternalDraft,
  onLaunchDraft,
  onSaveEntry,
  onResetEntry,
  pluginSnapshots,
  activeScope,
  onChangeScope,
  activePluginId,
  onSelectPluginId,
  selectedPluginItem,
  onSelectPluginItem,
  onSavePluginEntry,
  onResetPluginEntry,
  onPromoteToL3,
  onBindToL4,
  onToast,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [pluginFilter, setPluginFilter] = useState<"playbooks" | "all">("playbooks");
  const [pluginNewDraft, setPluginNewDraft] = useState<PluginNewDraft | null>(null);

  const workflowCatId = useMemo(
    () => coreCategories.find(isWorkflowCategory)?.id ?? WORKFLOW_CAT_ID,
    [coreCategories],
  );

  const corePlaybooks = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    const list = coreEntries.filter(
      e => e.categoryId === workflowCatId || e.categorySlug === "workflow",
    );
    const filtered = needle
      ? list.filter(e =>
          `${e.title} ${e.summary} ${e.slug} ${(e.triggers ?? []).join(" ")}`
            .toLowerCase()
            .includes(needle),
        )
      : list;
    return filtered.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  }, [coreEntries, workflowCatId, searchQuery]);

  const activeCorePlaybook = useMemo(
    () => corePlaybooks.find(e => e.id === selectedEntryId) ?? corePlaybooks[0] ?? null,
    [corePlaybooks, selectedEntryId],
  );

  // Plugin Playbooks
  const activePluginSnap = useMemo(
    () => pluginSnapshots.find(s => s.pluginId === activePluginId) ?? pluginSnapshots[0] ?? null,
    [pluginSnapshots, activePluginId],
  );

  const pluginPlaybookEntries = useMemo(() => {
    if (!activePluginSnap) return [];
    const needle = searchQuery.trim().toLowerCase();
    const playbooks = activePluginSnap.entries.filter(e =>
      isPluginPlaybookEntry(e, activePluginSnap.categories),
    );
    const baseList =
      pluginFilter === "playbooks" && playbooks.length > 0
        ? playbooks
        : [...activePluginSnap.entries];
    if (!needle) return baseList;
    return baseList.filter(e =>
      `${e.title} ${e.summary ?? ""} ${e.slug ?? ""} ${(e.triggers ?? []).join(" ")}`
        .toLowerCase()
        .includes(needle),
    );
  }, [activePluginSnap, pluginFilter, searchQuery]);

  const pluginPlaybookCount = useMemo(
    () =>
      pluginSnapshots.reduce(
        (sum, snap) =>
          sum + snap.entries.filter(e => isPluginPlaybookEntry(e, snap.categories)).length,
        0,
      ),
    [pluginSnapshots],
  );

  // Auto-select first plugin entry when switching to plugins scope if needed
  useEffect(() => {
    if (activeScope !== "plugins" || !activePluginSnap) return;
    if (selectedPluginItem === "__new__" && pluginNewDraft) return;
    if (selectedPluginItem === "__bootstrap__") return;
    const exists = activePluginSnap.entries.some(e => e.id === selectedPluginItem);
    if (!exists && pluginPlaybookEntries[0]) {
      onSelectPluginItem(pluginPlaybookEntries[0].id);
    }
  }, [activeScope, activePluginSnap, selectedPluginItem, pluginPlaybookEntries, pluginNewDraft, onSelectPluginItem]);

  const handleCreatePluginPlaybook = () => {
    if (!activePluginSnap) return;
    const wfCat =
      activePluginSnap.categories.find(isPluginPlaybookCategory) ??
      activePluginSnap.categories[0];
    setPluginNewDraft({
      categoryId: wfCat?.id ?? "general",
      title: `${activePluginSnap.pluginTitle}新任务 Playbook`,
      summary: `推进该类「${activePluginSnap.pluginTitle}」专项任务时阅读；普通操作跳过。`,
      content: [
        `# ${activePluginSnap.pluginTitle}新任务 Playbook`,
        "",
        "## 适用与例外",
        "- **适用场景**：说明什么场景应启动本流程。",
        "- **何时跳过**：简单查询可跳过。",
        "",
        "## 分步执行约束",
        "1. 第一步：明确输入与检索范围。",
        "2. 第二步：核对证据与产物落盘位置。",
        "3. 第三步：输出清晰结论与依据。",
        "",
        "## 交付前自查 3 问",
        "1. 是否完整回答核心问题？",
        "2. 所有结论是否均有真实来源？",
        "3. 未决问题与风险是否透明标注？",
      ].join("\n"),
      triggers: ["playbook"],
      taskTypes: [],
    });
    onSelectPluginItem("__new__");
  };

  const pluginTabLabel = useMemo(() => {
    if (pluginSnapshots.length === 1) {
      return `插件 Playbook（${pluginSnapshots[0].pluginTitle}）`;
    }
    return `插件 Playbook（${pluginSnapshots.length} 个插件 · ${pluginPlaybookCount} 剧本）`;
  }, [pluginSnapshots, pluginPlaybookCount]);

  return (
    <div className="db-g-tab-shell" data-testid="guidance-playbooks-view">
      {/* Top Bar scoped cleanly to current Root */}
      <div className="db-g-subbar">
        <div className="db-g-subbar-title">
          {activeScope === "core" ? (
            <>
              <strong>DashBear 主干 · 任务流程 Playbook</strong>
              <span className="db-g-badge is-muted">{corePlaybooks.length} 条</span>
            </>
          ) : (
            <>
              <strong>{activePluginSnap?.pluginTitle ?? "插件"} · 领域 Playbook</strong>
              <span className="db-g-badge is-plugin">{pluginPlaybookEntries.length} 条</span>
            </>
          )}
        </div>

        <div className="db-toolbar-group">
          {activeScope === "core" ? (
            <button
              type="button"
              className="db-btn db-btn-primary"
              onClick={() => onLaunchDraft(createPlaybookDraft(workflowCatId))}
            >
              + 新建 Playbook
            </button>
          ) : (
            activePluginSnap && (
              <button
                type="button"
                className="db-btn db-btn-primary"
                onClick={handleCreatePluginPlaybook}
              >
                + 新建插件 Playbook
              </button>
            )
          )}
        </div>
      </div>

      {activeScope === "core" ? (
        <div className="db-split db-g-workbench">
          <aside className="db-split-left db-g-sidebar db-g-playbook-sidebar">
            <div className="db-g-sidebar-top">
              <div className="db-g-search-wrap">
                <span className="db-g-search-icon"><SearchIcon size={13} /></span>
                <input
                  type="text"
                  className="db-g-search-input"
                  placeholder="搜索 Playbook 剧本、workflow 或触发词…"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button type="button" className="db-g-search-clear" onClick={() => setSearchQuery("")}>
                    ×
                  </button>
                )}
              </div>
              <div className="db-g-sidebar-head-row">
                <span className="db-g-sidebar-stat">
                  端到端分步剧本 · 绑定 workflow 即触发 L4 自动点名拉动
                </span>
              </div>
            </div>

            <div className="db-list-scroll db-g-tree-scroll">
              {corePlaybooks.length === 0 ? (
                <div className="db-empty">
                  <strong>暂无主干 Playbook</strong>
                  <span>点击右上角「+ 新建 Playbook」创建分步执行剧本。</span>
                </div>
              ) : (
                corePlaybooks.map(entry => {
                  const srcKind = getEntrySourceKind(entry);
                  const wfMeta = resolvePlaybookWorkflowMeta(entry);
                  const customBound = l4Rules.filter(
                    r => r.enabled && r.recommendedEntryIds.includes(entry.id),
                  );
                  const isSelected = !externalDraft && activeCorePlaybook?.id === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`db-g-card-item ${isSelected ? "is-active" : ""} ${entry.status !== "active" ? "is-disabled-entry" : ""}`}
                      onClick={() => {
                        onClearExternalDraft();
                        onSelectEntryId(entry.id);
                      }}
                    >
                      <div className="db-g-card-item-head">
                        <span className="db-g-card-item-title">{entry.title}</span>
                        <span className={`db-g-src-tag is-${srcKind}`}>{getSourceLabel(srcKind)}</span>
                      </div>
                      <div className="db-g-card-item-meta">
                        {wfMeta ? (
                          <>
                            <span className="db-g-mini-pill is-l4">动作触发强拉动</span>
                            <code className="db-g-inline-code">{wfMeta.workflowKey}</code>
                          </>
                        ) : customBound.length > 0 ? (
                          <span className="db-g-mini-pill is-l4">已绑定 {customBound.length} 条 L4 规则</span>
                        ) : (
                          <span className="db-g-mini-pill">目录匹配</span>
                        )}
                        {entry.status !== "active" && <span className="db-g-badge is-disabled">停用</span>}
                      </div>
                      {wfMeta && (
                        <div className="db-g-playbook-l4-line">
                          L4 触发：{wfMeta.l4Action}
                        </div>
                      )}
                      {entry.summary && <div className="db-g-card-item-desc">{entry.summary}</div>}
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          <main className="db-split-right db-g-main">
            <EntryEditorWorkspace
              entry={activeCorePlaybook}
              entryBody={entryBody}
              entryLoading={entryLoading}
              categories={coreCategories}
              l4Rules={l4Rules}
              externalDraft={externalDraft}
              externalDraftSeq={externalDraftSeq}
              startInEditSeq={startInEditSeq}
              duplicateLabel="复制为新剧本"
              onClearExternalDraft={onClearExternalDraft}
              onSaveEntry={onSaveEntry}
              onResetEntry={onResetEntry}
              onSelectSavedEntry={saved => onSelectEntryId(saved.id)}
              onPromoteToL3={onPromoteToL3}
              onBindToL4={onBindToL4}
              onToast={onToast}
              emptyTitle="选择一套 Playbook 剧本"
              emptyHint="查看每个剧本的 workflow 触发键、L4 动作拉动关系，并支持宽屏分屏定制或复制为新剧本。"
            />
          </main>
        </div>
      ) : (
        <div className="db-split db-g-workbench">
          <aside className="db-split-left db-g-sidebar db-g-playbook-sidebar">
            <div className="db-g-sidebar-top">
              {pluginSnapshots.length > 1 && (
                <select
                  className="db-select"
                  style={{ width: "100%" }}
                  value={activePluginSnap?.pluginId ?? ""}
                  onChange={e => {
                    onSelectPluginId(e.target.value);
                    setPluginNewDraft(null);
                  }}
                >
                  {pluginSnapshots.map(s => (
                    <option key={s.pluginId} value={s.pluginId}>
                      {s.pluginTitle}（{s.entries.length} 条）
                    </option>
                  ))}
                </select>
              )}

              {activePluginSnap && (
                <div className="db-seg db-g-scope-seg">
                  <button
                    type="button"
                    className={pluginFilter === "playbooks" ? "is-active" : ""}
                    onClick={() => setPluginFilter("playbooks")}
                  >
                    领域 Playbook
                  </button>
                  <button
                    type="button"
                    className={pluginFilter === "all" ? "is-active" : ""}
                    onClick={() => setPluginFilter("all")}
                  >
                    全部指导 ({activePluginSnap.entries.length})
                  </button>
                </div>
              )}

              <div className="db-g-search-wrap">
                <span className="db-g-search-icon"><SearchIcon size={13} /></span>
                <input
                  type="text"
                  className="db-g-search-input"
                  placeholder="搜索插件 Playbook 或指导…"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
              </div>
            </div>

            <div className="db-list-scroll db-g-tree-scroll">
              {!activePluginSnap ? (
                <div className="db-empty">
                  <strong>未启用专业插件</strong>
                  <span>在「插件管理」启用文献台等插件后，其专属领域 Playbook 会展示并支持在此覆写。</span>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    className={`db-g-card-item ${selectedPluginItem === "__bootstrap__" ? "is-active" : ""}`}
                    onClick={() => {
                      setPluginNewDraft(null);
                      onSelectPluginItem("__bootstrap__");
                    }}
                  >
                    <div className="db-g-card-item-head">
                      <span className="db-g-card-item-title">{activePluginSnap.pluginTitle} · 独立 Bootstrap</span>
                      <span className="db-g-src-tag is-plugin">领域首读</span>
                    </div>
                    <div className="db-g-card-item-meta">
                      <code className="db-g-inline-code">{activePluginSnap.bootstrapTool}</code>
                    </div>
                  </button>

                  {pluginPlaybookEntries.map(entry => {
                    const ext = extractPluginEntryExtended(entry);
                    const isSelected = selectedPluginItem === entry.id;
                    const isPb = isPluginPlaybookEntry(entry, activePluginSnap.categories);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`db-g-card-item ${isSelected ? "is-active" : ""}`}
                        onClick={() => {
                          setPluginNewDraft(null);
                          onSelectPluginItem(entry.id);
                        }}
                      >
                        <div className="db-g-card-item-head">
                          <span className="db-g-card-item-title">{entry.title}</span>
                          <span
                            className={`db-g-src-tag ${ext.overridden ? "is-overridden" : ext.builtin ? "is-plugin" : "is-custom"}`}
                          >
                            {ext.overridden ? "已覆写" : ext.builtin ? "插件" : "自建"}
                          </span>
                        </div>
                        <div className="db-g-card-item-meta">
                          {isPb && <span className="db-g-mini-pill is-l4">插件 Playbook</span>}
                          <span className="db-v-node-slug">{entry.slug}</span>
                        </div>
                        {entry.summary && <div className="db-g-card-item-desc">{entry.summary}</div>}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </aside>

          <main className="db-split-right db-g-main">
            {activePluginSnap ? (
              <PluginEntryWorkspace
                snapshot={activePluginSnap}
                selectedItem={selectedPluginItem}
                newDraft={pluginNewDraft}
                onCancelNewDraft={() => {
                  setPluginNewDraft(null);
                  onSelectPluginItem(pluginPlaybookEntries[0]?.id ?? "__bootstrap__");
                }}
                onSavePluginEntry={onSavePluginEntry}
                onResetPluginEntry={onResetPluginEntry}
                onToast={onToast}
              />
            ) : (
              <div className="db-empty">
                <strong>暂无已挂载插件</strong>
                <span>启用插件后即可在此定制该领域的专属 Playbook 与方法论。</span>
              </div>
            )}
          </main>
        </div>
      )}
    </div>
  );
};
