import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";
import { writeTextAtomic } from "../infrastructure/filesystem.js";

export interface IndexAsset {
  name: string;
  link: string;
  purpose: string;
}

const INDEX_START = "<!-- dashbear-run-index:start -->";
const INDEX_END = "<!-- dashbear-run-index:end -->";

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\r", " ").replaceAll("\n", " ").trim();
}

function assetTable(assets: readonly IndexAsset[]): string {
  const rows = assets.length === 0
    ? ["| 资产 | 用途 |", "|---|---|", "| 当前无一级资产。 | — |"]
    : [
        "| 资产 | 用途 |",
        "|---|---|",
        ...assets.map(asset => `| [${cell(asset.name)}](${asset.link}) | ${cell(asset.purpose)} |`),
      ];
  return [INDEX_START, ...rows, INDEX_END].join("\n");
}

function replaceIndex(markdown: string, assets: readonly IndexAsset[]): string {
  const normalized = markdown.replaceAll("\r", "");
  const managed = `${INDEX_START}[\\s\\S]*?${INDEX_END}`;
  if (new RegExp(managed).test(normalized)) {
    return normalized.replace(new RegExp(managed), assetTable(assets));
  }
  const lines = normalized.split("\n");
  const start = lines.findIndex(line => line.trim() === "## 一级资产");
  if (start === -1) {
    return `${normalized.trimEnd()}\n\n## 一级资产\n\n${assetTable(assets)}\n`;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index]!.startsWith("## ")) {
      end = index;
      break;
    }
  }
  return [
    ...lines.slice(0, start + 1),
    "",
    assetTable(assets),
    "",
    ...lines.slice(end),
  ].join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function ensureContentSection(markdown: string, purpose: string): string {
  const normalized = markdown.replaceAll("\r", "");
  if (normalized.split("\n").some(line => line.trim() === "## 内容")) return normalized;
  const lines = normalized.split("\n");
  const heading = lines.findIndex(line => /^#\s+/.test(line));
  if (heading === -1) return `# 目录\n\n## 内容\n\n${purpose}\n\n${normalized}`;
  return [
    ...lines.slice(0, heading + 1),
    "",
    "## 内容",
    "",
    purpose,
    "",
    ...lines.slice(heading + 1),
  ].join("\n").replace(/\n{3,}/g, "\n\n");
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

export async function writeIndex(
  directory: string,
  title: string,
  purpose: string,
  assets: readonly IndexAsset[],
): Promise<string> {
  await fs.mkdir(directory, { recursive: true });
  const readme = path.join(directory, "README.md");
  let markdown: string;
  try {
    markdown = await fs.readFile(readme, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    markdown = `# ${title}\n\n## 内容\n\n${purpose}\n`;
  }
  await writeTextAtomic(readme, replaceIndex(ensureContentSection(markdown, purpose), assets));
  return readme;
}

/**
 * 修复单个 README 的一级资产区：保留仍有效的链接和用途，删除悬空链接，
 * 为缺失的直接资产追加通用用途。不会删除 pending 标记或改写研究正文。
 */
export async function repairAssetIndex(readmePath: string, scope: "index" | "report" = "index"): Promise<boolean> {
  let original: string;
  try {
    original = await fs.readFile(readmePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  // 同名标题不能授权写入。历史报告只允许刷新唯一、成对的受管表格，逐字保留其余正文。
  const begin = original.indexOf(INDEX_START);
  const finish = original.indexOf(INDEX_END);
  if (scope === "report" && (begin < 0 || finish <= begin || begin !== original.lastIndexOf(INDEX_START)
      || finish !== original.lastIndexOf(INDEX_END))) return false;
  const markdown = (scope === "report"
    ? "## 一级资产\n" + original.slice(begin + INDEX_START.length, finish)
    : original).replaceAll("\r", "");
  const directory = path.dirname(readmePath);
  const assets = (await fs.readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.name !== "README.md" && entry.name !== "topic-auth.json" && entry.name !== "progress.json" && !entry.isSymbolicLink())
    .filter(entry => entry.isFile() || entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(entry => ({
      name: entry.name,
      type: entry.isDirectory() ? "directory" as const : "file" as const,
      linkPaths: entry.isDirectory()
        ? [`${entry.name}/`, entry.name, `${entry.name}/README.md`]
        : [entry.name],
    }));
  const lines = markdown.split("\n");
  const start = lines.findIndex(line => line.trim() === "## 一级资产");
  const sectionStart = start === -1 ? lines.length : start;
  let end = lines.length;
  for (let index = sectionStart + 1; index < lines.length; index += 1) {
    if (lines[index]!.startsWith("## ")) {
      end = index;
      break;
    }
  }
  const section = start === -1 ? [] : lines.slice(start + 1, end);
  const validLines: string[] = [];
  const targets: string[] = [];
  for (const line of section) {
    const match = /\[([^\]]*)\]\(([^)]+)\)/.exec(line);
    if (match === null) {
      validLines.push(line);
      continue;
    }
    const target = match[2]!.trim().replace(/^\.\//, "").replaceAll("\\", "/");
    const decoded = (() => {
      try { return decodeURIComponent(target); } catch { return target; }
    })();
    if (/^(?:[a-z]+:|#)/i.test(decoded) || await exists(path.resolve(directory, decoded))) {
      validLines.push(line);
      targets.push(decoded);
    }
  }
  const indexed = (asset: typeof assets[number]) => targets.some(target =>
    asset.linkPaths.some(linkPath => target === linkPath || (asset.type === "directory" && target.startsWith(`${asset.name}/`))));
  const additions = assets.filter(asset => !indexed(asset)).map(asset =>
    `| [${asset.name}${asset.type === "directory" ? "/" : ""}](${asset.type === "directory" ? `${asset.name}/` : asset.name}) | ${asset.type === "directory" ? "目录资产。" : "文件资产。"} |`);
  if (assets.length === 0 && !validLines.some(line => /当前无一级资产/.test(line))) {
    additions.push("| 当前无一级资产。 | — |");
  }
  const normalizedSection = [...validLines, ...additions].join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const next = start === -1
    ? [...lines, "", "## 一级资产", "", normalizedSection, ""]
    : [...lines.slice(0, start + 1), "", normalizedSection, "", ...lines.slice(end)];
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const output = scope === "report"
    ? original.slice(0, begin + INDEX_START.length) + newline + normalizedSection.replaceAll("\n", newline)
      + newline + original.slice(finish)
    : next.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  if (output === original || (scope === "report" && await fs.readFile(readmePath, "utf8") !== original)) return false;
  await writeTextAtomic(readmePath, output);
  return true;
}

export class RunIndexService {
  private static readonly queues = new Map<string, Promise<string[]>>();

  /**
   * 父级 README 的资产区由内核根据登记和磁盘事实生成。人工正文保留，只有
   * `## 一级资产` 的受管区块被替换，避免归档移动后留下失效链接或漏登目录。
   */
  async refresh(topic: TopicRecord, runs: readonly RunRecord[]): Promise<string[]> {
    const key = path.resolve(topic.workspaceRoot).toLowerCase();
    const previous = RunIndexService.queues.get(key) ?? Promise.resolve([]);
    const current = previous
      .catch(() => [])
      .then(() => this.refreshNow(topic, runs));
    RunIndexService.queues.set(key, current);
    try {
      return await current;
    } finally {
      if (RunIndexService.queues.get(key) === current) RunIndexService.queues.delete(key);
    }
  }

  private async refreshNow(topic: TopicRecord, runs: readonly RunRecord[]): Promise<string[]> {
    const root = path.join(topic.workspaceRoot, "runs");
    const written: string[] = [];
    const rootAssets: IndexAsset[] = [
      { name: "change/", link: "change/README.md", purpose: "正式代码、配置、测试和长期文档变更 Run。" },
      { name: "explore/", link: "explore/README.md", purpose: "问题定义、路线比较、实验和失败分析 Run。" },
      { name: "daily/", link: "daily/README.md", purpose: "同日轻量整理、检查和维护 Run。" },
      { name: "archive/", link: "archive/README.md", purpose: "已经完成处置并进入长期保存的 Run。" },
    ];
    if (await exists(path.join(root, "unregistered"))) {
      rootAssets.push({
        name: "unregistered/",
        link: "unregistered/README.md",
        purpose: "未登记或已删除登记的历史目录，等待人工归类。",
      });
    }
    // 先写所有叶级索引，再写父级索引。这样父级 README 永远不会在测试、
    // 崩溃或中途取消时短暂指向尚未创建的目录。
    for (const runType of ["change", "explore", "daily"] as const) {
      const assets = runs
        .filter(run => run.runType === runType && run.status !== "archived")
        .sort((left, right) => left.relativeDirectory.localeCompare(right.relativeDirectory))
        .map(run => ({
          name: `${path.basename(run.directoryPath)}/`,
          link: `${path.basename(run.directoryPath)}/README.md`,
          purpose: `${run.title}：${run.goal}`,
        }));
      written.push(await writeIndex(
        path.join(root, runType),
        `${runType} Runs`,
        `保存 ${runType} 类型的未归档 Run。`,
        assets,
      ));
    }

    const archiveRoot = path.join(root, "archive");
    written.push(await writeIndex(
      archiveRoot,
      "Archived Runs",
      "保存已经完成处置并归档的 Run。",
      [
        { name: "adopted/", link: "adopted/README.md", purpose: "已采纳成果。" },
        { name: "lessons/", link: "lessons/README.md", purpose: "失败、未采纳或负向参考。" },
        { name: "daily/", link: "daily/README.md", purpose: "没有形成正式成果的日常动作。" },
      ],
    ));
    for (const category of ["adopted", "lessons", "daily"] as const) {
      const assets = runs
        .filter(run => run.status === "archived" && run.archiveCategory === category)
        .sort((left, right) => left.relativeDirectory.localeCompare(right.relativeDirectory))
        .map(run => ({
          name: `${path.basename(run.directoryPath)}/`,
          link: `${path.basename(run.directoryPath)}/README.md`,
          purpose: `${run.title}：${run.goal}`,
        }));
      written.push(await writeIndex(
        path.join(archiveRoot, category),
        `${category} Run 归档`,
        `保存归档类别为 ${category} 的 Run。`,
        assets,
      ));
    }

    const unregisteredRoot = path.join(root, "unregistered");
    if (await exists(unregisteredRoot)) {
      const assets = (await directDirectories(unregisteredRoot)).map(name => ({
        name: `${name}/`,
        link: `${name}/README.md`,
        purpose: "未登记历史目录；保留原始文件，等待重新登记、归档或明确忽略。",
      }));
      written.push(await writeIndex(
        unregisteredRoot,
        "未登记 Run 目录",
        "保存没有内核登记或登记已删除的 Run 目录；这里不是正式归档。",
        assets,
      ));
    }
    written.push(await writeIndex(
      root,
      "Run 任务记录",
      "按 Run 类型保存可独立继续、验证和归档的任务记录；归档任务位于 archive，未登记历史位于 unregistered。",
      rootAssets,
    ));
    return written;
  }
}
