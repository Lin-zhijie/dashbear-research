import React, { useCallback, useLayoutEffect, useRef } from "react";
import { EditorView } from "@codemirror/view";
import Editor from "@dashbear/document-kit/code";

// 保持同一 EditorView 和撤销栈。选区、输入法、尺寸监听必须切到实际承载编辑器的文档。
export default function CodeEditor({ onScroller, ...props }: React.ComponentProps<typeof Editor>) {
  const scroll = useRef<HTMLElement | null>(null);
  const sync = useCallback(() => {
    const node = scroll.current;
    if (!node) return;
    const view = EditorView.findFromDOM(node);
    if (view && view.root !== node.ownerDocument) {
      view.setRoot(node.ownerDocument);
      view.requestMeasure();
    }
  }, []);
  const attach = useCallback((node: HTMLElement | null) => {
    scroll.current = node;
    sync();
    onScroller?.(node);
  }, [onScroller, sync]);
  useLayoutEffect(() => {
    window.addEventListener("db-workspace-moved", sync);
    return () => window.removeEventListener("db-workspace-moved", sync);
  }, [sync]);
  return <Editor {...props} onScroller={attach} />;
}
