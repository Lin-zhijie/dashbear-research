import { z } from "zod";

/** 来源保留可复核的定位符，不读取目标，也不从正文推断登记时间。 */
export const acceptanceAdditionSchema = z.strictObject({
  criterion: z.string().trim().min(1).max(1_000),
  source: z.string().trim().min(1).max(2_048)
    .regex(/^(?:[^\s#]+:[^\s]+|[^\r\n#]+[./\\][^\r\n#]+(?:#.+)?|[^\r\n#]+#.+)$/u,
      "请给出文件路径、文档#章节、链接或带前缀的记录 ID"),
});
export type AcceptanceAddition = z.infer<typeof acceptanceAdditionSchema>;

/** null 表示缺少可确认的审计事实，共用凭据只识别到调用端。 */
const registration = z.object({
  recordedAt: z.string().nullable(),
  callerId: z.string().nullable(),
  callerKind: z.string().nullable(),
});
export const acceptanceHistorySchema = z.object({
  state: z.enum(["missing", "original", "supplemented", "both"]),
  original: registration.extend({
    origin: z.enum(["creation", "unknown"]),
    criteria: z.array(z.string()),
  }).nullable(),
  additions: z.array(registration.extend(acceptanceAdditionSchema.shape)),
  detail: z.string(),
});
export type AcceptanceHistory = z.infer<typeof acceptanceHistorySchema>;

export const runTypeSchema = z.enum(["explore", "change", "daily"]);
export type RunType = z.infer<typeof runTypeSchema>;

export const workspaceModeSchema = z.enum(["none", "direct", "isolated"]);
export type WorkspaceMode = z.infer<typeof workspaceModeSchema>;

export const patchStatusSchema = z.enum(["created", "validated", "applied", "reversed"]);
export type PatchStatus = z.infer<typeof patchStatusSchema>;

export const runSyncOriginSchema = z.enum(["local", "imported"]);
export type RunSyncOrigin = z.infer<typeof runSyncOriginSchema>;

export interface RunRecord {
  id: string;
  topicId: string;
  runType: RunType;
  title: string;
  goal: string;
  slug: string;
  categories: string[];
  tags: string[];
  directoryPath: string;
  relativeDirectory: string;
  sequenceNumber: number;
  runDate: string;
  bucketKey?: string;
  version: number;
  owner: {
    id: string;
    kind: "external-agent" | "dsh-session" | "user-ui";
  };
  baseCommit?: string;
  candidatePath?: string;
  candidateStatus: "none" | "direct" | "prepared";
  deliveryKey?: string;
  parentRunId?: string;
  acceptance: string[];
  nonGoals: string[];
  lastActivityAt: string;
  assigneeId?: string;
  legacy: boolean;
  createdAt: string;
  updatedAt: string;
  /** 本地创建/接手（local）或仅由工作区磁盘只读同步导入（imported）。 */
  syncOrigin?: RunSyncOrigin;
  /** 最近一次同步观测到的磁盘元数据组合指纹，用于增量快路径。 */
  diskFingerprint?: string;
  /** 磁盘标准目录中当前是否找不到该 Run 目录（例如切换分支或远端移除）。 */
  directoryMissing?: boolean;
  /**
   * 用户收藏标记：不改变排序，保护整条任务免受自动清理。
   * 只保存在本机内核数据库，不写入 run.json 等工作区文件。
   */
  favorite: boolean;
}

export interface PatchRecord {
  id: string;
  runId: string;
  title: string;
  slug: string;
  source: "candidate" | "official-dirty";
  baseCommit: string;
  patchPath: string;
  manifestPath: string;
  sha256: string;
  status: PatchStatus;
  affectedPaths: string[];
  validation: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  appliedAt?: string;
  reversedAt?: string;
}

export function visibleRun(run: RunRecord) {
  return {
    id: run.id,
    topicId: run.topicId,
    runType: run.runType,
    title: run.title,
    goal: run.goal,
    slug: run.slug,
    categories: run.categories,
    tags: run.tags,
    directoryPath: run.directoryPath,
    relativeDirectory: run.relativeDirectory,
    version: run.version,
    owner: run.owner,
    ...(run.baseCommit === undefined ? {} : { baseCommit: run.baseCommit }),
    ...(run.candidatePath === undefined ? {} : { candidatePath: run.candidatePath }),
    candidateStatus: run.candidateStatus,
    ...(run.deliveryKey === undefined ? {} : { deliveryKey: run.deliveryKey }),
    ...(run.parentRunId === undefined ? {} : { parentRunId: run.parentRunId }),
    acceptance: run.acceptance,
    nonGoals: run.nonGoals,
    lastActivityAt: run.lastActivityAt,
    ...(run.assigneeId === undefined ? {} : { assigneeId: run.assigneeId }),
    legacy: run.legacy,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    /** 收藏保护整条任务，根 tmp/ 仍按设置清理。历史记录缺失该字段时按未收藏处理。 */
    favorite: run.favorite === true,
  };
}

export function visiblePatch(patch: PatchRecord) {
  return {
    id: patch.id,
    runId: patch.runId,
    title: patch.title,
    slug: patch.slug,
    source: patch.source,
    baseCommit: patch.baseCommit,
    patchPath: patch.patchPath,
    manifestPath: patch.manifestPath,
    sha256: patch.sha256,
    status: patch.status,
    affectedPaths: patch.affectedPaths,
    validation: patch.validation,
    createdAt: patch.createdAt,
    updatedAt: patch.updatedAt,
    ...(patch.appliedAt === undefined ? {} : { appliedAt: patch.appliedAt }),
    ...(patch.reversedAt === undefined ? {} : { reversedAt: patch.reversedAt }),
  };
}
