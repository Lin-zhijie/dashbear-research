export interface MemoryItem {
  id: string;
  text: string;
  starred: boolean;
  archived: boolean;
  day: string;
  revision: number;
  source?: string;
  scope: "local" | "topic";
  updatedAt?: string;
  manual?: boolean;
}

export interface MemoryTarget {
  provider: string;
  model: string;
  effort: string;
}

export interface MemorySettings extends MemoryTarget {
  enabled: boolean;
  autoExtract: boolean;
  autoTidy: boolean;
  warning: number;
  immediate: number;
  tidyTarget?: MemoryTarget | null;
  extractAddition: string;
  tidyAddition: string;
}

export interface BackgroundAgent {
  target: MemoryTarget;
  version: string;
  providers: string[];
}

export interface BackgroundHistoryItem {
  id: string;
  at: string;
  topic: string;
  source: string;
  summary: string;
  status: string;
}

export interface MemoryView {
  defaultTarget?: MemoryTarget;
  version: string;
  items: MemoryItem[];
  history: { id: string; at: string; actor: string; summary: string; canUndo: boolean }[];
  settingsVersion: string;
  settings: MemorySettings;
  prompts: { extract: string; tidy: string };
  providers: string[];
  preview: string;
  status: { running?: "extract" | "tidy"; pending?: boolean; error?: string; lastRunAt?: string; result?: string };
}

export type MemoryChange =
  | { op: "add"; text: string; starred?: boolean }
  | { op: "edit"; id: string; text: string }
  | { op: "star"; id: string; starred: boolean }
  | { op: "archive" | "restore" | "forget" | "publish" | "undo"; id: string }
  | { op: "tidy" | "cancel" };

export interface TopicMemoryBridge {
  readBackgroundAgent(): Promise<BackgroundAgent>;
  configureBackgroundAgent(input: Pick<BackgroundAgent, "target" | "version">): Promise<BackgroundAgent>;
  readBackgroundHistory(): Promise<BackgroundHistoryItem[]>;
  readTopicMemory(input: { topicId: string }): Promise<MemoryView>;
  editTopicMemory(input: { topicId: string; version: string; change: MemoryChange }): Promise<MemoryView>;
  configureTopicMemory(input: { topicId: string; settingsVersion: string; settings: MemorySettings }): Promise<MemoryView>;
}

// 只解析展示与校验所需的目标，保存时仍写回原本的空选择。
export function memoryTarget(target: MemoryTarget, fallback?: MemoryTarget): MemoryTarget {
  return target.provider || !fallback ? target : fallback;
}

export function memorySummary({ items, settings, status, defaultTarget }: MemoryView) {
  const active = items.filter(item => !item.archived);
  const stars = active.filter(item => item.starred).length;
  const ordinary = active.length - stars;
  const action = status.running ? (status.running === "extract" ? "正在提炼" : "正在整理")
    : !settings.enabled ? "记忆已停用"
    : status.pending ? "等待后台处理"
    : !settings.autoTidy ? "自动整理已关"
    : !memoryTarget(settings.tidyTarget ?? settings, defaultTarget).provider ? "待选择整理 Agent"
    : ordinary > settings.immediate ? "已超过立即整理线"
    : ordinary > settings.warning ? "凌晨 3 点整理"
    : "未超过警戒线";
  return { total: active.length, ordinary, stars, action };
}

// 仅在记忆面板里估算，避免分词器进入聊天路径。用于展示量级，绝不参与调度或截断。
export function memoryUsage(preview: string) {
  const estimate = (text: string) => {
    const ascii = text.match(/[\x00-\x7f]/g)?.length ?? 0;
    return Math.ceil(ascii / 4 + text.length - ascii);
  };
  const tokens = estimate(preview);
  return { tokens, percent: (tokens / 256000 * 100).toFixed(2) };
}

export type MemoryFilter = "active" | "stars" | "archived";
export function memoryDays(items: MemoryItem[], filter: MemoryFilter, query: string, day: string) {
  const term = query.trim().toLowerCase();
  const groups = new Map<string, MemoryItem[]>();
  for (const item of items) {
    if ((filter === "archived") !== item.archived || (filter === "stars" && !item.starred)) continue;
    if (day && item.day !== day) continue;
    if (term && !item.id.toLowerCase().includes(term) && !item.text.toLowerCase().includes(term)) continue;
    const group = groups.get(item.day) ?? [];
    group.push(item);
    groups.set(item.day, group);
  }
  return [...groups].sort(([a], [b]) => b.localeCompare(a));
}

export function validMemoryLimits({ warning, immediate }: MemorySettings) {
  return Number.isInteger(warning) && Number.isInteger(immediate)
    && warning >= 1 && warning < immediate && immediate <= 10000;
}
