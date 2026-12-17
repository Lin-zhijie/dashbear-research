import type { Note } from "./model.js";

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

export function revealReference(topic: string, note: Note, missing: () => void) {
  let timeout = 0;
  let frame = 0;
  function stop() {
    observer.disconnect();
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
  }
  function check() {
    frame = 0;
    const slot = document.querySelector<HTMLElement>('[data-topic-slot="' + CSS.escape(topic) + '"][data-topic-visible="true"]');
    const pane = slot?.querySelector<HTMLElement>('.db-topic-slot:not(.is-hidden) [data-testid="topic-file-preview"]');
    if (!pane || pane.dataset.documentPath !== note.path) return;
    if (note.page) {
      const page = pane.querySelector<HTMLElement>('[data-pdf-page="' + note.page + '"]');
      if (!page) return;
      page.scrollIntoView({ block:"start", inline:"nearest" });
      if (!page.querySelector(".textLayer span")) return;
      locate(page, note.quote);
      stop();
    } else {
      const doc = pane.querySelector(".db-prose, .cm-content, .db-code-block");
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
