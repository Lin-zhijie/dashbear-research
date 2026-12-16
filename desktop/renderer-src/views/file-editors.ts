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
}

export const dirty = (tab: EditorTab) => !!tab.doc?.hash && tab.doc.content !== tab.text;
export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// 课题退出 DOM 驻留池后保留标签、撤销栈和未保存内容。仅当前文件挂载编辑器视图。
export class FileEditors {
  tabs: EditorTab[] = [];
  expanded = new Set<string>([""]);
  width = 268;
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (callback: () => void) => {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  };
  snapshot = () => this.version;
  changed = () => {
    this.version++;
    this.listeners.forEach(fn => fn());
  };

  open(path: string, pinned = false) {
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

const workspaces = new Map<string, FileEditors>();
export function editorsFor(topicId: string) {
  if (!workspaces.has(topicId)) workspaces.set(topicId, new FileEditors());
  return workspaces.get(topicId)!;
}
export function canCloseEditors(topicId: string) {
  const tabs = workspaces.get(topicId)?.tabs ?? [];
  if (tabs.some(tab => tab.saving)) {
    window.alert("文件正在保存，请稍后再关闭课题。");
    return false;
  }
  const changed = tabs.filter(dirty);
  return !changed.length || window.confirm("关闭课题将丢弃以下文件的未保存更改，确定继续吗？\n" +
    changed.map(tab => tab.path).join("\n"));
}
export function forgetEditors(topicId: string) { workspaces.delete(topicId); }

if (typeof window !== "undefined") window.addEventListener("beforeunload", event => {
  if ([...workspaces.values()].some(group => group.tabs.some(tab => tab.saving || dirty(tab)))) {
    event.preventDefault();
    event.returnValue = false;
  }
});
