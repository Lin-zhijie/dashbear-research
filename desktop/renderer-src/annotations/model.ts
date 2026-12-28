import annotationFormat from "../../lib/annotation-format.json" with { type: "json" };
import type { DocumentSelection } from "@dashbear/document-kit";

export interface NoteImage {
  id: string;
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export type Note = Omit<DocumentSelection,"x"|"y"> & {
  id: string; comment: string; source: string; included: boolean; images?: NoteImage[];
};

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

export function noteImageDisplayName(noteIndex: number, imageIndex: number, image: Pick<NoteImage, "name" | "mime">): string {
  const extFromName = /\.[a-z0-9]{1,8}$/i.exec(image.name || "")?.[0]?.slice(1).toLowerCase();
  const ext = extFromName || IMAGE_EXT_BY_MIME[image.mime] || "png";
  return `批注${noteIndex + 1}-截图${imageIndex + 1}.${ext}`;
}

export function extractClipboardImages(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const fromItems: File[] = [];
  if (data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) fromItems.push(file);
      }
    }
  }
  if (fromItems.length) return fromItems;
  return Array.from(data.files ?? []).filter((f) => f.type.startsWith("image/"));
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
    ...notes.map((note,i) => {
      const comment = note.comment.trim();
      const imageNames = note.images?.length
        ? note.images.map((img, j) => noteImageDisplayName(i, j, img))
        : [];
      const commentLine = comment && imageNames.length
        ? `我的批注：${comment}\n附图：${imageNames.join("、")}`
        : comment
          ? `我的批注：${comment}`
          : imageNames.length
            ? `我的批注：附图：${imageNames.join("、")}`
            : "";
      return [
        "## 批注 " + (i + 1),
        "来源：" + sourceOf(note),
        "> " + note.quote.replace(/\r?\n/g, "\n> "),
        commentLine,
      ].filter(Boolean).join("\n\n");
    }),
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
