import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";
import { DIRECTORY_DATE_SEQUENCE_REGEX, runName } from "./run-name.js";
import { inspectRunDirectory, STANDARD_RUN_ROOTS, type DuplicateRunIdReport } from "./run-sync-service.js";

function identity(run: RunRecord) {
  return { runId: run.id, title: run.title, status: run.status, relativeDirectory: run.relativeDirectory,
    deliveryKey: run.deliveryKey ?? null };
}

export interface UncheckedPath { path: string; reason: string; runId?: string }

/** 显式对账才读盘。与同步共用目录和解析器，但不做投影、修复或状态更新。 */
export async function inspectRegistrations(topic: TopicRecord, runs: readonly RunRecord[]) {
  const byPath = new Map(runs.map(run => [run.relativeDirectory, run]));
  // 显式隔离沿用原有绝对路径、忽略大小写的保护范围；路径拼写差异不成为可隔离依据。
  const reserved = new Map(runs.map(run => [path.resolve(run.directoryPath).toLowerCase(), run]));
  const byId = new Map(runs.map(run => [run.id, run]));
  const inspected = new Set<string>();
  const inaccessible: UncheckedPath[] = [];
  const missingDirectories = [];
  const identityConflicts = [];
  const metadataIssues = [];
  const duplicateRunIds: DuplicateRunIdReport[] = [];
  const observed = new Map<string, string>();
  const otherDirectories = [];
  const nameIssues = [];
  const failure = (relative: string, error: unknown, run?: RunRecord) => {
    inaccessible.push({ path: relative, reason: String(error), ...(run ? { runId: run.id } : {}) });
  };

  for (const run of runs) {
    if (!STANDARD_RUN_ROOTS.some(root => root.segments.join("/") === path.posix.dirname(run.relativeDirectory))) {
      identityConflicts.push({ ...identity(run), reason: "登记路径不属于标准 Run 目录，未读取" });
    }
  }
  for (const root of STANDARD_RUN_ROOTS) {
    const parent = root.segments.join("/");
    const absolute = path.join(topic.workspaceRoot, parent);
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failure(parent, error);
      entries = [];
    }
    // 登记路径独立探测。父目录枚举失败或同步缓存滞后都不等于目录消失。
    const paths = new Set(runs.filter(run => path.posix.dirname(run.relativeDirectory) === parent)
      .map(run => run.relativeDirectory));
    for (const entry of entries) if (entry.isDirectory()) paths.add(parent + "/" + entry.name);
    for (const relativeDirectory of paths) {
      const run = byPath.get(relativeDirectory);
      const directory = path.join(topic.workspaceRoot, relativeDirectory);
      const owner = reserved.get(directory.toLowerCase());
      if (!run && owner) {
        identityConflicts.push({ ...identity(owner), observedPath: relativeDirectory, reason: "目录路径与已有登记重叠" });
        continue;
      }
      const basename = path.basename(directory);
      // 去掉目录自身编号后，按创建端的完整前缀规则判断，保留时间标题等歧义片段。
      const suffix = basename.replace(DIRECTORY_DATE_SEQUENCE_REGEX, "");
      if (suffix !== basename && runName(suffix, "run").fragment !== suffix) {
        nameIssues.push({ relativeDirectory, reason: "目录名含重复日期和序号，保留历史名称" });
      }
      if (run && path.resolve(run.directoryPath) !== directory) {
        identityConflicts.push({ ...identity(run), reason: "登记绝对路径与课题内相对路径不一致" });
        continue;
      }
      try {
        const stat = await fs.lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          failure(relativeDirectory, "不是普通目录，跳过读取", run);
          continue;
        }
      } catch (error) {
        if (run && (error as NodeJS.ErrnoException).code === "ENOENT") {
          const sameTitle = runs.filter(item => item.id !== run.id && item.title === run.title).map(identity);
          missingDirectories.push({ ...identity(run), reason: "ENOENT", cachedMissing: !!run.directoryMissing, sameTitle,
            preview: "核查挂载、备份及原始 ID。同名仅供比对，保留各自登记和交付键。" });
        } else failure(relativeDirectory, error, run);
        continue;
      }
      // 只核对普通镜像，避免从符号链接读取工作区外的文件。
      const mirror = path.join(directory, "run.json");
      try {
        if (!(await fs.lstat(mirror)).isFile()) {
          failure(relativeDirectory + "/run.json", "不是普通文件，跳过读取", run);
          continue;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          failure(relativeDirectory + "/run.json", error, run);
          continue;
        }
      }
      const inspection = await inspectRunDirectory(directory, root);
      if (inspection.kind === "invalid-run-json" && inspection.readError) {
        failure(relativeDirectory + "/run.json", inspection.reason, run);
        continue;
      }
      if (!run) otherDirectories.push({ relativeDirectory, directory, inspection });
      else inspected.add(run.id);
      if (inspection.kind !== "valid") {
        if (run) metadataIssues.push({ ...identity(run), reason: inspection.kind === "missing-run-json"
          ? "目录存在但缺少 run.json" : inspection.reason });
        continue;
      }
      const disk = inspection.run;
      const first = observed.get(disk.id);
      if (first) duplicateRunIds.push({ runId: disk.id, primaryRelativeDirectory: first, duplicateRelativeDirectory: relativeDirectory });
      else observed.set(disk.id, relativeDirectory);
      // 跨端镜像中的本机 topicId 和绝对路径不参与身份判断。
      const registered = run ?? byId.get(disk.id);
      // 历史 completed/cancelled 表示当时的处置，不是当前目录位置。老归档也可无状态。
      const directoryStatus = root.archived ? "archived" : "active";
      const declared = disk.declaredStatus;
      const differs = declared !== undefined && declared !== "completed" && declared !== "cancelled"
        && declared !== directoryStatus;
      if (registered && (differs || registered.status !== directoryStatus || registered.id !== disk.id || registered.relativeDirectory !== relativeDirectory
          || registered.deliveryKey !== disk.deliveryKey || registered.runType !== disk.runType
          || registered.runDate !== disk.runDate || registered.sequenceNumber !== disk.sequenceNumber
          || registered.status !== disk.status || (disk.relativeDirectory && disk.relativeDirectory !== relativeDirectory))) {
        identityConflicts.push({ ...identity(registered), observedPath: relativeDirectory, directoryStatus,
          registered: { runDate: registered.runDate, sequenceNumber: registered.sequenceNumber, runType: registered.runType },
          disk: { runId: disk.id, runDate: disk.runDate, sequenceNumber: disk.sequenceNumber, deliveryKey: disk.deliveryKey ?? null, runType: disk.runType,
            status: disk.status, declaredStatus: declared, relativeDirectory: disk.relativeDirectory },
          reason: "登记与 run.json 的身份、状态或路径不一致" });
      }
      if (run?.directoryMissing) metadataIssues.push({ ...identity(run), reason: "目录可读，缓存仍标记缺失" });
    }
  }
  return { otherDirectories, inspected, findings: { missingDirectories, inaccessible, identityConflicts,
    duplicateRunIds, metadataIssues, nameIssues } };
}
