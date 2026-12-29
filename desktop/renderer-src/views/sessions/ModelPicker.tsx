import { isImeKey } from "../../ime.js";
// 交互参考 Orca AgentLaunchSetupPanel 与 AgentLaunchSetupFooter。来源见 THIRD_PARTY_NOTICES.md。
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChatBridge, ChatProvider, ChatSelection, ChatSession } from "../../chat-types.js";
import { RefreshIcon, SearchIcon } from "../../icons.js";
import { ToolIcon } from "../ToolIcon.js";
import { providers, scopeOf } from "./logic.js";
import { effortLabel, modelChoices, type Catalogs, type ModelChoice } from "./modelChoices.js";
import { cachedModels, catalogScope, modelRevision, readModels, recentModels, watchModelSettings } from "./modelCatalog.js";

const getChat = (): ChatBridge => window.dashbear.chat;
type Tools = Awaited<ReturnType<ChatBridge["listProviders"]>>;
const names = Object.keys(providers) as ChatProvider[];
const toolsStorageKey = "dashbear.detectedProviders.v2";
const toolsTtlMs = 5 * 60_000;
let lastTools: Tools | undefined;
function cachedTools(): Tools | undefined {
  if (lastTools) return lastTools;
  if (typeof localStorage === "undefined") return undefined;
  try {
    const raw = JSON.parse(localStorage.getItem(toolsStorageKey) || "null");
    if (raw && Array.isArray(raw.items) && typeof raw.updatedAt === "number" && Date.now() - raw.updatedAt < 24 * 60 * 60_000) {
      lastTools = raw.items;
      return lastTools;
    }
  } catch {}
  return undefined;
}
function saveTools(items: Tools) {
  lastTools = items;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(toolsStorageKey, JSON.stringify({ items, updatedAt: Date.now() }));
  } catch {}
}
// 检查可执行文件会启动 --version，优先复用内存与持久缓存，仅在过期或手动刷新时重检。
let detection: { expires: number; result: Promise<Tools> } | undefined;
function detect(refresh: boolean) {
  if (!detection || refresh || detection.expires < Date.now()) {
    const result = getChat().listProviders(refresh ? { refresh: true } : undefined).then((items) => {
      saveTools(items);
      return items;
    });
    detection = { expires: Date.now() + toolsTtlMs, result };
    result.catch(() => {
      if (detection?.result === result) detection = undefined;
    });
  }
  return detection.result;
}

/** 悬停模型入口时静默预热助手与当前线路模型目录，不阻塞主界面。 */
export function prefetchModelPicker(session: ChatSession, workspaceRoot?: string) {
  if (!session.sessionId || !window.dashbear?.chat) return;
  void detect(false).catch(() => {});
  const scope = catalogScope(session, workspaceRoot);
  if (!cachedModels(scope, session.provider)) {
    void readModels(
      scope,
      session.provider,
      () => getChat().getOptions({ ...scopeOf(session), provider: session.provider, refresh: false, modelsOnly: true }),
      false,
    ).catch(() => {});
  }
}

export type ModelPickerConfigure = (
  selection: Partial<ChatSelection>,
  group?: string,
  label?: string,
  opts?: { keepOpen?: boolean },
) => Promise<void | boolean> | void | boolean;

type Props = {
  session: ChatSession;
  workspaceRoot?: string;
  configure: ModelPickerConfigure;
  close?: () => void;
  focusEffort?: boolean;
};

export type ModelPickerPopoverProps = {
  open: boolean;
  anchorRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  session?: ChatSession;
  workspaceRoot?: string;
  configure: ModelPickerConfigure;
  focusEffort?: boolean;
  className?: string;
  id?: string;
  testId?: string;
  ariaLabel?: string;
};

export function isOutsidePopover(
  target: EventTarget | null,
  popup: { contains(node: Node | null): boolean } | null | undefined,
  anchor: { contains(node: Node | null): boolean } | null | undefined,
): boolean {
  if (!target || typeof target !== "object") return false;
  if (typeof Node !== "undefined" && !(target instanceof Node)) return false;
  const node = target as Node;
  if (popup?.contains(node)) return false;
  if (anchor?.contains(node)) return false;
  return true;
}

/** 统一的模型与推理强度浮层：选中模型或调节档位后保持展开，仅在点击外部、再点触发按钮、按 Esc 或窗口失焦时关闭。 */
export function ModelPickerPopover({
  open,
  anchorRef,
  onClose,
  session,
  workspaceRoot,
  configure,
  focusEffort = false,
  className = "bc-popup",
  id,
  testId,
  ariaLabel = "选择模型和智能体",
}: ModelPickerPopoverProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || !session) return;
    const onPointerDown = (e: PointerEvent) => {
      if (isOutsidePopover(e.target, popupRef.current, anchorRef?.current)) {
        onCloseRef.current();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e) || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
      anchorRef?.current?.focus?.();
    };
    const onBlur = () => {
      onCloseRef.current();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, session, anchorRef]);

  if (!open || !session) return null;
  return (
    <div
      ref={popupRef}
      className={className}
      id={id}
      data-testid={testId}
      role="dialog"
      aria-label={ariaLabel}
      data-menu="model"
    >
      <ModelPicker
        session={session}
        workspaceRoot={workspaceRoot}
        configure={configure}
        close={onClose}
        focusEffort={focusEffort}
      />
    </div>
  );
}

export function ModelPicker(props: Props) {
  const revision = useSyncExternalStore(watchModelSettings, modelRevision, modelRevision);
  const scope = catalogScope(props.session, props.workspaceRoot);
  // 仅在会话身份或配置修订号变更时重置内部状态；切换模型/强度不重建弹窗，避免闪烁。
  const mountKey = `${revision}:${props.session.topicId}:${props.session.sessionId}:${props.session.generation}:${props.workspaceRoot || ""}`;
  return <Picker key={mountKey} {...props} scope={scope} />;
}

function Picker({ session: rawSession, scope, configure, focusEffort = false }: Props & { scope: string }) {
  const [optimistic, setOptimistic] = useState<{
    provider: ChatProvider;
    model?: string;
    effort?: string;
  }>();
  const inFlight = useRef(0);
  const configSeq = useRef(0);
  useEffect(() => {
    if (inFlight.current === 0) setOptimistic(undefined);
  }, [rawSession.provider, rawSession.model, rawSession.effort]);
  const s = useMemo(
    () => (optimistic ? { ...rawSession, ...optimistic } : rawSession),
    [rawSession, optimistic],
  );
  const [tools, setTools] = useState<Tools | undefined>(() => cachedTools());
  const [detectionError, setDetectionError] = useState(false);
  const [preview, show] = useState(s.provider);
  const [catalogs, setCatalogs] = useState<Catalogs>(() =>
    Object.fromEntries(
      names.map((provider) => [
        provider,
        cachedModels(scope, provider, true) ?? recentModels(provider),
      ]),
    ),
  );
  const [refreshingSet, setRefreshingSet] = useState<Set<ChatProvider>>(() => new Set());
  const [query, search] = useState("");
  const [highlight, mark] = useState<string>();
  const [stagedEfforts, setStagedEfforts] = useState<Record<string, string>>({});
  const [limit, setLimit] = useState(100);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const calls = useRef(new Map<ChatProvider, symbol>());
  const scan = useRef(0);
  const listId = useId();
  const searching = !!query.trim();
  const available = useMemo(
    () => [
      s.provider,
      ...(tools || []).filter((t) => t.available && t.provider !== s.provider).map((t) => t.provider),
    ],
    [s.provider, tools],
  );
  const visible = useMemo(() => (searching ? available : [preview]), [available, preview, searching]);
  const rows = useMemo(
    () => modelChoices(visible, catalogs, s, query),
    [visible, catalogs, s.provider, s.model, query],
  );
  const selected = rows.findIndex((row) => row.current);
  const position = highlight ? rows.findIndex((row) => row.key === highlight) : -1;
  const cursor = position >= 0 ? position : searching ? 0 : Math.max(0, selected);
  const active = rows[cursor];
  const current = useMemo(() => {
    const list = catalogs[s.provider]?.models || [];
    if (s.model) return list.find((m) => m.id === s.model);
    // 默认模型未显式指定时，若当前客户端首位模型具备强度选项，允许直接预览调节。
    return list.find((m) => m.efforts?.some(Boolean));
  }, [catalogs, s.provider, s.model]);
  const effortProvider = searching ? (active?.provider ?? preview) : preview;
  const effortModel = useMemo(() => {
    if (searching) {
      return active?.model?.efforts?.some(Boolean) ? active.model : undefined;
    }
    if (preview === s.provider) return current;
    const list = catalogs[preview]?.models || [];
    if (active && active.provider === preview && active.model?.efforts?.some(Boolean)) {
      return active.model;
    }
    return list.find((m) => m.efforts?.some(Boolean));
  }, [searching, active, preview, s.provider, current, catalogs]);
  const effortKey = effortModel ? `${effortProvider}:${effortModel.id}` : "";
  const stagedKeyFor = (provider: ChatProvider, model?: ModelChoice["model"]) =>
    model ? `${provider}:${model.id}` : "";
  const fallbackStagedKey = `${effortProvider}:__default__`;
  const effectiveEffort = useMemo(() => {
    if (!effortModel) return undefined;
    const exact = stagedEfforts[effortKey];
    if (exact !== undefined) return exact || undefined;
    const byProvider = stagedEfforts[fallbackStagedKey];
    if (byProvider !== undefined && effortModel.efforts.includes(byProvider)) return byProvider || undefined;
    if (byProvider === "") return undefined;
    if (effortProvider === s.provider && effortModel.id === s.model) {
      return s.effort;
    }
    if (effortProvider === s.provider && !s.model) return s.effort;
    return undefined;
  }, [effortModel, effortKey, fallbackStagedKey, stagedEfforts, effortProvider, s.provider, s.model, s.effort]);
  const loading = visible.some((p) => !catalogs[p]) || (searching && !tools);
  const refreshing = visible.some((p) => refreshingSet.has(p));
  const issue = visible.find((p) => catalogs[p]?.error);

  useEffect(() => {
    show(s.provider);
  }, [s.provider]);

  function scanTools(force = false) {
    const n = ++scan.current;
    setDetectionError(false);
    void detect(force).then(
      (result) => {
        if (scan.current === n) setTools(result);
      },
      () => {
        if (scan.current === n) {
          if (!lastTools) setTools([]);
          setDetectionError(true);
        }
      },
    );
  }
  useEffect(() => {
    scanTools();
    return () => {
      ++scan.current;
      calls.current.clear();
    };
  }, []);

  function load(p: ChatProvider, force = false) {
    const pending = calls.current;
    if (!force && (pending.has(p) || (catalogs[p] && catalogs[p] === cachedModels(scope, p)))) return;
    const n = Symbol();
    pending.set(p, n);
    setRefreshingSet((prev) => {
      const next = new Set(prev);
      next.add(p);
      return next;
    });
    void readModels(scope, p, () => getChat().getOptions({ ...scopeOf(s), provider: p, refresh: force, modelsOnly: true }), force)
      .catch(() => ({ models: [], error: "读取模型失败，请刷新" }))
      .then((result) => {
        if (pending.get(p) !== n) return;
        pending.delete(p);
        setRefreshingSet((prev) => {
          if (!prev.has(p)) return prev;
          const next = new Set(prev);
          next.delete(p);
          return next;
        });
        setCatalogs((prev) => ({ ...prev, [p]: result }));
      });
  }
  // 只有主动预览和持续搜索才探测其他客户端。一个目录响应慢，不挡住其余结果。
  useEffect(() => {
    if (!searching) return load(preview);
    const timer = setTimeout(() => visible.forEach((p) => load(p)), 180);
    return () => clearTimeout(timer);
  }, [visible, query, scope]);

  useLayoutEffect(() => {
    const area = list.current;
    if (area && active)
      area.querySelector<HTMLElement>('[data-cursor="true"]')?.scrollIntoView({ block: "nearest" });
  }, [cursor, active?.key, query, preview]);
  function reset(value: string) {
    search(value);
    mark(undefined);
    setLimit(100);
    if (list.current) list.current.scrollTop = 0;
  }
  function applySelection(
    payload: Partial<ChatSelection>,
    nextOptimistic: { provider: ChatProvider; model?: string; effort?: string },
    group?: string,
    label?: string,
  ) {
    const seq = ++configSeq.current;
    inFlight.current += 1;
    setOptimistic(nextOptimistic);
    void Promise.resolve(configure(payload, group, label, { keepOpen: true }))
      .then((ok) => {
        if (ok === false && configSeq.current === seq) setOptimistic(undefined);
      })
      .catch(() => {
        if (configSeq.current === seq) setOptimistic(undefined);
      })
      .finally(() => {
        inFlight.current = Math.max(0, inFlight.current - 1);
      });
  }
  function pick(row: ModelChoice) {
    const { current: isCurrent, provider, model } = row;
    mark(row.key);
    // 选中模型或再次点选当前模型都保持弹窗打开，方便继续调节推理强度或核对选择。
    if (isCurrent) return;
    const exactKey = stagedKeyFor(provider, model);
    const providerKey = `${provider}:__default__`;
    const hasStaged = Object.hasOwn(stagedEfforts, exactKey) || Object.hasOwn(stagedEfforts, providerKey);
    const rawStaged = Object.hasOwn(stagedEfforts, exactKey)
      ? stagedEfforts[exactKey]
      : stagedEfforts[providerKey];
    const resolvedEffort = hasStaged
      ? rawStaged && model?.efforts?.includes(rawStaged)
        ? rawStaged
        : undefined
      : provider === s.provider && s.effort && model?.efforts?.includes(s.effort)
        ? s.effort
        : undefined;
    applySelection(
      { provider, model: model?.id, effort: resolvedEffort },
      { provider, model: model?.id, effort: resolvedEffort },
      [providers[provider], model?.group].filter(Boolean).join(" · "),
      model?.label,
    );
  }
  const showEffort = Boolean(effortModel?.efforts?.some(Boolean));
  return (
    <>
      <div className="bc-search">
        <SearchIcon />
        <input
          autoFocus
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={active ? listId + "-" + cursor : undefined}
          ref={input}
          aria-label="搜索所有模型和智能体"
          placeholder="搜索所有模型和智能体…"
          value={query}
          onChange={(e) => reset(e.target.value)}
          onKeyDown={(e) => {
            if (isImeKey(e)) return;
            if (e.key === "Enter" && active) {
              e.preventDefault();
              pick(active);
            }
            if ((e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length) {
              e.preventDefault();
              const next = (cursor + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
              mark(rows[next]?.key);
            }
          }}
        />
        <button
          type="button"
          className={refreshing ? "is-spinning" : undefined}
          aria-label="刷新模型"
          title={refreshing ? "正在同步最新模型目录…" : "刷新助手和模型"}
          onClick={() => {
            scanTools(true);
            visible.forEach((p) => load(p, true));
            input.current?.focus();
          }}
        >
          <RefreshIcon size={14} />
        </button>
      </div>
      <div className="bc-picker-body">
        <div className="bc-agents" role="group" aria-label="预览智能体">
          {names.map((p) => {
            const tool = tools?.find((t) => t.provider === p);
            return (
              <button
                type="button"
                key={p}
                aria-label={providers[p]}
                aria-pressed={preview === p}
                disabled={!available.includes(p)}
                title={[
                  providers[p],
                  tool ? (tool.available ? tool.version : "未检测到") : tools ? "不可用" : "正在检测",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onMouseEnter={() => {
                  if (available.includes(p)) load(p);
                }}
                onClick={() => {
                  show(p);
                  reset("");
                  input.current?.focus();
                }}
              >
                <ToolIcon kind={p} />
              </button>
            );
          })}
        </div>
        <div
          className="bc-model-list"
          ref={list}
          role="listbox"
          aria-label="模型"
          id={listId}
          aria-busy={loading}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 96 && rows.length > limit)
              setLimit((n) => Math.min(rows.length, Math.max(n, cursor + 1) + 100));
          }}
        >
          {rows.slice(0, Math.max(limit, cursor + 1)).map((row, i) => {
            const { provider, model } = row;
            const detail = [searching ? providers[provider] : "", model?.group].filter(Boolean).join(" · ");
            return (
              <button
                type="button"
                key={row.key}
                id={listId + "-" + i}
                role="option"
                aria-selected={row.current}
                data-cursor={i === cursor}
                tabIndex={-1}
                title={[providers[provider], model?.group, model?.label, model?.id]
                  .filter(Boolean)
                  .join(" · ")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(row)}
              >
                <span>{model?.label || "默认模型"}</span>
                {detail && <small>{detail}</small>}
                {row.current && (
                  <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
                    <path
                      d="m3 8 3.2 3.2L13 4.8"
                      stroke="currentColor"
                      strokeWidth="1.45"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            );
          })}
          {loading && (
            <div className="bc-model-loading" role="status">
              <span className="bc-model-skeleton" style={{ width: "68%" }} />
              <span className="bc-model-skeleton" style={{ width: "52%" }} />
              <span className="bc-model-skeleton" style={{ width: "60%" }} />
              <p>正在读取模型…</p>
            </div>
          )}
          {!rows.length && !loading && <p>没有匹配的模型</p>}
          {issue && (
            <p role="alert" className="bc-model-issue">
              <span>
                {providers[issue]} · {catalogs[issue]?.error || "读取模型失败，请刷新"}
              </span>
              <button
                type="button"
                className="bc-model-retry"
                onClick={() => {
                  load(issue, true);
                  input.current?.focus();
                }}
              >
                重试
              </button>
            </p>
          )}
          {detectionError && <p role="alert">未能检测其他助手，请刷新重试</p>}
        </div>
      </div>
      {showEffort && effortModel ? (
        <Effort
          key={`${effortKey}:${effortModel.efforts.join(",")}`}
          choices={effortModel.efforts}
          value={effectiveEffort}
          autoFocus={focusEffort}
          apply={(effort) => {
            const nextVal = effort ?? "";
            setStagedEfforts((prev) => ({
              ...prev,
              [effortKey]: nextVal,
              [fallbackStagedKey]: nextVal,
            }));
            if (effortProvider === s.provider) {
              const nextModel = s.model || effortModel.id;
              applySelection(
                { ...(s.model ? {} : { model: effortModel.id }), effort },
                { provider: s.provider, model: nextModel, effort },
              );
            }
          }}
        />
      ) : (
        <div className="bc-effort is-empty" aria-live="polite">
          <span>推理强度</span>
          <small>
            {loading
              ? "正在读取可选强度…"
              : effortModel || s.model
                ? "此模型使用默认强度"
                : "选择具体模型后可调节"}
          </small>
        </div>
      )}
    </>
  );
}

function Effort({
  choices,
  value,
  autoFocus,
  apply,
}: {
  choices: string[];
  value?: string | undefined;
  autoFocus: boolean;
  apply: (effort?: string) => void;
}) {
  const levels = ["", ...new Set(choices.filter(Boolean))];
  const initial = Math.max(0, levels.indexOf(value || ""));
  const [at, change] = useState(initial);
  const latestAt = useRef(at);
  latestAt.current = at;
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) change(initial);
  }, [initial]);
  const label = effortLabel(levels[at]);
  const percent = (at * 100) / (levels.length - 1) + "%";
  function commit(index: number) {
    if (index !== initial) apply(levels[index] || undefined);
  }
  return (
    <div className="bc-effort">
      <span>推理强度</span>
      <div className="bc-stops" style={{ "--progress": percent } as React.CSSProperties}>
        {levels.map((level, i) => (
          <i key={level} style={{ left: (i * 100) / (levels.length - 1) + "%" }} />
        ))}
        <input
          type="range"
          autoFocus={autoFocus}
          aria-label="推理强度"
          aria-valuetext={label}
          min={0}
          max={levels.length - 1}
          step={1}
          value={at}
          onPointerDown={(e) => {
            dragging.current = true;
            if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerUp={(e) => {
            dragging.current = false;
            commit(e.currentTarget.valueAsNumber);
          }}
          onLostPointerCapture={() => {
            if (dragging.current) {
              dragging.current = false;
              commit(latestAt.current);
            }
          }}
          onPointerCancel={() => {
            dragging.current = false;
            change(initial);
          }}
          onChange={(e) => {
            latestAt.current = e.currentTarget.valueAsNumber;
            change(e.currentTarget.valueAsNumber);
            if (!dragging.current) commit(e.currentTarget.valueAsNumber);
          }}
        />
      </div>
      <strong>{label}</strong>
    </div>
  );
}
