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

export interface BackgroundAgent {
  experience: { enabled: boolean; version: string; migrated?: boolean };
  target: MemoryTarget;
  version: string;
  providers: string[];
  enhancementProviders: string[];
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
  enabled: boolean;
  version: string;
  items: MemoryItem[];
  history: { id: string; at: string; actor: string; summary: string; canUndo: boolean }[];
  preview: string;
  status: { running?: "extract" | "tidy"; pending?: boolean; error?: string; lastRunAt?: string; result?: string };
}

export type MemoryChange =
  | { op: "add"; text: string; starred?: boolean }
  | { op: "edit"; id: string; text: string }
  | { op: "star"; id: string; starred: boolean }
  | { op: "archive" | "restore" | "forget" | "publish" | "undo"; id: string }
  | { op: "cancel" };

export interface TopicMemoryBridge {
  readBackgroundAgent(): Promise<BackgroundAgent>;
  configureBackgroundAgent(input: Pick<BackgroundAgent, "target" | "version"> & { enableExperience?: string }): Promise<BackgroundAgent>;
  configureExperience(input: { enabled: boolean; version: string; backgroundVersion: string }): Promise<BackgroundAgent>;
  readBackgroundHistory(): Promise<BackgroundHistoryItem[]>;
  readTopicMemory(input: { topicId: string }): Promise<MemoryView>;
  editTopicMemory(input: { topicId: string; version: string; change: MemoryChange }): Promise<MemoryView>;
}

export function memorySummary({ items }: MemoryView) {
  const active = items.filter(item => !item.archived);
  const stars = active.filter(item => item.starred).length;
  const ordinary = active.length - stars;
  return { total: active.length, ordinary, stars };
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
