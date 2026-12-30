export type Session = { id: string; label: string; kind: string; status: string; nativeTitle?: string | undefined };
export type Page = Session & { title: string; archived: boolean; localTitle?: boolean; successor?: string; lastUsed?: number };

export const identity = (page: Pick<Session, "id" | "label">) => JSON.stringify([page.id, page.label]);

// Display metadata is separate from the live shell identity. No prompt, native
// transcript, live status or terminal contents are persisted in this index.
export function readPages(raw: string | null): Page[] {
  try {
    const items = JSON.parse(raw || "[]");
    if (!Array.isArray(items)) return [];
    return items
      .filter(
        (p) =>
          p &&
          [p.id, p.label, p.kind, p.title].every((v) => typeof v === "string") &&
          typeof p.archived === "boolean",
      )
      .map((p) => ({ ...p, lastUsed: Number.isSafeInteger(p.lastUsed) && p.lastUsed>0 ? p.lastUsed : undefined, localTitle: p.localTitle ?? !/^会话 \d+$/.test(p.title), status: "" }));
  } catch {
    return [];
  }
}

export function pageIndex(pages: Page[]) {
  return JSON.stringify(
    pages.map(({ id, label, kind, title, archived, localTitle, successor, lastUsed }) => ({ id, label, kind, title, archived, localTitle, successor, lastUsed })),
  );
}

export function reconcilePages(previous: Page[], sessions: Session[]): Page[] {
  const byId = new Map(previous.map((p) => [p.id, p]));
  const names = new Set(previous.map((p) => p.title));
  let n = 1;
  return sessions.map(({ id, label, kind, status, nativeTitle }) => {
    const old = byId.get(id);
    if (old && old.label === label && old.kind === kind) {
      const local = old.localTitle ?? !/^会话 \d+$/.test(old.title);
      return { ...old, status, nativeTitle, localTitle: local, title: local ? old.title : nativeTitle || old.title };
    }
    if (nativeTitle) return { id, label, kind, status, nativeTitle, title: nativeTitle, localTitle: false, archived: false };
    while (names.has("会话 " + n)) n++;
    return { id, label, kind, status, title: "会话 " + n++, archived: false };
  });
}

const toolOrder = ["codex", "claude", "gemini", "opencode", "copilot", "kimi", "qwen", "shell"];
const rank = (kind:string) => {
  const i = toolOrder.indexOf(kind);
  return i < 0 ? toolOrder.length : i;
};
function recentFirst(a:Page, b:Page) {
  return (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || a.id.localeCompare(b.id);
}

// Only a foreground visit counts, regardless of polls, renames or delayed lists.
export function visitPage(pages: Page[], id:string, label:string, now=Date.now()) {
  const page = pages.find(p => p.id===id && p.label===label && !p.archived);
  if (!page) return pages;
  const last = pages.reduce((time,p)=>Math.max(time,p.lastUsed ?? 0),0);
  const lastUsed = Math.max(now,last+1);
  return pages.map(p => p===page ? {...p,lastUsed} : p);
}

export function latestOpen(pages:Page[]) {
  const open = pages.filter(p=>!p.archived);
  return open.filter(p=>p.lastUsed).sort(recentFirst)[0] ?? open.at(-1);
}

export function selectionAfterRemoval(pages: Page[], id: string) {
  const visible = byTool(pages.filter(p => !p.archived || p.id===id)).flatMap(([,items])=>items);
  const i = visible.findIndex(p=>p.id===id);
  return visible[i+1] ?? visible[i-1];
}

export function byTool(pages: Page[]) {
  const groups = new Map<string, Page[]>();
  for (const page of pages) {
    const list = groups.get(page.kind);
    if (list) list.push(page);
    else groups.set(page.kind, [page]);
  }
  for (const items of groups.values()) items.sort(recentFirst);
  return [...groups].sort(([a],[b])=>rank(a)-rank(b) || a.localeCompare(b));
}
