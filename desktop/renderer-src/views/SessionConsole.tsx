import React, { useEffect, useRef, useState } from "react";
import { message } from "./LocalTools.js";
import { terminalIssue } from "./agent-issue.js";
import { AgentAlert } from "./AgentAlert.js";

type Props = {
  topic: string;
  id: string;
  kind: string;
  configure: () => void;
  showChat: () => void;
};

// Keep the lazy chunk independent of the app entry. A UI rebuild can replace
// the entry while an older window is still waiting for its first terminal.
const LazyConsole = React.lazy(async () => {
  const runtime = await import("./terminal-runtime.js");
  return { default: (props: Props) => <Console {...props} runtime={runtime} /> };
});

// The session portal belongs to the sidebar, outside the workspace boundary.
export default class SessionConsole extends React.Component<Props> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="wb-empty" role="alert">
          <strong>终端暂时无法打开</strong>
          <p>请先保存未提交的输入，再重新加载窗口。</p>
          <button className="db-btn" onClick={() => window.location.reload()}>
            重新加载窗口
          </button>
        </div>
      );
    }
    return (
      <React.Suspense fallback={<small>正在连接终端…</small>}>
        <LazyConsole {...this.props} />
      </React.Suspense>
    );
  }
}

function Console({
  topic,
  id,
  kind,
  configure,
  showChat,
  runtime: { Terminal, FitAddon, trackRows },
}: Props & { runtime: typeof import("./terminal-runtime.js") }) {
  const [issue, setIssue] = useState<ReturnType<typeof terminalIssue>>();
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [ratePrompt, setRatePrompt] = useState(false);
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
    term.loadAddon(fit);
    term.open(node);
    fit.fit();
    let alive = true;
    let timer = 0;
    const agent = kind === "codex" || kind === "claude";
    let archive: ReturnType<typeof trackRows> | undefined;
    let pending = 0;
    let loading = false;
    let generation = 0;
    async function localScroll(delta: number) {
      const buffer = term.buffer.active;
      if (buffer.viewportY < buffer.baseY || (delta > 0 && !loading)) {
        term.scrollLines(delta);
        return;
      }
      pending += delta;
      if (loading) return;
      loading = true;
      const ticket = generation;
      const current = () => alive && ticket === generation && pending < 0;
      try {
        await archive?.insert(term, current);
        if (current() && buffer.baseY) term.scrollLines(pending);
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
          const text = rows.join("\n");
          // A navigation hint only. The chat adapter checks the current pane
          // again before it displays or submits any choice.
          const next = terminalIssue(text);
          if (kind === "codex") {
            const tail = text.slice(text.lastIndexOf("Approaching rate limits"));
            setRatePrompt(/Switch to [\w.-]+ for lower credit usage\?/.test(tail) &&
              /Keep current model/.test(tail) && /enter\s+select\s+·\s+esc\s+back\s*$/i.test(tail));
          }
          setIssue((old) => (old?.title === next?.title && old?.retry === next?.retry ? old : next));
        }, 300);
      });
    const off = window.dashbear.onTerminal(token, ({ bytes, error, localScroll: delta, capture }) => {
      if (capture) archive = trackRows(JSON.stringify([topic, capture.key]), capture.screens);
      if (bytes) term.write(new Uint8Array(bytes), archive ? () => {
        if (alive) archive?.capture(term);
      } : undefined);
      if (delta) void localScroll(delta);
      if (error) setError(error);
    });
    const observer = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) fit.fit();
    });
    observer.observe(node);
    term.onResize((d) => {
      generation++;
      archive?.resize();
      window.dashbear.terminal(token, d);
    });
    term.onData((text) => {
      generation++;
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
      {ratePrompt && !error && (
        <div className="wb-rate-hint">
          <span>即将达到用量上限</span>
          <button type="button" className="db-btn" onClick={showChat}>在聊天中选择模型</button>
        </div>
      )}
      <div className="wb-console" ref={el} />
    </>
  );
}
