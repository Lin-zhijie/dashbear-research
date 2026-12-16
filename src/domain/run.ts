import { z } from "zod";

export const runTypeSchema = z.enum(["explore", "change", "daily"]);
export type RunType = z.infer<typeof runTypeSchema>;

export const runStatusSchema = z.enum(["active", "archived"]);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** 兼容读取历史 SQLite 或磁盘 run.json 中的 completed / cancelled：统一折算为 active。 */
export function normalizeLegacyRunStatus(value: unknown): RunStatus | undefined {
  if (value === "active" || value === "archived") return value;
  if (value === "completed" || value === "cancelled") return "active";
  return undefined;
}

export const archiveCategorySchema = z.enum(["adopted", "lessons", "daily"]);
export type ArchiveCategory = z.infer<typeof archiveCategorySchema>;

export const runDispositionSchema = z.enum(["undecided", "adopted", "lessons", "daily"]);
export type RunDisposition = z.infer<typeof runDispositionSchema>;

/**
 * 治理队列：状态完全由客观事实计算，AI 不声明任何队列状态。
 * - unlanded：存在未应用的 patch（已创建、已校验或已回退）；
 * - active：活跃池，没有未应用 patch，可以被接手；
 * - suspended：未落地满挂起阈值无活动后的标记，任何真实活动都会解除；
 * - archived / unregistered：由归档状态与目录登记决定。
 *
 * 没有「待决策」：需要用户回答的问题直接在对话里问，不在 Run 上留状态；
 * 进展报告只有描述性事实，没有状态字段，因此不参与队列判定。
 */
export const runQueueSchema = z.enum([
  "unlanded",
  "active",
  "archived",
  "unregistered",
  "suspended",
]);
export type RunQueue = z.infer<typeof runQueueSchema>;

export const runHealthSchema = z.enum(["healthy", "warning", "critical"]);
export type RunHealth = z.infer<typeof runHealthSchema>;

export const workspaceModeSchema = z.enum(["none", "direct", "isolated"]);
export type WorkspaceMode = z.infer<typeof workspaceModeSchema>;

export const patchStatusSchema = z.enum(["created", "validated", "applied", "reversed"]);
export type PatchStatus = z.infer<typeof patchStatusSchema>;

export const runSyncOriginSchema = z.enum(["local", "imported"]);
export type RunSyncOrigin = z.infer<typeof runSyncOriginSchema>;

/**
 * 未落地的唯一来源是 patch 状态：只要不是 applied（已创建、已校验、已回退），
 * 这个 Run 就还有对 Run 目录以外的修改没有落地。
 */
export function isUnlandedPatchStatus(status: PatchStatus): boolean {
  return status !== "applied";
}

export interface RunRecord {
  id: string;
  topicId: string;
  runType: RunType;
  status: RunStatus;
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
  archiveCategory?: ArchiveCategory;
  deliveryKey?: string;
  parentRunId?: string;
  disposition: RunDisposition;
  acceptance: string[];
  nonGoals: string[];
  lastActivityAt: string;
  nextCheckAt?: string;
  assigneeId?: string;
  reopenedAt?: string;
  legacy: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  /** 长期未活动后由内核写入的挂起标记；任何真实活动或 resume 都会清除它。 */
  suspendedAt?: string;
  /** 本地创建/接手（local）或仅由工作区磁盘只读同步导入（imported）。 */
  syncOrigin?: RunSyncOrigin;
  /** 最近一次同步观测到的磁盘元数据组合指纹，用于增量快路径。 */
  diskFingerprint?: string;
  /** 磁盘标准目录中当前是否找不到该 Run 目录（例如切换分支或远端移除）。 */
  directoryMissing?: boolean;
  /**
   * 用户收藏标记：独立于状态、队列、挂起与计时，只影响查看。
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
    status: run.status,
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
    ...(run.archiveCategory === undefined ? {} : { archiveCategory: run.archiveCategory }),
    ...(run.deliveryKey === undefined ? {} : { deliveryKey: run.deliveryKey }),
    ...(run.parentRunId === undefined ? {} : { parentRunId: run.parentRunId }),
    disposition: run.disposition,
    acceptance: run.acceptance,
    nonGoals: run.nonGoals,
    lastActivityAt: run.lastActivityAt,
    ...(run.nextCheckAt === undefined ? {} : { nextCheckAt: run.nextCheckAt }),
    ...(run.assigneeId === undefined ? {} : { assigneeId: run.assigneeId }),
    ...(run.reopenedAt === undefined ? {} : { reopenedAt: run.reopenedAt }),
    legacy: run.legacy,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    ...(run.archivedAt === undefined ? {} : { archivedAt: run.archivedAt }),
    ...(run.suspendedAt === undefined ? {} : { suspendedAt: run.suspendedAt }),
    /** 收藏只是独立的查看标记；历史记录缺失该字段时按未收藏处理。 */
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
