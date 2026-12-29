import React from "react";
import { createRoot } from "react-dom/client";
import "@dashbear/ui-tokens/tokens.css";
import "@dashbear/ui-tokens/base.css";
import "@dashbear/ui-tokens/side-rail.css";
import "./shell.css";
import "./workspace.css";
import { App } from "./App.js";
import { MarkdownLinkMenu } from "./MarkdownLinkMenu.js";

function isStaleChunkError(error: Error | null): boolean {
  if (!error) return false;
  return /dynamically imported module|Loading chunk|ChunkLoadError|Importing a module script failed/i.test(
    error.message || "",
  );
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[DashBear Root ErrorBoundary]", error, info.componentStack);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isStaleChunkError(error);
    return (
      <div
        role="alert"
        style={{
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: 32,
          background: "var(--bg)",
          color: "var(--fg)",
          textAlign: "center",
        }}
      >
        <strong style={{ fontSize: 16 }}>
          {stale ? "界面已更新，需要重新加载窗口" : "界面渲染遇到异常"}
        </strong>
        <p style={{ margin: 0, maxWidth: 520, fontSize: 13, color: "var(--muted)" }}>
          {stale
            ? "后台刚刚重新构建了前端资源，当前窗口仍停留在旧版本，因此无法按需加载新模块。"
            : error.message}
        </p>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <button
            type="button"
            className="db-btn db-btn-primary"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
          {!stale && (
            <button
              type="button"
              className="db-btn"
              onClick={() => this.setState({ error: null })}
            >
              重试
            </button>
          )}
        </div>
      </div>
    );
  }
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <RootErrorBoundary>
      <App />
      <MarkdownLinkMenu />
    </RootErrorBoundary>,
  );
}
