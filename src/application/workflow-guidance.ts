import { GUIDANCE_BATCH_LIMIT } from "../domain/guidance.js";
import type { ReadmeRequirement } from "./readme-service.js";
import { promises as fs } from "node:fs";

/**
 * 第四层：改动分类、Playbook 推荐与正式化路径的即时引导（创建 / 拉起 Run 时返回）。
 *
 * 内核不再维护路径权限分级：没有"哪些路径必须走 patch"的清单，
 * Run 类型、是否建 Run、是否建 worktree 都由 Agent 按改动本身判断。
 * 这里只把判断依据、推荐 Playbook ID、默认路径（patch 优先）与小改动的省事走法递到手边，
 * 纯建议、不构成门禁，也不改变任何工具的可用性。
 */
export const NARRATIVE_REPORT_GUIDANCE_ID = "gent_usage_narrative_report";

export const RUN_SPLIT_PROGRESS_VERSION_THRESHOLD = 15;
export const RUN_SPLIT_PATCH_COUNT_THRESHOLD = 5;
export const RUN_SPLIT_ROOT_LOOSE_ENTRIES_THRESHOLD = 20;

const STANDARD_RUN_ROOT_ENTRIES = new Set<string>([
  "README.md",
  "run.json",
  "progress.json",
  "contract.json",
  "manifest.json",
  "docs",
  "inputs",
  "evidence",
  "artifacts",
  "patches",
  "releases",
  "tmp",
  ".gitignore",
]);

export interface RunSplitMetrics {
  progressVersion?: number;
  patchCount?: number;
  rootLooseEntries?: number;
}

/** 轻量单层扫描 Run 根目录，统计未归入标准子目录的散落文件/目录数（仅用于单 Run 详情/拉起，不用于列表）。 */
export async function countRunRootLooseEntries(directoryPath: string): Promise<number> {
  try {
    const entries = await fs.readdir(directoryPath);
    let loose = 0;
    for (const name of entries) {
      if (!STANDARD_RUN_ROOT_ENTRIES.has(name)) loose++;
    }
    return loose;
  } catch {
    return 0;
  }
}

export function buildRunSplitReminder(metrics?: RunSplitMetrics): string | undefined {
  if (metrics === undefined) return undefined;
  const reasons: string[] = [];
  if (
    metrics.progressVersion !== undefined
    && metrics.progressVersion >= RUN_SPLIT_PROGRESS_VERSION_THRESHOLD
  ) {
    reasons.push(`progressVersion=${metrics.progressVersion}`);
  }
  if (
    metrics.patchCount !== undefined
    && metrics.patchCount >= RUN_SPLIT_PATCH_COUNT_THRESHOLD
  ) {
    reasons.push(`patches=${metrics.patchCount}`);
  }
  if (
    metrics.rootLooseEntries !== undefined
    && metrics.rootLooseEntries >= RUN_SPLIT_ROOT_LOOSE_ENTRIES_THRESHOLD
  ) {
    reasons.push(`rootLooseEntries=${metrics.rootLooseEntries}`);
  }
  if (reasons.length === 0) return undefined;
  return `${reasons.join("，")}。若阶段已收口，补齐结果后用 dashbear run archive 归档并链接接续。`;
}

export type L4Trigger = "create_run" | "resume_run" | "apply_patch" | "run_scaffold";

export interface L4RuleMatchContext {
  trigger: L4Trigger;
  runType?: string;
  workflow?: string;
  categories?: readonly string[];
}

export interface MatchedL4Rule {
  id: string;
  title: string;
  hint: string;
  recommendedEntryIds: string[];
}

export type L4RuleMatcher = (context: L4RuleMatchContext) => MatchedL4Rule[];

export interface CustomL4Hint {
  id: string;
  title: string;
  hint: string;
}

export interface GuidanceNextRead {
  tool: "research_get_guidance";
  arguments: { entryId: string } | { entryIds: string[] };
  reason: string;
}

export const WORKFLOW_PLAYBOOK_MAP: Readonly<Record<string, string>> = {
  "research-ideation": "gent_wf_research_ideation",
  "experiment-study": "gent_wf_experiment_study",
  "architecture-plan": "gent_wf_architecture_plan",
  "code-change": "gent_wf_code_change",
  "research-resume": "gent_wf_research_resume",
};

const GUIDANCE_NEXT_READ_REASONS: Readonly<Record<string, string>> = {
  gent_wf_research_ideation: "读取科研构思与想法核验 Playbook，动手前先核查前人工作、确认问题价值与实质差异",
  gent_wf_experiment_study: "读取实验设计与验证 Playbook，动手前先核查前人参考并对齐对照口径与证据留存",
  gent_wf_architecture_plan: "读取架构设计与方案规划 Playbook，先收敛取舍与边界再实施",
  gent_wf_code_change: "读取代码修改与 Patch 落地 Playbook，对齐改动范围、测试与 patch 流程",
  gent_wf_research_resume: "读取任务恢复与接续 Playbook，先核对既有进展与遗留 patch 再动手",
  gent_usage_narrative_report: "读取自由叙事汇报指南，确保 Run README 面向研究者讲清前因后果与结果依据",
};

export function mergeRecommendedGuidanceIds(
  baseIds: readonly string[],
  matchedRules?: readonly MatchedL4Rule[],
): string[] {
  const ids: string[] = [];
  const push = (rawId: string) => {
    const id = rawId.trim();
    if (id.length > 0 && !ids.includes(id)) ids.push(id);
  };
  for (const id of baseIds) push(id);
  if (matchedRules !== undefined) {
    for (const rule of matchedRules) {
      for (const id of rule.recommendedEntryIds) push(id);
    }
  }
  return ids;
}

export function toCustomL4Hints(matchedRules?: readonly MatchedL4Rule[]): CustomL4Hint[] {
  if (matchedRules === undefined || matchedRules.length === 0) return [];
  return matchedRules.map(rule => ({
    id: rule.id,
    title: rule.title,
    hint: rule.hint,
  }));
}

export function buildGuidanceNextRead(
  recommendedGuidanceIds: readonly string[],
  matchedRules?: readonly MatchedL4Rule[],
): GuidanceNextRead[] {
  const customReasonByEntryId = new Map<string, string>();
  if (matchedRules !== undefined) {
    for (const rule of matchedRules) {
      for (const rawId of rule.recommendedEntryIds) {
        const id = rawId.trim();
        if (id.length > 0 && !customReasonByEntryId.has(id)) {
          customReasonByEntryId.set(id, `自定义 L4 规则「${rule.title}」推荐阅读`);
        }
      }
    }
  }
  // 保序去重后按服务端的正文预算分批。单条仍沿用原参数，保留每批对应的推荐理由。
  const ids = mergeRecommendedGuidanceIds(recommendedGuidanceIds);
  const calls: GuidanceNextRead[] = [];
  for (let offset = 0; offset < ids.length; offset += GUIDANCE_BATCH_LIMIT) {
    const entryIds = ids.slice(offset, offset + GUIDANCE_BATCH_LIMIT);
    const reasons = entryIds.map(id => GUIDANCE_NEXT_READ_REASONS[id]
      ?? customReasonByEntryId.get(id)
      ?? "当前动作推荐阅读的配套经验条目");
    calls.push({
      tool: "research_get_guidance",
      arguments: entryIds.length === 1 ? { entryId: entryIds[0]! } : { entryIds },
      reason: [...new Set(reasons)].join("；"),
    });
  }
  return calls;
}

export function resolveRecommendedGuidanceIds(input: {
  runType: string;
  categories?: readonly string[];
  workflow?: string;
  action?: "create" | "get" | "resume";
  readmeStatus?: ReadmeRequirement["status"] | undefined;
}): string[] {
  const ids: string[] = [];
  const push = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };

  const candidates: string[] = [];
  if (input.workflow !== undefined) {
    const normalized = input.workflow.trim().toLowerCase();
    if (normalized.length > 0) candidates.push(normalized);
  }
  if (input.categories !== undefined) {
    for (const category of input.categories) {
      const normalized = category.trim().toLowerCase();
      if (normalized.length > 0) candidates.push(normalized);
    }
  }

  let matchedWorkflow = false;
  for (const key of candidates) {
    const mapped = WORKFLOW_PLAYBOOK_MAP[key];
    if (mapped !== undefined) {
      push(mapped);
      matchedWorkflow = true;
    }
  }

  if (input.action === "resume") {
    push("gent_wf_research_resume");
  } else if (!matchedWorkflow && input.runType === "change") {
    push("gent_wf_code_change");
  }

  if (input.readmeStatus !== "complete") push(NARRATIVE_REPORT_GUIDANCE_ID);
  return ids;
}

/** 同一份报告差额用于进展、归档与自动归档。只提醒可核实的缺口，不断言结论真伪。 */
export function reportBreadcrumb(report?: ReadmeRequirement, lessons = false) {
  const reasons = [...(report?.report?.findings ?? [])];
  if (report?.danglingAssets.length) reasons.push("主报告存在失效链接");
  if (report?.status === "pending") reasons.push("请删除占位提示");
  if (report?.status !== "complete" && !reasons.length) reasons.push("主报告尚缺有效正文");
  if (lessons) reasons.push("lessons 请写清否定或未采纳依据与适用边界");
  if (!reasons.length) return undefined;
  return {
    hint: reasons.join("。"),
    ...(report?.report ? { facts: report.report } : {}),
    nextRead: buildGuidanceNextRead([NARRATIVE_REPORT_GUIDANCE_ID]),
  };
}

export interface WorkflowGuidance {
  hint: string;
  recommendedGuidanceIds: string[];
  customHints?: CustomL4Hint[];
  researchReminder?: string;
  acceptanceReminder?: string;
  splitReminder?: string;
  runTypeChoice: {
    hint: string;
    daily: string;
  };
  patchFirst: {
    hint: string;
    exceptions: string[];
  };
  lightPatch: {
    hint: string;
    createPatch: {
      tool: "research_create_patch";
      arguments: Record<string, unknown>;
    };
  };
  dailyReport: string;
}

export function buildWorkflowGuidance(
  run: { id: string; version: number; runType: string; categories?: readonly string[] },
  options?: {
    workflow?: string;
    action?: "create" | "get" | "resume";
    matchedRules?: readonly MatchedL4Rule[];
    splitMetrics?: RunSplitMetrics;
    readmeStatus?: ReadmeRequirement["status"] | undefined;
  },
): WorkflowGuidance {
  const baseIds = resolveRecommendedGuidanceIds({
    readmeStatus: options?.readmeStatus,
    runType: run.runType,
    ...(run.categories === undefined ? {} : { categories: run.categories }),
    ...(options?.workflow === undefined ? {} : { workflow: options.workflow }),
    ...(options?.action === undefined ? {} : { action: options.action }),
  });
  const recommendedGuidanceIds = mergeRecommendedGuidanceIds(baseIds, options?.matchedRules);
  const customHints = toCustomL4Hints(options?.matchedRules);
  const splitReminder = buildRunSplitReminder(options?.splitMetrics);
  const needsResearchReminder = run.runType === "explore"
    || recommendedGuidanceIds.includes("gent_wf_research_ideation")
    || recommendedGuidanceIds.includes("gent_wf_experiment_study");
  return {
    hint: "同一交付优先接续，独立验收可并行。",
    recommendedGuidanceIds,
    ...(customHints.length > 0 ? { customHints } : {}),
    ...(needsResearchReminder
      ? {
        researchReminder:
          "提出新方案前核对前作与最强基线。",
      }
      : {}),
    ...(splitReminder === undefined ? {} : { splitReminder }),
    runTypeChoice: {
      hint:
        "小改动复用 daily，调研用 explore，正式交付用 change。",
      daily:
        "一个 daily 承载当天全部小改动：每个语义一个 patch，标题写清作用；同一 daily 里叠加很多 patch 是常规做法，不必为每个 patch 新建 Run。",
    },
    patchFirst: {
      hint:
        "优先生成、校验和应用 patch，落地不代表提交。",
      exceptions: [
        "数据库迁移文件：执行后无法回退，直接改并在 Run 里写清影响与回滚方式",
        "依赖锁文件与构建产物：由工具生成，不手工进 patch",
        "大规模目录搬迁或数据重排：用 Git diff、搬迁清单与路径映射交付",
        "runs/**/tmp/** 等临时内容：随用随清，不作正式证据",
      ],
    },
    lightPatch: {
      hint:
        "小改动不必新建 worktree：直接在正式工作区改，再用 research_create_patch(source=\"official-dirty\") 以当前 HEAD（或显式 baseCommit）为基线生成 patch，校验后应用。只有需要干净基线隔离验证的较大改动，才用 research_prepare_run_workspace 建独享 worktree。",
      createPatch: {
        tool: "research_create_patch",
        arguments: {
          runId: run.id,
          expectedVersion: run.version,
          title: "<一句话说明这处改动>",
          source: "official-dirty",
          validateAfterCreate: true,
        },
      },
    },
    dailyReport:
      "daily 同样要写 README：用简洁自由叙事记清当天每处改动的前因、改了什么与验证结果，收口时形成可读小结；不要让 daily 变成没有说明的 patch 堆。",
  };
}
