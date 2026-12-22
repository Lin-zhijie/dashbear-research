import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import { assertInside } from "../infrastructure/filesystem.js";
import { inspectMarkdown, resolveDocumentPath } from "./report-markdown.js";

export interface ArchiveLinkChange {
  /** 源文件在搬迁前后相对课题根的位置。行号对应扫描时的文本。 */
  source: string;
  sourceAfter: string;
  line: number;
  originalTarget: string;
  suggestedTarget: string;
}

export interface ArchiveLinkImpact {
  incoming: ArchiveLinkChange[];
  outgoing: ArchiveLinkChange[];
  /** 未能读取的工作区相对路径。未核查不能冒充没有影响。 */
  unchecked?: string[];
}

type Reference = ReturnType<typeof inspectMarkdown>["references"][number];

function relative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join("/");
}

function markdown(file: string): boolean {
  return [".md", ".markdown"].includes(path.extname(file).toLowerCase());
}

/** 对源、目标分别做同一目录映射，再比较原链接在新位置是否仍指向同一份材料。
 * 不以新位置恰好存在同名文件为准，也不把整体平移后仍有效的内部链接报成断链。
 */
function relocation(before: string, after: string, dropsTmp: boolean) {
  function moved(file: string): string {
    const tail = relative(before, file);
    return tail === ".." || tail.startsWith("../") || path.isAbsolute(tail)
      ? file : path.posix.join(after, tail);
  }
  return (source: string, ref: Reference) => {
    // 不传绝对根目录，沿用文档组件仅接受工作区内相对链接的解析模式。
    const target = resolveDocumentPath(source, ref.target);
    if (!target) return;
    const sourceAfter = moved(source);
    const targetAfter = moved(target);
    if (source === sourceAfter && target === targetAfter) return;
    const unchanged = resolveDocumentPath(sourceAfter, ref.target);
    if (unchanged && !relative(unchanged, targetAfter)) return;
    // tmp 随归档清除，不能向读者建议并不存在的归档副本。
    const tail = relative(before, target);
    if (dropsTmp && (tail === "tmp" || tail.startsWith("tmp/"))) return;
    const suffixAt = ref.target.search(/[?#]/);
    const suffix = suffixAt < 0 ? "" : ref.target.slice(suffixAt);
    const destination = relative(path.posix.dirname(sourceAfter), targetAfter) || ".";
    const encoded = destination.split("/").map(part => encodeURIComponent(part)
      .replaceAll("(", "%28").replaceAll(")", "%29")).join("/");
    const slash = ref.target.slice(0, ref.target.length - suffix.length).endsWith("/") ? "/" : "";
    const change: ArchiveLinkChange = {
      source, sourceAfter, line: ref.line, originalTarget: ref.target, suggestedTarget: encoded + slash + suffix,
    };
    return { target, change };
  };
}

/** 搬迁前只读观察。出向文档复用归档清单，入向只遍历当前课题登记的其他活跃 Run。
 * 逐文档处理并缓存路径检查，避免全库索引、跟随目录联接或同时打开大量文件。
 */
export async function inspectArchiveLinks(
  root: string, run: RunRecord, destination: string,
  inventory: readonly { path: string }[], runs: readonly RunRecord[],
): Promise<ArchiveLinkImpact | undefined> {
  return inspectDirectoryLinks(root, run.directoryPath, destination, inventory, runs
    .filter(other => other.id !== run.id && other.status === "active" && !other.directoryMissing)
    .map(other => other.directoryPath));
}

/** 只依赖绝对路径。提供归档清单时排除将清理的 tmp；无清单表示整目录搬迁，
 * 此时就地遍历源目录中的 Markdown，不为隔离读取或计算所有二进制文件的摘要。
 */
export async function inspectDirectoryLinks(
  root: string, sourceDir: string, destinationDir: string,
  inventory: readonly { path: string }[] | undefined, siblingDirs: readonly string[],
): Promise<ArchiveLinkImpact | undefined> {
  const before = relative(root, assertInside(root, sourceDir));
  const project = relocation(before, relative(root, assertInside(root, destinationDir)), inventory !== undefined);
  const result: ArchiveLinkImpact = { incoming: [], outgoing: [] };
  const unchecked = new Set<string>();
  const paths = new Map<string, boolean>();

  // 不读取链接指向的文件正文。先逐段排除符号链接和目录联接，包括 Run 自身的父目录。
  async function available(file: string): Promise<boolean> {
    let current = "";
    for (const part of file.split("/")) {
      current = path.posix.join(current, part);
      if (!paths.has(current)) {
        try {
          const stat = await fs.lstat(assertInside(root, path.join(root, current)));
          paths.set(current, stat.isFile() || stat.isDirectory());
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") unchecked.add(current);
          paths.set(current, false);
        }
      }
      if (!paths.get(current)) return false;
    }
    return true;
  }

  async function inspect(source: string, direction: "incoming" | "outgoing") {
    if (!await available(source)) return;
    try {
      const text = await fs.readFile(path.join(root, source), "utf8");
      for (const ref of inspectMarkdown(text).references) {
        const projected = project(source, ref);
        // 原先已断的引用属于普通 README 体检，不归因于本次迁移。
        if (projected && await available(projected.target)) result[direction].push(projected.change);
      }
    } catch {
      unchecked.add(source);
    }
  }

  async function visit(directory: string, direction: "incoming" | "outgoing", top = true) {
    if (!await available(directory)) return;
    try {
      const entries = await fs.readdir(path.join(root, directory), { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.posix.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".git" || entry.name === "node_modules") continue;
          if (direction === "incoming" && top && (entry.name === "tmp" || entry.name === "manifest-history")) continue;
          await visit(file, direction, false);
        } else if (entry.isFile() && markdown(file)) {
          await inspect(file, direction);
        }
      }
    } catch {
      unchecked.add(directory);
    }
  }

  await inspect("README.md", "incoming");
  for (const sibling of siblingDirs) {
    // 即便某条登记路径异常，也不能扩大扫描范围，或丢弃已经找到的其他引用。
    try {
      const directory = relative(root, assertInside(root, sibling));
      if (directory && directory !== before) await visit(directory, "incoming");
    } catch {
      unchecked.add(relative(root, sibling));
    }
  }
  if (inventory === undefined) {
    await visit(before, "outgoing");
  } else {
    for (const entry of inventory) {
      if (markdown(entry.path)) await inspect(path.posix.join(before, entry.path), "outgoing");
    }
  }
  if (unchecked.size) result.unchecked = [...unchecked].sort();
  return result.incoming.length || result.outgoing.length || unchecked.size ? result : undefined;
}
