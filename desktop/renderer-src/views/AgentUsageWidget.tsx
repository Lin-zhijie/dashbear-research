import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshIcon } from "../icons.js";
import { ToolIcon } from "./ToolIcon.js";
import type { AgentUsageItem, AgentUsageSnapshot, AgentUsageWindow } from "../types.js";
import "./agent-usage.css";

const MODE_KEY = "dashbear.agentUsage.displayMode";
const AUTO_REFRESH_MS = 5 * 60_000;

type DisplayMode = "remaining" | "used";

function formatCountdown(resetsAt?: number): string {
  if (!resetsAt) return "";
  const diff = resetsAt - Date.now();
  if (diff <= 0) return "即将重置";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}分钟后重置`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}小时${remMins}分后重置` : `${hours}小时后重置`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}天${remHours}小时后重置` : `${days}天后重置`;
}

function formatTimeAgo(ts?: number): string {
  if (!ts) return "尚未查询";
  const diff = Date.now() - ts;
  if (diff < 15_000) return "刚刚更新";
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "不到 1 分钟前";
  if (mins < 60) return `${mins} 分钟前`;
  return `${Math.floor(mins / 60)} 小时前`;
}

function formatCurrency(code: string, amount: number): string {
  const symbol = code === "CNY" ? "¥" : code === "USD" ? "$" : `${code} `;
  return `${symbol}${amount.toFixed(2)}`;
}

function windowTone(usedPercent: number): "ok" | "warn" | "danger" {
  if (usedPercent >= 90) return "danger";
  if (usedPercent >= 70) return "warn";
  return "ok";
}

export type UsageHealth = "ok" | "warn" | "danger" | "muted";
export type OverallUsageDot = "ok" | "warn" | "danger" | "idle";

export interface EvaluatedUsageItem {
  health: UsageHealth;
  text: string;
  /** 该账号当前最充裕的独立配额池的已用比例（0-100）；无窗口配额或未就绪时为 null。 */
  bestUsed: number | null;
}

/**
 * 评估单个 CLI 账号的配额健康度：
 * - 同一 group 内多个时间窗口（如 5 小时 / 每周）取最大值（木桶短板：任一窗口触顶则该池受限）；
 * - 不同 group 属于彼此独立的并行模型池（如 Antigravity 的 Gemini 与 Claude/GPT），
 *   仅当所有配额池都触顶/告急时才标为「已耗尽 / 告急」；仍有充裕池子可用时标为「部分耗尽 / 部分告急」。
 */
export function evaluateUsageItem(item: AgentUsageItem): EvaluatedUsageItem {
  if (item.status === "error") return { health: "danger", text: "异常", bestUsed: 100 };
  if (item.status !== "ok") {
    return { health: "muted", text: item.installed ? "未获取" : "未安装", bestUsed: null };
  }
  if (!item.windows.length) {
    return { health: "ok", text: "正常", bestUsed: null };
  }
  const poolMax = new Map<string, number>();
  for (const w of item.windows) {
    const key = w.group || "";
    const prev = poolMax.get(key) ?? 0;
    poolMax.set(key, Math.max(prev, w.usedPercent));
  }
  const poolUsed = [...poolMax.values()];
  const minUsed = Math.min(...poolUsed);
  const maxUsed = Math.max(...poolUsed);

  if (minUsed >= 100) return { health: "danger", text: "已耗尽", bestUsed: minUsed };
  if (minUsed >= 90) return { health: "danger", text: "告急", bestUsed: minUsed };
  if (minUsed >= 70) return { health: "warn", text: "偏高", bestUsed: minUsed };
  if (poolUsed.length > 1) {
    if (maxUsed >= 100) return { health: "warn", text: "部分耗尽", bestUsed: minUsed };
    if (maxUsed >= 90) return { health: "warn", text: "部分告急", bestUsed: minUsed };
  }
  return { health: "ok", text: "正常", bestUsed: minUsed };
}

/**
 * 聚合底栏测量按钮的全局状态点：
 * - 只要仍有任一在线账号存在充裕配额池（< 70% 已用），整体保持绿色，不因单个次要账号或单个模型池耗尽误报红点；
 * - 仅当所有带配额窗口的在线账号全部告急/耗尽（或全部在线查询失败）时，才显示红点。
 */
export function computeOverallUsageDot(activeItems: AgentUsageItem[]): OverallUsageDot {
  const tracked = activeItems.filter((it) => it.status === "ok" || it.status === "error");
  if (!tracked.length) return "idle";
  const online = tracked.filter((it) => it.status === "ok");
  if (!online.length) return "danger";
  const evaluated = online.map(evaluateUsageItem);
  const windowed = evaluated.filter((e) => e.bestUsed !== null);
  if (!windowed.length) return "ok";
  const globalBestUsed = Math.min(...windowed.map((e) => e.bestUsed!));
  if (globalBestUsed >= 90) return "danger";
  if (globalBestUsed >= 70) return "warn";
  return "ok";
}

function itemHealth(item: AgentUsageItem): UsageHealth {
  return evaluateUsageItem(item).health;
}

function itemStatusText(item: AgentUsageItem): string {
  return evaluateUsageItem(item).text;
}

function GaugeIcon({ size = 17 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 14l4-4" />
      <path d="M3.34 19a10 10 0 1 1 17.32 0" />
      <circle cx="12" cy="14" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

function WindowRow({ win, mode }: { win: AgentUsageWindow; mode: DisplayMode }) {
  const tone = windowTone(win.usedPercent);
  const shownPct = mode === "remaining" ? win.remainingPercent : win.usedPercent;
  const barWidth = mode === "remaining" ? win.remainingPercent : win.usedPercent;
  const resetText = formatCountdown(win.resetsAt);
  return (
    <div className="db-usage-win">
      <div className="db-usage-win-top">
        <span className="db-usage-win-name">{win.name}</span>
        <span className="db-usage-win-meta">
          <span className="db-usage-win-pct">
            {mode === "remaining" ? `剩 ${shownPct}%` : `用 ${shownPct}%`}
          </span>
          {resetText && <span className="db-usage-win-reset">{resetText}</span>}
        </span>
      </div>
      <div className="db-usage-bar" aria-hidden="true">
        <div
          className={`db-usage-bar-fill ${tone === "ok" ? "" : `is-${tone}`}`}
          style={{ width: `${Math.min(100, Math.max(barWidth > 0 ? 2 : 0, barWidth))}%` }}
        />
      </div>
    </div>
  );
}

export const AgentUsageWidget: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<AgentUsageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [displayMode, setDisplayMode] = useState<DisplayMode>(() => {
    const saved = window.localStorage.getItem(MODE_KEY);
    return saved === "used" ? "used" : "remaining";
  });
  const wrapRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (force = false) => {
    if (typeof window.dashbear?.getAgentUsage !== "function") return;
    setLoading(true);
    setError("");
    try {
      const res = await window.dashbear.getAgentUsage({ force });
      setSnapshot(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // Gentle background probe on startup + periodic refresh when visible
  useEffect(() => {
    const signedIn = () => void load(true);
    window.addEventListener("dashbear:mcode-signed-in", signedIn);
    const init = window.setTimeout(() => void load(false), 1800);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, AUTO_REFRESH_MS);
    return () => {
      window.removeEventListener("dashbear:mcode-signed-in", signedIn);
      window.clearTimeout(init);
      window.clearInterval(timer);
    };
  }, [load]);

  // Dismiss on outside click / Escape
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggleMode = () => {
    const next: DisplayMode = displayMode === "remaining" ? "used" : "remaining";
    setDisplayMode(next);
    window.localStorage.setItem(MODE_KEY, next);
  };

  const items = snapshot?.items ?? [];
  const activeItems = useMemo(
    () => items.filter((it) => it.installed || it.status === "ok"),
    [items],
  );
  const uninstalledItems = useMemo(
    () => items.filter((it) => !it.installed && it.status !== "ok"),
    [items],
  );

  const overallDot = useMemo<OverallUsageDot>(
    () => computeOverallUsageDot(activeItems),
    [activeItems],
  );

  const okCount = activeItems.filter((it) => it.status === "ok").length;
  const buttonTitle = useMemo(() => {
    const notes = activeItems
      .filter((it) => it.status === "ok" || it.status === "error")
      .map((it) => ({ name: it.name, ev: evaluateUsageItem(it) }))
      .filter(({ ev }) => ev.health === "warn" || ev.health === "danger")
      .map(({ name, ev }) => `${name} ${ev.text}`);
    return notes.length ? `账号计费与额度（${notes.join("，")}）` : "账号计费与额度";
  }, [activeItems]);

  return (
    <div ref={wrapRef} className="db-usage-trigger">
      <button
        type="button"
        className={`db-icon-btn ${open ? "active" : ""}`}
        data-testid="agent-usage-toggle"
        aria-label="账号计费与额度"
        aria-expanded={open}
        title={buttonTitle}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && (!snapshot || Date.now() - snapshot.checkedAt > 30_000)) {
            void load(false);
          }
        }}
      >
        <GaugeIcon size={17} />
        <span
          aria-hidden="true"
          className={`db-usage-dot ${overallDot === "idle" ? "" : `is-${overallDot}`}`}
        />
      </button>

      {open && (
        <section
          ref={popoverRef}
          className="db-usage-popover"
          role="dialog"
          aria-label="Agent CLI 账号计费与额度"
          data-testid="agent-usage-popover"
        >
          <header className="db-usage-head">
            <div className="db-usage-title-wrap">
              <span className="db-usage-title">账号计费与额度</span>
              <span className="db-usage-sub">
                {loading
                  ? "正在同步各 CLI 额度…"
                  : `${okCount > 0 ? `${okCount} 个在线 · ` : ""}${formatTimeAgo(snapshot?.checkedAt)}`}
              </span>
            </div>
            <div className="db-usage-head-actions">
              <button
                type="button"
                className="db-usage-mode-btn"
                onClick={toggleMode}
                title="切换显示剩余或已用比例"
              >
                {displayMode === "remaining" ? "剩余" : "已用"}
              </button>
              <button
                type="button"
                className={`db-icon-btn ${loading ? "db-usage-spin" : ""}`}
                disabled={loading}
                onClick={() => void load(true)}
                title="立即刷新额度"
                aria-label="立即刷新额度"
              >
                <RefreshIcon size={14} />
              </button>
            </div>
          </header>

          <div className="db-usage-list">
            {error && (
              <div className="db-usage-card">
                <div className="db-usage-note" style={{ color: "var(--red)" }}>
                  读取失败：{error}
                </div>
              </div>
            )}

            {!snapshot && loading && (
              <div className="db-usage-card">
                <div className="db-usage-note">正在查询已接入 CLI 的订阅与余额…</div>
              </div>
            )}

            {activeItems.map((item) => {
              const health = itemHealth(item);
              const grouped = new Map<string, AgentUsageWindow[]>();
              for (const w of item.windows) {
                const g = w.group || "";
                if (!grouped.has(g)) grouped.set(g, []);
                grouped.get(g)!.push(w);
              }
              return (
                <article
                  key={item.provider}
                  className="db-usage-card"
                  data-usage-provider={item.provider}
                >
                  <div className="db-usage-card-head">
                    <div className="db-usage-provider">
                      <ToolIcon kind={item.provider} />
                      <span className="db-usage-provider-name">{item.name}</span>
                      {item.planType && <span className="db-usage-plan">{item.planType}</span>}
                    </div>
                    <span className={`db-usage-badge is-${health}`}>
                      {itemStatusText(item)}
                    </span>
                  </div>

                  {item.windows.length > 0 && (
                    <div className="db-usage-windows">
                      {[...grouped.entries()].map(([groupName, wins]) => (
                        <React.Fragment key={groupName || "__default__"}>
                          {groupName && <div className="db-usage-group-label">{groupName}</div>}
                          {wins.map((w) => (
                            <WindowRow key={w.id} win={w} mode={displayMode} />
                          ))}
                        </React.Fragment>
                      ))}
                    </div>
                  )}

                  {item.balance && (
                    <div className="db-usage-balance-row">
                      <span className="db-usage-balance-label">账户余额</span>
                      <span className="db-usage-balance-val">{item.balance.label}</span>
                    </div>
                  )}

                  {item.extraUsage && (
                    <div className="db-usage-balance-row">
                      <span className="db-usage-balance-label">额外按量额度</span>
                      <span className="db-usage-balance-val">
                        {formatCurrency(item.extraUsage.currencyCode, item.extraUsage.used)} /{" "}
                        {formatCurrency(item.extraUsage.currencyCode, item.extraUsage.limit)}
                      </span>
                    </div>
                  )}

                  {item.prepaidBalances &&
                    item.prepaidBalances.map((b) => (
                      <div className="db-usage-balance-row" key={b.currencyCode}>
                        <span className="db-usage-balance-label">预付费余额 ({b.currencyCode})</span>
                        <span className="db-usage-balance-val">
                          {formatCurrency(b.currencyCode, b.total)}
                        </span>
                      </div>
                    ))}

                  {item.localSpend && (
                    <div className="db-usage-balance-row">
                      <span className="db-usage-balance-label">本机累计消耗</span>
                      <span className="db-usage-balance-val">
                        {formatCurrency(item.localSpend.currencyCode, item.localSpend.totalCost)}
                      </span>
                    </div>
                  )}

                  {item.message && (
                    <div
                      className="db-usage-note"
                      style={item.status === "error" ? { color: "var(--red)" } : undefined}
                    >
                      {item.message}
                      {item.provider === "mcode" && item.installed && item.message.includes("登录") && (
                        <button className="db-btn ghost" onClick={() => {
                          setOpen(false);
                          window.dispatchEvent(new Event("dashbear:mcode-configure"));
                        }}>前往登录</button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          <footer className="db-usage-foot">
            <span>
              {uninstalledItems.length > 0
                ? `未安装：${uninstalledItems.map((i) => i.name).join("、")}`
                : "已检测全部支持 CLI"}
            </span>
            <span>仅本机只读查询</span>
          </footer>
        </section>
      )}
    </div>
  );
};
