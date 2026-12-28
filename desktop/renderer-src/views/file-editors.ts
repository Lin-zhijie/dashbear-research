import type { EditorState } from "@codemirror/state";
import type { TopicFilePreview } from "../types.js";

export type Mode = "preview" | "edit" | "split";
export interface EditorTab {
  path: string;
  pinned: boolean;
  mode: Mode;
  doc?: TopicFilePreview;
  text: string;
  error?: string;
  saving?: boolean;
  loading?: boolean;
  forced?: boolean;
  editor?: EditorState;
  scrollTop?: number;
  scrollLeft?: number;
  previewTop?: number;
  pdfPage?: number;
  pdfScrollTop?: number;
  pdfZoom?: number;
  docxScrollTop?: number;
  docxZoom?: number;
}

export const dirty = (tab: EditorTab) => !!tab.doc?.hash && tab.doc.content !== tab.text;
export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const EDITORS_STORAGE_KEY = "dashbear.fileEditors.v1";
const MAX_SAVED_EDITOR_GROUPS = 60;
const MAX_SAVED_TABS = 30;
const MAX_SAVED_EXPANDED = 200;

type PersistedTab = {
  path: string;
  pinned: boolean;
  mode: Mode;
  pdfPage?: number;
  pdfScrollTop?: number;
  pdfZoom?: number;
  docxScrollTop?: number;
  docxZoom?: number;
  scrollTop?: number;
  scrollLeft?: number;
  previewTop?: number;
};

type PersistedEditorGroup = {
  tabs: PersistedTab[];
  expanded: string[];
  width: number;
  treeOpen: boolean;
  treeFilter: string;
};

let persistedEditorsMap: Map<string, PersistedEditorGroup> | null = null;
let persistTimer: number | null = null;

function readPersistedEditors(): Map<string, PersistedEditorGroup> {
  if (persistedEditorsMap) return persistedEditorsMap;
  persistedEditorsMap = new Map();
  if (typeof window === "undefined") return persistedEditorsMap;
  try {
    const raw = window.localStorage.getItem(EDITORS_STORAGE_KEY);
    if (!raw) return persistedEditorsMap;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return persistedEditorsMap;
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === "object") persistedEditorsMap.set(k, v as PersistedEditorGroup);
    }
  } catch {}
  return persistedEditorsMap;
}

function flushPersistedEditors() {
  if (typeof window === "undefined" || !persistedEditorsMap) return;
  try {
    const out: Record<string, PersistedEditorGroup> = {};
    for (const [k, v] of [...persistedEditorsMap.entries()].slice(-MAX_SAVED_EDITOR_GROUPS)) {
      out[k] = v;
    }
    window.localStorage.setItem(EDITORS_STORAGE_KEY, JSON.stringify(out));
  } catch {}
}

function serializeGroup(group: FileEditors): PersistedEditorGroup {
  return {
    tabs: group.tabs.slice(-MAX_SAVED_TABS).map(t => ({
      path: t.path,
      pinned: Boolean(t.pinned),
      mode: t.mode === "edit" || t.mode === "split" ? t.mode : "preview",
      ...(typeof t.pdfPage === "number" && t.pdfPage > 0 ? { pdfPage: t.pdfPage } : {}),
      ...(typeof t.pdfScrollTop === "number" && t.pdfScrollTop > 0 ? { pdfScrollTop: Math.round(t.pdfScrollTop) } : {}),
      ...(typeof t.pdfZoom === "number" && t.pdfZoom > 0 && t.pdfZoom !== 1 ? { pdfZoom: Math.round(t.pdfZoom * 100) / 100 } : {}),
      ...(typeof t.docxScrollTop === "number" && t.docxScrollTop > 0 ? { docxScrollTop: Math.round(t.docxScrollTop) } : {}),
      ...(typeof t.docxZoom === "number" && t.docxZoom > 0 ? { docxZoom: Math.round(t.docxZoom * 100) / 100 } : {}),
      ...(typeof t.scrollTop === "number" && t.scrollTop > 0 ? { scrollTop: Math.round(t.scrollTop) } : {}),
      ...(typeof t.scrollLeft === "number" && t.scrollLeft > 0 ? { scrollLeft: Math.round(t.scrollLeft) } : {}),
      ...(typeof t.previewTop === "number" && t.previewTop > 0 ? { previewTop: Math.round(t.previewTop) } : {}),
    })),
    expanded: [...group.expanded].slice(-MAX_SAVED_EXPANDED),
    width: group.width,
    treeOpen: group.treeOpen,
    treeFilter: group.treeFilter,
  };
}

function hydrateGroup(group: FileEditors, key: string) {
  const saved = readPersistedEditors().get(key);
  if (!saved) return;
  if (typeof saved.width === "number" && Number.isFinite(saved.width) && saved.width >= 180 && saved.width <= 520) {
    group.width = saved.width;
  }
  if (typeof saved.treeOpen === "boolean") group.treeOpen = saved.treeOpen;
  if (typeof saved.treeFilter === "string") group.treeFilter = saved.treeFilter;
  if (Array.isArray(saved.expanded)) {
    group.expanded = new Set(saved.expanded.filter((p): p is string => typeof p === "string"));
    group.expanded.add("");
  }
  if (Array.isArray(saved.tabs)) {
    group.tabs = saved.tabs
      .filter((t): t is PersistedTab => Boolean(t && typeof t.path === "string" && t.path.trim()))
      .slice(-MAX_SAVED_TABS)
      .map(t => ({
        path: t.path,
        pinned: Boolean(t.pinned),
        mode: t.mode === "edit" || t.mode === "split" ? t.mode : (/\.(md|markdown)$/i.test(t.path) ? "preview" : "edit"),
        text: "",
        ...(typeof t.pdfPage === "number" && t.pdfPage > 0 ? { pdfPage: t.pdfPage } : {}),
        ...(typeof t.pdfScrollTop === "number" && t.pdfScrollTop > 0 ? { pdfScrollTop: t.pdfScrollTop } : {}),
        ...(typeof t.pdfZoom === "number" && t.pdfZoom > 0 ? { pdfZoom: t.pdfZoom } : {}),
        ...(typeof t.docxScrollTop === "number" && t.docxScrollTop > 0 ? { docxScrollTop: t.docxScrollTop } : {}),
        ...(typeof t.docxZoom === "number" && t.docxZoom > 0 ? { docxZoom: t.docxZoom } : {}),
        ...(typeof t.scrollTop === "number" && t.scrollTop > 0 ? { scrollTop: t.scrollTop } : {}),
        ...(typeof t.scrollLeft === "number" && t.scrollLeft > 0 ? { scrollLeft: t.scrollLeft } : {}),
        ...(typeof t.previewTop === "number" && t.previewTop > 0 ? { previewTop: t.previewTop } : {}),
      }));
  }
}

// 课题退出 DOM 驻留池后保留标签、撤销栈和未保存内容。仅当前文件挂载编辑器视图。
export class FileEditors {
  tabs: EditorTab[] = [];
  expanded = new Set<string>([""]);
  width = 268;
  treeFilter = "";
  treeOpen = true;
  storageKey?: string;
  private listeners = new Set<() => void>();
  private version = 0;

  persist(immediate = true) {
    if (!this.storageKey) return;
    const map = readPersistedEditors();
    map.delete(this.storageKey);
    map.set(this.storageKey, serializeGroup(this));
    if (immediate) {
      if (persistTimer !== null && typeof window !== "undefined") {
        window.clearTimeout(persistTimer);
        persistTimer = null;
      }
      flushPersistedEditors();
      return;
    }
    if (typeof window !== "undefined" && persistTimer === null) {
      persistTimer = window.setTimeout(() => {
        persistTimer = null;
        flushPersistedEditors();
      }, 240);
    }
  }

  subscribe = (callback: () => void) => {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  };
  snapshot = () => this.version;
  changed = () => {
    this.version++;
    this.persist(true);
    this.listeners.forEach(fn => fn());
  };

  expandAncestors(path: string) {
    const parts = path.replaceAll("\\", "/").replace(/^\.\//, "").split("/");
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      if (!parts[i]) continue;
      prefix += parts[i] + "/";
      this.expanded.add(prefix);
    }
    this.persist(true);
  }

  open(path: string, pinned = false) {
    this.expandAncestors(path);
    const existing = this.tabs.find(tab => tab.path === path);
    if (existing) {
      if (pinned && !existing.pinned) {
        existing.pinned = true;
        this.changed();
      }
      return existing;
    }
    const tab: EditorTab = { path, pinned, mode: /\.(md|markdown)$/i.test(path) ? "preview" : "edit", text: "" };
    const index = pinned ? -1 : this.tabs.findIndex(other => !other.pinned && !dirty(other) && !other.saving);
    if (index < 0) this.tabs.push(tab);
    else this.tabs[index] = tab;
    this.changed();
    return tab;
  }

  edit(tab: EditorTab, text: string) {
    if (!tab.doc?.hash) return;
    const notify = !tab.pinned || !dirty(tab) || tab.doc.content === text || tab.mode === "split";
    tab.pinned = true;
    tab.text = text;
    if (notify) this.changed();
  }

  close(tab: EditorTab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0 || tab.saving) return;
    this.tabs.splice(index, 1);
    this.changed();
    return this.tabs[Math.min(index, this.tabs.length - 1)]?.path ?? "";
  }

  moveTab(fromIndex: number, toIndex: number) {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= this.tabs.length ||
      toIndex >= this.tabs.length
    ) {
      return;
    }
    const [moved] = this.tabs.splice(fromIndex, 1);
    if (!moved) return;
    this.tabs.splice(toIndex, 0, moved);
    this.changed();
  }

  async read(topicId: string, tab: EditorTab, options: { full?: boolean; forceText?: boolean; reload?: boolean } = {}) {
    if (tab.loading || tab.saving || (dirty(tab) && !options.reload)) return;
    tab.loading = true;
    delete tab.error;
    const previous = tab.text;
    this.changed();
    try {
      const forceText = options.forceText ?? tab.forced ?? false;
      const result = await window.dashbear.readTopicFile({
        topicId, relativePath: tab.path, full: options.full || !!tab.doc?.hash, forceText,
      });
      if (!this.tabs.includes(tab) || tab.text !== previous) return;
      if (options.reload || !result.hash || result.hash !== tab.doc?.hash) {
        delete tab.editor;
        tab.doc = result;
        tab.text = result.content ?? "";
        tab.forced = forceText;
      }
    } catch (error) {
      tab.error = error instanceof Error ? error.message : String(error);
    } finally {
      tab.loading = false;
      if (this.tabs.includes(tab)) this.changed();
    }
  }

  async save(topicId: string, tab: EditorTab) {
    if (!tab.doc?.hash || !dirty(tab) || tab.saving || tab.loading) return;
    tab.saving = true;
    delete tab.error;
    const content = tab.text;
    this.changed();
    try {
      const result = await window.dashbear.saveTopicFile({
        topicId, relativePath: tab.path, expectedHash: tab.doc.hash, content,
      });
      tab.doc = { ...tab.doc, ...result, content };
    } catch (error) {
      tab.error = error instanceof Error ? error.message : String(error);
    } finally {
      tab.saving = false;
      this.changed();
    }
  }
}

// The read-only session group has its own tabs and tree, never the topic editor's drafts.
export class SessionFiles extends FileEditors {
  shown = false;
  tree = true;
  path = "";
  panelPercent = 54;
  constructor() {
    super();
    this.width = 212;
  }
  // Keep positions and tabs when leaving a session, without retaining file bodies in every session.
  retainContent() {
    recent.delete(this);
    recent.add(this);
    if (recent.size <= 6) return;
    const oldest = recent.values().next().value!;
    recent.delete(oldest);
    // Replace the tab objects so late reads fail the identity check in read().
    oldest.tabs = oldest.tabs.map(({doc, loading, ...tab}) => ({...tab, text: ""}));
  }
  toggle() {
    this.shown = !this.shown;
    this.changed();
  }
  navigate(path: string) {
    this.path = path;
    if (!path) this.tree = true;
    this.changed();
  }
}
const recent = new Set<SessionFiles>();
const sessionGroups = new Map<string, Map<string, SessionFiles>>();
export function sessionFilesFor(topic: string, session: string) {
  let groups = sessionGroups.get(topic);
  if (!groups) sessionGroups.set(topic, groups = new Map());
  let group = groups.get(session);
  if (!group) groups.set(session, group = new SessionFiles());
  return group;
}
export function moveSessionFiles(topic: string, from: string, to: string) {
  const groups = sessionGroups.get(topic);
  const files = groups?.get(from);
  if (groups && files && !groups.has(to)) {
    groups.set(to, files);
    groups.delete(from);
  }
}
export function pruneSessionFiles(topic: string, live: Set<string>) {
  const groups = sessionGroups.get(topic);
  if (groups) for (const [key, files] of groups) if (!live.has(key)) {
    recent.delete(files);
    groups.delete(key);
  }
}

const sessionEditableGroups = new Map<string, Map<string, FileEditors>>();
export function sessionEditableFilesFor(topicId: string, sessionId: string) {
  let groups = sessionEditableGroups.get(topicId);
  if (!groups) sessionEditableGroups.set(topicId, groups = new Map());
  let group = groups.get(sessionId);
  if (!group) {
    group = new FileEditors();
    group.width = 216;
    group.treeOpen = true;
    group.storageKey = `session:${topicId}:${sessionId}`;
    hydrateGroup(group, group.storageKey);
    groups.set(sessionId, group);
  }
  return group;
}

const workspaces = new Map<string, FileEditors>();
export function editorsFor(topicId: string) {
  if (!workspaces.has(topicId)) {
    const group = new FileEditors();
    group.storageKey = `topic:${topicId}`;
    hydrateGroup(group, group.storageKey);
    workspaces.set(topicId, group);
  }
  return workspaces.get(topicId)!;
}
function allEditableTabs(topicId: string) {
  const topicTabs = workspaces.get(topicId)?.tabs ?? [];
  const sessionTabs = [...(sessionEditableGroups.get(topicId)?.values() ?? [])].flatMap(g => g.tabs);
  return [...topicTabs, ...sessionTabs];
}
export function canCloseEditors(topicId: string) {
  const tabs = allEditableTabs(topicId);
  if (tabs.some(tab => tab.saving)) {
    window.alert("文件正在保存，请稍后再关闭课题。");
    return false;
  }
  const changed = tabs.filter(dirty);
  return !changed.length || window.confirm("关闭课题将丢弃以下文件的未保存更改，确定继续吗？\n" +
    [...new Set(changed.map(tab => tab.path))].join("\n"));
}
export function forgetEditors(topicId: string) {
  workspaces.delete(topicId);
  pruneSessionFiles(topicId, new Set());
  sessionGroups.delete(topicId);
  sessionEditableGroups.delete(topicId);
}

/** 仅供测试清理缓存。 */
export function _resetFileEditorsCacheForTests() {
  persistedEditorsMap = null;
  if (persistTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
}

if (typeof window !== "undefined") window.addEventListener("beforeunload", event => {
  const all = [
    ...workspaces.values(),
    ...[...sessionEditableGroups.values()].flatMap(m => [...m.values()]),
  ];
  if (all.some(group => group.tabs.some(tab => tab.saving || dirty(tab)))) {
    event.preventDefault();
    event.returnValue = false;
  }
});
