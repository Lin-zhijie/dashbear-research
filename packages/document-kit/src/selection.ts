export type DocumentSelection = {
  quote: string;
  path?: string | undefined;
  heading?: string;
  page?: number;
  endPage?: number;
  line?: number;
  x: number;
  y: number;
};

function element(node: Node) {
  return node instanceof Element ? node : node.parentElement;
}

const excluded = '[data-no-annotation],.xterm,[role=dialog],input,select,[hidden],[aria-hidden=true]';
// A chat surface opts in only its reply bodies. Terminal and control text stay out.
function blocked(el: Element) {
  return el.closest(excluded) || (el.closest(".wb") && !el.closest("[data-annotation-reply]"));
}
function readSelection(event: PointerEvent | KeyboardEvent): DocumentSelection | null {
  const target = event.target;
  if (!(target instanceof Element) || blocked(target)) return null;
  if (target instanceof HTMLTextAreaElement) {
    const { value, selectionStart: a, selectionEnd: b } = target;
    if (a === b || !target.closest("[data-document-path]")) return null;
    const rect = target.getBoundingClientRect();
    return { quote: value.slice(a, b), path: target.closest<HTMLElement>("[data-document-path]")!.dataset.documentPath,
      line: value.slice(0,a).split("\n").length, x: "clientX" in event ? event.clientX : rect.left,
      y: "clientY" in event ? event.clientY : rect.top };
  }
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const start = element(range.startContainer), end = element(range.endContainer);
  if (!start || !end || blocked(start) || blocked(end)) return null;
  const reply = start.closest("[data-annotation-reply]");
  if (reply !== end.closest("[data-annotation-reply]")) return null;
  const doc = start.closest<HTMLElement>("[data-document-path]");
  if (doc !== end.closest("[data-document-path]")) return null;
  const rect = range.getBoundingClientRect();
  const quote = sel.toString().trim();
  if (!quote || !rect.width) return null;
  const atPage = (el: Element) => Number(el.closest<HTMLElement>("[data-pdf-page]")?.dataset.pdfPage) || undefined;
  const page = atPage(start), endPage = atPage(end);
  let heading = "";
  if (doc && !page) {
    for (const h of doc.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
      if (h !== start && !(h.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING) && !h.contains(start)) break;
      heading = h.textContent?.trim().slice(0,160) || "";
    }
  }
  return { quote, ...(doc?.dataset.documentPath ? { path: doc.dataset.documentPath } : {}),
    ...(page ? { page } : {}), ...(endPage && endPage !== page ? { endPage } : {}),
    ...(heading ? { heading } : {}), x: rect.left + rect.width / 2, y: rect.bottom };
}

// Snapshot before a toolbar click or focus change collapses the range.
export function watchDocumentSelection(report: (value: DocumentSelection | null, source?: Element) => void) {
  function clear(e: Event) {
    if (!(e.target as Element)?.closest?.("[data-annotation-menu]")) report(null);
  }
  function offer(e: PointerEvent | KeyboardEvent) {
    if (e instanceof KeyboardEvent && !(e.shiftKey || e.key === "Shift" || (e.key === "a" && (e.ctrlKey || e.metaKey)))) return;
    if (e instanceof PointerEvent && e.button !== 0) return;
    const selection = readSelection(e);
    if (selection?.quote.trim()) {
      const start = document.getSelection()?.anchorNode;
      report(selection, start ? element(start) ?? undefined : undefined);
    }
  }
  document.addEventListener("pointerdown", clear, true);
  document.addEventListener("pointerup", offer);
  document.addEventListener("keyup", offer);
  return () => {
    document.removeEventListener("pointerdown", clear, true);
    document.removeEventListener("pointerup", offer);
    document.removeEventListener("keyup", offer);
  };
}
