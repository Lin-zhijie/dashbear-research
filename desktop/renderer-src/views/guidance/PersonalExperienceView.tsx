import React, { useMemo, useState } from "react";
import type { PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { ChevronDownIcon, ChevronRightIcon, FileTextIcon, FolderIcon, SearchIcon } from "../../icons.js";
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
  createBlankDraft,
  extractPluginEntryExtended,
  GENERAL_CAT_ID,
  getEntrySourceKind,
  getSourceLabel,
  isPersonalCategory,
  isPersonalEntry,
  type EntryDraft,
} from "./model.js";

interface PersonalExperienceViewProps {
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
  onQuickSavePersonal: (input: { title: string; content: string }) => Promise<void>;
  onOpenQuickTeach: () => void;
  onImportMarkdown: () => Promise<void>;
  onOpenCategoryModal: (editing?: GuidanceCategoryView | null) => void;
  onSaveEntry: (payload: GuidanceSaveEntryInput) => Promise<GuidanceEntryView | null>;
  onResetEntry: (entryId: string) => Promise<void>;
  activeScope?: "core" | "plugins";
  pluginSnapshots: PluginGuidanceSnapshot[];
  activePluginId: string;
  onSelectPluginId: (id: string) => void;
  onSavePluginEntry: (pluginId: string, payload: PluginGuidanceSavePayload) => Promise<void>;
  onResetPluginEntry: (pluginId: string, payload: { entryId?: string; isBootstrapPhilosophy?: boolean }) => Promise<void>;
  onPromoteToL3: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onBindToL4: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const PersonalExperienceView: React.FC<PersonalExperienceViewProps> = ({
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
  onQuickSavePersonal,
  onOpenQuickTeach,
  onImportMarkdown,
  onOpenCategoryModal,
  onSaveEntry,
  onResetEntry,
  activeScope = "core",
  pluginSnapshots,
  activePluginId,
  onSelectPluginId,
  onSavePluginEntry,
  onResetPluginEntry,
  onPromoteToL3,
  onBindToL4,
  onToast,
}) => {
  const scope = activeScope;
  const [searchQuery, setSearchQuery] = useState("");
  const [quickText, setQuickText] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);
  const [collapsedCats, setCollapsedCats] = useState<Set<string>>(() => new Set());
  const [showDisabled, setShowDisabled] = useState(false);

  // Plugin personal customization state
  const [selectedPluginItem, setSelectedPluginItem] = useState<string>("__bootstrap__");
  const [pluginNewDraft, setPluginNewDraft] = useState<PluginNewDraft | null>(null);

  const personalCategories = useMemo(() => {
    return coreCategories
      .filter(c => c.status !== "archived" && isPersonalCategory(c))
      .sort((a, b) => {
        if (a.id === GENERAL_CAT_ID) return -1;
        if (b.id === GENERAL_CAT_ID) return 1;
        return (b.priority ?? 0) - (a.priority ?? 0);
      });
  }, [coreCategories]);

  const defaultPersonalCatId = personalCategories[0]?.id ?? GENERAL_CAT_ID;

  const personalEntries = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return coreEntries.filter(entry => {
      if (!isPersonalEntry(entry, coreCategories)) return false;
      if (!needle) return true;
      return `${entry.title} ${entry.summary} ${entry.slug} ${(entry.triggers ?? []).join(" ")}`
        .toLowerCase()
        .includes(needle);
    });
  }, [coreEntries, coreCategories, searchQuery]);

  const activePersonalEntries = useMemo(
    () => personalEntries.filter(e => e.status === "active"),
    [personalEntries],
  );
  const disabledPersonalEntries = useMemo(
    () => personalEntries.filter(e => e.status !== "active"),
    [personalEntries],
  );

  // Group active personal entries by category (also show manual entries added under other categories in a clear section)
  const groupedPersonal = useMemo(() => {
    const byCat = new Map<string, GuidanceEntryView[]>();
    for (const cat of personalCategories) {
      byCat.set(cat.id, []);
    }
    const manualInOtherCats: GuidanceEntryView[] = [];
    for (const entry of activePersonalEntries) {
      if (byCat.has(entry.categoryId)) {
        byCat.get(entry.categoryId)!.push(entry);
      } else {
        manualInOtherCats.push(entry);
      }
    }
    return {
      buckets: personalCategories.map(cat => ({
        category: cat,
        entries: byCat.get(cat.id) ?? [],
      })),
      manualInOtherCats,
    };
  }, [personalCategories, activePersonalEntries]);

  const selectedEntry = useMemo(
    () =>
      personalEntries.find(e => e.id === selectedEntryId) ??
      activePersonalEntries[0] ??
      disabledPersonalEntries[0] ??
      null,
    [personalEntries, selectedEntryId, activePersonalEntries, disabledPersonalEntries],
  );

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickText.trim();
    if (!trimmed || quickSaving) return;
    setQuickSaving(true);
    try {
      const firstLine = trimmed.split(/\r?\n/)[0].trim();
      const title = firstLine.length <= 36 ? firstLine : `${firstLine.slice(0, 34)}…`;
      if (scope === "plugins" && activePluginSnap) {
        const defaultCat = activePluginSnap.categories[0]?.id ?? "general";
        await onSavePluginEntry(activePluginSnap.pluginId, {
          categoryId: defaultCat,
          title,
          summary: `${title}（用户自定义插件经验）`,
          content: trimmed,
          triggers: [],
          taskTypes: [],
        });
      } else {
        await onQuickSavePersonal({ title, content: trimmed });
      }
      setQuickText("");
    } finally {
      setQuickSaving(false);
    }
  };

  const activePluginSnap = useMemo(
    () => pluginSnapshots.find(s => s.pluginId === activePluginId) ?? pluginSnapshots[0] ?? null,
    [pluginSnapshots, activePluginId],
  );

  const pluginCustomOrOverriddenEntries = useMemo(() => {
    if (!activePluginSnap) return [];
    return activePluginSnap.entries.filter(e => {
      const ext = extractPluginEntryExtended(e);
      return !ext.builtin || ext.overridden;
    });
  }, [activePluginSnap]);

  const startNewPluginCustomEntry = () => {
    if (!activePluginSnap) return;
    const defaultCat = activePluginSnap.categories[0]?.id ?? "general";
    setPluginNewDraft({
      categoryId: defaultCat,
      title: "",
      summary: "",
      content: `# ${activePluginSnap.pluginTitle}个人经验\n\n写下你在该专业领域的个人习惯、筛选标准或避坑经验…\n`,
      triggers: [],
      taskTypes: [],
    });
    setSelectedPluginItem("__new__");
  };

  const toggleCat = (catId: string) => {
    setCollapsedCats(prev => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      return next;
    });
  };

  return (
    <div className="db-g-tab-shell" data-testid="guidance-personal-view">
      {/* Top Inline "快速记一条经验" Bar */}
      <div className="db-g-quick-add-bar">
        <form className="db-g-quick-add-form" onSubmit={e => void handleQuickAddSubmit(e)}>
          <span className="db-g-quick-add-label">
            {scope === "plugins" && activePluginSnap
              ? `为「${activePluginSnap.pluginTitle}」记一条经验`
              : "快速记一条经验"}
          </span>
          <input
            type="text"
            className="db-input db-g-quick-add-input"
            placeholder={
              scope === "plugins" && activePluginSnap
                ? `输入想让 AI 在使用「${activePluginSnap.pluginTitle}」时记住的个人经验，按回车立刻保存…`
                : "输入想让 AI 记住的习惯、写作口吻或避坑要点，按回车立刻存入「我的经验」…"
            }
            value={quickText}
            onChange={e => setQuickText(e.target.value)}
            disabled={quickSaving}
          />
          <button
            type="submit"
            className="db-btn db-btn-primary"
            disabled={quickSaving || !quickText.trim()}
          >
            {quickSaving ? "保存中…" : "立刻记住"}
          </button>
        </form>
        <div className="db-g-quick-add-extras">
          {scope === "core" ? (
            <>
              <button type="button" className="db-btn" onClick={() => void onImportMarkdown()}>
                导入 .md
              </button>
              <button type="button" className="db-btn" onClick={() => onOpenCategoryModal(null)}>
                + 新建分类
              </button>
              <button type="button" className="db-btn" onClick={onOpenQuickTeach}>
                设为红线 / L4 提醒
              </button>
            </>
          ) : (
            activePluginSnap && (
              <button type="button" className="db-btn db-btn-primary" onClick={startNewPluginCustomEntry}>
                + 新建插件个人经验
              </button>
            )
          )}
        </div>
      </div>

      {scope === "core" ? (
        <div className="db-split db-g-workbench">
          <aside className="db-split-left db-g-sidebar">
            <div className="db-g-sidebar-top">
              <div className="db-g-search-wrap">
                <span className="db-g-search-icon"><SearchIcon size={13} /></span>
                <input
                  type="text"
                  className="db-g-search-input"
                  placeholder="搜索我的经验、分类或触发词…"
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
                  你的自建经验在 AI 目录中自动排在最前
                </span>
                <button
                  type="button"
                  className="db-g-link-btn"
                  onClick={() => onLaunchDraft(createBlankDraft(defaultPersonalCatId))}
                >
                  + 空白条目
                </button>
              </div>
            </div>

            <div className="db-list-scroll db-g-tree-scroll">
              {groupedPersonal.buckets.map(({ category, entries }) => {
                const collapsed = collapsedCats.has(category.id);
                return (
                  <div key={category.id} className="db-g-tree-cat">
                    <div className="db-g-cat-row">
                      <button
                        type="button"
                        className="db-g-cat-toggle"
                        onClick={() => toggleCat(category.id)}
                      >
                        <span className="db-nav-icon" style={{ width: 13 }}>
                          {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                        </span>
                        <span className="db-nav-icon"><FolderIcon size={13} /></span>
                        <span className="db-tree-label">{category.title}</span>
                      </button>
                      <div className="db-g-cat-right">
                        <span className="db-g-cat-count">{entries.length}</span>
                        <button
                          type="button"
                          className="db-g-icon-mini"
                          title={`在「${category.title}」下新建经验`}
                          onClick={() => onLaunchDraft(createBlankDraft(category.id))}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="db-g-icon-mini"
                          title={`重命名或编辑「${category.title}」`}
                          onClick={() => onOpenCategoryModal(category)}
                        >
                          ✎
                        </button>
                      </div>
                    </div>

                    {!collapsed && (
                      entries.length === 0 ? (
                        <div className="db-g-empty-cat-hint">
                          <span>暂无经验</span>
                          <button
                            type="button"
                            className="db-g-link-btn"
                            onClick={() => onLaunchDraft(createBlankDraft(category.id))}
                          >
                            + 添加首条
                          </button>
                        </div>
                      ) : (
                        entries.map(entry => {
                          const srcKind = getEntrySourceKind(entry);
                          const isSelected = !externalDraft && selectedEntry?.id === entry.id;
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              className={`db-g-entry-row ${isSelected ? "is-active" : ""}`}
                              onClick={() => {
                                onClearExternalDraft();
                                onSelectEntryId(entry.id);
                              }}
                            >
                              <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                              <span className="db-tree-label">{entry.title}</span>
                              <span className={`db-g-src-tag is-${srcKind}`}>{getSourceLabel(srcKind)}</span>
                            </button>
                          );
                        })
                      )
                    )}
                  </div>
                );
              })}

              {groupedPersonal.manualInOtherCats.length > 0 && (
                <div className="db-g-section">
                  <div className="db-g-section-label">你在其他分类自建的条目</div>
                  {groupedPersonal.manualInOtherCats.map(entry => {
                    const isSelected = !externalDraft && selectedEntry?.id === entry.id;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`db-g-entry-row ${isSelected ? "is-active" : ""}`}
                        onClick={() => {
                          onClearExternalDraft();
                          onSelectEntryId(entry.id);
                        }}
                      >
                        <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                        <span className="db-tree-label">{entry.title}</span>
                        <span className="db-g-src-tag is-custom">自建</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {disabledPersonalEntries.length > 0 && (
                <div className="db-g-section is-disabled-section">
                  <button
                    type="button"
                    className="db-g-disabled-toggle"
                    onClick={() => setShowDisabled(prev => !prev)}
                  >
                    <span>已停用的个人经验</span>
                    <span className="db-g-cat-count">{disabledPersonalEntries.length}</span>
                  </button>
                  {showDisabled &&
                    disabledPersonalEntries.map(entry => (
                      <button
                        key={entry.id}
                        type="button"
                        className={`db-g-entry-row is-disabled-entry ${selectedEntry?.id === entry.id ? "is-active" : ""}`}
                        onClick={() => {
                          onClearExternalDraft();
                          onSelectEntryId(entry.id);
                        }}
                      >
                        <span className="db-tree-label">{entry.title}</span>
                        <span className="db-g-badge is-disabled">停用</span>
                      </button>
                    ))}
                </div>
              )}
            </div>
          </aside>

          <main className="db-split-right db-g-main">
            <EntryEditorWorkspace
              entry={selectedEntry}
              entryBody={entryBody}
              entryLoading={entryLoading}
              categories={coreCategories}
              l4Rules={l4Rules}
              externalDraft={externalDraft}
              externalDraftSeq={externalDraftSeq}
              startInEditSeq={startInEditSeq}
              onClearExternalDraft={onClearExternalDraft}
              onSaveEntry={onSaveEntry}
              onResetEntry={onResetEntry}
              onSelectSavedEntry={saved => onSelectEntryId(saved.id)}
              onPromoteToL3={onPromoteToL3}
              onBindToL4={onBindToL4}
              onToast={onToast}
              emptyTitle="还没有个人经验条目"
              emptyHint="直接在上方「快速记一条经验」输入并回车，或导入本地 .md 笔记；每条经验都可以一键提升为 L3 红线或绑定为 L4 动作提醒。"
            />
          </main>
        </div>
      ) : (
        <div className="db-split db-g-workbench">
          <aside className="db-split-left db-g-sidebar">
            <div className="db-g-sidebar-top">
              {pluginSnapshots.length > 1 && (
                <select
                  className="db-select"
                  style={{ width: "100%" }}
                  value={activePluginSnap?.pluginId ?? ""}
                  onChange={e => {
                    onSelectPluginId(e.target.value);
                    setPluginNewDraft(null);
                    setSelectedPluginItem("__bootstrap__");
                  }}
                >
                  {pluginSnapshots.map(s => (
                    <option key={s.pluginId} value={s.pluginId}>
                      {s.pluginTitle}
                    </option>
                  ))}
                </select>
              )}
              <div className="db-g-sidebar-head-row">
                <span className="db-g-sidebar-stat">
                  已自定义/覆写 {pluginCustomOrOverriddenEntries.length} 条
                </span>
                <button type="button" className="db-g-link-btn" onClick={startNewPluginCustomEntry}>
                  + 新增
                </button>
              </div>
            </div>

            <div className="db-list-scroll db-g-tree-scroll">
              {activePluginSnap && (
                <>
                  <button
                    type="button"
                    className={`db-g-entry-row is-pinned ${selectedPluginItem === "__bootstrap__" ? "is-active" : ""}`}
                    onClick={() => {
                      setPluginNewDraft(null);
                      setSelectedPluginItem("__bootstrap__");
                    }}
                  >
                    <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                    <span className="db-tree-label">{activePluginSnap.pluginTitle} · 领域总纲</span>
                  </button>

                  {activePluginSnap.entries.map(entry => {
                    const ext = extractPluginEntryExtended(entry);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`db-g-entry-row ${selectedPluginItem === entry.id ? "is-active" : ""}`}
                        onClick={() => {
                          setPluginNewDraft(null);
                          setSelectedPluginItem(entry.id);
                        }}
                      >
                        <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                        <span className="db-tree-label">{entry.title}</span>
                        <span
                          className={`db-g-src-tag ${ext.overridden ? "is-overridden" : ext.builtin ? "is-plugin" : "is-custom"}`}
                        >
                          {ext.overridden ? "已覆写" : ext.builtin ? "内置" : "自建"}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </aside>

          <main className="db-split-right db-g-main">
            {activePluginSnap && (
              <PluginEntryWorkspace
                snapshot={activePluginSnap}
                selectedItem={selectedPluginItem}
                newDraft={pluginNewDraft}
                onCancelNewDraft={() => {
                  setPluginNewDraft(null);
                  setSelectedPluginItem("__bootstrap__");
                }}
                onSavePluginEntry={onSavePluginEntry}
                onResetPluginEntry={onResetPluginEntry}
                onToast={onToast}
              />
            )}
          </main>
        </div>
      )}
    </div>
  );
};
