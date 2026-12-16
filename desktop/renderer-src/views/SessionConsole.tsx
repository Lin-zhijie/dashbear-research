import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import "@xterm/xterm/css/xterm.css";
import { message } from "./LocalTools.js";
import { terminalIssue } from "./agent-issue.js";
import { AgentAlert } from "./AgentAlert.js";

export default function Console({
  topic,
  id,
  kind,
  configure,
}: {
  topic: string;
  id: string;
  kind: string;
  configure: () => void;
}) {
  const [issue, setIssue] = useState<ReturnType<typeof terminalIssue>>();
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const node = el.current!;
    const token = crypto.randomUUID();
    const term = new Terminal({
      fontSize: 14,
      fontFamily: "Consolas, monospace",
      cursorBlink: true,
      scrollback: 4000,
      theme: { background: "#17191d" },
    });
    const fit = new FitAddon();
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);
    term.loadAddon(fit);
    term.open(node);
    fit.fit();
    let alive = true;
    let timer = 0;
    // Herdr owns ordinary scrollback. Full-screen agents can instead keep
    // their earlier rows in this same xterm's normal buffer.
    let pending = 0,
      loading = false,
      revision = 0,
      installed = -1,
      generation = 0;
    const lost: string[] = [];
    let previous: string[] = [];
    const agent = kind === "codex" || kind === "claude";
    let sample = 0;
    function rememberRows() {
      if (!alive) return;
      const buf = term.buffer.active;
      const rows = Array.from(
        { length: term.rows },
        (_, i) => buf.getLine(buf.baseY + i)?.translateToString(true) ?? "",
      );
      // Match a shifted block, not a spinner repaint or a resized screen.
      const fixed = /^[›❯] /.test(rows[0]) && previous[0] === rows[0] ? 1 : 0;
      if (previous.length === rows.length && previous[fixed] !== rows[fixed]) {
        const pos = previous.findIndex(
          (line, i) =>
            i > fixed &&
            line === rows[fixed] &&
            i + 2 < rows.length &&
            previous[i + 1] === rows[fixed + 1] &&
            previous[i + 2] === rows[fixed + 2] &&
            rows
              .slice(fixed, fixed + 3)
              .join("")
              .trim().length > 6,
        );
        if (pos > fixed) {
          lost.push(...previous.slice(fixed, pos));
          if (lost.length > 1000) lost.splice(0, lost.length - 1000);
          revision++;
        }
      }
      previous = rows;
    }
    function sampleRows() {
      if (!alive || sample) return;
      sample = requestAnimationFrame(() => {
        sample = 0;
        rememberRows();
      });
    }
    async function localScroll(delta: number) {
      if (!agent) return;
      const buffer = term.buffer.active;
      if (buffer.viewportY < buffer.baseY || installed === revision || (delta > 0 && !loading)) {
        term.scrollLines(delta);
        return;
      }
      pending += delta;
      if (loading) return;
      loading = true;
      const ticket = generation;
      try {
        const prefix: string = await window.dashbear.desk("terminalPrefix", { topic, id });
        if (!alive || generation !== ticket || pending >= 0) return;
        const text = (prefix || lost.join("\n")).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
        if (!text) return;
        const current = serializer.serialize({ scrollback: 0, excludeModes: true, excludeAltBuffer: true });
        // Seed scrollback above the live rows, then restore their exact ANSI
        // cells and cursor. Subsequent Herdr differential frames stay valid.
        const content =
          "\x1b[3J\x1b[H\x1b[0m" +
          text.replaceAll("\n", "\r\n") +
          "\r\n".repeat(term.rows) +
          "\x1b[H\x1b[2J" +
          current;
        installed = revision;
        await new Promise<void>((resolve) => term.write(content, resolve));
        if (alive && generation === ticket) term.scrollLines(pending);
      } catch {
        // A stale/closed pane cannot supply earlier rows. Keep its live view.
      } finally {
        loading = false;
        pending = 0;
      }
    }
    function scrollBy(scroll: number) {
      const buf = term.buffer.active;
      if (buf.viewportY < buf.baseY || loading) void localScroll(scroll);
      else window.dashbear.terminal(token, { scroll });
    }
    // Keep fractional trackpad movement and coalesce wheel events per frame.
    let remainder = 0;
    let frame = 0;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? term.rows
          : event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 1
            : term.rows / Math.max(1, node.clientHeight);
      remainder += event.deltaY * unit;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const scroll = Math.trunc(remainder);
        remainder -= scroll;
        if (scroll) scrollBy(scroll);
      });
    }
    node.addEventListener("wheel", wheel, { capture: true, passive: false });
    term.attachCustomKeyEventHandler((e) => {
      if (e.key !== "PageUp" && e.key !== "PageDown") return true;
      if (e.type === "keydown") {
        const page = Math.max(1, term.rows - 1);
        scrollBy(e.key === "PageUp" ? -page : page);
      }
      e.preventDefault();
      return false;
    });
    if (agent)
      term.onWriteParsed(() => {
        if (timer) return;
        timer = window.setTimeout(() => {
          timer = 0;
          if (!alive) return;
          const buf = term.buffer.active;
          const rows = [];
          for (let i = Math.max(0, term.rows - 40); i < term.rows; i++) {
            rows.push(buf.getLine(buf.baseY + i)?.translateToString(true) ?? "");
          }
          const next = terminalIssue(rows.join("\n"));
          setIssue((old) => (old?.title === next?.title && old?.retry === next?.retry ? old : next));
        }, 300);
      });
    const off = window.dashbear.onTerminal(token, ({ bytes, error, localScroll: delta }) => {
      if (bytes) term.write(new Uint8Array(bytes), agent ? sampleRows : undefined);
      if (delta) void localScroll(delta);
      if (error) setError(error);
    });
    const observer = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) fit.fit();
    });
    observer.observe(node);
    term.onResize((d) => {
      generation++;
      previous = [];
      window.dashbear.terminal(token, d);
    });
    term.onData((text) => {
      generation++;
      revision++;
      term.scrollToBottom();
      window.dashbear.terminal(token, { text });
    });
    void window.dashbear
      .desk("attach", { topic, id, token, cols: term.cols, rows: term.rows })
      .then(() => {
        if (alive) {
          window.dashbear.terminal(token, { cols: term.cols, rows: term.rows });
          term.focus();
        }
      })
      .catch((e) => {
        if (alive) setError(message(e));
      });
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(sample);
      node.removeEventListener("wheel", wheel, true);
      clearTimeout(timer);
      off();
      observer.disconnect();
      term.dispose();
      void window.dashbear.desk("release", { token });
    };
  }, [topic, id, kind, attempt]);
  return (
    <>
      {issue && <AgentAlert kind={kind} issue={issue} configure={configure} />}
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            className="db-btn"
            onClick={() => {
              setError("");
              setAttempt((x) => x + 1);
            }}
          >
            重连
          </button>
        </div>
      )}
      <div className="wb-console" ref={el} />
    </>
  );
}
