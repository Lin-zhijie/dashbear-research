import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 两栏排版高度不同。跟随实际滚动的那一侧，忽略写回 scrollTop 产生的回声。 */
export function useSplitScroll(mode: "edit" | "preview" | "split", preview: RefObject<HTMLElement | null>) {
  // CodeMirror 按需加载，滚动节点可能在切换双栏之后才挂载。
  const [editor, setEditor] = useState<HTMLElement | null>(null);
  const fromPreview = useRef(false);

  useLayoutEffect(() => {
    if (mode !== "split") {
      fromPreview.current = mode === "preview";
      return;
    }
    const reader = preview.current;
    if (!editor || !reader) return;

    let source = fromPreview.current ? reader : editor;
    const written = new Map<HTMLElement, number>();
    function sync() {
      const target = source === editor ? reader! : editor!;
      const range = source.scrollHeight - source.clientHeight;
      const extent = target.scrollHeight - target.clientHeight;
      if (!source.clientHeight || !target.clientHeight || range <= 0 || extent <= 0) return;
      const top = Math.max(0, Math.min(1, source.scrollTop / range)) * extent;
      if (Math.abs(target.scrollTop - top) < 0.5) return;
      target.scrollTop = top;
      written.set(target, target.scrollTop);
    }
    function onScroll(event: Event) {
      const pane = event.currentTarget as HTMLElement;
      const echo = written.get(pane);
      written.delete(pane);
      if (echo === pane.scrollTop) return;
      source = pane;
      sync();
    }
    editor.addEventListener("scroll", onScroll);
    reader.addEventListener("scroll", onScroll);
    // 宽度变化、延迟渲染和图片加载可能改变可滚动范围。
    const resize = new ResizeObserver(sync);
    resize.observe(editor);
    resize.observe(reader);
    if (reader.firstElementChild) resize.observe(reader.firstElementChild);
    return () => {
      resize.disconnect();
      editor.removeEventListener("scroll", onScroll);
      reader.removeEventListener("scroll", onScroll);
    };
  }, [editor, mode, preview]);
  return setEditor;
}
