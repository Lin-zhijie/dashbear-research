import React, { memo, useEffect, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, FileIcon, FileTextIcon, FolderIcon } from "../icons.js";
import { readOnVisit, remember, TaskRequests } from "../task-requests.js";
import type { TopicFileEntry } from "../types.js";
import type { FileEditors } from "./file-editors.js";

interface TreeProps {
  topicId: string;
  visible: boolean;
  token: number;
  group: FileEditors;
  active: string;
  open: (path: string, permanent: boolean) => void;
  title: string;
}
interface BranchProps extends TreeProps {
  requests: TaskRequests;
  folders: Map<string, TopicFileEntry[]>;
  directory: string;
  depth: number;
  filter: string;
}

const pageSize = 120;
function Folder({ entry, ...props }: BranchProps & { entry: TopicFileEntry }) {
  const { directory, group, depth, active } = props;
  const [expanded, setExpanded] = useState(() => group.expanded.has(directory) || active.startsWith(directory));
  const toggle = (next: boolean) => {
    if (next) group.expanded.add(directory);
    else group.expanded.delete(directory);
    setExpanded(next);
  };
  useEffect(() => {
    if (active.startsWith(directory)) toggle(true);
  }, [active, directory]);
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
  const { topicId, visible, directory, depth, token, active, requests, filter } = props;
  const key = JSON.stringify([topicId, directory, token]);
  const [entries, setEntries] = useState(() => props.folders.get(key));
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(pageSize);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    const request = { topicId, relativePath: directory || "." };
    const stop = readOnVisit(props.folders.has(key), () => {
      void requests.read(key, () => window.dashbear.listTopicFiles(request))
      .then(rows => {
        if (!live) return;
        remember(props.folders, key, rows, 32);
        setEntries(rows);
        setError("");
      })
      .catch(err => { if (live) setError(String(err)); });
    });
    return () => { live = false; stop(); };
  }, [key, visible, props.folders, requests]);
  const rows = React.useMemo(() => filter ? entries?.filter(e => e.directory || e.name.toLowerCase().includes(filter)) : entries,
    [entries, filter]);
  useEffect(() => setLimit(pageSize), [filter]);
  const style = { paddingLeft: 22 + depth * 15 };
  if (error || !rows?.length) return <div className="db-file-note" style={style}>
    {error || (!rows ? "正在读取…" : filter ? "无匹配文件" : "空目录")}
  </div>;
  return <>
    {rows.slice(0, limit).map(entry => {
      const path = directory + entry.name;
      if (entry.directory) return <Folder key={path} {...props} directory={path + "/"} entry={entry} />;
      return <button type="button" key={path} data-topic-file={path} style={style} title={path}
        className={`db-tree-row ${active === path ? "is-active" : ""}`}
        onClick={() => props.open(path, false)} onDoubleClick={() => props.open(path, true)}>
        {/\.(md|txt|pdf)$/i.test(entry.name) ? <FileTextIcon /> : <FileIcon />}
        <span className="db-tree-label">{entry.name}</span>{entry.link && "↗"}
      </button>;
    })}
    {rows.length > limit && <button type="button" className="db-tree-row" style={style}
      onClick={() => setLimit(value => value + pageSize)}>加载更多（剩余 {rows.length - limit}）</button>}
  </>;
}

export const TopicFileTree = memo(function TopicFileTree(props: TreeProps) {
  const [filter, setFilter] = useState(props.group.treeFilter);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState(props.group.treeOpen);
  const requests = useRef(new TaskRequests());
  const folders = useRef(new Map<string, TopicFileEntry[]>());
  return <>
    <div className="db-explorer-heading">
      <button type="button" aria-expanded={expanded} onClick={() => { props.group.treeOpen = !expanded; setExpanded(!expanded); }} title={props.title}>
        {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}<strong>{props.title}</strong>
      </button>
      <button type="button" title="全部折叠" aria-label="全部折叠" onClick={() => {
        props.group.expanded.clear();
        setRevision(r => r + 1);
        props.group.treeOpen = false;
        setExpanded(false);
      }}>⊟</button>
    </div>
    {expanded && <>
      <input type="search" className="db-tree-search" aria-label="筛选已展开目录中的文件" placeholder="筛选已展开目录中的文件"
        value={filter} onChange={e => { props.group.treeFilter = e.target.value; setFilter(e.target.value); }} />
      <div className="db-files-rows">
        <Branch key={props.topicId + "/" + revision} {...props} requests={requests.current} folders={folders.current}
          directory="" depth={0} filter={filter.trim().toLowerCase()} />
      </div>
    </>}
  </>;
});
