import React from "react";
import { ChevronRightIcon } from "../../icons.js";
import { direction, type useSuggestion } from "./useSuggestion.js";

type Suggestion = ReturnType<typeof useSuggestion>;

export function suggestionHint({ current, index, count, move }: Suggestion) {
  if (!current) return;
  const position = move ? `第 ${index + 1} 条，共 ${count} 条，左右键切换，` : "";
  return `${direction[current.kind]} · ${current.text} · ${position}Tab 填入，Esc 忽略`;
}

export function SuggestionStrip({ suggestion, accept }: { suggestion: Suggestion; accept: () => void }) {
  const { current, index, count, move } = suggestion;
  if (!current) return null;
  return (
    <div className="bc-suggestion">
      <div className="bc-suggestion-line" onMouseDown={e => e.preventDefault()}>
        <button type="button" tabIndex={-1} className="bc-suggestion-fill" aria-live="polite" aria-atomic="true"
          title={suggestionHint(suggestion)} aria-label={"填入下一句建议：" + current.text} onClick={accept}>
          <span className="bc-suggestion-kind">{direction[current.kind]}</span>
          <span key={current.kind} className="bc-suggestion-text">{current.text}</span>
          <kbd>Tab</kbd>
        </button>
        {move && (
          <div className="bc-suggestion-nav" role="group" aria-label="切换下一句建议">
            <button type="button" tabIndex={-1} aria-label="上一条建议" title="上一条建议（←）"
              onClick={() => move(-1)}><ChevronRightIcon /></button>
            <span>{index + 1} / {count}</span>
            <button type="button" tabIndex={-1} aria-label="下一条建议" title="下一条建议（→）"
              onClick={() => move(1)}><ChevronRightIcon /></button>
          </div>
        )}
      </div>
    </div>
  );
}
