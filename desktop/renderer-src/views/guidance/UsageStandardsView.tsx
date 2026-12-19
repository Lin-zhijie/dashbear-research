import React, { useMemo, useState } from "react";
import { FileTextIcon, SearchIcon } from "../../icons.js";
import type {
  CustomL4Rule,
  GuidanceAdminPayload,
  GuidanceCategoryView,
  GuidanceEntryView,
  GuidanceInstructionRule,
  GuidanceSaveEntryInput,
} from "../../types.js";
import { EntryEditorWorkspace } from "./EntryEditorWorkspace.js";
import { L3InstructionsPanel } from "./L3InstructionsPanel.js";
import {
  BUILTIN_PHILOSOPHY_ID,
  createUsageDraft,
  DASHBEAR_USAGE_CAT_ID,
  formatBytes,
  getEntrySourceKind,
  getSourceLabel,
  isDashbearUsageCategory,
  type EntryDraft,
} from "./model.js";

interface UsageStandardsViewProps {
  coreData: GuidanceAdminPayload | null;
  coreCategories: GuidanceCategoryView[];
  coreEntries: GuidanceEntryView[];
  selectedEntryId: string;
  onSelectEntryId: (id: string) => void;
  entryBody: string;
  entryLoading: boolean;
  instructions: GuidanceInstructionRule[];
  instructionsLoading: boolean;
  instructionsError?: string;
  l4Rules: CustomL4Rule[];
  externalDraft: EntryDraft | null;
  externalDraftSeq: number;
  startInEditSeq: number;
  onClearExternalDraft: () => void;
  onLaunchDraft: (draft: EntryDraft) => void;
  onSaveEntry: (payload: GuidanceSaveEntryInput) => Promise<GuidanceEntryView | null>;
  onResetEntry: (entryId: string) => Promise<void>;
  onSaveInstructions: (items: GuidanceInstructionRule[]) => Promise<void>;
  onResetInstructions: () => Promise<void>;
  onPromoteToL3: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onBindToL4: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const UsageStandardsView: React.FC<UsageStandardsViewProps> = ({
  coreData,
  coreCategories,
  coreEntries,
  selectedEntryId,
  onSelectEntryId,
  entryBody,
  entryLoading,
  instructions,
  instructionsLoading,
  instructionsError,
  l4Rules,
  externalDraft,
  externalDraftSeq,
  startInEditSeq,
  onClearExternalDraft,
  onLaunchDraft,
  onSaveEntry,
  onResetEntry,
  onSaveInstructions,
  onResetInstructions,
  onPromoteToL3,
  onBindToL4,
  onToast,
}) => {
  const [subMode, setSubMode] = useState<"entries" | "l3">("entries");
  const [searchQuery, setSearchQuery] = useState("");
  const [showDisabled, setShowDisabled] = useState(false);

  const usageCatId = useMemo(
    () => coreCategories.find(isDashbearUsageCategory)?.id ?? DASHBEAR_USAGE_CAT_ID,
    [coreCategories],
  );

  const usageEntries = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    const list = coreEntries.filter(
      e =>
        e.id === BUILTIN_PHILOSOPHY_ID ||
        e.categoryId === usageCatId ||
        e.categorySlug === "dashbear_usage",
    );
    const filtered = needle
      ? list.filter(e =>
          `${e.title} ${e.summary} ${e.slug} ${(e.triggers ?? []).join(" ")}`
            .toLowerCase()
            .includes(needle),
        )
      : list;
    filtered.sort((a, b) => {
      if (a.id === BUILTIN_PHILOSOPHY_ID) return -1;
      if (b.id === BUILTIN_PHILOSOPHY_ID) return 1;
      return a.title.localeCompare(b.title, "zh-CN");
    });
    return filtered;
  }, [coreEntries, usageCatId, searchQuery]);

  const activeUsage = useMemo(() => usageEntries.filter(e => e.status === "active"), [usageEntries]);
  const disabledUsage = useMemo(() => usageEntries.filter(e => e.status !== "active"), [usageEntries]);

  const selectedEntry = useMemo(
    () => usageEntries.find(e => e.id === selectedEntryId) ?? activeUsage[0] ?? null,
    [usageEntries, selectedEntryId, activeUsage],
  );

  const activeL3Count = instructions.filter(r => r.enabled).length;

  return (
    <div className="db-g-tab-shell" data-testid="guidance-usage-view">
      {/* Sub-navigation bar: Standards Entries vs L3 Guardrails */}
      <div className="db-g-subbar">
        <div className="db-seg" role="tablist" aria-label="DashBear 规范子视图">
          <button
            type="button"
            className={subMode === "entries" ? "is-active" : ""}
            onClick={() => setSubMode("entries")}
          >
            规范文档（{activeUsage.length}）
          </button>
          <button
            type="button"
            className={subMode === "l3" ? "is-active" : ""}
            data-testid="usage-subtab-l3"
            onClick={() => setSubMode("l3")}
          >
            L3 行为红线管理（{activeL3Count} 条生效）
          </button>
        </div>

        {subMode === "entries" && (
          <div className="db-toolbar-group">
            <button
              type="button"
              className="db-btn"
              onClick={() => onLaunchDraft(createUsageDraft(usageCatId))}
            >
              + 新建规范条目
            </button>
          </div>
        )}
      </div>

      {subMode === "l3" ? (
        <div className="db-g-scroll-pane">
          <L3InstructionsPanel
            items={instructions}
            loading={instructionsLoading}
            error={instructionsError}
            onSaveItems={onSaveInstructions}
            onResetAll={onResetInstructions}
          />
        </div>
      ) : (
        <div className="db-split db-g-workbench">
          <aside className="db-split-left db-g-sidebar">
            <div className="db-g-sidebar-top">
              <div className="db-g-search-wrap">
                <span className="db-g-search-icon"><SearchIcon size={13} /></span>
                <input
                  type="text"
                  className="db-g-search-input"
                  placeholder="搜索 DashBear 规范…"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="db-g-search-clear"
                    onClick={() => setSearchQuery("")}
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="db-g-sidebar-head-row">
                <span className="db-g-sidebar-stat">
                  核心总纲 {coreData?.philosophy ? formatBytes(coreData.philosophy) : "—"} · 共 {activeUsage.length} 条
                </span>
              </div>
            </div>

            <div className="db-list-scroll db-g-tree-scroll">
              {activeUsage.map(entry => {
                const srcKind = getEntrySourceKind(entry);
                const isSelected = !externalDraft && selectedEntry?.id === entry.id;
                const isPhil = entry.id === BUILTIN_PHILOSOPHY_ID;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`db-g-card-item ${isSelected ? "is-active" : ""} ${isPhil ? "is-primary-card" : ""}`}
                    onClick={() => {
                      onClearExternalDraft();
                      onSelectEntryId(entry.id);
                    }}
                  >
                    <div className="db-g-card-item-head">
                      <span className="db-g-card-item-title">
                        <FileTextIcon size={13} />
                        <span>{entry.title}</span>
                      </span>
                      <span className={`db-g-src-tag is-${srcKind}`}>{getSourceLabel(srcKind)}</span>
                    </div>
                    <div className="db-g-card-item-meta">
                      {isPhil ? (
                        <span className="db-g-mini-pill is-always">开局 100% 直达</span>
                      ) : (
                        <span className="db-g-mini-pill">专题规范</span>
                      )}
                      <span className="db-v-node-slug">{entry.slug}</span>
                    </div>
                    {entry.summary && <div className="db-g-card-item-desc">{entry.summary}</div>}
                  </button>
                );
              })}

              {disabledUsage.length > 0 && (
                <div className="db-g-section is-disabled-section">
                  <button
                    type="button"
                    className="db-g-disabled-toggle"
                    onClick={() => setShowDisabled(prev => !prev)}
                  >
                    <span>已停用规范</span>
                    <span className="db-g-cat-count">{disabledUsage.length}</span>
                  </button>
                  {showDisabled &&
                    disabledUsage.map(entry => (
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
              emptyTitle="选择一条 DashBear 规范"
              emptyHint="你可以在这里自由覆写行动总纲、汇报指南、解释质量标准、补丁与归档规范，或随时一键恢复出厂默认。"
            />
          </main>
        </div>
      )}
    </div>
  );
};
