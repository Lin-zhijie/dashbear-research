import React, { useMemo, useState } from "react";
import type { PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { FileTextIcon, SearchIcon } from "../../icons.js";
import type { PluginGuidanceSavePayload } from "../../types.js";
import { PluginEntryWorkspace, type PluginNewDraft } from "./PluginEntryWorkspace.js";
import {
  extractPluginEntryExtended,
  extractPluginSnapshotExtended,
  formatBytes,
  isPluginPlaybookEntry,
} from "./model.js";

interface PluginStandardsViewProps {
  snapshot: PluginGuidanceSnapshot;
  selectedItem: string;
  onSelectItem: (item: string) => void;
  onSavePluginEntry: (pluginId: string, payload: PluginGuidanceSavePayload) => Promise<void>;
  onResetPluginEntry: (pluginId: string, payload: { entryId?: string; isBootstrapPhilosophy?: boolean }) => Promise<void>;
  onToast: (message: string, isError?: boolean) => void;
}

export const PluginStandardsView: React.FC<PluginStandardsViewProps> = ({
  snapshot,
  selectedItem,
  onSelectItem,
  onSavePluginEntry,
  onResetPluginEntry,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<"docs" | "l3">("docs");
  const [searchQuery, setSearchQuery] = useState("");
  const [newDraft, setNewDraft] = useState<PluginNewDraft | null>(null);

  const snapExt = useMemo(() => extractPluginSnapshotExtended(snapshot), [snapshot]);

  const domainEntries = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    const list = snapshot.entries.filter(e => {
      const ext = extractPluginEntryExtended(e);
      if (!ext.builtin) return false;
      if (isPluginPlaybookEntry(e, snapshot.categories)) return false;
      return true;
    });
    if (!needle) return list;
    return list.filter(e =>
      `${e.title} ${e.summary ?? ""} ${e.slug ?? ""} ${(e.triggers ?? []).join(" ")}`
        .toLowerCase()
        .includes(needle),
    );
  }, [snapshot, searchQuery]);

  const instructions = useMemo(
    () => (Array.isArray(snapshot.instructions) ? snapshot.instructions : []),
    [snapshot.instructions],
  );

  const effectiveItem = useMemo(() => {
    if (selectedItem === "__new__" && newDraft) return "__new__";
    if (selectedItem === "__bootstrap__") return "__bootstrap__";
    if (domainEntries.some(e => e.id === selectedItem)) return selectedItem;
    return "__bootstrap__";
  }, [selectedItem, newDraft, domainEntries]);

  return (
    <div className="db-g-tab-shell" data-testid="plugin-standards-view">
      <div className="db-g-subbar">
        <div className="db-seg" role="tablist">
          <button
            type="button"
            className={subTab === "docs" ? "is-active" : ""}
            onClick={() => setSubTab("docs")}
          >
            {snapshot.pluginTitle} · 哲学与领域规范（{1 + domainEntries.length}）
          </button>
          <button
            type="button"
            className={subTab === "l3" ? "is-active" : ""}
            onClick={() => setSubTab("l3")}
          >
            L3 插件行为红线（{instructions.length}）
          </button>
        </div>
        <div className="db-toolbar-group">
          <span className="db-g-badge is-mono">{snapshot.bootstrapTool}</span>
        </div>
      </div>

      {subTab === "l3" ? (
        <div className="db-g-l3-page">
          <div className="db-g-l3-page-head">
            <div>
              <h3>{snapshot.pluginTitle} · L3 行为红线</h3>
              <p>
                以下底线规则由插件在 <code>{snapshot.bootstrapTool}</code> 中随开局直接注入，AI 每次进入该插件工作域都会 100% 收到。
              </p>
            </div>
          </div>
          <ol className="db-g-plugin-l3-list">
            {instructions.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="db-split db-g-workbench">
          <main className="db-split-content db-g-main">
            <PluginEntryWorkspace
              snapshot={snapshot}
              selectedItem={effectiveItem}
              newDraft={newDraft}
              onCancelNewDraft={() => {
                setNewDraft(null);
                onSelectItem("__bootstrap__");
              }}
              onSavePluginEntry={onSavePluginEntry}
              onResetPluginEntry={onResetPluginEntry}
              onToast={onToast}
            />
          </main>

          <aside className="db-split-index db-g-sidebar">
            <div className="db-g-sidebar-top">
              <div className="db-g-search-wrap">
                <span className="db-g-search-icon"><SearchIcon size={13} /></span>
                <input
                  type="text"
                  className="db-g-search-input"
                  placeholder="筛选插件规范与学科子包…"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
              </div>
            </div>

            <div className="db-list-scroll db-g-tree-scroll">
              <div className="db-g-group-header">
                <span>插件独立哲学</span>
              </div>
              <button
                type="button"
                className={`db-guide-entry-row db-g-entry-row ${effectiveItem === "__bootstrap__" ? "is-active" : ""}`}
                onClick={() => {
                  setNewDraft(null);
                  onSelectItem("__bootstrap__");
                }}
              >
                <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                <span className="db-tree-label">{snapshot.pluginTitle} · Bootstrap 哲学</span>
                <span className={`db-g-src-tag is-${snapExt.overriddenPhilosophy ? "overridden" : "builtin"}`}>
                  {snapExt.overriddenPhilosophy ? "已覆写" : formatBytes(snapshot.philosophy || "")}
                </span>
              </button>

              <div className="db-g-group-header" style={{ marginTop: 10 }}>
                <span>领域指南与学科子包（{domainEntries.length}）</span>
              </div>
              {domainEntries.map(entry => {
                const ext = extractPluginEntryExtended(entry);
                const srcKind = ext.overridden ? "overridden" : "builtin";
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`db-guide-entry-row db-g-entry-row ${effectiveItem === entry.id ? "is-active" : ""}`}
                    onClick={() => {
                      setNewDraft(null);
                      onSelectItem(entry.id);
                    }}
                  >
                    <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                    <span className="db-tree-label">{entry.title}</span>
                    <span className={`db-g-src-tag is-${srcKind}`}>
                      {ext.overridden ? "已覆写" : "内置"}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
