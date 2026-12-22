import type { PluginGuidanceCategoryMeta, PluginGuidanceEntryFull, PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import type { CustomL4Rule, GuidanceCategoryView, GuidanceEntryView, GuidanceStatus, L4RuleTrigger } from "../../types.js";

export const BUILTIN_PHILOSOPHY_ID = "gent_work_philosophy";
export const DASHBEAR_USAGE_CAT_ID = "gcat_dashbear_usage";
export const DASHBEAR_USAGE_CAT_SLUG = "dashbear_usage";
export const WORKFLOW_CAT_ID = "gcat_workflow";
export const WORKFLOW_CAT_SLUG = "workflow";
export const GENERAL_CAT_ID = "gcat_general";
export const GENERAL_CAT_SLUG = "general";

export type EntrySourceKind = "builtin" | "overridden" | "custom";

export interface L4TriggerMeta {
  id: L4RuleTrigger;
  title: string;
  tag: string;
  subtitle: string;
  detail: string;
}

export const L4_TRIGGERS: readonly L4TriggerMeta[] = [
  {
    id: "create_run",
    title: "create_run",
    tag: "新建任务",
    subtitle: "创建 Run 时按 workflow 自动点名推荐对应 Playbook 与叙事汇报",
    detail:
      "AI 调用 `research_create_run` 创建新任务时，内核在回执中附带 `recommendedGuidanceIds` 与可直接调用的 `nextRead` 指令，以及匹配的自定义 L4 提醒。",
  },
  {
    id: "resume_run",
    title: "resume_run",
    tag: "接手续做",
    subtitle: "恢复挂起或归档 Run 时提示接续 Playbook 与自定义提醒",
    detail:
      "AI 调用 `research_resume_run` 接续旧任务时，回执即时提醒先读原 README / 进展并推荐接续 Playbook（`gent_wf_research_resume`），同时注入匹配的自定义 L4 提醒。",
  },
  {
    id: "apply_patch",
    title: "apply_patch",
    tag: "落地改动",
    subtitle: "应用补丁落地工作区时触发基线核对与工程规范提醒",
    detail:
      "AI 调用 `research_apply_patch` 将改动落地主工作区时，回执附带补丁与工作树核对提示，以及匹配当前任务的自定义 L4 工程提醒。",
  },
  {
    id: "run_scaffold",
    title: "run_scaffold",
    tag: "汇报起点",
    subtitle: "初始化自由叙事 README.md 骨架时写入自定义汇报提醒",
    detail:
      "新建 Run 初始化自由叙事 `README.md` 骨架时，若命中你配置的 `run_scaffold` 规则，会自动在骨架顶部写入自定义汇报提醒，直接约束 AI 交付质量。",
  },
] as const;

export interface WorkflowBindingMeta {
  workflowKey: string;
  l4Action: string;
  runTypes: string[];
}

export const CORE_WORKFLOW_BINDINGS: Readonly<Record<string, WorkflowBindingMeta>> = {
  gent_wf_research_resume: {
    workflowKey: "research-resume",
    l4Action: "resume_run / create_run(workflow=\"research-resume\")",
    runTypes: ["explore", "change", "daily"],
  },
  gent_wf_research_ideation: {
    workflowKey: "research-ideation",
    l4Action: "create_run(workflow=\"research-ideation\")",
    runTypes: ["explore"],
  },
  gent_wf_experiment_study: {
    workflowKey: "experiment-study",
    l4Action: "create_run(workflow=\"experiment-study\")",
    runTypes: ["explore"],
  },
  gent_wf_architecture_plan: {
    workflowKey: "architecture-plan",
    l4Action: "create_run(workflow=\"architecture-plan\")",
    runTypes: ["explore"],
  },
  gent_wf_code_change: {
    workflowKey: "code-change",
    l4Action: "create_run(workflow=\"code-change\") / change 类任务",
    runTypes: ["change"],
  },
};

export function resolvePlaybookWorkflowMeta(entry: Pick<GuidanceEntryView, "id" | "slug" | "triggers">): WorkflowBindingMeta | null {
  const binding = CORE_WORKFLOW_BINDINGS[entry.id];
  if (binding) return binding;
  const bySlug = Object.values(CORE_WORKFLOW_BINDINGS).find(
    m => m.workflowKey === entry.slug || entry.slug.includes(m.workflowKey),
  );
  if (bySlug) return bySlug;
  return null;
}

export interface DiscoveryMechanismInfo {
  kind: "always" | "l4-pull" | "on-demand";
  badge: string;
  title: string;
  detail: string;
  l4Sources: string[];
}

export function describeDiscoveryMechanism(
  entry: Pick<GuidanceEntryView, "id" | "slug" | "categoryId" | "categorySlug" | "triggers">,
  l4Rules: readonly CustomL4Rule[] = [],
): DiscoveryMechanismInfo {
  if (entry.id === BUILTIN_PHILOSOPHY_ID) {
    return {
      kind: "always",
      badge: "每次开局直达（100% 必读）",
      title: "发现机制：每次开局直达（100% 必读）",
      detail: "AI 每次调用 bootstrap 时，本条正文会直接进入上下文，无需额外检索。",
      l4Sources: [],
    };
  }

  const l4Sources: string[] = [];
  const wfMeta = resolvePlaybookWorkflowMeta(entry);
  if (wfMeta) {
    l4Sources.push(wfMeta.l4Action);
  }
  if (entry.id === "gent_usage_narrative_report") {
    l4Sources.push("create_run / resume_run（汇报规范强拉动）");
  }
  if (entry.id === "gent_usage_patch_worktree") {
    l4Sources.push("apply_patch / change 类任务");
  }
  for (const rule of l4Rules) {
    if (rule.enabled && rule.recommendedEntryIds.includes(entry.id)) {
      l4Sources.push(`自定义 L4「${rule.title}」(${rule.trigger})`);
    }
  }

  if (l4Sources.length > 0 || entry.categoryId === WORKFLOW_CAT_ID || entry.categorySlug === WORKFLOW_CAT_SLUG) {
    return {
      kind: "l4-pull",
      badge: "动作触发强拉动（L4 推荐）",
      title: "发现机制：动作触发强拉动（L4 推荐）",
      detail:
        l4Sources.length > 0
          ? `AI 执行 ${l4Sources.join(" / ")} 时，回执会直接点名附带此条目的读取指令。`
          : "属于任务流程 Playbook：首次 bootstrap 会展示摘要，也可通过下方按钮绑定到 L4 动作回执实现自动点名拉动。",
      l4Sources,
    };
  }

  return {
    kind: "on-demand",
    badge: "目录按需匹配",
    title: "发现机制：目录按需匹配（依赖标题、摘要与触发词）",
    detail: "首次 bootstrap 仅向 AI 展示标题、摘要与触发词，由 AI 判断相关后主动读取正文；若希望 AI 绝对不能忘，可一键提升为 L3 红线或绑定到 L4 动作提醒。",
    l4Sources: [],
  };
}

export function isDashbearUsageCategory(cat: Pick<GuidanceCategoryView, "id" | "slug">): boolean {
  return cat.id === DASHBEAR_USAGE_CAT_ID || cat.slug === DASHBEAR_USAGE_CAT_SLUG;
}

export function isWorkflowCategory(cat: Pick<GuidanceCategoryView, "id" | "slug">): boolean {
  return cat.id === WORKFLOW_CAT_ID || cat.slug === WORKFLOW_CAT_SLUG;
}

export function isPersonalCategory(cat: Pick<GuidanceCategoryView, "id" | "slug">): boolean {
  return !isDashbearUsageCategory(cat) && !isWorkflowCategory(cat);
}

export function isPersonalEntry(
  entry: Pick<GuidanceEntryView, "id" | "categoryId" | "categorySlug" | "source" | "builtin" | "overridden">,
  categories: readonly GuidanceCategoryView[],
): boolean {
  if (entry.id === BUILTIN_PHILOSOPHY_ID) return false;
  if (entry.source === "manual") return true;
  if (entry.categoryId === GENERAL_CAT_ID || entry.categorySlug === GENERAL_CAT_SLUG) return true;
  const cat = categories.find(c => c.id === entry.categoryId);
  if (cat) return isPersonalCategory(cat);
  return entry.categorySlug !== DASHBEAR_USAGE_CAT_SLUG && entry.categorySlug !== WORKFLOW_CAT_SLUG;
}

export function isPluginPlaybookCategory(cat: Pick<PluginGuidanceCategoryMeta, "id" | "slug" | "title">): boolean {
  const hay = `${cat.id} ${cat.slug} ${cat.title}`.toLowerCase();
  return hay.includes("workflow") || hay.includes("playbook") || hay.includes("流程");
}

export function isPluginPlaybookEntry(
  entry: PluginGuidanceEntryFull,
  categories: readonly PluginGuidanceCategoryMeta[],
): boolean {
  const cat = categories.find(c => c.id === entry.categoryId);
  if (cat && isPluginPlaybookCategory(cat)) return true;
  const hay = `${entry.id} ${entry.slug} ${entry.title}`.toLowerCase();
  return hay.includes("workflow") || hay.includes("playbook") || hay.includes("_wf_");
}

export interface PluginEntryExtendedMeta {
  overridden: boolean;
  builtin: boolean;
  builtinContent?: string;
  status: GuidanceStatus;
}

export function extractPluginEntryExtended(entry: PluginGuidanceEntryFull): PluginEntryExtendedMeta {
  const raw = entry as unknown as Record<string, unknown>;
  const overridden = Boolean(raw.overridden);
  const builtin = raw.builtin === undefined ? true : Boolean(raw.builtin);
  const builtinContent = typeof raw.builtinContent === "string" ? raw.builtinContent : undefined;
  const status: GuidanceStatus =
    raw.status === "disabled" || raw.status === "archived" ? raw.status : "active";
  return { overridden, builtin, ...(builtinContent !== undefined && { builtinContent }), status };
}

export interface PluginSnapshotExtendedMeta {
  overriddenPhilosophy: boolean;
  builtinPhilosophy?: string;
}

export function extractPluginSnapshotExtended(snap: PluginGuidanceSnapshot): PluginSnapshotExtendedMeta {
  const raw = snap as unknown as Record<string, unknown>;
  const builtinPhilosophy = typeof raw.builtinPhilosophy === "string" ? raw.builtinPhilosophy : undefined;
  const customPhilosophy = typeof raw.customPhilosophy === "string" ? raw.customPhilosophy : undefined;
  const philosophyOverridden = Boolean(raw.philosophyOverridden) || Boolean(customPhilosophy && customPhilosophy.trim().length > 0);
  return {
    overriddenPhilosophy: philosophyOverridden,
    ...(builtinPhilosophy !== undefined && { builtinPhilosophy }),
  };
}

export function autoExtractSummaryAndTriggers(title: string, body: string): { summary: string; triggers: string[] } {
  const cleanTitle = title.trim();
  const cleanBody = body.replace(/^#.*$/gm, "").replace(/\s+/g, " ").trim();
  const summary = cleanBody
    ? `${cleanBody.slice(0, 84)}${cleanBody.length > 84 ? "…" : ""}`
    : `用户个人经验：${cleanTitle}（遇到相关场景时优先遵守）。`;

  const rawTokens = `${cleanTitle} ${cleanBody.slice(0, 120)}`
    .split(/[\s,，。；;、:：()（）\[\]【】/\\|]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2 && t.length <= 16);
  const triggers: string[] = [];
  for (const tok of rawTokens) {
    if (!triggers.includes(tok)) triggers.push(tok);
    if (triggers.length >= 5) break;
  }
  return { summary, triggers };
}

export function createQuickPlaybookDraft(categoryId: string, title: string, idea: string): EntryDraft {
  const base = createPlaybookDraft(categoryId);
  const cleanTitle = title.trim() || "新任务流程 Playbook";
  const cleanIdea = idea.trim();
  return {
    ...base,
    slug: ensureValidSlug(`wf-${cleanTitle}`, cleanTitle, "wf"),
    title: cleanTitle,
    summary: cleanIdea
      ? `当推进「${cleanTitle}」类任务时必读：${cleanIdea.slice(0, 72)}；不相关任务跳过。`
      : base.summary,
    content: [
      `# ${cleanTitle}`,
      "",
      "## 适用与例外",
      `- **适用场景**：${cleanIdea || "写明什么类型的 Run 或研究目标应启用本流程。"}`,
      "- **何时跳过**：简单问答、单步日常维护等不必套用本流程的例外。",
      "",
      "## 推进步骤与执行约束",
      "1. **明确目标与基线**：先核对现有课题资料与历史 Run 结论，避免重复劳动。",
      `2. **核心要求落地**：${cleanIdea || "标明每一步调用的工具与产物落盘位置（如 `docs/`、`evidence/`）。"}`,
      "3. **自由叙事汇报**：在 Run 根目录 `README.md` 写清前因后果、关键发现、依据与未决问题。",
      "",
      "## 交付前自查 3 问",
      "1. 是否真正回答了研究者最初提出的问题？",
      "2. 关键结论是否都有可追溯的实验数据、代码改动或文献来源支撑？",
      "3. 尚未验证的假设、风险或需要拍板的选项是否已明确标出？",
    ].join("\n"),
    triggers: autoExtractSummaryAndTriggers(cleanTitle, cleanIdea).triggers,
  };
}

export function getEntrySourceKind(entry: Pick<GuidanceEntryView, "builtin" | "overridden" | "source">): EntrySourceKind {
  if (entry.overridden || entry.source === "builtin-override") return "overridden";
  if (entry.builtin || entry.source === "builtin") return "builtin";
  return "custom";
}

export function getSourceLabel(kind: EntrySourceKind): string {
  if (kind === "overridden") return "已覆写";
  if (kind === "builtin") return "内置";
  return "自建";
}

export function byteLengthUtf8(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function formatBytes(textOrBytes: string | number): string {
  const bytes = typeof textOrBytes === "number" ? textOrBytes : byteLengthUtf8(textOrBytes);
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb >= 10 ? `${kb.toFixed(1)} KB` : `${kb.toFixed(2)} KB`;
}

export function formatClockTime(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "从未";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 10) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} 天前`;
}

export function slugifyTitle(raw: string, prefix = "entry"): string {
  const ascii = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 2) {
    return ascii.slice(0, 56).replace(/-+$/g, "") || `${prefix}-${Date.now().toString(36).slice(-5)}`;
  }
  // Chinese-only or symbol titles: deterministic short hash + readable prefix
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
  }
  const suffix = Math.abs(hash).toString(36).slice(0, 6) || Date.now().toString(36).slice(-5);
  return `${prefix}-${suffix}`.slice(0, 60);
}

export function ensureValidSlug(slug: string, fallbackTitle: string, prefix = "entry"): string {
  const cleaned = slug.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/g, "");
  if (/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(cleaned)) {
    return cleaned.slice(0, 64);
  }
  return slugifyTitle(fallbackTitle, prefix);
}

export interface EntryDraft {
  isNew: boolean;
  entryId?: string;
  expectedVersion?: number;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  taskTypes: string[];
  stages: string[];
  artifactTypes: string[];
  triggers: string[];
  prerequisites: string[];
  acceptanceChecks: string[];
  status: "active" | "disabled" | "archived";
  source: string;
}

export function entryToDraft(entry: GuidanceEntryView, body: string): EntryDraft {
  return {
    isNew: false,
    entryId: entry.id,
    expectedVersion: entry.version,
    categoryId: entry.categoryId,
    slug: entry.slug,
    title: entry.title,
    summary: entry.summary ?? "",
    content: body,
    taskTypes: Array.isArray(entry.taskTypes) ? [...entry.taskTypes] : [],
    stages: Array.isArray(entry.stages) ? [...entry.stages] : [],
    artifactTypes: Array.isArray(entry.artifactTypes) ? [...entry.artifactTypes] : [],
    triggers: Array.isArray(entry.triggers) ? [...entry.triggers] : [],
    prerequisites: Array.isArray(entry.prerequisites) ? [...entry.prerequisites] : [],
    acceptanceChecks: Array.isArray(entry.acceptanceChecks) ? [...entry.acceptanceChecks] : [],
    status: entry.status ?? "active",
    source: entry.source || "manual",
  };
}

export function createPlaybookDraft(categoryId: string): EntryDraft {
  return {
    isNew: true,
    categoryId,
    slug: `wf-custom-${Date.now().toString(36).slice(-4)}`,
    title: "新任务流程 Playbook",
    summary: "当需要推进此类专项研究任务时阅读；普通问答或简单日常维护跳过。",
    content: [
      "# 新任务流程 Playbook",
      "",
      "## 适用与例外",
      "- **适用场景**：写明什么类型的 Run 或研究目标应启用本流程。",
      "- **何时跳过**：明确简单问答、单步修改等不必套用本流程的例外。",
      "",
      "## 推进步骤与执行约束",
      "1. **明确目标与基线**：先读取现有课题资料与相关产物，再确定关键问题。",
      "2. **分步推进与落盘**：标明每一步调用的 DashBear / 插件工具与产物落盘位置（如 `docs/`、`evidence/`）。",
      "3. **中途同步与汇报**：关键阶段更新 `progress.json`，并在 Run 根目录 `README.md` 用自由叙事写清前因后果、结论与依据。",
      "",
      "## 交付前自查 3 问",
      "1. 是否真正回答了研究者最初提出的问题，而不是堆砌过程流水账？",
      "2. 关键结论是否都有可追溯的实验数据、代码改动或文献来源支撑？",
      "3. 尚未验证的假设、风险或需要研究者拍板的选项是否已明确标出？",
    ].join("\n"),
    taskTypes: ["workflow"],
    stages: [],
    artifactTypes: ["readme", "report"],
    triggers: ["playbook"],
    prerequisites: [],
    acceptanceChecks: [
      "回答最初提出的核心问题",
      "关键结论附带真实依据",
      "明确标出未决风险与下一步",
    ],
    status: "active",
    source: "manual",
  };
}

export function createUsageDraft(categoryId: string): EntryDraft {
  return {
    isNew: true,
    categoryId,
    slug: `usage-custom-${Date.now().toString(36).slice(-4)}`,
    title: "新 DashBear 使用与产出规范",
    summary: "涉及该类 DashBear 操作或产出格式要求时阅读；无相关操作时跳过。",
    content: [
      "# 新 DashBear 使用与产出规范",
      "",
      "## 适用场景与核心原则",
      "- 说明本条规范约束哪类操作、汇报或产物质量标准。",
      "",
      "## 具体规范与操作约束",
      "- 条目一：写清明确可执行的做法，而非空泛口号。",
      "- 条目二：标明常见误区与禁止行为。",
      "",
      "## 正反示例对照",
      "- **推荐做法**：给出具体、可复制的高质量示例。",
      "- **应避免做法**：指出典型敷衍或错误形态。",
    ].join("\n"),
    taskTypes: ["general"],
    stages: [],
    artifactTypes: ["readme"],
    triggers: ["usage"],
    prerequisites: [],
    acceptanceChecks: [],
    status: "active",
    source: "manual",
  };
}

export function createBlankDraft(categoryId: string): EntryDraft {
  return {
    isNew: true,
    categoryId,
    slug: `custom-${Date.now().toString(36).slice(-4)}`,
    title: "",
    summary: "",
    content: "# 新经验条目\n\n在这里编写面向 AI 的清晰操作指引与验收标准。\n",
    taskTypes: [],
    stages: [],
    artifactTypes: [],
    triggers: [],
    prerequisites: [],
    acceptanceChecks: [],
    status: "active",
    source: "manual",
  };
}

export function createImportedDraft(fileName: string, content: string, categoryId: string): EntryDraft {
  const baseName = fileName.replace(/\.(md|markdown|txt)$/i, "").trim();
  const headingMatch = content.match(/^#\s+(.+)$/m);
  const title = (headingMatch?.[1]?.trim() || baseName || "导入的指导条目").slice(0, 140);
  const firstPara = content
    .replace(/^#.*$/gm, "")
    .split(/\r?\n\r?\n/)
    .map(p => p.replace(/\s+/g, " ").trim())
    .find(p => p.length > 0 && !p.startsWith("<!--"));
  const summary = (firstPara ? firstPara.slice(0, 140) : `从 ${fileName} 导入的自定义指导条目。`);
  return {
    isNew: true,
    categoryId,
    slug: ensureValidSlug(baseName, title, "import"),
    title,
    summary,
    content,
    taskTypes: [],
    stages: [],
    artifactTypes: [],
    triggers: [],
    prerequisites: [],
    acceptanceChecks: [],
    status: "active",
    source: "manual",
  };
}

export interface SidebarCategoryBucket {
  category: GuidanceCategoryView;
  entries: GuidanceEntryView[];
}

export interface OrganizedCoreSidebar {
  usageBuckets: SidebarCategoryBucket[];
  workflowBuckets: SidebarCategoryBucket[];
  otherBuckets: SidebarCategoryBucket[];
  disabledEntries: GuidanceEntryView[];
  totalActiveCount: number;
  matchedCount: number;
}

function matchesSearch(entry: GuidanceEntryView, needle: string): boolean {
  if (!needle) return true;
  const fields = [
    entry.title,
    entry.summary,
    entry.slug,
    entry.id,
    entry.categoryTitle ?? "",
    ...(entry.triggers ?? []),
    ...(entry.taskTypes ?? []),
    ...(entry.artifactTypes ?? []),
  ];
  return fields.some(f => f.toLowerCase().includes(needle));
}

function categoryMatchesSearch(cat: GuidanceCategoryView, needle: string): boolean {
  if (!needle) return true;
  return [cat.title, cat.slug, cat.description, cat.useWhen].some(f => (f ?? "").toLowerCase().includes(needle));
}

export function organizeCoreSidebar(
  categories: GuidanceCategoryView[],
  entries: GuidanceEntryView[],
  searchQuery: string,
): OrganizedCoreSidebar {
  const needle = searchQuery.trim().toLowerCase();
  const activeEntriesByCat = new Map<string, GuidanceEntryView[]>();
  const disabledEntries: GuidanceEntryView[] = [];
  let totalActiveCount = 0;
  let matchedCount = 0;

  for (const entry of entries) {
    if (entry.status !== "active") {
      if (matchesSearch(entry, needle)) {
        disabledEntries.push(entry);
        matchedCount += 1;
      }
      continue;
    }
    totalActiveCount += 1;
    if (!matchesSearch(entry, needle)) continue;
    matchedCount += 1;
    const list = activeEntriesByCat.get(entry.categoryId) ?? [];
    list.push(entry);
    activeEntriesByCat.set(entry.categoryId, list);
  }

  // Keep philosophy entry pinned first inside DashBear usage
  for (const [catId, list] of activeEntriesByCat.entries()) {
    list.sort((a, b) => {
      if (a.id === BUILTIN_PHILOSOPHY_ID) return -1;
      if (b.id === BUILTIN_PHILOSOPHY_ID) return 1;
      return a.title.localeCompare(b.title, "zh-CN");
    });
    activeEntriesByCat.set(catId, list);
  }

  const seenCatIds = new Set<string>();
  const usageBuckets: SidebarCategoryBucket[] = [];
  const workflowBuckets: SidebarCategoryBucket[] = [];
  const otherBuckets: SidebarCategoryBucket[] = [];

  const sortedCategories = [...categories].sort((a, b) => {
    const pDiff = (b.priority ?? 0) - (a.priority ?? 0);
    if (pDiff !== 0) return pDiff;
    return (a.title || a.id).localeCompare(b.title || b.id, "zh-CN");
  });

  for (const cat of sortedCategories) {
    if (cat.status === "archived") continue;
    seenCatIds.add(cat.id);
    const catEntries = activeEntriesByCat.get(cat.id) ?? [];
    // When searching, show category if it has matching entries OR its own name matches.
    // When NOT searching, NEVER hide empty categories!
    if (needle && catEntries.length === 0 && !categoryMatchesSearch(cat, needle)) {
      continue;
    }
    const bucket: SidebarCategoryBucket = { category: cat, entries: catEntries };
    if (isDashbearUsageCategory(cat)) {
      usageBuckets.push(bucket);
    } else if (isWorkflowCategory(cat)) {
      workflowBuckets.push(bucket);
    } else {
      otherBuckets.push(bucket);
    }
  }

  // Any orphan entries whose categoryId wasn't in categories list
  for (const [catId, catEntries] of activeEntriesByCat.entries()) {
    if (seenCatIds.has(catId)) continue;
    otherBuckets.push({
      category: {
        id: catId,
        slug: catId,
        title: catEntries[0]?.categoryTitle || catId,
        description: "",
        useWhen: "",
        taskTypes: [],
        status: "active",
        priority: 0,
        version: 1,
      },
      entries: catEntries,
    });
  }

  return {
    usageBuckets,
    workflowBuckets,
    otherBuckets,
    disabledEntries,
    totalActiveCount,
    matchedCount,
  };
}

export interface DiffRow {
  leftNum: number | null;
  leftText: string;
  rightNum: number | null;
  rightText: string;
  kind: "same" | "added" | "removed" | "changed";
}

export interface DiffResult {
  rows: DiffRow[];
  added: number;
  removed: number;
  changed: number;
}

export function computeLineDiff(leftRaw: string, rightRaw: string): DiffResult {
  const leftLines = leftRaw.replace(/\r\n/g, "\n").split("\n");
  const rightLines = rightRaw.replace(/\r\n/g, "\n").split("\n");

  const n = leftLines.length;
  const m = rightLines.length;

  // Guard quadratic DP for very large documents
  if (n * m > 360_000) {
    const maxLen = Math.max(n, m);
    const rows: DiffRow[] = [];
    let added = 0;
    let removed = 0;
    let changed = 0;
    for (let i = 0; i < maxLen; i += 1) {
      const l = leftLines[i] ?? null;
      const r = rightLines[i] ?? null;
      if (l !== null && r !== null && l === r) {
        rows.push({ leftNum: i + 1, leftText: l, rightNum: i + 1, rightText: r, kind: "same" });
      } else if (l !== null && r === null) {
        removed += 1;
        rows.push({ leftNum: i + 1, leftText: l, rightNum: null, rightText: "", kind: "removed" });
      } else if (l === null && r !== null) {
        added += 1;
        rows.push({ leftNum: null, leftText: "", rightNum: i + 1, rightText: r, kind: "added" });
      } else {
        changed += 1;
        rows.push({ leftNum: i + 1, leftText: l ?? "", rightNum: i + 1, rightText: r ?? "", kind: "changed" });
      }
    }
    return { rows, added, removed, changed };
  }

  // Standard LCS dynamic programming table
  const dp = new Uint16Array((n + 1) * (m + 1));
  const width = m + 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    const rowOff = i * width;
    const nextOff = (i + 1) * width;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (leftLines[i] === rightLines[j]) {
        dp[rowOff + j] = dp[nextOff + j + 1]! + 1;
      } else {
        const down = dp[nextOff + j]!;
        const right = dp[rowOff + j + 1]!;
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const rawOps: Array<{ type: "same" | "del" | "add"; text: string; num: number }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (leftLines[i] === rightLines[j]) {
      rawOps.push({ type: "same", text: leftLines[i]!, num: i + 1 });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
      rawOps.push({ type: "del", text: leftLines[i]!, num: i + 1 });
      i += 1;
    } else {
      rawOps.push({ type: "add", text: rightLines[j]!, num: j + 1 });
      j += 1;
    }
  }
  while (i < n) {
    rawOps.push({ type: "del", text: leftLines[i]!, num: i + 1 });
    i += 1;
  }
  while (j < m) {
    rawOps.push({ type: "add", text: rightLines[j]!, num: j + 1 });
    j += 1;
  }

  // Pair contiguous del+add chunks side-by-side for readable comparison
  const rows: DiffRow[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  let rightCursor = 1;
  let idx = 0;
  while (idx < rawOps.length) {
    const op = rawOps[idx]!;
    if (op.type === "same") {
      rows.push({
        leftNum: op.num,
        leftText: op.text,
        rightNum: rightCursor,
        rightText: op.text,
        kind: "same",
      });
      rightCursor += 1;
      idx += 1;
      continue;
    }
    const dels: Array<{ text: string; num: number }> = [];
    const adds: Array<{ text: string; num: number }> = [];
    while (idx < rawOps.length) {
      const change = rawOps[idx]!;
      if (change.type === "same") break;
      (change.type === "del" ? dels : adds).push(change);
      idx += 1;
    }
    const pairLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairLen; k += 1) {
      const d = dels[k];
      const a = adds[k];
      if (d && a) {
        changed += 1;
        rows.push({
          leftNum: d.num,
          leftText: d.text,
          rightNum: rightCursor,
          rightText: a.text,
          kind: "changed",
        });
        rightCursor += 1;
      } else if (d) {
        removed += 1;
        rows.push({
          leftNum: d.num,
          leftText: d.text,
          rightNum: null,
          rightText: "",
          kind: "removed",
        });
      } else if (a) {
        added += 1;
        rows.push({
          leftNum: null,
          leftText: "",
          rightNum: rightCursor,
          rightText: a.text,
          kind: "added",
        });
        rightCursor += 1;
      }
    }
  }

  return { rows, added, removed, changed };
}
