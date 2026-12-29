// Sandboxed guest preload. No contextBridge, no host API and no form values.
const { ipcRenderer } = require("electron");

if (process.isMainFrame) {
  const fields = "input,textarea,select,option,[contenteditable],[role=textbox]";
  const element = node => node?.nodeType === 1 ? node : node?.parentElement;
  const inField = node => element(node)?.closest(fields);
  let dirty = false;
  let selected = false;

  window.addEventListener("input", event => {
    if (!event.isTrusted || dirty) return;
    dirty = true;
    ipcRenderer.send("browser:dirty");
  }, true);

  function selectedText(event) {
    if (event.composedPath().some(inField) || inField(document.activeElement)) return "";
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return "";
    const range = selection.getRangeAt(0);
    if (inField(range.startContainer) || inField(range.endContainer)) return "";
    // A selection may straddle a form without starting or ending inside it.
    if (range.commonAncestorContainer.nodeType === 1) {
      for (const field of range.commonAncestorContainer.querySelectorAll(fields)) {
        if (range.intersectsNode(field)) return "";
      }
    }
    return selection.toString().trim().slice(0, 16001);
  }

  window.addEventListener("mouseup", event => {
    if (!event.isTrusted || event.button !== 0) return;
    const text = selectedText(event);
    if (text || selected) ipcRenderer.send("browser:selection", text);
    selected = Boolean(text);
  }, true);
}
