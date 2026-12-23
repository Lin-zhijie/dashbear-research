import { useRef, useState, type DragEvent, type KeyboardEvent } from "react";

/** 分类栏与课题视图各有独立拖动源。只有名称按钮发起拖动，图钉和下拉框保留原操作。 */
export function useTopicReorder(
  ids: string[], pinned: ReadonlySet<string>, move: (from: string, to: string) => void,
) {
  const source = useRef<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);

  function valid(from: string | null, to: string): from is string {
    return from !== null && from !== to && ids.includes(from) && pinned.has(from) === pinned.has(to);
  }
  function clear() {
    source.current = null;
    setTarget(null);
  }
  function handle(id: string) {
    return {
      draggable: true,
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
      onDragStart(e: DragEvent) {
        source.current = id;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-dashbear-topic-order", id);
      },
      onDragEnd: clear,
      onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
        if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        const next = ids[ids.indexOf(id) + (e.key === "ArrowUp" ? -1 : 1)];
        if (next && valid(id, next)) {
          const button = e.currentTarget;
          move(id, next);
          requestAnimationFrame(() => button.focus());
        }
      },
    };
  }
  function dropZone(id: string) {
    return {
      "data-insert": target === id && source.current
        ? ids.indexOf(source.current) < ids.indexOf(id) ? "after" : "before"
        : undefined,
      onDragOver(e: DragEvent) {
        if (!valid(source.current, id)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setTarget(id);
      },
      onDragLeave(e: DragEvent) {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
          setTarget(prev => prev === id ? null : prev);
        }
      },
      onDrop(e: DragEvent) {
        const from = source.current;
        if (!valid(from, id)) return;
        e.preventDefault();
        clear();
        move(from, id);
      },
    };
  }
  return { handle, dropZone };
}
