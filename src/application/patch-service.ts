import { isDeepStrictEqual } from "node:util";
import { treeFiles, selectFiles, treeAfterPatch, matchingFiles, withRepositoryLock, safePath, currentFile, gitBuffer } from "../infrastructure/repository-state.js";
import { threeWayMerge, type MergeConflict, type MergedFile } from "../infrastructure/merge.js";
import { GitJournal } from "./git-journal.js";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { CallerIdentity, TopicTrace } from "../domain/types.js";
import { normalizeRelativePath } from "../domain/relative-path.js";
import { visiblePatch, type PatchRecord } from "../domain/run.js";
import { ResearchError } from "../errors/research-error.js";
import { assertInside, listLinksWithin, safeSlug, writeJsonAtomic } from "../infrastructure/filesystem.js";
import {
  applyPatch,
  applyPatchCheck,
  git,
  headCommit,
} from "../infrastructure/git.js";
import { KernelDatabase } from "../storage/database.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { requireRun } from "./run-access.js";
import { ReadmeService } from "./readme-service.js";
import { ensureRunDirectory } from "./run-files.js";
import { stampRunDiskFingerprint } from "./run-sync-service.js";

export interface CreatePatchCommand {
  runId: string;
  expectedVersion: number;
  title: string;
  slug?: string;
  source: "candidate" | "official-dirty";
  baseCommit?: string;
  includePaths: string[];
  excludePaths: string[];
  validateAfterCreate: boolean;
}

export interface ValidatePatchCommand {
  runId: string;
  patchId: string;
}

export interface ApplyPatchCommand {
  runId: string;
  patchId: string;
}

export interface PatchValidation {
  contentContract?: unknown;
  targetApplicable?: boolean;
  targetConflicts?: string[];
  /** 前像不再匹配、且三方合并无法干净解决的路径及结构化原因。 */
  targetUnmergeable?: MergeConflict[];
  valid: boolean;
  checkedAt: string;
  hashMatches: boolean;
  applyCheck: boolean;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function relativePathFromRoot(root: string, filePath: string): string {
  const relative = path.relative(root, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ResearchError("VALIDATION_ERROR", "Patch path escapes the workspace", {
      root,
      filePath,
    });
  }
  return relative.replaceAll("\\", "/");
}

export class PatchService {
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly readmes = new ReadmeService();

  constructor(
    private readonly database: KernelDatabase,
  ) {
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
  }

  private recordChange(write: () => PatchRecord): PatchRecord {
    return this.database.immediate(() => {
      const patch = write();
      this.runs.touch(patch.runId, patch.updatedAt);
      return patch;
    });
  }

  async create(
    caller: CallerIdentity,
    command: CreatePatchCommand,
    trace: TopicTrace,
  ): Promise<{ patch: PatchRecord; validation?: PatchValidation }> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    if (run.version !== command.expectedVersion) {
      throw new ResearchError("RUN_VERSION_CONFLICT", "Run version does not match", {
        expectedVersion: command.expectedVersion,
        currentVersion: run.version,
      });
    }
    let sourceRoot: string;
    let baseCommit: string;
    if (command.source === "candidate") {
      if (run.candidateStatus !== "prepared" || run.candidatePath === undefined) {
        throw new ResearchError(
          "RUN_WORKSPACE_CONFLICT",
          "The run has no prepared candidate worktree",
        );
      }
      sourceRoot = run.candidatePath;
      baseCommit = command.baseCommit ?? run.baseCommit ?? await headCommit(sourceRoot);
    } else {
      sourceRoot = topic.workspaceRoot;
      baseCommit = command.baseCommit ?? await headCommit(topic.workspaceRoot);
    }
    if (!/^[0-9a-f]{40}$/i.test(baseCommit)) {
      throw new ResearchError("VALIDATION_ERROR", "baseCommit must be a full Git commit hash");
    }

    const includePaths = command.includePaths.map(normalizeRelativePath);
    const excludePaths = command.excludePaths.map(normalizeRelativePath);
    const temporaryIndex = assertInside(
      run.directoryPath,
      path.join(run.directoryPath, "tmp", `patch-index-${randomUUID()}`),
    );
    const env = { GIT_INDEX_FILE: temporaryIndex };
    try {
      await fs.mkdir(path.dirname(temporaryIndex), { recursive: true });
      await git(sourceRoot, ["read-tree", baseCommit], { env });
      const pathspecs = includePaths.length === 0 ? ["."] : includePaths;
      // 依赖联接不属于该 Run 的改动：排除，避免把官方工作区的内容写进 patch。
      const linkedPaths = (await listLinksWithin(sourceRoot))
        .map(link => path.relative(sourceRoot, link.path).replaceAll("\\", "/"))
        .filter(relative => relative.length > 0 && !relative.startsWith(".."));
      const excluded = ["runs", ".dashbear", ...excludePaths, ...linkedPaths];
      // 先按包含范围整树暂存，再把排除路径重置回基线：给被 .gitignore 忽略的路径加 :(exclude) 时
      // git add 会报 “The following paths are ignored by one of your .gitignore files” 并返回 1，
      // 而联接进来的依赖目录与 .dashbear 恰好都是被忽略路径，patch 因此无法生成。
      await git(sourceRoot, ["add", "-A", "--", ...pathspecs], {
        env,
        maxBuffer: 100 * 1024 * 1024,
      });
      if (excluded.length > 0) {
        await git(sourceRoot, ["reset", "-q", baseCommit, "--", ...excluded], {
          env,
          maxBuffer: 100 * 1024 * 1024,
        });
      }
      const diff = await git(
        sourceRoot,
        ["diff", "--cached", "--binary", "--full-index", "--no-ext-diff", baseCommit],
        { env, maxBuffer: 150 * 1024 * 1024 },
      );
      if (diff.stdout.trim().length === 0) {
        throw new ResearchError("PATCH_VALIDATION_FAILED", "No changes were found for the patch");
      }
      const nameOutput = await git(
        sourceRoot,
        // `-z` bypasses core.quotepath entirely. The default quoted form encodes
        // non-ASCII names as C-style octal escapes, which are not filesystem paths.
        ["diff", "--cached", "--name-only", "-z", baseCommit],
        { env, maxBuffer: 20 * 1024 * 1024 },
      );
      const affectedPaths = nameOutput.stdout
        .split("\0")
        .filter(Boolean)
        .map(value => value.replaceAll("\\", "/"));
      const slug = safeSlug(command.slug ?? command.title, "patch");
      const sequence = this.runs.listPatches(run.id).length + 1;
      const patchPath = path.join(
        run.directoryPath,
        "patches",
        `${String(sequence).padStart(4, "0")}-${slug}.patch`,
      );
      const manifestPath = patchPath.replace(/\.patch$/i, ".json");
      await ensureRunDirectory(run, "patches");
      let patchFileWritten = false;
      let insertedPatch: PatchRecord | undefined;
      try {
        await fs.writeFile(patchPath, diff.stdout, "utf8");
        patchFileWritten = true;
        const now = new Date().toISOString();
        const patch = this.recordChange(() => this.runs.insertPatch({
          id: `pat_${randomUUID()}`,
          runId: run.id,
          title: command.title.trim(),
          slug,
          source: command.source,
          baseCommit,
          patchPath,
          manifestPath,
          sha256: sha256(diff.stdout),
          status: "created",
          affectedPaths,
          validation: {},
          createdAt: now,
          updatedAt: now,
        }));
        insertedPatch = patch;
        trace.step("create_patch", {
          patchId: patch.id,
          affectedPaths,
          source: patch.source,
        });
        let validation: PatchValidation | undefined;
        let result = patch;
        if (command.validateAfterCreate) {
          result = await this.validate(caller, {
            runId: run.id,
            patchId: patch.id,
          }, trace);
          validation = result.validation as unknown as PatchValidation;
        } else {
          await this.writeManifest(result);
        }
        return {
          patch: result,
          ...(validation === undefined ? {} : { validation }),
        };
      } catch (error) {
        // Filesystem and SQLite cannot share one transaction. Compensate in the
        // narrow reverse order so a failed create is indistinguishable from one
        // that never started, including when post-write validation fails.
        if (insertedPatch !== undefined) this.runs.deletePatch(insertedPatch.id);
        if (patchFileWritten) {
          await fs.rm(manifestPath, { force: true }).catch(() => undefined);
          await fs.rm(patchPath, { force: true }).catch(() => undefined);
        }
        throw error;
      }
    } finally {
      await fs.rm(temporaryIndex, { force: true }).catch(() => undefined);
      await fs.rm(`${temporaryIndex}.lock`, { force: true }).catch(() => undefined);
      await fs.rmdir(path.dirname(temporaryIndex)).catch(() => undefined);
    }
  }

  async validate(
    caller: CallerIdentity,
    command: ValidatePatchCommand,
    trace: TopicTrace,
  ): Promise<PatchRecord> {
    const { run, topic } = requireRun(
      this.runs,
      this.topics,
      command.runId,
    );
    const patch = this.requirePatch(run.id, command.patchId);
    if (patch.status === "reversed") {
      throw new ResearchError("PATCH_STATUS_CONFLICT", "Reversed patches cannot be revalidated");
    }
    const contents = await fs.readFile(patch.patchPath);
    const hashMatches = sha256(contents) === patch.sha256;
    if (!hashMatches) {
      throw new ResearchError("PATCH_VALIDATION_FAILED", "Patch file hash does not match manifest");
    }

    const contentContract = await this.contract(topic.workspaceRoot, patch);
    const targetConflicts = await matchingFiles(topic.workspaceRoot, patch.status === "applied" ? contentContract.after : contentContract.before);
    // 前像不匹配不等于不可应用：上下文偏移与干净三方合并都能落地，只有无法干净合并才算冲突。
    const targetUnmergeable = targetConflicts.length > 0 && patch.status !== "applied"
      ? (await this.planMerge(topic.workspaceRoot, patch, contentContract.before, contentContract.after, targetConflicts)).conflicts
      : [];
    const validation: PatchValidation = {
      // 复核当前可应用性不应抹去既有应用、撤销或外部来源收据。
      ...patch.validation,
      contentContract,
      targetApplicable: targetConflicts.length === 0 || targetUnmergeable.length === 0,
      targetConflicts,
      targetUnmergeable,
      valid: true,
      checkedAt: new Date().toISOString(),
      hashMatches,
      applyCheck: true,
    };
    const status = patch.status === "applied" ? "applied" : "validated";
    const changed = status !== patch.status
      || !isDeepStrictEqual(patch.validation.targetConflicts, validation.targetConflicts)
      || !isDeepStrictEqual(patch.validation.targetUnmergeable, validation.targetUnmergeable)
      || patch.validation.targetApplicable !== validation.targetApplicable;
    const updated = this.recordChange(() => this.runs.updatePatch({
      patchId: patch.id,
      status,
      validation: validation as unknown as Record<string, unknown>,
      updatedAt: changed ? validation.checkedAt : patch.updatedAt,
    }));
    await this.writeManifest(updated);
    return updated;
  }

  // 内容前置条件与 HEAD 分离；应用和撤销共享同一份 B/F 内容契约。
  async apply(caller: CallerIdentity, command: ApplyPatchCommand, trace: TopicTrace): Promise<PatchRecord> {
    return this.changeFiles(caller, command, trace, false);
  }

  async reverse(caller: CallerIdentity, command: ApplyPatchCommand, trace: TopicTrace): Promise<PatchRecord> {
    return this.changeFiles(caller, command, trace, true);
  }

  private async contract(root: string, patch: PatchRecord) {
    if (sha256(await fs.readFile(patch.patchPath)) !== patch.sha256) throw new ResearchError("PATCH_VALIDATION_FAILED", "Patch hash changed");
    await git(root, ["update-ref", "refs/dashbear/patch-bases/" + patch.id, patch.baseCommit]);
    const before = selectFiles(await treeFiles(root, patch.baseCommit), patch.affectedPaths);
    const resultTree = await treeAfterPatch(root, patch.baseCommit, patch.patchPath);
    const after = selectFiles(await treeFiles(root, resultTree), patch.affectedPaths);
    // 保留 F，便于撤销与诊断；只有文本匹配不能替代功能验证。
    const identity = { GIT_AUTHOR_NAME: "DashBear snapshot", GIT_AUTHOR_EMAIL: "snapshot@localhost", GIT_COMMITTER_NAME: "DashBear snapshot", GIT_COMMITTER_EMAIL: "snapshot@localhost" };
    const retained = "refs/dashbear/patch-results/" + patch.id;
    const retainedTree = (await git(root, ["rev-parse", retained + "^{tree}"]).catch(() => ({ stdout: "" }))).stdout.trim();
    if (retainedTree !== resultTree) {
      const resultCommit = (await git(root, ["-c", "commit.gpgsign=false", "commit-tree", resultTree, "-p", patch.baseCommit, "-m", "DashBear patch result"], { env: identity })).stdout.trim();
      await git(root, ["update-ref", retained, resultCommit]);
    }
    return { before, after, resultTree };
  }

  private async changeFiles(caller: CallerIdentity, command: ApplyPatchCommand, trace: TopicTrace, reverse: boolean): Promise<PatchRecord> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    // 即使后续被前像校验拒绝，轨迹也必须保留可诊断的请求步骤。
    trace.step("patch_change_requested", {
      runId: run.id,
      patchId: command.patchId,
      direction: reverse ? "reverse" : "apply",
    });
    return withRepositoryLock(topic.workspaceRoot, async () => {
      let patch = this.requirePatch(run.id, command.patchId);
      const contract = await this.contract(topic.workspaceRoot, patch);
      const expected = reverse ? contract.after : contract.before;
      const result = reverse ? contract.before : contract.after;
      const targetStatus = reverse ? "reversed" : "applied";
      const journal = new GitJournal(this.database);
      const kind = reverse ? "patch-reverse" : "patch-apply";
      const operationKey = patch.id + ":" + (reverse ? patch.appliedAt ?? "first" : patch.reversedAt ?? "first");
      const operation = journal.find(topic.id, kind, operationKey);
      if (patch.status === targetStatus) {
        if ((await matchingFiles(topic.workspaceRoot, result)).length) throw new ResearchError("PATCH_APPLY_FAILED", "Registered patch state differs from current files");
        await this.writeManifest(patch);
        return patch;
      }
      if (reverse && patch.status !== "applied") throw new ResearchError("PATCH_STATUS_CONFLICT", "Only applied patches can be reversed");
      // 回退必须按相反顺序：仍有更晚落地、且与本 patch 改动路径重叠的 patch 时，先回退它们。
      // 路径不相交的 patch 可以各自独立回退，不受顺序约束。
      if (reverse) {
        const appliedAt = patch.appliedAt ?? "";
        const later = this.runs.listPatches(run.id).filter(other =>
          other.id !== patch.id
          && other.status === "applied"
          && (other.appliedAt ?? "") > appliedAt
          && other.affectedPaths.some(affected => patch.affectedPaths.includes(affected)));
        if (later.length > 0) {
          throw new ResearchError(
            "PATCH_REVERSE_ORDER",
            "Reverse patches in reverse order: a later applied patch still overlaps this one",
            { patchId: patch.id, laterPatchIds: later.map(other => other.id) },
          );
        }
      }
      const conflicts = await matchingFiles(topic.workspaceRoot, expected);
      // 崩溃发生在文件写入之后、登记之前：仅由原内核意图及完整后像确认恢复。
      const recovered = operation?.state === "writing" && (await matchingFiles(topic.workspaceRoot, result)).length === 0;
      // 前像不再逐字匹配时允许两层放宽：git apply 自带的上下文匹配加行号偏移，
      // 以及只接受干净结果的三方合并。禁止 fuzz，禁止把冲突标记写进主干。
      const merge = conflicts.length > 0 && !recovered && !reverse
        ? await this.planMerge(topic.workspaceRoot, patch, expected, result, conflicts)
        : { merged: [] as MergedFile[], conflicts: [] as MergeConflict[] };
      if (conflicts.length > 0 && !recovered && (reverse || merge.conflicts.length > 0)) {
        throw new ResearchError(
          "PATCH_APPLY_FAILED",
          "Affected files no longer match the recorded preimage and cannot be merged cleanly",
          {
            conflicts,
            ...(merge.conflicts.length > 0 ? { conflictDetails: merge.conflicts } : {}),
            baseCommit: patch.baseCommit,
          },
        );
      }
      const mergedPaths = merge.merged.map(entry => entry.path);
      const withoutMerged = (values: typeof expected) => Object.fromEntries(
        Object.entries(values).filter(([key]) => !mergedPaths.includes(key)),
      );
      const payload = {
        patchId: patch.id,
        sha256: patch.sha256,
        before: expected,
        after: result,
        head: await headCommit(topic.workspaceRoot),
        actor: caller.id,
        mergedPaths,
      };
      if (!recovered) {
        await applyPatchCheck(topic.workspaceRoot, patch.patchPath, reverse, mergedPaths);
        journal.save(topic.id, run.id, kind, operationKey, "writing", payload);
        // 写入前再次核对，缩小并发外部写入窗口；不对未知内容做自动回滚。
        const raced = await matchingFiles(topic.workspaceRoot, withoutMerged(expected));
        if (raced.length) throw new ResearchError("PATCH_APPLY_FAILED", "Files changed before application", { conflicts: raced });
        await applyPatch(topic.workspaceRoot, patch.patchPath, reverse, mergedPaths);
        for (const entry of merge.merged) await this.writeMerged(topic.workspaceRoot, entry);
      }
      const incomplete = await matchingFiles(topic.workspaceRoot, withoutMerged(result));
      if (incomplete.length) throw new ResearchError("PATCH_APPLY_FAILED", "Postimage verification failed; inspect journal before retry", { conflicts: incomplete });
      const now = new Date().toISOString();
      const updated = this.recordChange(() => this.runs.updatePatch({
        patchId: patch.id, status: targetStatus,
        ...(reverse ? { reversedAt: now } : { appliedAt: now }), updatedAt: now,
        validation: { ...patch.validation, contentContract: contract, receipt: { ...payload, recovered, origin: "kernel", completedAt: now } },
      }));
      journal.save(topic.id, run.id, kind, operationKey, "completed", { ...payload, recovered, completedAt: now });
      await this.writeManifest(updated);
      trace.step(reverse ? "reverse_patch_files" : "apply_patch_files", { patchId: patch.id, recovered });
      return updated;
    });
  }

  // 外部已获授权的落地不能伪装成内核执行；只登记核验事实与证据来源。
  async reconcile(caller: CallerIdentity, command: ApplyPatchCommand & { evidencePath: string; reason: string }, trace: TopicTrace): Promise<PatchRecord> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    return withRepositoryLock(topic.workspaceRoot, async () => {
      const patch = this.requirePatch(run.id, command.patchId);
      if (patch.status === "reversed") throw new ResearchError("PATCH_STATUS_CONFLICT", "Reversed patch cannot be reconciled as applied");
      const contract = await this.contract(topic.workspaceRoot, patch);
      const conflicts = await matchingFiles(topic.workspaceRoot, contract.after);
      if (conflicts.length) throw new ResearchError("PATCH_APPLY_FAILED", "External result is not the complete recorded postimage", { conflicts });
      const evidencePath = await safePath(topic.workspaceRoot, command.evidencePath);
      const evidence = await fs.readFile(evidencePath);
      const now = new Date().toISOString();
      const receipt = { origin: "authorized-external", authorizedBy: caller.id, reason: command.reason, evidencePath: command.evidencePath, evidenceSha256: sha256(evidence), checkedAt: now };
      const updated = this.recordChange(() => this.runs.updatePatch({
        patchId: patch.id, status: "applied", appliedAt: patch.appliedAt ?? now,
        updatedAt: patch.status === "applied" ? patch.updatedAt : now,
        validation: { ...patch.validation, contentContract: contract, receipt },
      }));
      new GitJournal(this.database).save(topic.id, run.id, "patch-reconcile", patch.id, "completed", receipt);
      await this.writeManifest(updated);
      trace.step("reconcile_external_patch", { patchId: patch.id });
      return updated;
    });
  }

  /**
   * 为前像不再匹配的路径规划三方合并：base 取 patch 基线、ours 取当前文件、theirs 取 patch 结果。
   * 只返回干净合并结果与结构化冲突，不写任何文件。
   */
  private async planMerge(
    root: string,
    patch: PatchRecord,
    expected: Record<string, { oid: string; mode: string } | null>,
    result: Record<string, { oid: string; mode: string } | null>,
    conflictPaths: readonly string[],
  ): Promise<{ merged: MergedFile[]; conflicts: MergeConflict[] }> {
    const merged: MergedFile[] = [];
    const conflicts: MergeConflict[] = [];
    for (const relative of conflictPaths) {
      const before = expected[relative] ?? null;
      const after = result[relative] ?? null;
      const current = await currentFile(root, relative);
      if (before === null || after === null || current === null) {
        conflicts.push({
          path: relative,
          reason: before === null
            ? "patch-creates-a-file-that-already-exists"
            : after === null ? "patch-deletes-a-file-that-changed" : "target-file-is-missing",
          baseOid: before?.oid ?? null,
          currentOid: current?.oid ?? null,
          resultOid: after?.oid ?? null,
        });
        continue;
      }
      const [baseContent, theirsContent, oursContent] = await Promise.all([
        gitBuffer(root, ["cat-file", "blob", before.oid]),
        gitBuffer(root, ["cat-file", "blob", after.oid]),
        fs.readFile(await safePath(root, relative)),
      ]);
      const outcome = await threeWayMerge(oursContent, baseContent, theirsContent, {
        ours: "current",
        base: patch.baseCommit,
        theirs: patch.id,
      });
      if (!outcome.clean || outcome.content === undefined) {
        conflicts.push({
          path: relative,
          reason: "three-way-conflict",
          baseOid: before.oid,
          currentOid: current.oid,
          resultOid: after.oid,
          ...(outcome.conflictPreview === undefined ? {} : { conflictPreview: outcome.conflictPreview }),
        });
        continue;
      }
      merged.push({ path: relative, content: outcome.content, mode: current.mode });
    }
    return { merged, conflicts };
  }

  private async writeMerged(root: string, entry: MergedFile): Promise<void> {
    const target = await safePath(root, entry.path);
    await fs.writeFile(target, entry.content);
    if (entry.mode === "100755") await fs.chmod(target, 0o755).catch(() => undefined);
  }

  view(patch: PatchRecord) {
    return visiblePatch(patch);
  }

  private requirePatch(runId: string, patchId: string): PatchRecord {
    const patch = this.runs.findPatchById(patchId);
    if (patch === undefined || patch.runId !== runId) {
      throw new ResearchError("PATCH_NOT_FOUND", "Patch was not found", { runId, patchId });
    }
    return patch;
  }

  private async writeManifest(patch: PatchRecord): Promise<void> {
    await writeJsonAtomic(patch.manifestPath, {
      ...visiblePatch(patch),
      relativePatchPath: `patches/${path.basename(patch.patchPath)}`,
      relativeManifestPath: `patches/${path.basename(patch.manifestPath)}`,
    });
    const run = this.runs.findById(patch.runId);
    if (run !== undefined) await stampRunDiskFingerprint(this.runs, run);
  }
}
