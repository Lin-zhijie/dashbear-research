import React, { useEffect, useRef, useState } from "react";
import { message } from "./LocalTools.js";
type Props = {
  topic: string;
  id: string;
  onExit: () => void;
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
  onExit,
  runtime: { Terminal, FitAddon },
}: Props & { runtime: typeof import("./terminal-runtime.js") }) {
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const exit = useRef(onExit);
  exit.current = onExit;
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
    const off = window.dashbear.onTerminal(token, ({ text, error }) => {
      if (text) term.write(text);
      if (error) {
        setError(error);
        exit.current();
      }
    });
    const observer = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) fit.fit();
    });
    observer.observe(node);
    term.onResize(d => window.dashbear.terminal(token, d));
    term.onData(text => window.dashbear.terminal(token, { text }));
    void window.dashbear
      .desk("attach", { topic, id, token, cols: term.cols, rows: term.rows })
      .then(() => {
        if (alive) {
          window.dashbear.terminal(token, { cols: term.cols, rows: term.rows });
          term.focus();
        }
      })
      .catch((e) => {
        if (alive) { setError(message(e)); exit.current(); }
      });
    return () => {
      alive = false;
      off();
      observer.disconnect();
      term.dispose();
      void window.dashbear.desk("release", { token });
    };
  }, [topic, id, attempt]);
  return (
    <>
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
