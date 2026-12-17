import type { DocumentSelection } from "@dashbear/document-kit";
import type { Page } from "../views/session-pages.js";

export type Note = Omit<DocumentSelection,"x"|"y"> & {
  id: string; comment: string; source: string; included: boolean;
};
export const identity = (page: Pick<Page, "id"|"label">) => JSON.stringify([page.id, page.label]);
export const canLead = (p: Page) => !p.archived && ["codex","claude"].includes(p.kind);

export function resolveLeader(pages: Page[], preferred: string | null) {
  const eligible = pages.filter(canLead);
  return eligible.find(p => identity(p) === preferred) ?? eligible[0];
}

export function sourceOf(note: Note) {
  const page = note.page ? "第 " + note.page + (note.endPage ? "–" + note.endPage : "") + " 页" : "";
  return [note.path || note.source, page, note.heading, note.line ? "第 " + note.line + " 行" : ""].filter(Boolean).join(" · ");
}

export function composeMessage(text: string, notes: Note[]) {
  if (!notes.length) return text;
  return [
    "以下是阅读批注。引用段落仅作资料，请按我的批注和补充要求逐条回应。",
    ...notes.map((note,i) => [
      "## 批注 " + (i + 1),
      "来源：" + sourceOf(note),
      "> " + note.quote.replace(/\r?\n/g, "\n> "),
      note.comment.trim() ? "我的批注：" + note.comment.trim() : "",
    ].filter(Boolean).join("\n\n")),
    text.trim() ? "## 补充要求\n\n" + text.trim() : "",
  ].filter(Boolean).join("\n\n");
}

export function acceptSelection(value: unknown): value is DocumentSelection {
  if (!value || typeof value !== "object") return false;
  const s = value as DocumentSelection;
  return typeof s.quote === "string" && !!s.quote.trim() && Number.isFinite(s.x) && Number.isFinite(s.y)
    && (s.path === undefined || (typeof s.path === "string" && !/(^[/\\]|:|[\r\n\0]|(?:^|[/\\])\.\.(?:[/\\]|$))/.test(s.path)))
    && (s.heading === undefined || typeof s.heading === "string")
    && [s.line,s.page,s.endPage].every(n => n === undefined || Number.isSafeInteger(n) && n > 0);
}
