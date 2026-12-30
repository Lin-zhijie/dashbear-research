import { TopicPane, isTopicPage } from "./sessions/TopicPane.js";
import { FileButton, SessionFilePane } from "./SessionFiles.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import BotWorkbench from "./sessions/Workbench.js";
import { ToolIcon } from "./ToolIcon.js";
import { SessionMenu } from "./SessionMenu.js";
import SessionConsole from "./SessionConsole.js";
import {
  byTool,
  identity,
  latestOpen,
  visitPage,
  pageIndex,
  readPages,
  reconcilePages,
  selectionAfterRemoval,
  type Session,
  type Page,
} from "./session-pages.js";
import type { TopicRecord } from "../types.js";
import "./workbench.css";
import { ReadingAnnotations } from "../annotations/Annotations.js";
import type { Note } from "../annotations/model.js";
import { pruneSessionFiles, sessionFilesFor } from "./file-editors.js";
import { TerminalIcon } from "../icons.js";
import { toolName, message } from "./LocalTools.js";
import type { ArtifactTabItem } from "./sessions/session-pane-bus.js";

const selected = new Map<string, string>();

type SessionProps = {
  openHomeRef?: React.Ref<() => void>;
  chatJump?: { sessionId: string };
  syncPending: (rows: import("../chat-types.js").ChatSession[]) => void;
  openRun:(id:string, docPath?:string)=>void;
  openFile?:(path:string)=>void;
  openPlugin?:(item:ArtifactTabItem, sessionId?:string)=>void;
  configure: (agent: string) => void;
  topic: TopicRecord;
  active: boolean;
  stage: HTMLDivElement | null;
  sidebarCollapsed: boolean;
  archiveSlot?: HTMLDivElement | null;
  source: string;
  jump: (note: Note) => void;
  refreshToken: number;
  activate: () => void;
  notify: (message: string, error?: boolean) => void;
};

export default function Sessions({
  topic,
  active: moduleActive,
  stage, sidebarCollapsed, archiveSlot, source, jump, openRun, openFile, openPlugin, chatJump, syncPending, openHomeRef,
  refreshToken,
  activate: openModule,
  notify,
}: SessionProps) {
  const [legacy, setLegacy] = useState(false);
  const [openHomeRequest, requestHome] = useState(0);
  React.useImperativeHandle(openHomeRef, () => () => requestHome(n => n + 1), []);
  const pane = React.useContext(TopicPane);
  React.useLayoutEffect(() => {
    if (chatJump || isTopicPage(pane.module)) setLegacy(false);
  }, [chatJump, pane.module, pane.request?.seq]);
  const active = moduleActive && legacy;
  function activate() { setLegacy(true); openModule(); }
  const storageKey = "dashbear.shellPages." + topic.id;
  const [rows, setRows] = useState<Page[]>(() => readPages(localStorage.getItem(storageKey)));
  const pages = useRef(rows);
  const [id, setId] = useState(selected.get(topic.id) || "");
  const current = rows.find((p) => p.id === id && !p.archived);

  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Page>();
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; page?: Page; archive?: boolean }>();
  const dismiss = useCallback(() => setMenu(undefined), []);
  const seq = useRef(0);
  const owner = active && loaded ? current : undefined;
  const files = owner && sessionFilesFor(topic.id, identity(owner));
  const fileButton = files && <FileButton files={files} />;
  const side = files && owner && <SessionFilePane key={identity(owner)} files={files}
    topic={topic} refreshToken={refreshToken} notify={notify} />;
  const archived = rows.filter((p) => p.archived);
  const reveal = useRef(false);
  const chosenRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reveal.current) chosenRow.current?.scrollIntoView({ block: "nearest" });
    reveal.current = false;
  }, [rows, id]);

  function save(next: Page[]) {
    pages.current = next;
    pruneSessionFiles(topic.id, new Set(next.map(identity)));
    setRows(next);
    try {
      const serialized = pageIndex(next);
      if (localStorage.getItem(storageKey) !== serialized) localStorage.setItem(storageKey, serialized);
    } catch {
      notify("无法保存会话名称和归档信息，重启后可能丢失。", true);
    }
  }
  const visiting = loaded && active ? current : undefined;
  useEffect(() => {
    if (!visiting) return;
    const next = visitPage(pages.current, visiting.id, visiting.label);
    if (next !== pages.current) {
      reveal.current = true;
      save(next);
    }
  }, [topic.id, visiting?.id, visiting?.label]);

  function pick(page?: Page) {
    const next = page?.id ?? "";
    setId(next);
    selected.set(topic.id, next);
  }
  function select(page: Page) {
    if (!active) activate();
    if (page.id !== id || !active) pick(page);
  }

  async function load(prefer?: string) {
    const ticket = ++seq.current;
    setLoading(true);
    setNotice("");
    try {
      const result: Session[] = await window.dashbear.desk("list", { topic: topic.id });
      if (ticket !== seq.current) return;
      const next = reconcilePages(pages.current, result);
      save(next);
      const want = prefer || selected.get(topic.id);
      pick(next.find(p => p.id === want && !p.archived) ?? latestOpen(next));
      setLoaded(true);
    } catch (e) {
      if (ticket === seq.current) setNotice(message(e));
    } finally {
      if (ticket === seq.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (active) void load();
    else setLoaded(false);
    return () => { seq.current++; };
  }, [active, refreshToken, topic.id]);

  async function open() {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const session: Session = await window.dashbear.desk("create", { topic: topic.id, kind: "shell" });
      await load(session.id);
    } catch (e) {
      setNotice(message(e));
    } finally {
      setBusy(false);
    }
  }

  function change(page: Page, patch: Partial<Pick<Page, "archived" | "title">>) {
    const latest = pages.current.find((p) => p.id === page.id && p.label === page.label);
    if (!latest) return;
    const updated = { ...latest, ...patch };
    if (patch.title !== undefined) updated.localTitle = true;
    save(pages.current.map((p) => (p.id === page.id ? updated : p)));
    if (patch.archived === true) {
      if (page.id === id) pick(selectionAfterRemoval(pages.current, page.id));
      notify("已归档，后台进程继续运行。可在「已归档」中恢复。");
    } else if (patch.archived === false) {
      reveal.current = true;
      select(updated);
    }
  }
  async function remove(page: Page) {
    if (
      !window.confirm(
        "删除「" +
          page.title +
          "」？将关闭该窗格及其中的进程，未保存的工作可能丢失。",
      )
    )
      return;
    setBusy(true);
    try {
      await window.dashbear.desk("close", { topic: topic.id, id: page.id, label: page.label });
      const next = selectionAfterRemoval(pages.current, page.id);
      save(pages.current.filter((p) => p.id !== page.id));
      if (page.id === id) pick(next);
    } catch (e) {
      notify(message(e), true);
    } finally {
      setBusy(false);
    }
  }
  function toggleMenu(anchor: HTMLButtonElement, page: Page) {
    setMenu((m) => (m?.anchor === anchor ? undefined : { anchor, page }));
  }
  function groups(list: Page[]) {
    return byTool(list).map(([kind, items]) => (
      <section key={kind} className="wb-tool-group" aria-label={toolName(kind)}>
        <div className="wb-tool-label"><ToolIcon kind={kind} />{toolName(kind)}</div>
        {items.map(row)}
      </section>
    ));
  }
  function row(page: Page) {
    const chosen = active && page.id === id && !page.archived;
    return (
      <div
        key={page.id}
        ref={chosen ? chosenRow : undefined}
        className={"wb-page-row" + (chosen ? " is-selected" : "")}
        data-archived={page.archived}
      >
        <button
          className="wb-chat"
          aria-current={chosen ? "page" : undefined}
          disabled={busy}
          title={page.archived ? "恢复「" + page.title + "」" : page.title}
          onClick={() => (page.archived ? change(page, { archived: false }) : select(page))}
        >
          <span>{page.title}</span>
        </button>
        <button
          className="db-icon-btn wb-more"
          aria-label={page.title + " 的更多操作"}
          title="更多操作"
          aria-expanded={menu?.page?.id === page.id}
          disabled={busy || loading}
          onClick={(e) => toggleMenu(e.currentTarget, page)}
        >
          •••
        </button>
      </div>
    );
  }
  const target = menu?.page;
  const archiveOpen = menu?.archive && !target;
  return (
    <>
      <ReadingAnnotations
        topic={topic.id} active={moduleActive} source={active && current ? current.title : source}
        jump={jump} openBot={() => requestHome(n => n + 1)} notify={notify}
      >
        <BotWorkbench
          openHomeRequest={openHomeRequest}
          topic={topic} stage={stage} sidebarCollapsed={sidebarCollapsed} active={moduleActive} legacy={legacy}
          archiveSlot={archiveSlot}
          openRun={openRun} openFile={openFile} openPlugin={openPlugin} refreshToken={refreshToken}
          target={chatJump} syncPending={syncPending} notify={notify}
          activate={() => { setLegacy(false); if (!moduleActive) openModule(); }}
          terminal={() => setLegacy(true)}
        />
      </ReadingAnnotations>
      {legacy && <div className="wb wb-nav">
        <div className="wb-nav-head">
          <button
            type="button"
            className={"db-nav-item" + (active && !current ? " is-active" : "")}
            data-terminal-nav
            onClick={() => active ? void load() : openModule()}
          >
            <span className="db-nav-item-left">
              <span className="db-nav-icon"><TerminalIcon size={15} /></span>
              <span className="db-nav-item-label">传统终端</span>
            </span>
          </button>
          {archived.length > 0 && (
            <button type="button" className="db-icon-btn wb-archive-button"
              title={`已归档会话 · ${archived.length}`} aria-label="已归档会话"
              aria-expanded={!!menu?.archive} disabled={busy}
              onClick={e=>{
                const anchor=e.currentTarget;
                setMenu(m=>m?.archive ? undefined : {anchor,archive:true});
              }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="4.5" rx="1.4"/>
                <path d="M5 8.5v10A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-10M10 12.5h4"/>
              </svg>
            </button>
          )}
          <button className="db-icon-btn wb-add" title="新建终端" aria-label="新建终端"
            disabled={busy} onClick={() => { if (!active) activate(); void open(); }}>+</button>
        </div>
        {groups(rows.filter(p => !p.archived))}
      </div>}
      {menu && (
        <SessionMenu key={archiveOpen ? "archive" : "actions"} anchor={menu.anchor} close={dismiss}
          variant={archiveOpen ? "archive" : undefined}>
          {archiveOpen ? (
            <>
              <div className="wb-archive-head">已归档会话<span>{archived.length}</span></div>
              {byTool(archived).map(([kind,items])=>(
                <section key={kind} aria-label={toolName(kind)}>
                  <div className="wb-tool-label"><ToolIcon kind={kind}/>{toolName(kind)}</div>
                  {items.map(page=>(
                    <div className="wb-archive-entry" key={identity(page)}>
                      <button type="button" title={"恢复「"+page.title+"」"} disabled={busy}
                        onClick={()=>change(page,{archived:false})}>
                        <span>{page.title}</span><span>恢复</span>
                      </button>
                      <button type="button" data-keep="" aria-label={page.title+" 的更多操作"} disabled={busy || loading}
                        onClick={()=>setMenu({...menu,page})}>•••</button>
                    </div>
                  ))}
                </section>
              ))}
            </>
          ) : target ? (
            <>
              {menu.archive && <button type="button" data-keep="" onClick={()=>setMenu({...menu,page:undefined})}>‹ 已归档会话</button>}
              <button onClick={() => setEditing(target)}>重命名</button>
              <button onClick={() => change(target, { archived: !target.archived })}>
                {target.archived ? "恢复" : "归档"}
              </button>
              <hr />
              <button className="wb-destructive" onClick={() => void remove(target)}>
                删除
              </button>
            </>
          ) : null}
        </SessionMenu>
      )}
      {editing && (
        <Rename
          page={editing}
          close={() => setEditing(undefined)}
          save={(title) => change(editing, { title })}
        />
      )}
      {active &&
        stage?.dataset.sessionTopic === topic.id &&
        createPortal(
          <div className="db-topic-slot wb-split">
          <section className="db-topic-slot wb wb-page" aria-busy={busy || loading}>
            <div className="wb-layout">
              {current && (
                <div className="wb-row wb-toolbar">
                  <div className="wb-grow wb-title">
                    <strong title={current.title}>{current.title}</strong>
                  </div>
                  {fileButton}
                </div>
              )}
              {notice && <div role="status">{notice}</div>}
              {!current || !loaded ? (
                <div className="wb-empty">
                  <h2>{loading ? "正在连接…" : topic.title}</h2>
                  <p>终端从课题目录启动，退出 DashBear 时关闭。</p>
                  <button className="db-btn primary" disabled={busy || loading} onClick={() => void open()}>
                    ＋ 新建终端
                  </button>
                </div>
              ) : (
                <SessionConsole key={id} id={id} topic={topic.id} onExit={() => void load()} />
              )}
            </div>
          </section>
          {side}
          </div>,
          stage,
        )}
    </>
  );
}

function Rename({ page, close, save }: { page: Page; close: () => void; save: (title: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(page.title);
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("input")?.select();
  }, []);
  return (
    <dialog ref={dialog} className="wb wb-dialog wb-confirm" onCancel={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) {
            save(value.trim());
            close();
          }
        }}
      >
        <h2>重命名会话</h2>
        <small className="wb-muted">仅更改 DashBear 中的显示名称。</small>
        <input
          aria-label="会话名称"
          maxLength={80}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="wb-row">
          <span className="wb-grow" />
          <button className="db-btn" type="button" onClick={close}>
            取消
          </button>
          <button className="db-btn primary" disabled={!value.trim()}>
            保存
          </button>
        </div>
      </form>
    </dialog>
  );
}
