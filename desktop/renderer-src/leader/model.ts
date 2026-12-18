import annotationFormat from "../../lib/annotation-format.json" with { type: "json" };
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

const { intro } = annotationFormat;

export function composeMessage(text: string, notes: Note[]) {
  if (!notes.length) return text;
  return [
    intro,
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

// CLI history contains the wire text, including messages from earlier versions.
// Only collapse a complete envelope. Leave malformed/truncated messages visible.
export function parseAnnotations(text: string) {
  if (!text.startsWith(intro)) return;
  const lines = text.replace(/\r\n/g,"\n").trimEnd().split("\n\n");
  if (lines[0] !== intro) return;
  const notes: { source: string; quote: string; comment: string }[] = [];
  let i = 1;
  while (lines[i] === "## 批注 " + (notes.length + 1)) {
    const source = lines[++i];
    const quote = lines[++i];
    if (!source?.startsWith("来源：") || !quote?.startsWith("> ") || !quote.split("\n").every(x => x.startsWith("> "))) return;
    i++;
    const first = i;
    if (lines[i]?.startsWith("我的批注：")) {
      do { i++; } while (i < lines.length && lines[i] !== "## 补充要求" && lines[i] !== "## 批注 " + (notes.length + 2));
    }
    notes.push({ source:source.slice(3), quote:quote.replace(/^> /gm,""), comment:lines.slice(first,i).join("\n\n").slice(5) });
  }
  if (!notes.length || (i < lines.length && (lines[i] !== "## 补充要求" || !lines[i+1]))) return;
  return { notes, body: lines.slice(i+1).join("\n\n") };
}
