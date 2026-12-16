import React, { useEffect, useMemo, useRef, useState } from "react";
import type { PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  FolderIcon,
} from "../icons.js";
import { renderMarkdown } from "../markdown.js";
import type { GuidanceSubRoute } from "../navigation-history.js";

interface Props {
  navRequest?: { seq: number; sub?: GuidanceSubRoute } | null;
  onNavChange?: (sub: GuidanceSubRoute, mode: "push" | "replace") => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const GuidanceView: React.FC<Props> = ({ navRequest, onNavChange, onToast }) => {
  const [scopeTab, setScopeTab] = useState<"core" | "plugins">("core");
  const lastNavSeqRef = useRef(0);

  // Core guidance state
  const [coreData, setCoreData] = useState<any>(null);
  const [selectedCoreId, setSelectedCoreId] = useState<string>("__philosophy__");
  const [coreEntryBody, setCoreEntryBody] = useState<string>("");
  const [coreEntryLoading, setCoreEntryLoading] = useState(false);
  const [collapsedCoreCats, setCollapsedCoreCats] = useState<Set<string>>(() => new Set());
  const coreBodyCacheRef = useRef<Map<string, string>>(new Map());

  // Raw modal & New entry modal
  const [rawOpen, setRawOpen] = useState(false);
  const [rawOutput, setRawOutput] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [newCategoryId, setNewCategoryId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newContent, setNewContent] = useState("");

  // Plugin guidance state
  const [pluginSnapshots, setPluginSnapshots] = useState<PluginGuidanceSnapshot[]>([]);
  const [activePluginId, setActivePluginId] = useState<string>("");
  const [selectedPluginItem, setSelectedPluginItem] = useState<string>("__bootstrap__");
  const [collapsedPluginCats, setCollapsedPluginCats] = useState<Set<string>>(() => new Set());

  const loadCore = async () => {
    try {
      const res = await window.dashbear.listGuidance();
      setCoreData(res);
      if (res?.categories?.[0]?.id && !newCategoryId) {
        setNewCategoryId(res.categories[0].id);
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const loadPluginGuidance = async () => {
    try {
      const snaps = await window.dashbear.listPluginGuidance();
      setPluginSnapshots(Array.isArray(snaps) ? snaps : []);
      if (snaps?.[0]?.pluginId && !activePluginId) {
        setActivePluginId(snaps[0].pluginId);
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  useEffect(() => {
    void loadCore();
    void loadPluginGuidance();
  }, []);

  useEffect(() => {
    if (!navRequest || navRequest.seq === lastNavSeqRef.current) return;
    lastNavSeqRef.current = navRequest.seq;
    const sub = navRequest.sub;
    if (!sub) return;
    if (sub.scopeTab) {
      setScopeTab(sub.scopeTab);
      if (sub.scopeTab === "plugins") void loadPluginGuidance();
    }
    if (sub.coreId) setSelectedCoreId(sub.coreId);
    if (sub.pluginId) setActivePluginId(sub.pluginId);
    if (sub.pluginItem) setSelectedPluginItem(sub.pluginItem);
  }, [navRequest]);

  const coreCategories: any[] = useMemo(
    () => (Array.isArray(coreData?.categories) ? coreData.categories : []),
    [coreData],
  );

  const coreEntries: any[] = useMemo(() => {
    if (!coreData) return [];
    const fromCats = Array.isArray(coreData.categories)
      ? coreData.categories.flatMap((c: any) => (Array.isArray(c.entries) ? c.entries : []))
      : [];
    if (fromCats.length > 0) return fromCats;
    if (Array.isArray(coreData.entryIndex)) return coreData.entryIndex;
    return [];
  }, [coreData]);

  // Group core entries cleanly by category
  const groupedCore = useMemo(() => {
    const byCat = new Map<string, { id: string; title: string; entries: any[] }>();
    for (const cat of coreCategories) {
      byCat.set(cat.id, { id: cat.id, title: cat.title || cat.id, entries: [] });
    }
    for (const entry of coreEntries) {
      const cid = entry.categoryId || "uncategorized";
      if (!byCat.has(cid)) {
        byCat.set(cid, { id: cid, title: cid, entries: [] });
      }
      byCat.get(cid)!.entries.push(entry);
    }
    return [...byCat.values()].filter(g => g.entries.length > 0);
  }, [coreCategories, coreEntries]);

  const selectedCoreEntryMeta = useMemo(
    () => coreEntries.find(e => e.id === selectedCoreId) ?? null,
    [coreEntries, selectedCoreId],
  );

  // Fetch FULL Markdown content when clicking a core entry (fixes summary-only display!)
  useEffect(() => {
    if (!coreData) return;
    if (selectedCoreId === "__philosophy__") {
      const instr = Array.isArray(coreData.instructions)
        ? coreData.instructions.map((l: string) => `- ${l}`).join("\n")
        : String(coreData.instructions ?? "");
      setCoreEntryBody(`${coreData.philosophy ?? ""}${instr ? `\n\n---\n\n## 运行与边界\n\n${instr}` : ""}`.trim());
      setCoreEntryLoading(false);
      return;
    }

    const meta = coreEntries.find(e => e.id === selectedCoreId);
    if (typeof meta?.content === "string" && meta.content.trim().length > 0) {
      setCoreEntryBody(meta.content);
      setCoreEntryLoading(false);
      return;
    }

    const cached = coreBodyCacheRef.current.get(selectedCoreId);
    if (cached) {
      setCoreEntryBody(cached);
      setCoreEntryLoading(false);
      return;
    }

    let alive = true;
    setCoreEntryLoading(true);
    void window.dashbear
      .getGuidanceRaw({ category: "entry", entryId: selectedCoreId })
      .then(res => {
        if (!alive) return;
        const body = res?.entry?.content || meta?.summary || "暂无正文内容。";
        coreBodyCacheRef.current.set(selectedCoreId, body);
        setCoreEntryBody(body);
      })
      .catch(err => {
        if (alive) {
          setCoreEntryBody(meta?.summary || `读取经验正文失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })
      .finally(() => {
        if (alive) setCoreEntryLoading(false);
      });
    return () => { alive = false; };
  }, [coreData, coreEntries, selectedCoreId]);

  const activePluginSnap = useMemo(
    () => pluginSnapshots.find(s => s.pluginId === activePluginId) ?? pluginSnapshots[0] ?? null,
    [pluginSnapshots, activePluginId],
  );

  const groupedPlugin = useMemo(() => {
    if (!activePluginSnap) return [];
    const byCat = new Map<string, { id: string; title: string; entries: typeof activePluginSnap.entries[number][] }>();
    for (const cat of activePluginSnap.categories) {
      byCat.set(cat.id, { id: cat.id, title: cat.title || cat.id, entries: [] });
    }
    for (const entry of activePluginSnap.entries) {
      const cid = entry.categoryId || "general";
      if (!byCat.has(cid)) byCat.set(cid, { id: cid, title: cid, entries: [] });
      byCat.get(cid)!.entries.push(entry);
    }
    return [...byCat.values()].filter(g => g.entries.length > 0);
  }, [activePluginSnap]);

  const activePluginEntry = useMemo(
    () => activePluginSnap?.entries.find(e => e.id === selectedPluginItem) ?? null,
    [activePluginSnap, selectedPluginItem],
  );

  const activePluginMarkdown = useMemo(() => {
    if (!activePluginSnap) return "";
    if (selectedPluginItem === "__bootstrap__") {
      const instr = Array.isArray(activePluginSnap.instructions)
        ? activePluginSnap.instructions.map(line => `- ${line}`).join("\n")
        : String(activePluginSnap.instructions ?? "");
      return `${activePluginSnap.philosophy}\n\n---\n\n## 运行与边界说明\n\n${instr}`;
    }
    return activePluginEntry?.content ?? "";
  }, [activePluginSnap, selectedPluginItem, activePluginEntry]);

  const handleSaveNewEntry = async () => {
    if (!newCategoryId || !newTitle.trim() || !newContent.trim()) {
      onToast("请填写分类、标题与经验内容", true);
      return;
    }
    try {
      await window.dashbear.saveGuidanceEntry({
        categoryId: newCategoryId,
        title: newTitle.trim(),
        summary: newSummary.trim() || newTitle.trim(),
        content: newContent.trim(),
      });
      setNewOpen(false);
      setNewTitle("");
      setNewSummary("");
      setNewContent("");
      coreBodyCacheRef.current.clear();
      onToast("已保存主干经验条目");
      await loadCore();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const handleInspectRaw = async () => {
    try {
      const res = await window.dashbear.getGuidanceRaw({ category: "bootstrap" });
      setRawOutput(JSON.stringify(res, null, 2));
      setRawOpen(true);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  return (
    <div className="db-page-fixed" data-testid="view-guidance">
      <div className="db-toolbar">
        <div className="db-seg" role="tablist">
          <button
            type="button"
            className={scopeTab === "core" ? "is-active" : ""}
            data-guidance-tab="core"
            onClick={() => {
              setScopeTab("core");
              onNavChange?.({ scopeTab: "core", coreId: selectedCoreId }, "push");
            }}
          >
            主干通用经验
          </button>
          <button
            type="button"
            className={scopeTab === "plugins" ? "is-active" : ""}
            data-guidance-tab="plugins"
            onClick={() => {
              setScopeTab("plugins");
              void loadPluginGuidance();
              onNavChange?.(
                { scopeTab: "plugins", pluginId: activePluginId || undefined, pluginItem: selectedPluginItem },
                "push",
              );
            }}
          >
            插件领域经验 ({pluginSnapshots.length})
          </button>
        </div>

        {scopeTab === "core" && (
          <div className="db-toolbar-group">
            <button type="button" className="db-btn" onClick={() => void handleInspectRaw()}>
              查看 Bootstrap 原始返回
            </button>
            <button type="button" className="db-btn db-btn-primary" onClick={() => setNewOpen(true)}>
              新增经验条目
            </button>
          </div>
        )}
      </div>

      {scopeTab === "core" ? (
        <div className="db-split">
          <div className="db-split-left" style={{ width: 276 }}>
            <div className="db-list-scroll" data-testid="core-guidance-tree">
              <button
                type="button"
                className={`db-guide-entry-row ${selectedCoreId === "__philosophy__" ? "is-active" : ""}`}
                style={{ paddingLeft: 10, fontWeight: 560 }}
                onClick={() => {
                  setSelectedCoreId("__philosophy__");
                  onNavChange?.({ scopeTab: "core", coreId: "__philosophy__" }, "push");
                }}
              >
                <span className="db-nav-icon"><FileTextIcon size={14} /></span>
                <span className="db-tree-label">主干科研设计哲学（Bootstrap）</span>
              </button>

              {groupedCore.map(group => {
                const collapsed = collapsedCoreCats.has(group.id);
                return (
                  <div key={group.id}>
                    <button
                      type="button"
                      className="db-guide-cat-header"
                      onClick={() => {
                        setCollapsedCoreCats(prev => {
                          const next = new Set(prev);
                          if (next.has(group.id)) next.delete(group.id);
                          else next.add(group.id);
                          return next;
                        });
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span className="db-nav-icon" style={{ width: 13 }}>
                          {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                        </span>
                        <span className="db-nav-icon"><FolderIcon size={14} /></span>
                        <span className="db-tree-label">{group.title}</span>
                      </span>
                      <span className="db-nav-badge">{group.entries.length}</span>
                    </button>

                    {!collapsed && group.entries.map(entry => (
                      <button
                        key={entry.id}
                        type="button"
                        className={`db-guide-entry-row ${selectedCoreId === entry.id ? "is-active" : ""}`}
                        onClick={() => {
                          setSelectedCoreId(entry.id);
                          onNavChange?.({ scopeTab: "core", coreId: entry.id }, "push");
                        }}
                        title={entry.title}
                      >
                        <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                        <span className="db-tree-label">{entry.title}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="db-split-right">
            <div className="db-reader-main">
              {selectedCoreEntryMeta && (
                <div style={{ marginBottom: 16, paddingBottom: 12, borderBottom: "1px solid var(--db-border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <h2 style={{ margin: 0, fontSize: 18 }}>{selectedCoreEntryMeta.title}</h2>
                    <span className="db-pill">{selectedCoreEntryMeta.categoryId}</span>
                  </div>
                  {selectedCoreEntryMeta.summary && (
                    <div style={{ fontSize: 13, color: "var(--db-ink-muted)", lineHeight: 1.55 }}>
                      {selectedCoreEntryMeta.summary}
                    </div>
                  )}
                </div>
              )}

              {coreEntryLoading ? (
                <div className="db-empty"><span>正在加载完整经验正文...</span></div>
              ) : (
                <div
                  className="db-prose"
                  data-testid="core-guidance-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(coreEntryBody) }}
                />
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="db-split" data-testid="plugin-guidance-pane">
          <div className="db-split-left" style={{ width: 276 }}>
            <div className="db-list-scroll" data-testid="plugin-guidance-tree">
              {pluginSnapshots.length === 0 ? (
                <div className="db-empty">
                  <strong>未启用插件</strong>
                  <span>在「插件管理」启用插件后，其独立领域经验库会展示在此。</span>
                </div>
              ) : (
                <>
                  {pluginSnapshots.length > 1 && (
                    <div style={{ padding: "4px 4px 8px" }}>
                      <select
                        className="db-select"
                        style={{ width: "100%" }}
                        value={activePluginSnap?.pluginId ?? ""}
                        onChange={e => {
                          const nextPlugin = e.target.value;
                          setActivePluginId(nextPlugin);
                          setSelectedPluginItem("__bootstrap__");
                          onNavChange?.(
                            { scopeTab: "plugins", pluginId: nextPlugin, pluginItem: "__bootstrap__" },
                            "push",
                          );
                        }}
                      >
                        {pluginSnapshots.map(s => (
                          <option key={s.pluginId} value={s.pluginId}>
                            {s.pluginTitle}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {activePluginSnap && (
                    <>
                      <button
                        type="button"
                        className={`db-guide-entry-row ${selectedPluginItem === "__bootstrap__" ? "is-active" : ""}`}
                        style={{ paddingLeft: 10, fontWeight: 560 }}
                        onClick={() => {
                          setSelectedPluginItem("__bootstrap__");
                          onNavChange?.(
                            { scopeTab: "plugins", pluginId: activePluginSnap.pluginId, pluginItem: "__bootstrap__" },
                            "push",
                          );
                        }}
                      >
                        <span className="db-nav-icon"><FileTextIcon size={14} /></span>
                        <span className="db-tree-label">{activePluginSnap.pluginTitle} · 独立 Bootstrap</span>
                      </button>

                      {groupedPlugin.map(group => {
                        const collapsed = collapsedPluginCats.has(group.id);
                        return (
                          <div key={group.id}>
                            <button
                              type="button"
                              className="db-guide-cat-header"
                              onClick={() => {
                                setCollapsedPluginCats(prev => {
                                  const next = new Set(prev);
                                  if (next.has(group.id)) next.delete(group.id);
                                  else next.add(group.id);
                                  return next;
                                });
                              }}
                            >
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                <span className="db-nav-icon" style={{ width: 13 }}>
                                  {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                                </span>
                                <span className="db-nav-icon"><FolderIcon size={14} /></span>
                                <span className="db-tree-label">{group.title}</span>
                              </span>
                              <span className="db-nav-badge">{group.entries.length}</span>
                            </button>

                            {!collapsed && group.entries.map(entry => (
                              <button
                                key={entry.id}
                                type="button"
                                className={`db-guide-entry-row ${selectedPluginItem === entry.id ? "is-active" : ""}`}
                                onClick={() => {
                                  setSelectedPluginItem(entry.id);
                                  onNavChange?.(
                                    { scopeTab: "plugins", pluginId: activePluginSnap.pluginId, pluginItem: entry.id },
                                    "push",
                                  );
                                }}
                                title={entry.title}
                              >
                                <span className="db-nav-icon"><FileTextIcon size={13} /></span>
                                <span className="db-tree-label">{entry.title}</span>
                              </button>
                            ))}
                          </div>
                        );
                      })}
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="db-split-right">
            <div className="db-reader-main">
              {activePluginEntry && (
                <div style={{ marginBottom: 16, paddingBottom: 12, borderBottom: "1px solid var(--db-border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <h2 style={{ margin: 0, fontSize: 18 }}>{activePluginEntry.title}</h2>
                    <span className="db-pill">只读 · {activePluginSnap?.bootstrapTool}</span>
                  </div>
                  {activePluginEntry.summary && (
                    <div style={{ fontSize: 13, color: "var(--db-ink-muted)", lineHeight: 1.55 }}>
                      {activePluginEntry.summary}
                    </div>
                  )}
                </div>
              )}

              {activePluginMarkdown ? (
                <div
                  className="db-prose"
                  data-testid="plugin-guidance-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(activePluginMarkdown) }}
                />
              ) : (
                <div className="db-empty"><span>请选择左侧插件经验条目。</span></div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Raw Bootstrap Modal */}
      {rawOpen && (
        <div className="db-modal-backdrop" onClick={() => setRawOpen(false)}>
          <div className="db-modal" style={{ width: 720, maxWidth: "92vw" }} onClick={e => e.stopPropagation()}>
            <div className="db-section-head">
              <h3>research_get_guidance(category="bootstrap") 原始返回</h3>
              <button type="button" className="db-btn db-btn-ghost" onClick={() => setRawOpen(false)}>关闭</button>
            </div>
            <pre className="db-code-block" style={{ maxHeight: "65vh" }}>{rawOutput}</pre>
          </div>
        </div>
      )}

      {/* New Guidance Entry Modal */}
      {newOpen && (
        <div className="db-modal-backdrop" onClick={() => setNewOpen(false)}>
          <div className="db-modal" style={{ width: 580, maxWidth: "92vw" }} onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>新增主干通用经验</h3>
            <div className="db-field">
              <label>分类</label>
              <select className="db-select" value={newCategoryId} onChange={e => setNewCategoryId(e.target.value)}>
                {(coreData?.categories ?? []).map((c: any) => (
                  <option key={c.id} value={c.id}>{c.title}（{c.id}）</option>
                ))}
              </select>
            </div>
            <div className="db-field">
              <label>标题</label>
              <input className="db-input" value={newTitle} onChange={e => setNewTitle(e.target.value)} />
            </div>
            <div className="db-field">
              <label>一句话摘要</label>
              <input className="db-input" value={newSummary} onChange={e => setNewSummary(e.target.value)} />
            </div>
            <div className="db-field">
              <label>Markdown 正文</label>
              <textarea className="db-textarea" rows={7} value={newContent} onChange={e => setNewContent(e.target.value)} />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="db-btn" onClick={() => setNewOpen(false)}>取消</button>
              <button type="button" className="db-btn db-btn-primary" onClick={() => void handleSaveNewEntry()}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
