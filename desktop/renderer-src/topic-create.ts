/**
 * 「新建课题」对话框的纯逻辑：草稿预校验、默认名称、幂等键与内核对错误的可读化。
 * 这里只做表单级预校验；目录存在性与工作区冲突一律以内核返回为准，不在界面重复实现。
 */

export interface TopicDraft {
  title: string;
  goal: string;
  workspaceRoot: string;
}

export type TopicDraftField = "title" | "goal" | "workspaceRoot";

export interface TopicDraftError {
  field: TopicDraftField;
  message: string;
}

/** 与 `research_create_topic` 的输入长度限制一致。 */
export const TOPIC_TITLE_MAX = 120;
export const TOPIC_GOAL_MAX = 4_000;
export const TOPIC_WORKSPACE_MAX = 2_048;

// 与 Windows 下 path.isAbsolute 的判定一致：盘符、UNC 或根斜杠开头。
const ABSOLUTE_PATH = /^([a-zA-Z]:[\\/]|\\|\/)/;

export function isAbsoluteWorkspacePath(value: string): boolean {
  return ABSOLUTE_PATH.test(value.trim());
}

/**
 * 名称留空时的默认名称：工作区路径的最后一段目录名。
 * 与内核 `research_create_topic` 的兜底保持一致（内核用 path.basename 解析真实路径）；
 * 盘符根（如 `D:\`）没有目录名时返回盘符本身，避免默认名称变成空串。
 */
export function defaultTopicTitle(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim().replace(/[\\/]+$/, "");
  const segment = trimmed.split(/[\\/]/).pop() ?? "";
  return segment.length > TOPIC_TITLE_MAX ? segment.slice(0, TOPIC_TITLE_MAX) : segment;
}

/**
 * 固定顺序校验，便于对话框把焦点放到第一个出错字段。
 * 名称与研究目标都可以留空：名称默认取工作区文件夹名，目标允许之后补充。
 */
export function validateTopicDraft(draft: TopicDraft): TopicDraftError | null {
  const title = draft.title.trim() || defaultTopicTitle(draft.workspaceRoot);
  if (title.length > TOPIC_TITLE_MAX) {
    return { field: "title", message: `课题名称不能超过 ${TOPIC_TITLE_MAX} 个字符` };
  }
  const goal = draft.goal.trim();
  if (goal.length > TOPIC_GOAL_MAX) {
    return { field: "goal", message: `研究目标不能超过 ${TOPIC_GOAL_MAX} 个字符` };
  }
  const workspace = draft.workspaceRoot.trim();
  if (workspace.length === 0) return { field: "workspaceRoot", message: "请选择课题工作区目录" };
  if (workspace.length > TOPIC_WORKSPACE_MAX) {
    return { field: "workspaceRoot", message: `工作区路径不能超过 ${TOPIC_WORKSPACE_MAX} 个字符` };
  }
  if (!isAbsoluteWorkspacePath(workspace)) {
    return { field: "workspaceRoot", message: "工作区必须是绝对路径" };
  }
  return null;
}

/**
 * 幂等键在对话框打开时生成：同一份草稿重试不会重复建课题，内核按幂等键返回已登记的同一个课题。
 * 时间戳压成 36 进制，随机片段只保留字母数字，避免出现非预期字符。
 */
export function createTopicIdempotencyKey(now: number, seed: string): string {
  const stamp = Math.max(0, Math.floor(now)).toString(36);
  const suffix = seed.replace(/[^0-9a-zA-Z]/g, "").slice(0, 32).toLowerCase();
  return `manager-ui-${stamp}-${suffix || "topic"}`;
}

/** 去掉 Electron `invoke` 的包装，只保留内核给出的错误码与说明。 */
export function describeTopicCreateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const stripped = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^(Error:\s*)+/i, "")
    .trim();
  return stripped.length === 0 ? "创建课题失败" : stripped;
}

/** 已知失败原因配上可执行的下一步；未知错误不编造建议。 */
export function topicCreateErrorHint(message: string): string | null {
  if (message.includes("TOPIC_WORKSPACE_CONFLICT")) {
    return "该工作区已绑定一个活跃课题：打开「全部课题」即可进入它。";
  }
  if (message.includes("TOPIC_WORKSPACE_INVALID")) {
    return "管理台只登记已存在的绝对目录，不会替你新建研究目录。";
  }
  return null;
}
