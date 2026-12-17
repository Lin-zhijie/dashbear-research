import React, { useLayoutEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";
export interface EditorSession {
  path: string;
  text: string;
  editor?: EditorState;
  scrollTop?: number;
  scrollLeft?: number;
}

const theme = new Compartment();
const syntax = new Compartment();
const listener = new Compartment();
const selectedTheme = () => document.documentElement.dataset.theme === "dark" ? oneDark : [];

export default function CodeEditor({ tab, markdown, revision, onChange, onScroller }: {
  tab: EditorSession;
  markdown: boolean;
  revision?: string;
  onChange: (text: string) => void;
  onScroller: (node: HTMLElement | null) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  useLayoutEffect(() => {
    if (!parent.current) return;
    const state = tab.editor ?? EditorState.create({
      doc: tab.text,
      extensions: [
        basicSetup, theme.of(selectedTheme()), syntax.of([]), keymap.of([indentWithTab]),
        EditorView.contentAttributes.of({ "aria-label": "编辑 " + tab.path, spellcheck: "false" }),
        listener.of([]),
        ...(markdown ? [EditorView.lineWrapping] : []),
      ],
    });
    const view = new EditorView({ state, parent: parent.current });
    let live = true;
    const applyTheme = () => view.dispatch({ effects: theme.reconfigure(selectedTheme()) });
    view.dispatch({ effects: listener.reconfigure(EditorView.updateListener.of(update => {
      tab.editor = update.state;
      if (update.docChanged) changed.current(update.state.doc.toString());
    })) });
    applyTheme();
    const observer = new MutationObserver(applyTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const language = LanguageDescription.matchFilename(languages, tab.path);
    if (language) void language.load().then(support => {
      if (live) view.dispatch({ effects: syntax.reconfigure(support) });
    }).catch(() => { /* 缺少语言包时保留纯文本编辑。 */ });
    view.scrollDOM.scrollTop = tab.scrollTop ?? 0;
    view.scrollDOM.scrollLeft = tab.scrollLeft ?? 0;
    onScroller(view.scrollDOM);
    view.focus();
    return () => {
      live = false;
      observer.disconnect();
      tab.scrollTop = view.scrollDOM.scrollTop;
      tab.scrollLeft = view.scrollDOM.scrollLeft;
      onScroller(null);
      view.destroy();
    };
  }, [tab, markdown, revision, onScroller]);
  return <div ref={parent} className="db-file-code" />;
}
