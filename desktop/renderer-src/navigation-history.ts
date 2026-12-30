import type { GlobalViewId, TopicModuleId } from "./types.js";

export type HistoryDirection = "back" | "forward";

export type HistoryTriggerSource =
  | "dom-mouse"
  | "ipc-app-command"
  | "ipc-swipe"
  | "dom-keyboard"
  | "ipc-keyboard"
  | "button";

export interface TasksSubRoute {
  runId?: string | null;
  docPath?: string;
  detailTab?: "files" | "patches";
}

export interface GitSubRoute {
  commitHash?: string | null;
}

/** 插件现场状态：由插件自己定义（nav-push / state-snapshot），宿主只做透传与比较。 */
export type PluginState = Record<string, unknown>;

export interface GuidanceSubRoute {
  botId?: string;
  scopeTab?: "bots" | "core" | "plugins" | "general" | "catalog";
  lastRole?: string;
  section?: "overview" | "usage" | "playbooks" | "personal" | "trace";
  catalogKind?: "平台内置" | "MCP" | "CLI";
  query?: string;
  operation?: string;
  coreId?: string;
  pluginId?: string;
  pluginItem?: string;
}

export interface ToolsSubRoute {
  subTab?: "tools" | "cli" | "docs";
  toolName?: string;
  command?: string;
  docName?: string;
}

export type MaterialLocation = { path?: string; key?: string; kind?: string; page?: number; anchor?: string };

export type NavLocation =
  | {
      kind: "global";
      view: GlobalViewId;
      guidance?: GuidanceSubRoute;
      tools?: ToolsSubRoute;
    }
  | {
      kind: "topic";
      topicId: string;
      module: TopicModuleId;
      tasks?: TasksSubRoute;
      reportKey?: string;
      filePath?: string;
      chat?: { sessionId:string; messageId?:string };
      preview?: { sessionId: string; id: string };
      object?: MaterialLocation;
      git?: GitSubRoute;
      pluginState?: PluginState;
    };

export interface HistoryState<T = NavLocation> {
  entries: T[];
  index: number;
}

export const DEFAULT_MAX_HISTORY_ENTRIES = 100;

function shallowEqualRecord(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  if (a === b) return true;
  const objA = a ?? {};
  const objB = b ?? {};
  const keys = new Set([...Object.keys(objA), ...Object.keys(objB)]);
  for (const key of keys) {
    const valA = objA[key];
    const valB = objB[key];
    if (valA === undefined && valB === undefined) continue;
    if (valA !== valB) return false;
  }
  return true;
}

export function locationsEqual(
  a: NavLocation | null | undefined,
  b: NavLocation | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;

  if (a.kind === "global" && b.kind === "global") {
    if (a.view !== b.view) return false;
    if (a.view === "guidance") {
      return shallowEqualRecord(
        a.guidance as Record<string, unknown> | undefined,
        b.guidance as Record<string, unknown> | undefined,
      );
    }
    if (a.view === "tools") {
      return shallowEqualRecord(
        a.tools as Record<string, unknown> | undefined,
        b.tools as Record<string, unknown> | undefined,
      );
    }
    return true;
  }

  if (a.kind === "topic" && b.kind === "topic") {
    if (a.topicId !== b.topicId || a.module !== b.module) return false;
    if (a.module === "sessions") return shallowEqualRecord(a.chat,b.chat) && shallowEqualRecord(a.preview,b.preview);
    if (!shallowEqualRecord(a.object,b.object)) return false;
    if (a.module === "tasks") {
      return shallowEqualRecord(
        a.tasks as Record<string, unknown> | undefined,
        b.tasks as Record<string, unknown> | undefined,
      );
    }
    if (a.module === "reports") return (a.reportKey ?? "") === (b.reportKey ?? "");
    if (a.module === "files") return (a.filePath ?? "") === (b.filePath ?? "");
    if (a.module === "git") {
      return shallowEqualRecord(
        a.git as Record<string, unknown> | undefined,
        b.git as Record<string, unknown> | undefined,
      );
    }
    if (a.module.startsWith("plugin:")) {
      // 所有插件模块统一比较插件现场状态，宿主不认识任何具体插件。
      return shallowEqualRecord(
        a.pluginState as Record<string, unknown> | undefined,
        b.pluginState as Record<string, unknown> | undefined,
      );
    }
    return true;
  }

  return false;
}

export function createHistoryState<T = NavLocation>(initial?: T): HistoryState<T> {
  if (initial === undefined) {
    return { entries: [], index: -1 };
  }
  return { entries: [initial], index: 0 };
}

export function currentHistoryEntry<T = NavLocation>(state: HistoryState<T>): T | null {
  if (state.index < 0 || state.index >= state.entries.length) return null;
  return state.entries[state.index] ?? null;
}

export function pushHistory<T = NavLocation>(
  state: HistoryState<T>,
  next: T,
  options?: {
    maxEntries?: number;
    equals?: (a: T, b: T) => boolean;
  },
): HistoryState<T> {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_HISTORY_ENTRIES;
  const equals = options?.equals ?? (locationsEqual as unknown as (a: T, b: T) => boolean);

  if (state.index < 0 || state.entries.length === 0) {
    return { entries: [next], index: 0 };
  }

  const current = state.entries[state.index];
  if (current !== undefined && equals(current, next)) {
    return state;
  }

  const base = state.entries.slice(0, state.index + 1);
  base.push(next);
  const trimmed = base.length > maxEntries ? base.slice(base.length - maxEntries) : base;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

export function replaceHistory<T = NavLocation>(
  state: HistoryState<T>,
  next: T,
  options?: {
    equals?: (a: T, b: T) => boolean;
  },
): HistoryState<T> {
  const equals = options?.equals ?? (locationsEqual as unknown as (a: T, b: T) => boolean);

  if (state.index < 0 || state.entries.length === 0) {
    return { entries: [next], index: 0 };
  }

  const current = state.entries[state.index];
  if (current !== undefined && equals(current, next)) {
    return state;
  }

  const nextEntries = state.entries.slice();
  nextEntries[state.index] = next;
  return {
    entries: nextEntries,
    index: state.index,
  };
}

export function canGoBack<T = NavLocation>(
  state: HistoryState<T>,
  isValid: (entry: T) => boolean = () => true,
): boolean {
  for (let i = state.index - 1; i >= 0; i -= 1) {
    const entry = state.entries[i];
    if (entry !== undefined && isValid(entry)) return true;
  }
  return false;
}

export function canGoForward<T = NavLocation>(
  state: HistoryState<T>,
  isValid: (entry: T) => boolean = () => true,
): boolean {
  for (let i = state.index + 1; i < state.entries.length; i += 1) {
    const entry = state.entries[i];
    if (entry !== undefined && isValid(entry)) return true;
  }
  return false;
}

export function stepHistory<T = NavLocation>(
  state: HistoryState<T>,
  direction: HistoryDirection,
  isValid: (entry: T) => boolean = () => true,
): { state: HistoryState<T>; target: T | null } {
  if (direction === "back") {
    for (let i = state.index - 1; i >= 0; i -= 1) {
      const entry = state.entries[i];
      if (entry !== undefined && isValid(entry)) {
        return {
          state: { entries: state.entries, index: i },
          target: entry,
        };
      }
    }
    return { state, target: null };
  }

  for (let i = state.index + 1; i < state.entries.length; i += 1) {
    const entry = state.entries[i];
    if (entry !== undefined && isValid(entry)) {
      return {
        state: { entries: state.entries, index: i },
        target: entry,
      };
    }
  }
  return { state, target: null };
}

export function pruneHistory<T = NavLocation>(
  state: HistoryState<T>,
  keep: (entry: T) => boolean,
  options?: {
    equals?: (a: T, b: T) => boolean;
  },
): HistoryState<T> {
  const equals = options?.equals ?? (locationsEqual as unknown as (a: T, b: T) => boolean);
  if (state.entries.length === 0) return state;

  const kept: T[] = [];
  let nextIndex = -1;

  for (let i = 0; i < state.entries.length; i += 1) {
    const entry = state.entries[i]!;
    if (!keep(entry)) continue;

    const prev = kept[kept.length - 1];
    if (prev !== undefined && equals(prev, entry)) {
      if (i <= state.index) {
        nextIndex = kept.length - 1;
      }
      continue;
    }

    kept.push(entry);
    if (i <= state.index) {
      nextIndex = kept.length - 1;
    }
  }

  if (kept.length === 0) {
    return { entries: [], index: -1 };
  }
  if (nextIndex < 0) {
    nextIndex = 0;
  }

  return { entries: kept, index: nextIndex };
}

function isTwinSourcePair(a: HistoryTriggerSource, b: HistoryTriggerSource): boolean {
  return (
    (a === "dom-mouse" && b === "ipc-app-command") ||
    (a === "ipc-app-command" && b === "dom-mouse") ||
    (a === "dom-keyboard" && b === "ipc-keyboard") ||
    (a === "ipc-keyboard" && b === "dom-keyboard")
  );
}

/**
 * Deduplicates paired OS/DOM triggers for the same physical mouse side-button click
 * (e.g., Windows Electron firing both renderer `mouseup` button 3/4 and BrowserWindow `app-command`)
 * while never suppressing rapid repeated clicks from the same source.
 */
export class NavigationTriggerDeduplicator {
  private lastExecuted: {
    source: HistoryTriggerSource;
    direction: HistoryDirection;
    at: number;
  } | null = null;

  constructor(private readonly windowMs = 150) {}

  shouldTrigger(
    source: HistoryTriggerSource,
    direction: HistoryDirection,
    now = Date.now(),
  ): boolean {
    if (source === "button") {
      this.lastExecuted = null;
      return true;
    }

    const prev = this.lastExecuted;
    if (
      prev !== null &&
      prev.direction === direction &&
      isTwinSourcePair(prev.source, source) &&
      now - prev.at <= this.windowMs
    ) {
      // Consume the paired echo so a rapid follow-up click is never blocked.
      this.lastExecuted = null;
      return false;
    }

    this.lastExecuted = { source, direction, at: now };
    return true;
  }
}
