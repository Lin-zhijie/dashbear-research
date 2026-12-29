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

export default function CodeEditor({ tab, markdown, revision, visible = true, onChange, onScroller, onScrollChange }: {
  tab: EditorSession;
  markdown: boolean;
  revision?: string;
  visible?: boolean;
  onChange: (text: string) => void;
  onScroller?: (node: HTMLElement | null) => void;
  onScrollChange?: (scrollTop: number, scrollLeft: number) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  const scrollCb = useRef(onScrollChange);
  scrollCb.current = onScrollChange;
  const restoringRef = useRef(false);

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
    viewRef.current = view;
    let live = true;
    const targetTop = tab.scrollTop ?? 0;
    const targetLeft = tab.scrollLeft ?? 0;
    let raf1 = 0;
    let raf2 = 0;
    let settleTimer = 0;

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

    const scroller = view.scrollDOM;
    const cancelRestore = () => {
      restoringRef.current = false;
      if (settleTimer) { window.clearTimeout(settleTimer); settleTimer = 0; }
    };
    const restoreScroll = () => {
      if (!live || !restoringRef.current) return;
      scroller.scrollTop = targetTop;
      scroller.scrollLeft = targetLeft;
    };
    const handleScroll = () => {
      if (restoringRef.current || scroller.clientHeight === 0) return;
      tab.scrollTop = scroller.scrollTop;
      tab.scrollLeft = scroller.scrollLeft;
      scrollCb.current?.(scroller.scrollTop, scroller.scrollLeft);
    };

    if (targetTop > 0 || targetLeft > 0) {
      restoringRef.current = true;
      restoreScroll();
      view.requestMeasure({ read: () => null, write: restoreScroll });
      raf1 = window.requestAnimationFrame(() => {
        restoreScroll();
        raf2 = window.requestAnimationFrame(() => {
          restoreScroll();
          restoringRef.current = false;
        });
      });
      settleTimer = window.setTimeout(() => { restoringRef.current = false; }, 220);
    } else {
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
    }

    scroller.addEventListener("scroll", handleScroll, { passive: true });
    scroller.addEventListener("wheel", cancelRestore, { passive: true });
    scroller.addEventListener("pointerdown", cancelRestore, { passive: true });
    onScroller?.(scroller);
    view.contentDOM.focus({ preventScroll: true });
    return () => {
      live = false;
      cancelRestore();
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      scroller.removeEventListener("scroll", handleScroll);
      scroller.removeEventListener("wheel", cancelRestore);
      scroller.removeEventListener("pointerdown", cancelRestore);
      observer.disconnect();
      if (!restoringRef.current && scroller.clientHeight > 0) {
        tab.scrollTop = scroller.scrollTop;
        tab.scrollLeft = scroller.scrollLeft;
        scrollCb.current?.(scroller.scrollTop, scroller.scrollLeft);
      }
      onScroller?.(null);
      viewRef.current = null;
      view.destroy();
    };
  }, [tab, markdown, revision, onScroller]);

  // 页面从 display:none 恢复可见时，重新还原被浏览器清零的滚动位置
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!visible || !view) return;
    const targetTop = tab.scrollTop ?? 0;
    const targetLeft = tab.scrollLeft ?? 0;
    if (targetTop <= 0 && targetLeft <= 0) return;
    const scroller = view.scrollDOM;
    restoringRef.current = true;
    scroller.scrollTop = targetTop;
    scroller.scrollLeft = targetLeft;
    const raf = window.requestAnimationFrame(() => {
      scroller.scrollTop = targetTop;
      scroller.scrollLeft = targetLeft;
      restoringRef.current = false;
    });
    return () => {
      window.cancelAnimationFrame(raf);
      restoringRef.current = false;
    };
  }, [visible, tab]);

  return <div ref={parent} className="db-file-code" />;
}
