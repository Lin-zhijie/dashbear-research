import React, { memo, useEffect, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, FileIcon, FileTextIcon, FolderIcon } from "../icons.js";
import { remember } from "../task-requests.js";
import { followDirectory } from "./live-directory.js";
import type { TopicFileEntry } from "../types.js";
import type { FileEditors } from "./file-editors.js";

function normalizeTreePath(raw: string): string {
  return raw.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

function isAncestorDir(dir: string, targetPath: string): boolean {
  if (!dir || !targetPath) return false;
  return normalizeTreePath(targetPath).startsWith(normalizeTreePath(dir));
}

function isSameTreePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || normalizeTreePath(a) === normalizeTreePath(b);
}

interface TreeProps {
  topicId: string;
  visible: boolean;
  token: number;
  group: FileEditors;
  active: string;
  revealSeq?: number;
  open: (path: string, permanent: boolean) => void;
  title: string;
}
interface BranchProps extends TreeProps {
  showInternal: boolean;
  folders: Map<string, TopicFileEntry[]>;
  directory: string;
  depth: number;
  filter: string;
  revealKey: string;
}

const pageSize = 120;
function Folder({ entry, ...props }: BranchProps & { entry: TopicFileEntry }) {
  const { directory, group, depth, active, revealSeq } = props;
  const [expanded, setExpanded] = useState(
    () => group.expanded.has(directory) || isAncestorDir(directory, active),
  );
  const toggle = (next: boolean) => {
    if (next) group.expanded.add(directory);
    else group.expanded.delete(directory);
    group.persist(true);
    setExpanded(next);
  };
  useEffect(() => {
    if (isAncestorDir(directory, active)) {
      group.expanded.add(directory);
      group.persist(true);
      setExpanded(true);
    }
  }, [active, directory, revealSeq, group]);
  return <>
    <button type="button" className="db-tree-row" style={{ paddingLeft: depth * 15 + 6 }}
      data-topic-file={directory.slice(0, -1)} aria-expanded={expanded} title={entry.name} onClick={() => toggle(!expanded)}>
      {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
      <FolderIcon /><span className="db-tree-label">{entry.name}</span>
    </button>
    {expanded && <Branch {...props} depth={depth + 1} />}
  </>;
}

function Branch(props: BranchProps) {
  const { topicId, visible, directory, depth, token, active, folders, filter, revealKey } = props;
  const key = JSON.stringify([topicId, directory, token]);
  const [entries, setEntries] = useState(() => folders.get(key));
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const refresh = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!visible) return;
    const request = { topicId, relativePath: directory || "." };
    const subscription = followDirectory(window.dashbear, request,
      () => window.dashbear.listTopicFiles(request),
      rows => {
        remember(folders, key, rows, 32);
        setEntries(previous => previous?.length === rows.length && previous.every((entry, i) =>
          entry.name === rows[i].name && entry.directory === rows[i].directory && entry.link === rows[i].link)
          ? previous : rows);
        setError("");
      },
      err => setError(String(err)),
    );
    refresh.current = subscription.refresh;
    return () => {
      refresh.current = null;
      subscription.dispose();
    };
  }, [visible, directory, topicId, folders, key]);

  // A new file may be inside a new folder. Check the next component at every
  // level, including the root, without rereading unrelated expanded branches.
  const target = normalizeTreePath(active);
  const prefix = normalizeTreePath(directory);
  const [child, rest] = target.startsWith(prefix) ? target.slice(prefix.length).split("/", 2) : [];
  const rows = React.useMemo(() => entries?.filter(entry => {
    if (!directory && !props.showInternal && !filter && entry.directory &&
        [".git", ".dashbear"].includes(entry.name) && !isAncestorDir(entry.name + "/", active)) return false;
    return !filter || entry.directory || entry.name.toLowerCase().includes(filter) ||
      isSameTreePath(directory + entry.name, active);
  }), [entries, filter, directory, props.showInternal, active]);
  const targetIndex = child ? rows?.findIndex(entry =>
    entry.name.toLowerCase() === child && entry.directory === (rest !== undefined)) : undefined;
  const missing = targetIndex === -1;
  useEffect(() => {
    if (visible && missing) refresh.current?.();
  }, [visible, missing, revealKey]);

  useEffect(() => setLimit(pageSize), [filter]);
  const count = Math.max(limit, (targetIndex ?? -1) + 1);
  // A ref runs when a previously absent row actually mounts. Ordinary directory
  // events leave a user's manual scroll alone.
  const revealRow = React.useCallback((row: HTMLButtonElement | null) => {
    if (row && visible) row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [visible, revealKey]);

  const style = { paddingLeft: 22 + depth * 15 };
  if (error || !rows?.length) return <div className="db-file-note" style={style}>
    {error || (!rows ? "正在读取…" : filter ? "无匹配文件" : "空目录")}
  </div>;
  return <>
    {rows.slice(0, count).map(entry => {
      const path = directory + entry.name;
      if (entry.directory) return <Folder key={path} {...props} directory={path + "/"} entry={entry} />;
      const isActive = isSameTreePath(active, path);
      return <button type="button" key={path} ref={isActive ? revealRow : undefined} aria-current={isActive ? "page" : undefined} data-topic-file={path} style={style} title={path}
        className={`db-tree-row ${isActive ? "is-active" : ""}`}
        onClick={() => props.open(path, false)} onDoubleClick={() => props.open(path, true)}>
        {/\.(md|txt|pdf)$/i.test(entry.name) ? <FileTextIcon /> : <FileIcon />}
        <span className="db-tree-label">{entry.name}</span>{entry.link && "↗"}
      </button>;
    })}
    {rows.length > count && <button type="button" className="db-tree-row" style={style}
      onClick={() => setLimit(count + pageSize)}>加载更多（剩余 {rows.length - count}）</button>}
  </>;
}

export const TopicFileTree = memo(function TopicFileTree(props: TreeProps) {
  const [showInternal, setShowInternal] = useState(false);
  const [filter, setFilter] = useState(props.group.treeFilter);
  const [expanded, setExpanded] = useState(props.group.treeOpen);
  const folders = useRef(new Map<string, TopicFileEntry[]>());
  const revealKey = `${props.topicId}|${props.active}|${props.revealSeq ?? 0}`;

  // When a file is explicitly opened/revealed, ensure the root explorer is expanded so the user sees where it lives.
  useEffect(() => {
    if (!props.visible || !props.active) return;
    props.group.treeOpen = true;
    setExpanded(true);
  }, [props.visible, props.active, props.revealSeq, props.group]);

  return <>
    <div className="db-explorer-heading">
      <button type="button" aria-expanded={expanded} onClick={() => { props.group.treeOpen = !expanded; props.group.persist(true); setExpanded(!expanded); }} title={props.title}>
        {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}<strong>{props.title}</strong>
      </button>
      <button type="button" title="全部折叠" aria-label="全部折叠" onClick={() => {
        props.group.expanded.clear();
        props.group.treeOpen = false;
        props.group.persist(true);
        setExpanded(false);
      }}>⊟</button>
    </div>
    {expanded && <>
      <input type="search" className="db-tree-search" aria-label="筛选已展开目录中的文件" placeholder="筛选已展开目录中的文件"
        value={filter} onChange={e => { props.group.treeFilter = e.target.value; props.group.persist(false); setFilter(e.target.value); }} />
      <label className="db-switch db-file-note"><input type="checkbox" checked={showInternal}
        onChange={e => setShowInternal(e.target.checked)} />显示内部目录</label>
      <div className="db-files-rows">
        <Branch key={props.topicId} {...props} folders={folders.current}
          showInternal={showInternal} directory="" depth={0} filter={filter.trim().toLowerCase()} revealKey={revealKey} />
      </div>
    </>}
  </>;
});
