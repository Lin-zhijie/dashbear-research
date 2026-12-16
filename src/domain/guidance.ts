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

/** 内核插入的经验条目：正文与元数据以仓库种子为唯一真值，管理台只展示、用户不可编辑。 */
export const BUILTIN_PHILOSOPHY_ENTRY_ID = "gent_work_philosophy";

const BUILTIN_GUIDANCE_ID_SET = new Set<string>([BUILTIN_PHILOSOPHY_ENTRY_ID]);

export function isBuiltinGuidanceEntryId(entryId: string): boolean {
  return BUILTIN_GUIDANCE_ID_SET.has(entryId);
}

export interface GuidanceEntryView extends GuidanceEntryRecord {
  categorySlug: string;
  categoryTitle: string;
  categoryStatus: GuidanceStatus;
  builtin: boolean;
  content?: string;
}

export interface GuidanceCategoryView extends GuidanceCategoryRecord {
  entries: GuidanceEntryView[];
}

export interface GuidanceQueryRecord {
  id: string;
  callerId: string;
  callerKind: string;
  category: string;
  entryId?: string;
  taskType?: string;
  stage?: string;
  artifactType?: string;
  query?: string;
  returnedEntryIds: string[];
  createdAt: string;
}
