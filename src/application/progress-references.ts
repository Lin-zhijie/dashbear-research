import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { ReferenceResolution, RunProgressRecord, TemporaryReferences } from "../domain/run-progress.js";
import type { TopicRecord } from "../domain/types.js";
import type { ArchiveOperationRecord } from "../storage/run-governance-repository.js";
import { isRunTemporary, RUN_DIRECTORY_CONVENTIONS, RUN_TEMPORARY_DIRECTORY } from "./run-files.js";

function portable(file: string) {
  return file.replaceAll("\\", "/");
}

// 先拒绝路径穿越、NTFS 备用数据流、设备名与尾点别名，再做任何拼接或磁盘访问。
function safeRelative(file: string) {
  return file.split("/").every(part => part && !/[:\x00-\x1f]|[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

type FileStatus = "available" | "missing" | "inaccessible";

/** 相对路径从已登记的课题根开始逐段检查，拒绝目录联接、符号链接和非普通文件。
 * 只对叶文件做读取权限检查，不打开正文，也不探测历史目录。 */
async function probe(root: string, relative: string): Promise<FileStatus> {
  if (!safeRelative(relative)) return "inaccessible";
  try {
    let file = root;
    if (!(await fs.lstat(root)).isDirectory()) return "inaccessible";
    const parts = relative.split("/");
    for (const [index, part] of parts.entries()) {
      file = path.join(file, part);
      const stat = await fs.lstat(file);
      if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) return "inaccessible";
    }
    const handle = await fs.open(file, "r");
    await handle.close();
    return "available";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "inaccessible";
  }
}

/** 在文件还可读时取得清理器会枚举到的直接子项名。逐段检查已拒绝联接，
 * 再核对实际清理根，避免把大小写敏感目录中独立的 TMP 认作 tmp。 */
async function observedCleanupPath(run: RunRecord, relative: string) {
  const [first, child] = relative.split("/");
  if (!first || !child || !isRunTemporary(first)) return;
  const tmp = path.join(run.directoryPath, RUN_TEMPORARY_DIRECTORY);
  try {
    if (!(await fs.lstat(tmp)).isDirectory()) return;
    const actual = await fs.realpath(path.join(run.directoryPath, first, child));
    if (path.dirname(actual) !== await fs.realpath(tmp)) return;
    return RUN_TEMPORARY_DIRECTORY + "/" + path.basename(actual);
  } catch { return; } // 文件已移动或失去权限，无法证明即将删除。
}

/** 旧清单有时只列整个目录。不能据此推断一个从未存在的 PDF 也曾被删除。
 * 信任同一归档操作绑定的清单摘要，并要求叶文件记录或归档前实测记录与清理范围吻合。 */
async function cleanedFiles(root: string, run: RunRecord, operation?: ArchiveOperationRecord) {
  const files = new Set<string>();
  if (!operation?.manifestSha256) return files;
  try {
    if (await probe(root, run.relativeDirectory + "/manifest.json") !== "available") return files;
    const bytes = await fs.readFile(path.join(run.directoryPath, "manifest.json"));
    if (createHash("sha256").update(bytes).digest("hex") !== operation.manifestSha256) return files;
    const manifest = JSON.parse(bytes.toString("utf8"));
    if (manifest.runId !== run.id || manifest.topicId !== run.topicId || manifest.operationId !== operation.id) return files;
    const items: TemporaryReferences["items"] = manifest.temporaryReferences?.items ?? [];
    const dirs = new Set<string>();
    const direct = new Set<string>();
    for (const entry of manifest.deletedEphemeral) {
      if (entry.type === "file") direct.add(entry.path);
      if (entry.type === "directory" && entry.path !== RUN_TEMPORARY_DIRECTORY) dirs.add(entry.path);
    }
    // 只在本操作的已核实条目内承认别名。旧清单没有这层证据，只按原拼写精确匹配。
    for (const item of items) {
      const [first, child, ...rest] = item.relativePath.split("/");
      if (!first || !child || !isRunTemporary(first) || !safeRelative(item.relativePath)) continue;
      const removed = item.cleanupPath ?? first + "/" + child;
      if (rest.length ? dirs.has(removed) : direct.has(removed)) files.add(item.relativePath);
    }
    for (const file of direct) files.add(file);
  } catch { /* 清单不可核查时仅能报告文件缺失。 */ }
  return files;
}

function sourceKind(value: string) {
  if (/^(?:doi:)?10\.\d{4,9}\/\S+$/i.test(value)) return "doi";
  if (/^literature:[^\s/\\:]+$/.test(value)) return "literature";
  if (/^https?:\/\/[^\s\\]+$/i.test(value) && URL.canParse(value)) return "url";
  return undefined;
}

/** 只接受当前登记根、同一课题和 Run 已完成迁移的原根，或显式传入的旧目录。
 * 不按 basename 猜测。绝对路径与课题相对路径都以完整目录段匹配。 */
export function progressResolver(
  topic: TopicRecord, run: RunRecord, operations: ArchiveOperationRecord[], previousDirectory?: string, db?: import("better-sqlite3").Database,
) {
  const root = topic.workspaceRoot;
  const current = operations.find(op => op.topicId === topic.id && op.runId === run.id && op.state === "completed"
    && op.targetDirectory === (previousDirectory ?? run.directoryPath));
  const roots: string[] = [];
  function include(directory: string) {
    if (!path.isAbsolute(directory) || portable(path.resolve(directory)) !== portable(directory)) return;
    const relative = portable(path.relative(root, directory));
    if (!safeRelative(relative) || !/^runs\/(?:(?:change|daily|explore)|archive\/(?:adopted|lessons|daily))\/[^/]+$/.test(relative)) return;
    roots.push(portable(directory) + "/");
    roots.push(relative + "/");
  }
  include(run.directoryPath);
  if (previousDirectory) include(previousDirectory);
  // 仅用目标目录相符的历史迁移记录来证明旧根。
  if (current) include(current.sourceDirectory);

  // 只在确有本地引用时读一次身份镜像。跨端导入按本机登记课题和可移植 Run id 核对。
  async function owner(): Promise<"unresolved" | "inaccessible" | undefined> {
    if (topic.id !== run.topicId || !roots.includes(run.relativeDirectory + "/")
      || portable(path.relative(root, run.directoryPath)) !== run.relativeDirectory) return "unresolved";
    const status = await probe(root, run.relativeDirectory + "/run.json");
    if (status !== "available") return status === "missing" ? "unresolved" : "inaccessible";
    try {
      const mirror = JSON.parse(await fs.readFile(path.join(run.directoryPath, "run.json"), "utf8"));
      if (mirror.id !== run.id || (run.syncOrigin !== "imported" && mirror.topicId !== topic.id)) return "unresolved";
      return undefined;
    } catch { return "inaccessible"; }
  }
  let identity: ReturnType<typeof owner> | undefined;
  let cleaned: ReturnType<typeof cleanedFiles> | undefined;

  return async (value: string, field?: "evidence" | "artifacts"): Promise<ReferenceResolution> => {
    const source = sourceKind(value);
    if (source) return { kind: source, status: "source" };
    const file = portable(value).replace(/^\.\//, "");
    const prefix = roots.find(dir => file.startsWith(dir));
    const relativePath = prefix ? file.slice(prefix.length) : file;
    const library = !prefix && /^literature\/papers\/(?:[^/]+\/)*[^/]+\/(?:paper\.pdf|record\.json|report-ai\.md|report-human\.md)$/.test(file);
    const standard = RUN_DIRECTORY_CONVENTIONS.some(dir => file.startsWith(dir.name + "/"))
      || (isRunTemporary(file) && file.includes("/"));
    // 来源已优先识别。只用结构化 path 的完整单段名称核对当前 Run，不从备注提取词语，
    // 也不以空格或扩展名判断文件能否打开。
    const directFile = (field === "evidence" || field === "artifacts") && !file.includes("/");
    if (!safeRelative(relativePath) || !(prefix || library || standard || directFile)) return { kind: "unknown", status: "unresolved" };
    const kind = library ? "literature" : "run";
    const issue = await (identity ??= owner());
    if (issue) return { kind, status: issue };
    const local = library ? relativePath : run.relativeDirectory + "/" + relativePath;
    const status = await probe(root, local);
    if (status === "available") return { kind, status, relativePath, currentPath: path.join(root, local) };
    // 未命中时，裸名称仍可能是未识别的标识，保留原有的 unresolved，不推断文件丢失。
    if (status === "missing" && directFile && !path.extname(file)) return { kind: "unknown", status: "unresolved" };
    if (status === "missing" && isRunTemporary(relativePath)
      && ((await (cleaned ??= cleanedFiles(root, run, current))).has(relativePath)
        || db?.prepare("SELECT 1 FROM run_cleanup_events e, json_each(e.files_json) f WHERE e.run_id=? AND e.action='tmp' AND f.value=? LIMIT 1").get(run.id, relativePath))) {
      return { kind, status: "cleaned", relativePath };
    }
    return { kind, status, relativePath };
  };
}

export type ResolvedReferences = Record<"evidence" | "artifacts", ReferenceResolution[]>;

/** 与快照按字段和下标对齐。登记和预演只核查临时引用，不读取无关材料。 */
export async function inspectReferences(
  topic: TopicRecord, run: RunRecord, progress: RunProgressRecord, operations: ArchiveOperationRecord[],
  temporaryOnly = false, db?: import("better-sqlite3").Database,
) {
  const resolve = progress.runId === run.id && progress.topicId === topic.id
    ? progressResolver(topic, run, operations, undefined, db)
    : async (): Promise<ReferenceResolution> => ({ kind: "unknown", status: "unresolved" });
  const references: ResolvedReferences = { evidence: [], artifacts: [] };
  const items: TemporaryReferences["items"] = [];
  const cache = new Map<string, ReferenceResolution>();
  for (const field of ["evidence", "artifacts"] as const) {
    for (const [index, ref] of progress[field].entries()) {
      if (temporaryOnly && !portable(ref.path).split("/").some(isRunTemporary)) continue;
      const result = cache.get(ref.path) ?? await resolve(ref.path, field);
      cache.set(ref.path, result);
      references[field].push(result);
      if (temporaryOnly && result.kind === "run" && result.status === "available" && result.relativePath) {
        const relativePath = result.relativePath;
        const cleanupPath = await observedCleanupPath(run, relativePath);
        if (cleanupPath) items.push({
          field, index, path: ref.path, relativePath,
          ...(relativePath.split("/").slice(0, 2).join("/") === cleanupPath ? {} : { cleanupPath }),
        });
      }
    }
  }
  const temporaryReferences = items.length ? {
    items,
    hint: "Run 根 tmp/ 可能在闲置后自动清理。请先把必要证据保存到 evidence/ 并更新引用，或登记文献条目、DOI、URL。外部来源不保证有本地副本。",
  } : undefined;
  return { references, temporaryReferences };
}
