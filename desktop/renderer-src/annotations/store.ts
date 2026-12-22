import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Note } from "./model.js";

let db: Promise<IDBDatabase> | undefined;
function database() {
  if (!db) db = new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open("dashbear.reading", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("notes");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return db;
}

async function transfer(key: string, notes?: Note[]) {
  const connection = await database();
  return new Promise<Note[]>((resolve, reject) => {
    const tx = connection.transaction("notes", notes ? "readwrite" : "readonly");
    const table = tx.objectStore("notes");
    const req = notes ? (notes.length ? table.put(notes, key) : table.delete(key)) : table.get(key);
    tx.oncomplete = () => resolve(notes ?? req.result ?? []);
    tx.onabort = () => reject(tx.error);
  });
}

// One live shelf per topic. The Bot may accept the request after the user has changed tabs.
export class Shelf {
  private state = { notes: [] as Note[], ready: false, warning: "", pending: false };
  private listeners = new Set<() => void>();
  constructor(private topic: string) {}
  get = () => this.state;
  get listenersCount() { return this.listeners.size; }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private patch(change: Partial<typeof this.state>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(fn => fn());
  }
  private loading = false;
  async load() {
    if (this.loading || this.state.ready) return;
    this.loading = true;
    try { this.patch({ notes: await transfer(this.topic), ready: true }); }
    catch { this.patch({ ready: true, warning: "无法打开批注库，本次批注仅保存在内存中。" }); }
  }
  change(notes: Note[]) {
    this.patch({ notes });
    void transfer(this.topic, notes).catch(() => this.patch({warning:"批注未能写入本机，请先不要退出。"}));
  }
  put(note: Note) {
    const notes = this.state.notes;
    this.change(notes.some(n => n.id === note.id) ? notes.map(n => n.id === note.id ? note : n) : [...notes, note]);
  }
  start() {
    if (this.state.pending) throw Error("正在向课题 Bot 提交批注");
    this.patch({ pending: true });
  }
  finish(sent: Note[]) {
    // Compare the exact versions dispatched, never drop subsequent edits or additions.
    if (sent.length) this.change(this.state.notes.filter(n => !sent.includes(n)));
    this.patch({ pending: false });
  }
}

const shelves = new Map<string, Shelf>();
export function useShelf(topic: string) {
  const shelf = useMemo(() => {
    let item = shelves.get(topic);
    if (!item) {
      item = new Shelf(topic);
      shelves.set(topic,item);
    }
    return item;
  }, [topic]);
  useEffect(() => {
    if (!shelf.get().ready) void shelf.load();
    if (shelves.size > 20) {
      for (const [key, item] of shelves) {
        if (key !== topic && !item.listenersCount && item.get().ready && !item.get().pending && !item.get().warning) shelves.delete(key);
        if (shelves.size <= 16) break;
      }
    }
  }, [shelf,topic]);
  return { shelf, ...useSyncExternalStore(shelf.subscribe, shelf.get) };
}
