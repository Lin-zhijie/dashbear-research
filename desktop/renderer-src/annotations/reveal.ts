import type { Note } from "./model.js";

// Only restore a reader when the captured source and its path agree.
// Old annotations and explicit file selections retain their original file route.
export function referenceReader(note: Pick<Note, "source" | "path">) {
  if (note.source === "任务" && note.path?.startsWith("runs/")) return "tasks";
  if (note.source === "报告" && note.path?.startsWith("reports/")) return "reports";
  return "files";
}

// Locate by quote, not a stale DOM node. The file can have changed since capture.
function locate(root: Element, quote: string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: {node: Text; start: number}[] = [];
  let text = "";
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    nodes.push({node,start:text.length});
    text += node.data.replace(/\s/g, "");
  }
  const key = quote.replace(/\s/g,"");
  const index = text.indexOf(key);
  if (index < 0 || !key) return false;
  const position = (pos: number): [Text, number] => {
    const item = nodes.slice().reverse().find(n => n.start <= pos)!;
    let offset = 0;
    for (let i = item.start; offset < item.node.length; offset++) {
      if (/\s/.test(item.node.data.charAt(offset))) continue;
      if (i++ === pos) break;
    }
    return [item.node, offset];
  };
  const range = document.createRange();
  range.setStart(...position(index));
  const [last, offset] = position(index + key.length - 1);
  range.setEnd(last, offset + 1);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  range.startContainer.parentElement?.scrollIntoView({ block: "center", inline:"nearest" });
  return true;
}

export function revealReference(topic: string, note: Note, missing: () => void, sessionId?: string) {
  let timeout = 0;
  let frame = 0;
  function stop() {
    observer.disconnect();
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
  }
  function check() {
    frame = 0;
    if (!note.path) return;
    const page = referenceReader(note);
    const reader = page === "files" ? '[data-testid="topic-file-preview"]' : '[data-pane-page="' + page + '"]';
    const owner = '[data-pane-topic="' + CSS.escape(topic) + '"]' +
      (sessionId ? '[data-pane-session="' + CSS.escape(sessionId) + '"]' : "");
    const pane = Array.from(document.querySelectorAll<HTMLElement>(owner + " [data-document-path]"))
      .find(el => el.dataset.documentPath === note.path && el.closest(reader) && el.checkVisibility());
    if (!pane) return;
    if (note.page) {
      const page = pane.querySelector<HTMLElement>('[data-pdf-page="' + note.page + '"]');
      if (!page) return;
      page.scrollIntoView({ block:"start", inline:"nearest" });
      if (!page.querySelector(".textLayer span")) return;
      locate(page, note.quote);
      stop();
    } else {
      const doc = pane.matches(".db-prose") ? pane : pane.querySelector(".db-prose, .cm-content, .db-code-block");
      if (!doc || !doc.textContent) return;
      if (locate(doc,note.quote)) stop();
    }
  }
  const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(check); });
  observer.observe(document.querySelector(".db-stage") ?? document.body, { childList:true, subtree:true });
  timeout = window.setTimeout(() => { stop(); missing(); }, 7000);
  frame = requestAnimationFrame(check);
  return stop;
}
