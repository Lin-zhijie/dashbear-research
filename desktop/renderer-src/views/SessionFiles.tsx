import React, { lazy, Suspense, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { TopicRecord } from "../types.js";
import { CloseIcon, FolderIcon, SidebarToggleIcon } from "../icons.js";
import type { SessionFiles } from "./file-editors.js";
import "./session-files.css";

const Files = lazy(() => import("./TopicFilesView.js").then(m => ({ default: m.TopicFilesView })));

export function FileButton({ files }: { files: SessionFiles }) {
  const open = useSyncExternalStore(files.subscribe, () => files.shown);
  return <button className="db-icon-btn wb-file-button" aria-label="会话文件" aria-expanded={open}
    title={open ? "收起会话文件" : "打开会话文件"} onClick={() => files.toggle()}>
    <FolderIcon size={17} />
  </button>;
}

export function SessionFilePane({ files, topic, refreshToken, notify }: {
  files: SessionFiles; topic: TopicRecord; refreshToken: number;
  notify: (message: string, error?: boolean) => void;
}) {
  useSyncExternalStore(files.subscribe, files.snapshot);
  const pane = useRef<HTMLElement>(null);
  const treeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = pane.current;
    if (!node) return;
    files.retainContent();
    if (!files.path) return;
    // A narrow panel can temporarily overlay the tree on explicit request.
    let narrow = false;
    const measure = () => {
      const next = node.clientWidth < 660;
      if (next && !narrow && files.tree) {
        files.tree = false;
        files.changed();
      }
      narrow = next;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [files, files.shown, files.path]);
  if (!files.shown) return null;
  const resize = (value: number) => {
    files.panelPercent = Math.max(25, Math.min(74, value));
    files.changed();
  };
  return <>
    {files.path && <div role="separator" aria-label="调整会话文件宽度" aria-orientation="vertical"
      aria-valuemin={25} aria-valuemax={74} aria-valuenow={Math.round(files.panelPercent)}
      className="db-split-resizer wb-file-resize" tabIndex={0}
      onKeyDown={e => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        resize(files.panelPercent + (e.key === "ArrowLeft" ? 4 : -4));
      }}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
        resize((rect.right - e.clientX) * 100 / rect.width);
      }} />}
    <aside ref={pane} className="wb-files" aria-label="会话文件" data-tree-only={!files.path}
      style={{ width: files.path ? files.panelPercent + "%" : "min(300px, 40%)" }}>
      <div className="wb-file-header">
        <strong>会话文件</strong>
        <span>只读</span>
        {!!files.path && <button className="db-icon-btn" title={files.tree ? "收起文件树" : "展开文件树"}
          ref={treeButton} aria-label="文件树" aria-expanded={files.tree} onClick={() => {
            files.tree = !files.tree;
            files.changed();
          }}>
          <SidebarToggleIcon />
        </button>}
        <button className="db-icon-btn" title="收起会话文件" aria-label="收起会话文件"
          onClick={() => files.toggle()}><CloseIcon /></button>
      </div>
      <Suspense fallback={<div className="db-empty">正在打开文件树…</div>}>
        <Files side={files} sideTreeButton={treeButton} path={files.path} topic={topic} visible refreshToken={refreshToken}
          onNavigate={path => files.navigate(path)} onToast={notify} />
      </Suspense>
    </aside>
  </>;
}
