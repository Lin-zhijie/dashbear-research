export const guidanceStatusSchemaValues = ["active", "disabled", "archived"] as const;
export type GuidanceStatus = (typeof guidanceStatusSchemaValues)[number];

export interface GuidanceCategoryRecord {
  id: string;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes: string[];
  status: GuidanceStatus;
  priority: number;
  version: number;
  createdBy: string;
  createdByKind: string;
  updatedBy: string;
  updatedByKind: string;
  createdAt: string;
  updatedAt: string;
}

export interface GuidanceEntryRecord {
  id: string;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  contentPath: string;
  taskTypes: string[];
  stages: string[];
  artifactTypes: string[];
  triggers: string[];
  prerequisites: string[];
  acceptanceChecks: string[];
  status: GuidanceStatus;
  version: number;
  source: string;
  createdBy: string;
  createdByKind: string;
  updatedBy: string;
  updatedByKind: string;
  createdAt: string;
  updatedAt: string;
}

/** 内核内置的行动总纲条目 ID：支持管理台覆写与一键恢复出厂默认。 */
export const BUILTIN_PHILOSOPHY_ENTRY_ID = "gent_work_philosophy";
export const BUILTIN_GUIDANCE_SOURCE = "builtin";
export const BUILTIN_OVERRIDE_GUIDANCE_SOURCE = "builtin-override";
export const GLOBAL_GUIDANCE_FLOW_TOPIC_ID = "__global__";

export interface InstructionRule {
  id: string;
  text: string;
  builtin: boolean;
  enabled: boolean;
  overridden?: boolean;
  builtinText?: string;
}

export const l4RuleTriggerValues = ["create_run", "resume_run", "apply_patch", "run_scaffold"] as const;
export type L4RuleTrigger = (typeof l4RuleTriggerValues)[number];

export interface CustomL4Rule {
  id: string;
  title: string;
  trigger: L4RuleTrigger;
  runTypes: string[];
  workflows: string[];
  hint: string;
  recommendedEntryIds: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface L4RuleMatchContext {
  trigger: L4RuleTrigger;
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

const BUILTIN_GUIDANCE_ID_SET = new Set<string>([BUILTIN_PHILOSOPHY_ENTRY_ID]);

export function registerBuiltinGuidanceIds(entryIds: Iterable<string>): void {
  for (const entryId of entryIds) {
    if (typeof entryId === "string" && entryId.trim() !== "") {
      BUILTIN_GUIDANCE_ID_SET.add(entryId);
    }
  }
}

export function isBuiltinGuidanceEntryId(entryId: string): boolean {
  return BUILTIN_GUIDANCE_ID_SET.has(entryId);
}

export function isBuiltinGuidanceEntry(entry: { id: string; source: string }): boolean {
  return entry.source === BUILTIN_GUIDANCE_SOURCE
    || entry.source === BUILTIN_OVERRIDE_GUIDANCE_SOURCE
    || isBuiltinGuidanceEntryId(entry.id);
}

/** L4 按同一上限拆批，避免推荐的调用天然超出正文条数预算。 */
export const GUIDANCE_BATCH_LIMIT = 5;
export const GUIDANCE_BATCH_CHARACTERS = 48_000;
export interface MissingGuidanceEntry {
  entryId: string;
  reason: "not_found" | "inactive" | "over_budget";
}

export interface GuidanceEntryView extends GuidanceEntryRecord {
  categorySlug: string;
  categoryTitle: string;
  categoryStatus: GuidanceStatus;
  builtin: boolean;
  overridden?: boolean;
  content?: string;
  contentOmitted?: "budget";
  builtinContent?: string;
  builtinUpdateAvailable?: boolean;
}

export interface GuidanceCategoryView extends GuidanceCategoryRecord {
  entries: GuidanceEntryView[];
}

export interface GuidanceQueryRecord {
  id: string;
  callerId: string;
  callerKind: string;
  category: string;
  topicId?: string;
  entryId?: string;
  taskType?: string;
  stage?: string;
  artifactType?: string;
  query?: string;
  returnedEntryIds: string[];
  createdAt: string;
}

export interface GuidanceFlowOptions {
  limit?: number;
  sinceIso?: string;
  sinceHours?: number;
  callerId?: string;
  topicId?: string;
}

export interface GuidanceFlowTopic {
  topicId: string;
  title: string;
  queryCount: number;
  lastSeenAt: string;
}

export interface GuidanceFlowSummary {
  totalQueries: number;
  bootstrapCalls: number;
  contentReads: number;
  uniqueEntriesRead: number;
  totalActiveEntries: number;
  coverageRatio: number;
}

export interface GuidanceFlowCaller {
  callerId: string;
  callerKind: string;
  queryCount: number;
  lastSeenAt: string;
}

export interface GuidanceFlowNodeStat {
  entryId: string;
  title: string;
  categoryId: string;
  contentReadCount: number;
  indexSeenCount: number;
  lastHitAt: string | null;
  lastReadAt: string | null;
  callers: string[];
  overridden: boolean;
}

export interface GuidanceFlowEventEntry {
  id: string;
  title: string;
  categoryId: string;
  overridden: boolean;
}

export interface GuidanceFlowEvent {
  id: string;
  at: string;
  callerId: string;
  callerKind: string;
  mode: "bootstrap" | "entry" | "entries" | "category";
  category: string;
  topicId?: string;
  entryId?: string;
  taskType?: string;
  artifactType?: string;
  query?: string;
  returnedEntryIds: string[];
  returnedEntries: GuidanceFlowEventEntry[];
}

export interface GuidanceFlowResult {
  generatedAt: string;
  summary: GuidanceFlowSummary;
  callers: GuidanceFlowCaller[];
  topics: GuidanceFlowTopic[];
  nodeStats: Record<string, GuidanceFlowNodeStat>;
  events: GuidanceFlowEvent[];
}
