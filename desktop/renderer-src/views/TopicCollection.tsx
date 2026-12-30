import { GettingStarted, type GuideProps } from "./GettingStarted.js";
import { isImeKey } from "../ime.js";
import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { BotIcon, ChevronDownIcon, FolderIcon, GridIcon, OutlineIcon, PencilIcon, PinIcon, RefreshIcon, SearchIcon } from "../icons.js";
import { globalViewTitles, type TopicRecord } from "../types.js";
import {
  moveTopic, pinnedFirst, reorderVisible, saveCategory, toggleCategoryPin, topicResults, UNCATEGORIZED,
  type TopicBrowseSession, type TopicCategory, type TopicEntry, type TopicLibrary,
} from "../topic-library.js";
import { TopicCategoryDialog, type CategoryDraft } from "./TopicCategoryDialog.js";
import { TopicRenameDialog } from "./TopicRenameDialog.js";
import { useTopicReorder } from "./useTopicReorder.js";
import "./topic-collection.css";

export interface TopicCollectionProps {
  guide?: GuideProps;
  entries: TopicEntry[];
  library: TopicLibrary;
  session: TopicBrowseSession;
  readFailed: boolean;
  pinnedTopicIds: string[];
  openTabIds: string[];
  onLibraryChange: (library: TopicLibrary) => void;
  onOpenTopic: (topicId: string) => void;
  onRenameTopic: (topic: TopicRecord, title: string) => Promise<void>;
  onTogglePin: (topicId: string) => void;
  onRefresh: () => void;
  onOpenMcp: () => void;
}

const NEW_CATEGORY = "+";
const VISIBLE_CATEGORIES = 5;
const colors = ["var(--blue)", "var(--green)", "var(--purple)", "var(--amber)"];
const reorderHint = "拖动排序，或按 Alt + ↑ / ↓。置顶项单独排序。";

export function TopicCollection({
  guide, entries, library, session, readFailed, pinnedTopicIds, openTabIds, onLibraryChange, onOpenTopic,
  onTogglePin, onRefresh, onOpenMcp, onCreate, onCreateWithAi, onRenameTopic,
}: TopicCollectionProps & {
  onCreate: (categoryId: string) => void;
  onCreateWithAi?: (categoryId: string) => void;
}) {
  const { categories, sort, view } = library;
  const page = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(session.query);
  const [filter, setFilter] = useState(session.filter);
  const [editing, setEditing] = useState<CategoryDraft | null>(null);
  const [renaming, setRenaming] = useState<TopicRecord | null>(null);
  const current = categories.find(c => c.id === filter);
  const { counts, total, visible } = useMemo(() => topicResults(entries, query, filter), [entries, query, filter]);
  const opened = useMemo(() => new Set(openTabIds), [openTabIds]);
  const pinned = useMemo(() => new Set(pinnedTopicIds), [pinnedTopicIds]);
  // 兼容最初按数组位置配色的分类。移动或删除分类时，其他分类的颜色保持不变。
  const colored = useMemo(() => categories.map((c, i) => ({ ...c, colorIndex: c.colorIndex ?? i })), [categories]);
  const palette = useMemo(() => new Map(colored.map(c => [c.id, colors[c.colorIndex % colors.length]])), [colored]);
  const isList = view === "list";

  // 进入课题会卸载此页。只保留查找现场，不在每次滚动时触发壳层渲染或写磁盘。
  useLayoutEffect(() => {
    const node = page.current!;
    node.scrollTop = session.scrollTop;
    return () => { session.scrollTop = node.scrollTop; };
  }, [session]);
  useLayoutEffect(() => {
    if (guide) page.current?.scrollTo({ top: 0 });
  }, [!!guide]);
  useLayoutEffect(() => {
    session.query = query;
    session.filter = filter;
  }, [query, filter, session]);

  function finishEdit(next: TopicCategory[], id: string | null) {
    onLibraryChange({ ...library, categories: next });
    setEditing(null);
    setFilter(id);
    setQuery("");
    page.current?.scrollTo(0, 0);
  }
  function assign(topicId: string, categoryId: string) {
    if (categoryId === NEW_CATEGORY) setEditing({ initialTopicId: topicId });
    else onLibraryChange({ ...library, categories: moveTopic(categories, topicId, categoryId) });
  }
  function dot(id: string) {
    return <span className="db-category-dot" aria-hidden="true" style={{ backgroundColor: palette.get(id) }} />;
  }
  function filterButton(id: string | null, name: string) {
    return (
      <button type="button" className="db-category-tab" aria-pressed={filter === id}
        {...(id ? categoryDrag.handle(id) : {})}
        title={id ? name + "\n" + reorderHint : name} onClick={() => setFilter(id)}>
        {id !== null && dot(id)}<span>{name}</span>
        <small>{id === null ? total : counts.get(id) ?? 0}</small>
      </button>
    );
  }
  const orderedCategories = useMemo(() => pinnedFirst(categories), [categories]);
  const tabs = orderedCategories.slice(0, VISIBLE_CATEGORIES);
  if (current && !tabs.includes(current)) tabs[tabs.length - 1] = current;
  const more = orderedCategories.filter(c => !tabs.includes(c));
  const categoryOptions = useMemo(() => orderedCategories.map(c =>
    <option key={c.id} value={c.id}>{c.name}</option>), [orderedCategories]);
  const visibleTabs = tabs.map(c => c.id);
  const pinnedTabs = new Set(categories.filter(c => c.pinned).map(c => c.id));
  const categoryDrag = useTopicReorder(visibleTabs, pinnedTabs, (from, to) => {
    const next = reorderVisible(colored, c => c.id, categories.map(c => c.id), pinnedTabs, from, to);
    onLibraryChange({ ...library, categories: next });
  });
  const visibleIds = visible.map(e => e.topic.id);
  const topicDrag = useTopicReorder(visibleIds, pinned, (from, to) => {
    const order = reorderVisible(entries, e => e.topic.id, visibleIds, pinned, from, to);
    onLibraryChange({ ...library, sort: "manual", manualOrder: order.map(e => e.topic.id) });
  });
  const empty = !entries.length && filter === null && !query.trim();
  const filterLabel = current?.name ?? "未分类";

  return (
    <div className="db-page-scroll db-topic-library" ref={page} data-testid="all-topics-page">
      {guide && <GettingStarted {...guide} manual={() => onCreate(UNCATEGORIZED)}
        withAi={onCreateWithAi && (() => onCreateWithAi(UNCATEGORIZED))} />}
      {!empty && <div className="db-page-header">
        <div className="db-library-title">
          <h1>全部课题</h1>
          <span>{entries.length} 个课题{opened.size > 0 && " · 已打开 " + opened.size}{pinned.size > 0 && " · 已置顶 " + pinned.size}</span>
        </div>
        <div className="db-library-actions">
          <button type="button" className="db-btn" onClick={() => setEditing({})}>＋ 新建分类</button>
          {onCreateWithAi && (
            <button
              type="button"
              className="db-btn db-btn-primary"
              data-testid="all-topics-ai-create"
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              onClick={() => onCreateWithAi(filter ?? UNCATEGORIZED)}
            >
              <BotIcon size={14} /> AI 建课题
            </button>
          )}
          <button
            type="button"
            className={onCreateWithAi ? "db-btn" : "db-btn db-btn-primary"}
            data-testid="all-topics-create"
            onClick={() => onCreate(filter ?? UNCATEGORIZED)}
          >
            新建课题
          </button>
          <button type="button" className="db-btn db-btn-ghost" title="刷新课题列表" aria-label="刷新课题列表" onClick={onRefresh}>
            <RefreshIcon size={15} />
          </button>
        </div>
      </div>}
      {readFailed && (
        <div className="db-library-warning" role="status">
          未能读取完整课题列表。{entries.length > 0 && "已保留上次结果。"}
          <button type="button" className="db-btn db-btn-ghost" onClick={onRefresh}>重试</button>
        </div>
      )}
      {!empty && <>
      <nav className="db-category-tabs" aria-label="筛选课题分类">
        {filterButton(null, "全部")}
        {tabs.map(c => (
          <div className="db-category-slot" key={c.id} {...categoryDrag.dropZone(c.id)}>
            {filterButton(c.id, c.name)}
            <button className="db-category-pin" type="button" aria-pressed={!!c.pinned}
              aria-label={(c.pinned ? "取消置顶分类 " : "置顶分类 ") + c.name}
              title={c.pinned ? "取消置顶分类" : "置顶分类"}
              onClick={() => onLibraryChange({ ...library, categories: toggleCategoryPin(categories, c.id) })}>
              <PinIcon size={13} />
            </button>
          </div>
        ))}
        {filterButton(UNCATEGORIZED, "未分类")}
        {more.length > 0 && (
          <select aria-label="更多分类" className="db-select db-category-more" value=""
            onChange={e => setFilter(e.target.value)}>
            <option disabled value="">更多 ({more.length})</option>
            {more.map(c => <option key={c.id} value={c.id}>{c.pinned && "已置顶 · "}{c.name} ({counts.get(c.id) ?? 0})</option>)}
          </select>
        )}
      </nav>
      <div className="db-library-tools">
        <label className="db-library-search">
          <SearchIcon size={15} />
          <input className="db-input" type="search" data-testid="all-topics-search" aria-label="搜索课题"
            value={query} onChange={e => setQuery(e.target.value)}
            placeholder={filter === null ? "搜索名称、分类、目标或路径…" : "在「" + filterLabel + "」中搜索…"}
            onKeyDown={e => {
              if (e.key === "Enter" && !isImeKey(e) && visible.length) onOpenTopic(visible[0].topic.id);
            }} />
        </label>
        {query.trim() && <span role="status">找到 {visible.length} 个</span>}
        <div className="db-library-actions">
          {current && <button type="button" className="db-btn db-btn-ghost"
            onClick={() => setEditing({ category: current })}>编辑分类</button>}
          <select className="db-select db-library-sort" aria-label="课题排序" title="置顶课题优先"
            value={sort} onChange={e => {
              const next = e.target.value;
              if (next === "manual" && !library.manualOrder) {
                onLibraryChange({ ...library, sort: next, manualOrder: entries.map(e => e.topic.id) });
              } else if (next === "name" || next === "manual" || next === "default") {
                onLibraryChange({ ...library, sort: next });
              }
            }}>
            <option value="default">默认排序</option>
            <option value="name">名称排序</option>
            <option value="manual">手动排序</option>
          </select>
          <div className="db-seg db-library-view" role="group" aria-label="课题视图">
            <button type="button" className={isList ? "is-active" : ""} aria-pressed={isList} onClick={() => onLibraryChange({ ...library, view: "list" })}>
              <OutlineIcon />列表
            </button>
            <button type="button" className={!isList ? "is-active" : ""} aria-pressed={!isList} onClick={() => onLibraryChange({ ...library, view: "grid" })}>
              <GridIcon />卡片
            </button>
          </div>
        </div>
      </div>
      </>}
      {empty ? (
        !guide && !readFailed && <div className="db-empty" data-testid="empty-no-topics">
          <strong>欢迎使用 DashBear 科研工作台</strong>
          <span>选择已有项目文件夹新建课题。工作台会自动发现本机 CLI。</span>
          <div className="db-library-actions">
            {onCreateWithAi && (
              <button
                type="button"
                className="db-btn"
                data-testid="empty-ai-create-topic"
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                onClick={() => onCreateWithAi(UNCATEGORIZED)}
              >
                <BotIcon size={14} /> AI 帮忙建课题
              </button>
            )}
            <button
              type="button"
              className="db-btn db-btn-primary"
              data-testid="empty-create-topic"
              onClick={() => onCreate(UNCATEGORIZED)}
            >
              选择已有文件夹
            </button>
            <button type="button" className="db-btn" onClick={onOpenMcp}>{globalViewTitles.mcp}</button>
          </div>
        </div>
      ) : !visible.length ? (
        <div className="db-empty" data-testid="all-topics-no-match">
          <span>{query.trim() ? "没有匹配的课题。" : current ? "这个分类还没有课题。" : "暂无未分类课题。"}</span>
          {total > 0 && query.trim() ?
            <button className="db-btn" type="button" onClick={() => setFilter(null)}>查看全部 {total} 个匹配项</button>
          : query.trim() ?
            <button className="db-btn" type="button" onClick={() => setQuery("")}>清空搜索</button>
          : current ?
            <button className="db-btn" type="button" onClick={() => setEditing({ category: current })}>选择要加入的课题</button>
          : <button className="db-btn" type="button" onClick={() => setFilter(null)}>查看全部课题</button>}
        </div>
      ) : (
        <div className={isList ? "db-all-topics-list" : "db-all-topics-grid"} data-testid="all-topics-list">
          {isList && <div className="db-topic-columns" aria-hidden="true">
            <span>课题名称</span><span>分类</span><span className="db-topic-directory">工作目录</span>
          </div>}
          {visible.map(({ topic, category }) => {
            const { id, title, goal, workspaceRoot, activity } = topic;
            const when = activity?.latest ?? topic.updatedAt;
            const categoryId = category?.id ?? UNCATEGORIZED;
            const isPinned = pinned.has(id);
            const folder = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot;
            return (
              <div key={id} className="db-topic-card" data-topic-card={id} {...topicDrag.dropZone(id)}>
                <button type="button" className="db-topic-card-main" data-open-topic={id}
                  {...topicDrag.handle(id)} onClick={() => onOpenTopic(id)}
                  onKeyDownCapture={e => {
                    if (e.key === "F2") { e.preventDefault(); setRenaming(topic); }
                  }}
                  title={[title, goal, reorderHint].filter(Boolean).join("\n")}>
                  <span className="db-topic-card-title">
                    <svg className="db-topic-grip" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M6 3h0m4 0h0M6 8h0m4 0h0M6 13h0m4 0h0" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
                    </svg>
                    <FolderIcon /><span className="db-topic-name">{title}</span>
                    {opened.has(id) && <span className="db-topic-opened">已打开</span>}
                  </span>
                  {(goal || !isList) && <span className="db-topic-card-goal">{goal}</span>}
                  {when && <span className="db-topic-activity">
                    {activity && <span>任务 {activity.total} · 近 7 天有活动 {activity.recent}</span>}
                    <time dateTime={when} title={new Date(when).toLocaleString()}>{activity ? "任务" : "课题"}更新 {new Date(when).toLocaleDateString()}</time>
                  </span>}
                </button>
                <label className="db-topic-assignment" title={"更改分类 · " + (category?.name ?? "未分类")}>
                  {dot(categoryId)}<span>{category?.name ?? "未分类"}</span><ChevronDownIcon size={12} />
                  <select value={categoryId} aria-label={"更改分类 · " + title} onChange={e => assign(id, e.target.value)}>
                    {categoryOptions}
                    <option value={UNCATEGORIZED}>未分类</option>
                    {!category && <option value={NEW_CATEGORY}>＋ 新建分类</option>}
                  </select>
                </label>
                <button type="button" className="db-topic-directory" title={workspaceRoot} onClick={() => onOpenTopic(id)}>
                  <bdi dir="ltr">{isList ? workspaceRoot : folder}</bdi>
                </button>
                <div className="db-topic-card-actions">
                  <button type="button" data-rename-topic={id} aria-label={"重命名课题 " + title}
                    title="重命名课题 (F2)" aria-keyshortcuts="F2" onClick={() => setRenaming(topic)}><PencilIcon /></button>
                  <button type="button" className="db-topic-card-pin" data-pin-topic={id} aria-pressed={isPinned}
                    title={isPinned ? "取消置顶" : "置顶课题"} aria-label={(isPinned ? "取消置顶 " : "置顶 ") + title}
                    onClick={() => onTogglePin(id)}><PinIcon /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {renaming && <TopicRenameDialog topic={renaming} latest={entries.find(e => e.topic.id === renaming.id)?.topic}
        onReview={setRenaming} onClose={() => setRenaming(null)} onRename={onRenameTopic} onRefresh={onRefresh} />}
      {editing && <TopicCategoryDialog {...editing} entries={entries} categories={categories}
        onClose={() => setEditing(null)}
        onSave={category => finishEdit(saveCategory(categories, category), category.id)}
        onDelete={id => finishEdit(colored.filter(c => c.id !== id), null)} />}
    </div>
  );
}
