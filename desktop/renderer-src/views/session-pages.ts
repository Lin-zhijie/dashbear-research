export type Session = { id: string; label: string; kind: string; status: string };
export type Page = Session & { title: string; archived: boolean };

// Display metadata is separate from Herdr's routing label. No prompt, native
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
      .map((p) => ({ ...p, status: "" }));
  } catch {
    return [];
  }
}

export function pageIndex(pages: Page[]) {
  return JSON.stringify(
    pages.map(({ id, label, kind, title, archived }) => ({ id, label, kind, title, archived })),
  );
}

export function reconcilePages(previous: Page[], sessions: Session[]): Page[] {
  const byId = new Map(previous.map((p) => [p.id, p]));
  const names = new Set(previous.map((p) => p.title));
  let n = 1;
  return sessions.map(({ id, label, kind, status }) => {
    const old = byId.get(id);
    if (old && old.label === label && old.kind === kind)
      return { id, label, kind, status, title: old.title, archived: old.archived };
    while (names.has("会话 " + n)) n++;
    return { id, label, kind, status, title: "会话 " + n++, archived: false };
  });
}

export function selectionAfterRemoval(pages: Page[], id: string) {
  const i = pages.findIndex((p) => p.id === id);
  return (
    pages.slice(i + 1).find((p) => !p.archived) ??
    pages
      .slice(0, i)
      .reverse()
      .find((p) => !p.archived)
  );
}
