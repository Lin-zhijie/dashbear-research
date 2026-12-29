import { sanitizeURL, cleanText } from "../../../lib/browser-url.cjs";
import type { BrowserSection } from "../../browser-api.js";

export interface WebTab {
  id: `web:${string}`;
  url: string;
  title: string;
  section?: BrowserSection;
  restore?: boolean;
}
export const libraryLabels = {
  bookmarks: "书签", history: "历史记录", excerpts: "原文摘录", passwords: "密码", sites: "登录状态",
} as const;
export const sections = Object.keys(libraryLabels) as BrowserSection[];

// No query leaves the machine while typing. Explicit addresses and keyword
// searches are different operations, especially when the input may be a file.
export function webAddress(input: string) {
  const raw = input.trim();
  if (!raw || /[\s\\\u0000-\u001f\u007f]/.test(raw) || raw.length > 8192) return "";
  const explicit = /^https?:\/\//i.test(raw);
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(?=[:/?#]|$)/i.test(raw);
  if (!explicit && !local && !/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+(?=[:/?#]|$)/u.test(raw)) return "";
  try {
    const url = new URL(explicit ? raw : (local ? "http://" : "https://") + raw);
    return url.hostname && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

export function searchAddress(input: string) {
  const q = input.trim();
  if (!q || q.length > 2048 || /^(?:[a-z][\w+.-]*:|[\\/.~])|[\\\u0000-\u001f\u007f]|[^\s]+@[^\s]+/i.test(q)) return "";
  return "https://www.bing.com/search?q=" + encodeURIComponent(q);
}

export function checkpoint(raw: unknown): WebTab | null {
  if (!raw || typeof raw !== "object") return null;
  const { id, url, title, section } = raw as WebTab;
  if (typeof id !== "string" || !/^web:[a-zA-Z0-9-]{1,64}$/.test(id)) return null;
  if (section && sections.includes(section) && !url) return { id, url: "", title: libraryLabels[section], section };
  const safe = typeof url === "string" && /^https?:\/\//i.test(url) ? sanitizeURL(url) : "";
  if (!safe) return null;
  const label = typeof title === "string" && !/https?:\/\/|[?&](?:token|code|key)=/i.test(title)
    ? cleanText(title.slice(0, 512)).replace(/\s+/g, " ").slice(0, 120) : "";
  return { id, url: safe, title: label || new URL(safe).hostname, restore: true };
}

export function nextLivePages(previous: string[], open: WebTab[], visible: string[], protectedIds: Set<string>) {
  const live = new Set(previous.filter(id => open.some(page => page.id === id)));
  for (const id of visible) {
    if (!open.some(page => page.id === id)) continue;
    live.delete(id);
    live.add(id);
  }
  for (const id of live) {
    if (live.size <= 2) break;
    if (!visible.includes(id) && !protectedIds.has(id)) live.delete(id);
  }
  return [...live];
}
