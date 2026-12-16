import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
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
      scrollback: 2000,
      theme: { background: "#17191d" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node);
    fit.fit();
    let alive = true;
    let timer = 0;
    if (kind === "claude" || kind === "codex")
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
    const off = window.dashbear.onTerminal(token, ({ bytes, error }) => {
      if (bytes) term.write(new Uint8Array(bytes));
      if (error) setError(error);
    });
    const observer = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) fit.fit();
    });
    observer.observe(node);
    term.onResize((d) => window.dashbear.terminal(token, d));
    term.onData((text) => window.dashbear.terminal(token, { text }));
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
