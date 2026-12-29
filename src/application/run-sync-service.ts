import { createHash } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { logKernelEvent } from "../audit/kernel-log.js";
import {
  archiveCategorySchema,
  normalizeLegacyRunStatus,
  patchStatusSchema,
  runDispositionSchema,
  runTypeSchema,
  type ArchiveCategory,
  type PatchRecord,
  type RunDisposition,
  type RunRecord,
  type RunStatus,
  type RunType,
} from "../domain/run.js";
import {
  type RunProgressRecord,
  type RunProgressReference,
} from "../domain/run-progress.js";
import type { TopicRecord } from "../domain/types.js";
import { assertInside } from "../infrastructure/filesystem.js";
import { git } from "../infrastructure/git.js";
import { KernelDatabase } from "../storage/database.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunRepository, type SyncRunUpsertRecord } from "../storage/run-repository.js";
import { DIRECTORY_DATE_SEQUENCE_REGEX } from "./run-name.js";

const RUN_ID_REGEX = /^run_[0-9a-f-]{36}$/i;
const PATCH_ID_REGEX = /^pat_[0-9a-f-]{36}$/i;
const OWNER_KINDS = new Set(["external-agent", "dsh-session", "user-ui"]);

export interface StandardRunRoot {
  segments: readonly string[];
  archived: boolean;
  defaultRunType?: RunType;
  archiveCategory?: ArchiveCategory;
}

export const STANDARD_RUN_ROOTS: readonly StandardRunRoot[] = [
  { segments: ["runs", "change"], archived: false, defaultRunType: "change" },
  { segments: ["runs", "explore"], archived: false, defaultRunType: "explore" },
  { segments: ["runs", "daily"], archived: false, defaultRunType: "daily" },
  { segments: ["runs", "archive", "adopted"], archived: true, archiveCategory: "adopted" },
  { segments: ["runs", "archive", "lessons"], archived: true, archiveCategory: "lessons" },
  { segments: ["runs", "archive", "daily"], archived: true, archiveCategory: "daily" },
] as const;

export interface ParsedDiskRun {
  /** 只供对账保留原始声明，不改变同步按归档根确定的投影状态。 */
  declaredStatus?: unknown;
  relativeDirectory?: string;
  id: string;
  runType: RunType;
  status: RunStatus;
  title: string;
  goal: string;
  slug: string;
  categories: string[];
  tags: string[];
  sequenceNumber: number;
  runDate: string;
  bucketKey?: string;
  version: number;
  owner: { id: string; kind: RunRecord["owner"]["kind"] };
  baseCommit?: string;
  candidatePath?: string;
  candidateStatus: RunRecord["candidateStatus"];
  archiveCategory?: ArchiveCategory;
  deliveryKey?: string;
  parentRunId?: string;
  disposition: RunDisposition;
  acceptance: string[];
  nonGoals: string[];
  lastActivityAt: string;
  keepOpen: boolean;
  nextCheckAt?: string;
  assigneeId?: string;
  reopenedAt?: string;
  legacy: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  suspendedAt?: string;
}

export type RunDirectoryInspection =
  | { kind: "valid"; run: ParsedDiskRun }
  | { kind: "missing-run-json" }
  | { kind: "invalid-run-json"; reason: string; readError?: boolean };

export interface DuplicateRunIdReport {
  runId: string;
  primaryRelativeDirectory: string;
  duplicateRelativeDirectory: string;
}

export interface SyncTopicOptions {
  /** 跳过增量签名快路径，强制重新核对全部目录。 */
  force?: boolean;
  /** 是否允许把本机曾主动删除登记（存在 tombstone）的 Run 重新导入。 */
  includeTombstoned?: boolean;
}

export interface SyncTopicResult {
  topicId: string;
  skipped: boolean;
  imported: number;
  updated: number;
  migrated: number;
  missing: number;
  skippedTombstoned: number;
  localAhead: string[];
  duplicateRunIds: DuplicateRunIdReport[];
  importedRunIds: string[];
  updatedRunIds: string[];
  migratedRunIds: string[];
  missingRunIds: string[];
}

interface ScannedCandidate {
  root: StandardRunRoot;
  directoryPath: string;
  relativeDirectory: string;
  fingerprint: string;
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function statSignature(filePath: string): Promise<string> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return "nonfile";
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(() => true, () => false);
}

async function directDirectories(directory: string): Promise<string[]> {
  if (!(await exists(directory))) return [];
  return (await fs.readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function referenceList(value: unknown): RunProgressReference[] {
  if (!Array.isArray(value)) return [];
  const result: RunProgressReference[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.path !== "string" || record.path.trim().length === 0) continue;
    result.push({
      path: record.path,
      ...(typeof record.note === "string" && record.note.trim().length > 0 ? { note: record.note } : {}),
    });
  }
  return result;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseDateAndSequence(directoryPath: string, raw: Record<string, unknown>, createdAt: string): {
  runDate: string;
  sequenceNumber: number;
} {
  const fromJsonDate = typeof raw.runDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.runDate)
    ? raw.runDate
    : undefined;
  const fromJsonSeq = typeof raw.sequenceNumber === "number"
    && Number.isInteger(raw.sequenceNumber)
    && raw.sequenceNumber >= 1
    ? raw.sequenceNumber
    : undefined;
  const match = DIRECTORY_DATE_SEQUENCE_REGEX.exec(path.basename(directoryPath));
  const fromDirDate = match?.[1];
  const fromDirSeq = match?.[2] === undefined ? undefined : Number.parseInt(match[2], 10);
  const fallbackDate = /^\d{4}-\d{2}-\d{2}/.test(createdAt)
    ? createdAt.slice(0, 10)
    : "1970-01-01";
  return {
    runDate: fromJsonDate ?? fromDirDate ?? fallbackDate,
    sequenceNumber: fromJsonSeq ?? (fromDirSeq !== undefined && Number.isInteger(fromDirSeq) && fromDirSeq >= 1 ? fromDirSeq : 1),
  };
}

/**
 * 只读检查某个磁盘目录是否包含内核签发的合法 run.json。
 * RunSyncService 与 RunGovernanceService 共用本函数，保证“可同步 Run”与“未登记目录”口径一致。
 */
export async function inspectRunDirectory(
  directoryPath: string,
  context?: { archived?: boolean; archiveCategory?: ArchiveCategory; defaultRunType?: RunType },
): Promise<RunDirectoryInspection> {
  const runJson = path.join(directoryPath, "run.json");
  let rawText: string;
  try {
    rawText = await fs.readFile(runJson, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "missing-run-json" };
    }
    return {
      kind: "invalid-run-json",
      readError: true,
      reason: `无法读取 run.json：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(rawText);
  } catch (error) {
    return {
      kind: "invalid-run-json",
      reason: `run.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (typeof parsedUnknown !== "object" || parsedUnknown === null || Array.isArray(parsedUnknown)) {
    return { kind: "invalid-run-json", reason: "run.json 顶层必须是 JSON 对象" };
  }
  const raw = parsedUnknown as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!RUN_ID_REGEX.test(id)) {
    return { kind: "invalid-run-json", reason: "run.json 缺少合法的 run_<uuid> 编号" };
  }
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (title.length === 0) {
    return { kind: "invalid-run-json", reason: "run.json 缺少标题（title）" };
  }
  const runTypeParsed = runTypeSchema.safeParse(raw.runType ?? context?.defaultRunType);
  if (!runTypeParsed.success) {
    return { kind: "invalid-run-json", reason: "run.json 缺少合法的 runType" };
  }
  const normalizedStatus = context?.archived ? "archived" : normalizeLegacyRunStatus(raw.status);
  if (normalizedStatus === undefined) {
    return { kind: "invalid-run-json", reason: "run.json 缺少合法的 status" };
  }
  const goal = typeof raw.goal === "string" ? raw.goal : title;
  const createdAt = optionalString(raw.createdAt) ?? optionalString(raw.updatedAt) ?? new Date(0).toISOString();
  const updatedAt = optionalString(raw.updatedAt) ?? createdAt;
  const lastActivityAt = optionalString(raw.lastActivityAt) ?? updatedAt;
  const slug = optionalString(raw.slug) ?? (path.basename(directoryPath).replace(DIRECTORY_DATE_SEQUENCE_REGEX, "") || "run");
  const { runDate, sequenceNumber } = parseDateAndSequence(directoryPath, raw, createdAt);
  const rawOwner = typeof raw.owner === "object" && raw.owner !== null
    ? (raw.owner as Record<string, unknown>)
    : undefined;
  const ownerKindRaw = typeof rawOwner?.kind === "string" && OWNER_KINDS.has(rawOwner.kind)
    ? (rawOwner.kind as RunRecord["owner"]["kind"])
    : "external-agent";
  const ownerId = optionalString(rawOwner?.id) ?? "external-sync";
  const archiveCategoryParsed = archiveCategorySchema.safeParse(
    context?.archived ? (raw.archiveCategory ?? context.archiveCategory) : raw.archiveCategory,
  );
  const dispositionParsed = runDispositionSchema.safeParse(
    raw.disposition ?? (archiveCategoryParsed.success ? archiveCategoryParsed.data : "undecided"),
  );
  const candidateStatusRaw = raw.candidateStatus === "direct" || raw.candidateStatus === "prepared" || raw.candidateStatus === "none"
    ? raw.candidateStatus
    : "none";
  const version = typeof raw.version === "number" && Number.isInteger(raw.version) && raw.version >= 1
    ? raw.version
    : 1;

  const bucketKey = optionalString(raw.bucketKey);
  const baseCommit = optionalString(raw.baseCommit);
  const candidatePath = optionalString(raw.candidatePath);
  const deliveryKey = optionalString(raw.deliveryKey);
  const parentRunId = typeof raw.parentRunId === "string" && RUN_ID_REGEX.test(raw.parentRunId)
    ? raw.parentRunId
    : undefined;
  const nextCheckAt = optionalString(raw.nextCheckAt);
  const assigneeId = optionalString(raw.assigneeId);
  const reopenedAt = optionalString(raw.reopenedAt);
  const archivedAt = optionalString(raw.archivedAt) ?? (normalizedStatus === "archived" ? updatedAt : undefined);
  const keepOpen = normalizedStatus === "active" && raw.keepOpen === true;
  const suspendedAt = keepOpen ? undefined : optionalString(raw.suspendedAt);

  return {
    kind: "valid",
    run: {
      id,
      ...(typeof raw.relativeDirectory === "string" ? { relativeDirectory: raw.relativeDirectory } : {}),
      runType: runTypeParsed.data,
      status: normalizedStatus,
      declaredStatus: raw.status,
      title,
      goal,
      slug,
      categories: stringList(raw.categories),
      tags: stringList(raw.tags),
      sequenceNumber,
      runDate,
      ...(bucketKey === undefined ? {} : { bucketKey }),
      version,
      owner: { id: ownerId, kind: ownerKindRaw },
      ...(baseCommit === undefined ? {} : { baseCommit }),
      ...(candidatePath === undefined ? {} : { candidatePath }),
      candidateStatus: candidateStatusRaw,
      ...(archiveCategoryParsed.success ? { archiveCategory: archiveCategoryParsed.data } : {}),
      ...(deliveryKey === undefined ? {} : { deliveryKey }),
      ...(parentRunId === undefined ? {} : { parentRunId }),
      disposition: dispositionParsed.success ? dispositionParsed.data : "undecided",
      acceptance: stringList(raw.acceptance),
      nonGoals: stringList(raw.nonGoals),
      lastActivityAt,
      keepOpen,
      ...(nextCheckAt === undefined ? {} : { nextCheckAt }),
      ...(assigneeId === undefined ? {} : { assigneeId }),
      ...(reopenedAt === undefined ? {} : { reopenedAt }),
      legacy: raw.legacy === true,
      createdAt,
      updatedAt,
      ...(archivedAt === undefined ? {} : { archivedAt }),
      ...(suspendedAt === undefined ? {} : { suspendedAt }),
    },
  };
}

function isoMax(...values: Array<string | undefined>): string {
  let best = "";
  for (const value of values) {
    if (value !== undefined && value > best) best = value;
  }
  return best || new Date(0).toISOString();
}

function isLocalAhead(
  existing: RunRecord,
  existingProgress: RunProgressRecord | undefined,
  diskRun: ParsedDiskRun,
  diskProgress: RunProgressRecord | undefined,
): boolean {
  if (existing.syncOrigin !== "local") return false;
  const runLocalNewer = existing.updatedAt > diskRun.updatedAt
    || (existing.updatedAt === diskRun.updatedAt && existing.version > diskRun.version);
  const progressLocalNewer = existingProgress !== undefined
    && diskProgress !== undefined
    && (existingProgress.updatedAt > diskProgress.updatedAt
      || (existingProgress.updatedAt === diskProgress.updatedAt && existingProgress.version > diskProgress.version));
  if (!runLocalNewer && !progressLocalNewer) return false;
  const diskStrictlyNewer = diskRun.updatedAt > existing.updatedAt
    || (diskProgress !== undefined && existingProgress !== undefined && diskProgress.updatedAt > existingProgress.updatedAt);
  return !diskStrictlyNewer;
}

async function patchesDirectorySignature(patchesDir: string): Promise<string> {
  if (!(await exists(patchesDir))) return "none";
  const entries = (await fs.readdir(patchesDir, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isFile() && entry.name.endsWith(".json"))
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right));
  if (entries.length === 0) return "empty";
  const sigs = await Promise.all(
    entries.map(async name => `${name}:${await statSignature(path.join(patchesDir, name))}`),
  );
  return sigs.join(",");
}

/** 计算单个 Run 目录的轻量元数据指纹（只做 stat，不读正文），用于增量同步快路径。 */
export async function computeRunDiskFingerprint(
  directoryPath: string,
  relativeDirectory: string,
): Promise<string> {
  const [runSig, progressSig, manifestSig, patchesSig] = await Promise.all([
    statSignature(path.join(directoryPath, "run.json")),
    statSignature(path.join(directoryPath, "progress.json")),
    statSignature(path.join(directoryPath, "manifest.json")),
    patchesDirectorySignature(path.join(directoryPath, "patches")),
  ]);
  return sha256Text(`${relativeDirectory}|${runSig}|${progressSig}|${manifestSig}|${patchesSig}`);
}

/** 本机写完磁盘镜像后立即记下当前指纹，避免下次列表扫描重复解析或覆盖本机状态。 */
export async function stampRunDiskFingerprint(
  runs: RunRepository,
  run: Pick<RunRecord, "id" | "directoryPath" | "relativeDirectory">,
): Promise<void> {
  const fingerprint = await computeRunDiskFingerprint(run.directoryPath, run.relativeDirectory).catch(() => undefined);
  if (fingerprint !== undefined) runs.setDiskFingerprint(run.id, fingerprint);
}

/**
 * 跨端 Run 自动发现与工作区同步服务。
 *
 * 严格单向只读投影（磁盘结构化元数据 → 本机 SQLite）：
 * - 绝不改写工作区中的 run.json、progress.json、manifest.json 或 README.md；
 * - 仅导入携带合法 run.json（含 run_<uuid>）的内核签发目录，不把任意目录当作 Run；
 * - 尊重本机 tombstone；支持同 run.id 跨目录迁移（活跃 ↔ 归档）；
 * - 磁盘目录消失时不删本机记录，仅标记 directory_missing。
 */
export class RunSyncService {
  private readonly runs: RunRepository;
  private readonly progress: RunProgressRepository;
  private readonly governance: RunGovernanceRepository;
  private readonly lastTopicSignatures = new Map<string, string>();
  private readonly localAheadByTopic = new Map<string, Set<string>>();
  private readonly duplicatesByTopic = new Map<string, DuplicateRunIdReport[]>();
  /** 同一课题的工作区同步按 topicId 串行化，避免启动异步同步与列表读取并发交错写回。 */
  private readonly topicQueues = new Map<string, Promise<void>>();

  constructor(private readonly database: KernelDatabase) {
    this.runs = new RunRepository(database.connection);
    this.progress = new RunProgressRepository(database.connection);
    this.governance = new RunGovernanceRepository(database.connection);
  }

  /** 读取最近一次同步记录的“本机状态领先于磁盘”提示，用于 Run 体检项。 */
  isLocalAhead(topicId: string, runId: string): boolean {
    return this.localAheadByTopic.get(topicId)?.has(runId) === true;
  }

  /** 读取最近一次同步观测到的重复 run.id 冲突列表。 */
  duplicateRunIds(topicId: string): DuplicateRunIdReport[] {
    return this.duplicatesByTopic.get(topicId) ?? [];
  }

  /** 主动使某课题的增量签名缓存失效（如显式删除登记或强制重扫前）。 */
  invalidateTopic(topicId: string): void {
    this.lastTopicSignatures.delete(topicId);
  }

  async syncTopic(topic: TopicRecord, options: SyncTopicOptions = {}): Promise<SyncTopicResult> {
    const key = topic.id;
    const previous = this.topicQueues.get(key) ?? Promise.resolve();
    const result = previous.then(() => this.syncTopicOnce(topic, options));
    const tail = result.then(() => undefined, () => undefined);
    this.topicQueues.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.topicQueues.get(key) === tail) this.topicQueues.delete(key);
    }
  }

  private async syncTopicOnce(topic: TopicRecord, options: SyncTopicOptions = {}): Promise<SyncTopicResult> {
    const empty: SyncTopicResult = {
      topicId: topic.id,
      skipped: false,
      imported: 0,
      updated: 0,
      migrated: 0,
      missing: 0,
      skippedTombstoned: 0,
      localAhead: [],
      duplicateRunIds: [],
      importedRunIds: [],
      updatedRunIds: [],
      migratedRunIds: [],
      missingRunIds: [],
    };
    if (!(await exists(topic.workspaceRoot))) return { ...empty, skipped: true };

    // 先取得已发布集合，再做异步扫描。预留期间的观测即使延迟到发布后也没有写回资格。
    const existingRuns = this.runs.listByTopic(topic.id);
    const candidates = await this.scanCandidates(topic);
    const tombstones = this.governance.listTombstones(topic.id);
    const tombstonedIds = new Set(tombstones.map(item => item.runId));
    const topicSignature = sha256Text(JSON.stringify({
      includeTombstoned: options.includeTombstoned === true,
      tombstones: [...tombstonedIds].sort(),
      existingCount: existingRuns.length,
      existingMissingCount: existingRuns.filter(run => run.directoryMissing === true).length,
      candidates: candidates.map(item => `${item.relativeDirectory}|${item.fingerprint}`),
    }));

    if (!options.force && this.lastTopicSignatures.get(topic.id) === topicSignature) {
      return {
        ...empty,
        skipped: true,
        localAhead: [...(this.localAheadByTopic.get(topic.id) ?? [])],
        duplicateRunIds: this.duplicatesByTopic.get(topic.id) ?? [],
      };
    }

    const existingById = new Map(existingRuns.map(run => [run.id, run]));
    const existingByPath = new Map(existingRuns.map(run => [path.resolve(run.directoryPath).toLowerCase(), run]));

    // 快路径：如果目录和指纹都与 DB 完全一致，可直接跳过 JSON 解析。
    const parsedEntries: Array<{ candidate: ScannedCandidate; run: ParsedDiskRun }> = [];
    const seenIds = new Set<string>();
    const unchangedById = new Map<string, ScannedCandidate>();

    for (const candidate of candidates) {
      const normalizedPath = path.resolve(candidate.directoryPath).toLowerCase();
      const matched = existingByPath.get(normalizedPath);
      if (
        !options.force
        && matched !== undefined
        && matched.diskFingerprint === candidate.fingerprint
        && matched.directoryMissing !== true
      ) {
        seenIds.add(matched.id);
        unchangedById.set(matched.id, candidate);
        continue;
      }
      const inspection = await inspectRunDirectory(candidate.directoryPath, {
        archived: candidate.root.archived,
        ...(candidate.root.archiveCategory === undefined ? {} : { archiveCategory: candidate.root.archiveCategory }),
        ...(candidate.root.defaultRunType === undefined ? {} : { defaultRunType: candidate.root.defaultRunType }),
      });
      if (inspection.kind !== "valid") continue;
      parsedEntries.push({ candidate, run: inspection.run });
    }

    // 处理磁盘重复 run.id 冲突：保留已有路径或 updatedAt 最新者，冲突目录记录到 duplicateRunIds。
    const duplicateRunIds: DuplicateRunIdReport[] = [];
    const groupedById = new Map<string, Array<{ candidate: ScannedCandidate; run: ParsedDiskRun }>>();
    for (const entry of parsedEntries) {
      const list = groupedById.get(entry.run.id) ?? [];
      list.push(entry);
      groupedById.set(entry.run.id, list);
    }

    const winners: Array<{ candidate: ScannedCandidate; run: ParsedDiskRun }> = [];
    for (const [runId, group] of groupedById) {
      if (unchangedById.has(runId)) {
        const primary = unchangedById.get(runId)!;
        for (const dup of group) {
          duplicateRunIds.push({
            runId,
            primaryRelativeDirectory: primary.relativeDirectory,
            duplicateRelativeDirectory: dup.candidate.relativeDirectory,
          });
        }
        continue;
      }
      const existing = existingById.get(runId);
      const sorted = [...group].sort((left, right) => {
        if (existing !== undefined) {
          const leftMatch = path.resolve(left.candidate.directoryPath).toLowerCase() === path.resolve(existing.directoryPath).toLowerCase();
          const rightMatch = path.resolve(right.candidate.directoryPath).toLowerCase() === path.resolve(existing.directoryPath).toLowerCase();
          if (leftMatch !== rightMatch) return leftMatch ? -1 : 1;
        }
        const byUpdated = right.run.updatedAt.localeCompare(left.run.updatedAt);
        if (byUpdated !== 0) return byUpdated;
        return left.candidate.relativeDirectory.localeCompare(right.candidate.relativeDirectory);
      });
      const primary = sorted[0]!;
      winners.push(primary);
      seenIds.add(runId);
      for (const dup of sorted.slice(1)) {
        duplicateRunIds.push({
          runId,
          primaryRelativeDirectory: primary.candidate.relativeDirectory,
          duplicateRelativeDirectory: dup.candidate.relativeDirectory,
        });
      }
    }

    // 仅当有候选 Run 声称 candidateStatus === 'prepared' 时才查询本机 git worktree。
    const needsWorktreeCheck = winners.some(entry => entry.run.candidateStatus === "prepared");
    const localWorktrees = needsWorktreeCheck
      ? await this.worktreePaths(topic.workspaceRoot)
      : new Set<string>();

    // 按顺序处理：先迁移（已存在且目录变更）→ 再原地更新 → 最后按 createdAt 升序新增（便于满足 parent_run_id 外键）。
    const orderedWinners = [...winners].sort((left, right) => {
      const leftExisting = existingById.get(left.run.id);
      const rightExisting = existingById.get(right.run.id);
      const rank = (entry: { candidate: ScannedCandidate; run: ParsedDiskRun }, existing: RunRecord | undefined) => {
        if (existing !== undefined) {
          const moved = path.resolve(existing.directoryPath).toLowerCase() !== path.resolve(entry.candidate.directoryPath).toLowerCase();
          return moved ? 0 : 1;
        }
        return 2;
      };
      const rankDiff = rank(left, leftExisting) - rank(right, rightExisting);
      if (rankDiff !== 0) return rankDiff;
      return left.run.createdAt.localeCompare(right.run.createdAt) || left.run.id.localeCompare(right.run.id);
    });

    const localAhead = new Set<string>();
    const importedRunIds: string[] = [];
    const updatedRunIds: string[] = [];
    const migratedRunIds: string[] = [];
    let skippedTombstoned = 0;

    for (const entry of orderedWinners) {
      const existing = existingById.get(entry.run.id);
      if (existing === undefined && tombstonedIds.has(entry.run.id) && options.includeTombstoned !== true) {
        skippedTombstoned += 1;
        continue;
      }

      // 本轮开始时尚未发布的本机记录不参与磁盘投影。
      if (!existing && this.runs.findById(entry.run.id, "registered")) continue;
      const [diskProgress, diskPatches] = await Promise.all([
        this.readProgress(topic, entry.candidate.directoryPath, entry.run),
        this.readPatches(entry.candidate.directoryPath, entry.run.id),
      ]);

      const normalizedCandidatePath = path.resolve(entry.candidate.directoryPath).toLowerCase();
      const moved = existing !== undefined
        && path.resolve(existing.directoryPath).toLowerCase() !== normalizedCandidatePath;

      if (existing !== undefined && !moved) {
        const existingProgress = this.progress.findByRunId(existing.id);
        const existingPatches = new Map(this.runs.listPatches(existing.id).map(patch => [patch.id, patch]));
        const diskRunNewer = entry.run.updatedAt > existing.updatedAt
          || (entry.run.updatedAt === existing.updatedAt && entry.run.version > existing.version)
          || entry.run.status !== existing.status
          || entry.run.archiveCategory !== existing.archiveCategory;
        const diskProgressNewer = diskProgress.fromFile && (
          existingProgress === undefined
          || diskProgress.record.updatedAt > existingProgress.updatedAt
          || (diskProgress.record.updatedAt === existingProgress.updatedAt
            && diskProgress.record.version > existingProgress.version)
        );
        const diskPatchesNewer = diskPatches.some(patch => {
          const current = existingPatches.get(patch.id);
          return current === undefined || patch.updatedAt > current.updatedAt || patch.status !== current.status;
        });

        if (!diskRunNewer && !diskProgressNewer && !diskPatchesNewer) {
          if (isLocalAhead(existing, existingProgress, entry.run, diskProgress.fromFile ? diskProgress.record : undefined)) {
            localAhead.add(existing.id);
          } else {
            // 磁盘与本机版本一致（如本机新建/更新后首次扫描或仅本机数据库时间字段变更）：
            // 只记录当前指纹并复位 directory_missing，不覆盖本机行。
            this.runs.setDiskFingerprint(existing.id, entry.candidate.fingerprint);
            if (existing.directoryMissing === true) {
              this.runs.setDirectoryMissing(existing, false);
            }
          }
          continue;
        }

        if (isLocalAhead(existing, existingProgress, entry.run, diskProgress.fromFile ? diskProgress.record : undefined)) {
          localAhead.add(existing.id);
          continue;
        }
      }

      // 若目标路径仍被另一条非同 ID 且已不在磁盘上的旧记录占用，避免触发 UNIQUE(topic_id, directory_path) 冲突。
      const occupant = existingByPath.get(normalizedCandidatePath);
      if (occupant !== undefined && occupant.id !== entry.run.id) {
        logKernelEvent("run.sync_path_conflict", {
          topicId: topic.id,
          directoryPath: entry.candidate.directoryPath,
          existingRunId: occupant.id,
          incomingRunId: entry.run.id,
        });
        continue;
      }

      const resolvedCandidate = this.resolveCandidateWorkspace(entry.run, localWorktrees);
      const effectiveLastActivityAt = isoMax(
        entry.run.lastActivityAt,
        diskProgress.fromFile ? diskProgress.record.updatedAt : undefined,
        ...diskPatches.map(patch => patch.updatedAt),
      );
      const validParentRunId = entry.run.parentRunId !== undefined
        && entry.run.parentRunId !== entry.run.id
        && this.runs.findById(entry.run.parentRunId) !== undefined
        ? entry.run.parentRunId
        : undefined;

      const upsertRecord: SyncRunUpsertRecord = {
        id: entry.run.id,
        topicId: topic.id,
        runType: entry.run.runType,
        status: entry.run.status,
        title: entry.run.title,
        goal: entry.run.goal,
        slug: entry.run.slug,
        categories: entry.run.categories,
        tags: entry.run.tags,
        directoryPath: path.resolve(entry.candidate.directoryPath),
        relativeDirectory: entry.candidate.relativeDirectory,
        sequenceNumber: entry.run.sequenceNumber,
        runDate: entry.run.runDate,
        ...(entry.run.bucketKey === undefined ? {} : { bucketKey: entry.run.bucketKey }),
        version: entry.run.version,
        ownerId: entry.run.owner.id,
        ownerKind: entry.run.owner.kind,
        ...(entry.run.baseCommit === undefined ? {} : { baseCommit: entry.run.baseCommit }),
        ...(resolvedCandidate.candidatePath === undefined ? {} : { candidatePath: resolvedCandidate.candidatePath }),
        candidateStatus: resolvedCandidate.candidateStatus,
        ...(entry.run.archiveCategory === undefined ? {} : { archiveCategory: entry.run.archiveCategory }),
        ...(entry.run.deliveryKey === undefined ? {} : { deliveryKey: entry.run.deliveryKey }),
        ...(validParentRunId === undefined ? {} : { parentRunId: validParentRunId }),
        disposition: entry.run.disposition,
        acceptance: entry.run.acceptance,
        nonGoals: entry.run.nonGoals,
        lastActivityAt: effectiveLastActivityAt,
        keepOpen: entry.run.keepOpen,
        ...(entry.run.nextCheckAt === undefined ? {} : { nextCheckAt: entry.run.nextCheckAt }),
        ...(entry.run.assigneeId === undefined ? {} : { assigneeId: entry.run.assigneeId }),
        ...(entry.run.reopenedAt === undefined ? {} : { reopenedAt: entry.run.reopenedAt }),
        legacy: entry.run.legacy,
        createdAt: entry.run.createdAt,
        updatedAt: entry.run.updatedAt,
        ...(entry.run.archivedAt === undefined ? {} : { archivedAt: entry.run.archivedAt }),
        ...(entry.run.suspendedAt === undefined ? {} : { suspendedAt: entry.run.suspendedAt }),
        diskFingerprint: entry.candidate.fingerprint,
      };

      const saved = this.database.immediate(() => {
        // 文件读取间隙可能有本机新建或回滚。只在导入陌生 ID 时于短事务中复核。
        if (!existing && (this.runs.findById(entry.run.id, "registered")
          || !existsSync(path.join(entry.candidate.directoryPath, "run.json")))) return;
        const upserted = this.runs.upsertFromSync(upsertRecord);
        const existingProgress = this.progress.findByRunId(upserted.run.id);
        if (existingProgress === undefined || diskProgress.fromFile || moved) {
          this.progress.upsertFromSync(diskProgress.record);
        }
        for (const patch of diskPatches) {
          this.runs.upsertPatchFromSync(patch);
        }
        return upserted;
      });

      if (!saved) continue;
      if (existing !== undefined) {
        existingByPath.delete(path.resolve(existing.directoryPath).toLowerCase());
      }
      existingById.set(saved.run.id, saved.run);
      existingByPath.set(path.resolve(saved.run.directoryPath).toLowerCase(), saved.run);

      if (saved.action === "inserted") {
        importedRunIds.push(saved.run.id);
      } else if (moved) {
        migratedRunIds.push(saved.run.id);
      } else {
        updatedRunIds.push(saved.run.id);
      }

    }

    // 标记磁盘标准目录中找不到的已登记 Run（绝不删除数据库行，避免切换分支丢数据）。
    const missingRunIds: string[] = [];
    for (const existing of existingRuns) {
      if (seenIds.has(existing.id)) {
        if (existing.directoryMissing === true) {
          this.runs.setDirectoryMissing(existing, false);
        }
        continue;
      }
      // 二次确认原路径是否真的不存在（兼容极少数自定义目录结构）。
      const missing = await fs.stat(existing.directoryPath).then(() => false,
        (error: NodeJS.ErrnoException) => error.code === "ENOENT");
      if (!missing || existsSync(existing.directoryPath)) continue;
      if (!this.runs.setDirectoryMissing(existing, true) && !existing.directoryMissing) continue;
      missingRunIds.push(existing.id);
    }

    this.localAheadByTopic.set(topic.id, localAhead);
    this.duplicatesByTopic.set(topic.id, duplicateRunIds);
    // 刷新完成后的签名，使下一次无变化查询直接走快路径。
    // 不能用本轮没看过的并发发布记录给旧扫描作缓存签名。
    const finalRuns = this.runs.listByTopic(topic.id).filter(run => existingById.has(run.id));
    const finalSignature = sha256Text(JSON.stringify({
      includeTombstoned: options.includeTombstoned === true,
      tombstones: [...tombstonedIds].sort(),
      existingCount: finalRuns.length,
      existingMissingCount: finalRuns.filter(run => run.directoryMissing === true).length,
      candidates: candidates.map(item => `${item.relativeDirectory}|${item.fingerprint}`),
    }));
    this.lastTopicSignatures.set(topic.id, finalSignature);

    if (importedRunIds.length > 0 || migratedRunIds.length > 0 || updatedRunIds.length > 0 || missingRunIds.length > 0) {
      logKernelEvent("run.workspace_synced", {
        topicId: topic.id,
        imported: importedRunIds.length,
        migrated: migratedRunIds.length,
        updated: updatedRunIds.length,
        missing: missingRunIds.length,
        skippedTombstoned,
        duplicateRunIds: duplicateRunIds.length,
      });
    }

    return {
      topicId: topic.id,
      skipped: false,
      imported: importedRunIds.length,
      updated: updatedRunIds.length,
      migrated: migratedRunIds.length,
      missing: missingRunIds.length,
      skippedTombstoned,
      localAhead: [...localAhead],
      duplicateRunIds,
      importedRunIds,
      updatedRunIds,
      migratedRunIds,
      missingRunIds,
    };
  }

  private async scanCandidates(topic: TopicRecord): Promise<ScannedCandidate[]> {
    const candidates: ScannedCandidate[] = [];
    for (const root of STANDARD_RUN_ROOTS) {
      const rootPath = path.join(topic.workspaceRoot, ...root.segments);
      const names = await directDirectories(rootPath);
      // 只并行读取元数据。保持原有排序与写回次序，避免一次性排入全课题的文件请求。
      const batch = 6;
      for (let i = 0; i < names.length; i += batch) {
        candidates.push(...await Promise.all(names.slice(i, i + batch).map(async name => {
          const directoryPath = path.join(rootPath, name);
          const relativeDirectory = path.relative(topic.workspaceRoot, directoryPath).replaceAll("\\", "/");
          const fingerprint = await computeRunDiskFingerprint(directoryPath, relativeDirectory);
          return { root, directoryPath, relativeDirectory, fingerprint };
        })));
      }
    }
    return candidates;
  }

  private async worktreePaths(workspaceRoot: string): Promise<Set<string>> {
    try {
      const output = await git(workspaceRoot, ["worktree", "list", "--porcelain"]);
      return new Set(
        output.stdout
          .split("\n")
          .filter(line => line.startsWith("worktree "))
          .map(line => path.resolve(line.slice("worktree ".length).trim()).toLowerCase()),
      );
    } catch {
      return new Set();
    }
  }

  private resolveCandidateWorkspace(
    diskRun: ParsedDiskRun,
    localWorktrees: ReadonlySet<string>,
  ): { candidateStatus: RunRecord["candidateStatus"]; candidatePath?: string } {
    if (diskRun.status === "archived") {
      return { candidateStatus: "none" };
    }
    if (diskRun.candidateStatus === "direct") {
      return { candidateStatus: "direct" };
    }
    if (diskRun.candidateStatus === "prepared" && diskRun.candidatePath !== undefined) {
      const resolved = path.resolve(diskRun.candidatePath);
      if (localWorktrees.has(resolved.toLowerCase())) {
        return { candidateStatus: "prepared", candidatePath: resolved };
      }
      // 他机独享 worktree 不在本机存在：导入时降级为 none，避免误报 CANDIDATE_WORKSPACE_BROKEN。
      return { candidateStatus: "none" };
    }
    return { candidateStatus: "none" };
  }

  private async readProgress(
    topic: TopicRecord,
    directoryPath: string,
    diskRun: ParsedDiskRun,
  ): Promise<{ fromFile: boolean; record: RunProgressRecord }> {
    const progressPath = path.join(directoryPath, "progress.json");
    try {
      const raw = JSON.parse(await fs.readFile(progressPath, "utf8")) as Record<string, unknown>;
      const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
      if (summary.length > 0) {
        const existingIdOwner = typeof raw.id === "string" ? this.progress.findById(raw.id) : undefined;
        const id = typeof raw.id === "string" && raw.id.length > 0
          && (existingIdOwner === undefined || existingIdOwner.runId === diskRun.id)
          ? raw.id
          : `rprog_${diskRun.id.slice(4)}`;
        const version = typeof raw.version === "number" && Number.isInteger(raw.version) && raw.version >= 1
          ? raw.version
          : 1;
        const createdAt = optionalString(raw.createdAt) ?? diskRun.createdAt;
        const updatedAt = optionalString(raw.updatedAt) ?? diskRun.updatedAt;
        return {
          fromFile: true,
          record: {
            id,
            runId: diskRun.id,
            topicId: topic.id,
            summary,
            completed: stringList(raw.completed),
            inProgress: stringList(raw.inProgress),
            nextSteps: stringList(raw.nextSteps),
            decisions: stringList(raw.decisions),
            evidence: referenceList(raw.evidence),
            artifacts: referenceList(raw.artifacts),
            version,
            createdBy: optionalString(raw.createdBy) ?? diskRun.owner.id,
            createdByKind: optionalString(raw.createdByKind) ?? diskRun.owner.kind,
            updatedBy: optionalString(raw.updatedBy) ?? diskRun.owner.id,
            updatedByKind: optionalString(raw.updatedByKind) ?? diskRun.owner.kind,
            createdAt,
            updatedAt,
          },
        };
      }
    } catch {
      // 无 progress.json 或历史旧 Run：降级使用 manifest.json 与 run.json 合成兼容进展记录。
    }

    let manifestSummary: string | undefined;
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(directoryPath, "manifest.json"), "utf8")) as Record<string, unknown>;
      if (typeof manifest.summary === "string" && manifest.summary.trim().length > 0) {
        manifestSummary = manifest.summary.trim();
      }
    } catch {
      // manifest 不存在或不可读时退回 run.json 目标。
    }

    return {
      fromFile: false,
      record: {
        id: `rprog_${diskRun.id.slice(4)}`,
        runId: diskRun.id,
        topicId: topic.id,
        summary: manifestSummary ?? (diskRun.goal.trim() || diskRun.title),
        completed: [],
        inProgress: [],
        nextSteps: [],
        decisions: [],
        evidence: [],
        artifacts: [],
        version: 1,
        createdBy: diskRun.owner.id,
        createdByKind: diskRun.owner.kind,
        updatedBy: diskRun.owner.id,
        updatedByKind: diskRun.owner.kind,
        createdAt: diskRun.createdAt,
        updatedAt: diskRun.updatedAt,
      },
    };
  }

  private async readPatches(directoryPath: string, runId: string): Promise<PatchRecord[]> {
    const patchesDir = path.join(directoryPath, "patches");
    if (!(await exists(patchesDir))) return [];
    const files = (await fs.readdir(patchesDir, { withFileTypes: true }).catch(() => []))
      .filter(entry => entry.isFile() && entry.name.endsWith(".json"))
      .map(entry => entry.name)
      .sort((left, right) => left.localeCompare(right));
    const records: PatchRecord[] = [];
    for (const fileName of files) {
      const manifestPath = path.resolve(patchesDir, fileName);
      try {
        const raw = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Record<string, unknown>;
        const id = typeof raw.id === "string" ? raw.id.trim() : "";
        if (!PATCH_ID_REGEX.test(id)) continue;
        if (typeof raw.runId === "string" && raw.runId !== runId) continue;
        const statusParsed = patchStatusSchema.safeParse(raw.status);
        if (!statusParsed.success) continue;
        const title = optionalString(raw.title) ?? fileName.replace(/\.json$/i, "");
        const slug = optionalString(raw.slug) ?? fileName.replace(/^\d+-/, "").replace(/\.json$/i, "");
        const source = raw.source === "official-dirty" ? "official-dirty" : "candidate";
        const baseCommit = optionalString(raw.baseCommit) ?? "";
        const sha256 = optionalString(raw.sha256) ?? "";
        const patchPath = this.resolveLocalPatchPath(directoryPath, patchesDir, manifestPath, raw);
        const createdAt = optionalString(raw.createdAt) ?? new Date(0).toISOString();
        const updatedAt = optionalString(raw.updatedAt) ?? createdAt;
        const appliedAt = optionalString(raw.appliedAt);
        const reversedAt = optionalString(raw.reversedAt);
        const validation = typeof raw.validation === "object" && raw.validation !== null && !Array.isArray(raw.validation)
          ? (raw.validation as Record<string, unknown>)
          : {};
        records.push({
          id,
          runId,
          title,
          slug,
          source,
          baseCommit,
          patchPath,
          manifestPath,
          sha256,
          status: statusParsed.data,
          affectedPaths: stringList(raw.affectedPaths),
          validation,
          createdAt,
          updatedAt,
          ...(appliedAt === undefined ? {} : { appliedAt }),
          ...(reversedAt === undefined ? {} : { reversedAt }),
        });
      } catch {
        // 忽略非标准 JSON 文件（例如临时清单），不阻塞合法 patch 导入。
      }
    }
    return records;
  }

  private resolveLocalPatchPath(
    runDirectory: string,
    patchesDir: string,
    manifestPath: string,
    raw: Record<string, unknown>,
  ): string {
    if (typeof raw.relativePatchPath === "string" && raw.relativePatchPath.trim().length > 0) {
      try {
        return assertInside(runDirectory, path.resolve(runDirectory, raw.relativePatchPath));
      } catch {
        // 越界相对路径回退至同目录同名 .patch。
      }
    }
    if (typeof raw.patchPath === "string" && raw.patchPath.trim().length > 0) {
      const base = path.basename(raw.patchPath.replaceAll("\\", "/"));
      if (base.length > 0) return path.resolve(patchesDir, base);
    }
    return manifestPath.replace(/\.json$/i, ".patch");
  }
}
