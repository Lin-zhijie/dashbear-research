import { inspectMarkdown, resolveDocumentPath } from "./report-markdown.js";
import { createHash } from "node:crypto";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import type { KernelDatabase } from "../storage/database.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";

const PENDING_MARKER = "<!-- dashbear-readme:pending -->";
const PLACEHOLDERS = [
  "待 Agent 根据实际内容补充",
  "实施和验证完成后更新本文件",
  "给 AI 的汇报要求（写正式汇报时删掉本段与上面的 pending 标记）",
];

export type ReadmeStatus = "complete" | "pending" | "missing" | "incomplete";

export interface ReadmeAsset {
  name: string;
  type: "file" | "directory";
  linkPaths: string[];
}

export interface ReadmeRequirement {
  path: string;
  scope: "workspace" | "project-config" | "run-type" | "run" | "run-directory";
  requiredForApply: boolean;
  requiredSections: string[];
  assets: ReadmeAsset[];
  missingAssets: string[];
  danglingAssets: string[];
  status: ReadmeStatus;
  report?: ReportFacts;
  readFailure?: { path: string; reason: string };
}

/**
 * 收口与归档都不再因 README 拒绝：Run 根 README 采用自由叙事检查（正文、演化、结构与导航事实），
 * 不完整时作为待补事实返回，由调用方如实记录在 warnings、readmePending、审计与运行日志中。
 * Run 子目录由右侧统一文件树直接展示，不再要求维护子目录 README。
 * 父级索引（`runs/`、`runs/<类型>/`、`runs/archive/<类别>/`、`.dashbear/`）由内核自己生成，
 * 父级不完整只作为体检事实记录，不阻塞收口与归档。
 */
export const CLOSE_BLOCKING_SCOPES: ReadonlySet<ReadmeRequirement["scope"]> = new Set(["run"]);

export function blocksClose(requirement: ReadmeRequirement): boolean {
  return requirement.status !== "complete" && CLOSE_BLOCKING_SCOPES.has(requirement.scope);
}

export function isAdvisoryReadme(requirement: ReadmeRequirement): boolean {
  return requirement.status !== "complete" && !CLOSE_BLOCKING_SCOPES.has(requirement.scope);
}

interface RequirementSpec extends Omit<ReadmeRequirement, "assets" | "missingAssets" | "danglingAssets" | "status"> {
  directoryPath: string;
  requiredHeading?: string;
  minimumCharacters: number;
}

function meaningfulText(value: string): string {
  return value
    .replace(PENDING_MARKER, "")
    .replaceAll("\r", "")
    .trim();
}

function meaningfulRunNarrative(markdown: string): string {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replaceAll("\r", "")
    .split("\n")
    .filter(line => !/^\s*#(?!#)(?:\s+.*)?$/.test(line))
    .join("\n")
    .trim();
}

/** 内容事实与目录索引分开。没有早期观察时不推断报告是初稿。 */
export interface ReportFacts {
  evolution: "unobserved" | "unchanged" | "changed";
  outputDirectories: string[];
  sectionCount: number;
  linkedOutputs: number;
  findings: string[];
}

function isRelative(target: string): boolean {
  return !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target);
}

function displayTarget(target: string): string {
  const value = target.split(/[?#]/, 1)[0]!.replace(/^\.\//, "").replaceAll("\\", "/");
  try { return decodeURIComponent(value); } catch { return value; }
}

export function extractRelativeMarkdownTargets(markdown: string): string[] {
  return inspectMarkdown(markdown).references.map(item => item.target)
    .filter(isRelative).map(displayTarget).filter(Boolean);
}

// 只找第一份实质文件，不逐文件读取正文。目录说明、空壳、链接与临时目录不作成果。
async function hasOutput(directory: string): Promise<boolean> {
  for await (const entry of await fs.opendir(directory)) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".") || /^(README\.md|tmp)$/i.test(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory() && await hasOutput(absolute)) return true;
    if (entry.isFile() && (await fs.stat(absolute)).size > 0) return true;
  }
  return false;
}

function sectionBody(markdown: string, heading: string): string | undefined {
  const lines = markdown.replaceAll("\r", "").split("\n");
  const start = lines.findIndex(line => line.trim() === heading);
  if (start === -1) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    body.push(line);
  }
  return body.join("\n");
}

async function directAssets(
  directoryPath: string,
  options?: { excludeNames?: ReadonlySet<string> },
): Promise<ReadmeAsset[]> {
  let entries;
  try {
    entries = await fs.readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const excluded = options?.excludeNames;
  return entries
    .filter(entry =>
      entry.name !== "README.md"
      && entry.name !== "topic-auth.json"
      && entry.name !== "progress.json"
      && !(excluded?.has(entry.name) ?? false))
    .filter(entry => !entry.isSymbolicLink())
    .filter(entry => entry.isFile() || entry.isDirectory())
    .map(entry => {
      if (entry.isDirectory()) {
        return {
          name: entry.name,
          type: "directory" as const,
          linkPaths: [`${entry.name}/`, `${entry.name}`, `${entry.name}/README.md`],
        };
      }
      return {
        name: entry.name,
        type: "file" as const,
        linkPaths: [entry.name],
      };
    })
    .sort((left, right) =>
      left.type === right.type
        ? left.name.localeCompare(right.name)
        : left.type === "directory" ? -1 : 1);
}

function assetIsIndexed(asset: ReadmeAsset, targets: readonly string[]): boolean {
  return targets.some(target =>
    asset.linkPaths.some(linkPath =>
      target === linkPath || (asset.type === "directory" && target.startsWith(`${asset.name}/`))));
}

async function inspectRunReadme(spec: RequirementSpec, topic: TopicRecord, run: RunRecord,
  observations?: RunGovernanceRepository, observe = false, page = false): Promise<ReadmeRequirement> {
  const base = {
    path: spec.path,
    scope: spec.scope,
    requiredForApply: spec.requiredForApply,
    requiredSections: [] as string[],
    assets: [] as ReadmeAsset[],
    missingAssets: [] as string[],
    danglingAssets: [] as string[],
  };
  let markdown: string;
  try {
    base.assets = await directAssets(spec.directoryPath, { excludeNames: new Set(["tmp"]) });
    markdown = await fs.readFile(spec.path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...base, status: "missing" };
    }
    const cause = error as NodeJS.ErrnoException;
    return { ...base, status: "incomplete",
      readFailure: { path: cause.path ?? spec.path, reason: [cause.code, cause.message].filter(Boolean).join(" ") },
      report: {
        evolution: "unobserved", outputDirectories: [], sectionCount: 0, linkedOutputs: 0, findings: ["报告或目录无法读取，请核查访问权限"],
      } };
  }
  const placeholder = PLACEHOLDERS.some(value => markdown.includes(value));
  const pending = markdown.includes(PENDING_MARKER) || placeholder;
  const narrative = meaningfulRunNarrative(markdown);
  // 列表仅核对当前正文，避免为每行递归扫描产物、解析链接和读摘要库。
  if (page) return { ...base, status: pending ? "pending" : narrative.length < spec.minimumCharacters ? "incomplete" : "complete" };
  const { references, headings } = inspectMarkdown(markdown);
  const report: ReportFacts = {
    evolution: "unobserved", outputDirectories: [], sectionCount: headings.filter(h => h.level === 2 || h.level === 3).length,
    linkedOutputs: 0, findings: [],
  };
  const danglingAssets: string[] = [];
  const directories = base.assets.filter(a => a.type === "directory" && ["docs", "artifacts", "evidence"].includes(a.name));
  const linked = new Set<string>();
  try {
    for (const dir of directories) {
      if (await hasOutput(path.join(spec.directoryPath, dir.name))) report.outputDirectories.push(dir.name);
    }
    const source = path.relative(topic.workspaceRoot, spec.path).replaceAll("\\", "/");
    for (const target of new Set(references.map(item => item.target).filter(isRelative))) {
      const relative = resolveDocumentPath(source, target, topic.workspaceRoot);
      const absolute = relative && path.join(topic.workspaceRoot, relative);
      const stat = absolute ? await fs.stat(absolute).catch(() => undefined) : undefined;
      if (!stat || !absolute) {
        danglingAssets.push(displayTarget(target));
        continue;
      }
      const local = path.relative(spec.directoryPath, absolute).replaceAll("\\", "/");
      if (stat.isFile() && stat.size && !/(^|\/)(README\.md|tmp|[.][^/]+)(\/|$)/i.test(local)
        && report.outputDirectories.includes(local.split("/")[0]!)) linked.add(local);
    }
    report.linkedOutputs = linked.size;
    const digest = createHash("sha256").update(narrative).digest("hex");
    if (report.outputDirectories.length) {
      const first = observations?.firstReportDigest(run.id);
      if (first) report.evolution = first === digest ? "unchanged" : "changed";
      if (report.evolution === "unchanged") report.findings.push("已有产出，正文仍与产出前首次观察一致，请核对结果与局限");
      if (!report.sectionCount) report.findings.push("已有产出，缺少可导航的二、三级标题");
      if (!linked.size) report.findings.push("尚未链接关键成果或证据文件");
    } else if (observe && !placeholder && narrative && run.status === "active" && run.syncOrigin !== "imported") {
      // 仅自然接续和进展写入时观察，列表、归档预演与历史报告不补造基线。
      observations?.observeReport(run.id, digest);
    }
  } catch {
    report.findings.push("报告或产物无法完整核查，请复核文件与目录");
  }
  const incomplete = narrative.length < spec.minimumCharacters || danglingAssets.length || report.findings.length;
  return { ...base, report, danglingAssets: [...new Set(danglingAssets)], status: pending ? "pending" : incomplete ? "incomplete" : "complete" };
}

async function inspectReadme(spec: RequirementSpec, checkIndex = false): Promise<ReadmeRequirement> {
  const assets = await directAssets(spec.directoryPath);
  const base = {
    path: spec.path,
    scope: spec.scope,
    requiredForApply: spec.requiredForApply,
    requiredSections: [...spec.requiredSections, "## 一级资产"],
    assets,
    danglingAssets: [],
  };
  let markdown: string;
  try {
    markdown = await fs.readFile(spec.path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...base, missingAssets: assets.map(asset => asset.name), status: "missing" };
    }
    throw error;
  }
  if (!checkIndex && (markdown.includes(PENDING_MARKER) || PLACEHOLDERS.some(value => markdown.includes(value)))) {
    return { ...base, missingAssets: assets.map(asset => asset.name), status: "pending" };
  }
  const content = spec.requiredHeading === undefined ? undefined : sectionBody(markdown, spec.requiredHeading);
  const assetSection = sectionBody(markdown, "## 一级资产");
  const targets = extractRelativeMarkdownTargets(assetSection ?? "");
  const missingAssets = assets
    .filter(asset => !assetIsIndexed(asset, targets))
    .map(asset => asset.name);
  const danglingAssets = (await Promise.all(targets.map(async target => {
    if (/^(?:[a-z]+:|#)/i.test(target)) return undefined;
    const resolved = path.resolve(path.dirname(spec.path), target);
    return await fs.stat(resolved).then(() => undefined, error => {
      if (checkIndex && error.code !== "ENOENT") throw error;
      return target;
    });
  }))).filter((target): target is string => target !== undefined);
  if (
    content === undefined ||
    meaningfulText(content).length < spec.minimumCharacters ||
    assetSection === undefined ||
    (assets.length === 0 && !/当前无一级资产/.test(assetSection))
  ) {
    return { ...base, missingAssets, danglingAssets, status: "incomplete" };
  }
  if (missingAssets.length > 0 || danglingAssets.length > 0) {
    return { ...base, missingAssets, danglingAssets, status: "incomplete" };
  }
  return { ...base, missingAssets: [], danglingAssets: [], status: "complete" };
}

/** 对账单独验链接。正文尚待填写时，受管区也可能已经正确生成。 */
export function inspectParentIndex(directoryPath: string, scope: ReadmeRequirement["scope"]) {
  return inspectReadme({ directoryPath, path: path.join(directoryPath, "README.md"), scope,
    requiredHeading: "## 内容", requiredSections: ["## 内容"], minimumCharacters: 12, requiredForApply: false }, true);
}

function reportSpec(run: RunRecord): RequirementSpec {
  return { path: path.join(run.directoryPath, "README.md"), scope: "run", directoryPath: run.directoryPath,
    requiredSections: [], minimumCharacters: 20, requiredForApply: false };
}

async function requirementSpecs(topic: TopicRecord, run: RunRecord): Promise<RequirementSpec[]> {
  const commonSections = (scope: RequirementSpec["scope"], directoryPath: string) => ({
    scope,
    directoryPath,
    requiredHeading: "## 内容",
    requiredSections: ["## 内容"],
    minimumCharacters: 12,
  });
  const requirements: RequirementSpec[] = [
    {
      path: path.join(topic.workspaceRoot, "runs", "README.md"),
      ...commonSections("workspace", path.join(topic.workspaceRoot, "runs")),
      requiredForApply: false,
    },
    {
      path: run.status === "archived" && run.archiveCategory !== undefined
        ? path.join(topic.workspaceRoot, "runs", "archive", run.archiveCategory, "README.md")
        : path.join(topic.workspaceRoot, "runs", run.runType, "README.md"),
      ...commonSections(
        "run-type",
        run.status === "archived" && run.archiveCategory !== undefined
          ? path.join(topic.workspaceRoot, "runs", "archive", run.archiveCategory)
          : path.join(topic.workspaceRoot, "runs", run.runType),
      ),
      requiredForApply: false,
    },
    reportSpec(run),
  ];
  const projectConfigDirectory = path.join(topic.workspaceRoot, ".dashbear");
  if (await fs.stat(projectConfigDirectory).then(() => true, () => false)) {
    requirements.push({
      path: path.join(projectConfigDirectory, "README.md"),
      ...commonSections("project-config", projectConfigDirectory),
      requiredForApply: false,
    });
  }
  return requirements;
}

export class ReadmeService {
  private readonly observations: RunGovernanceRepository | undefined;

  constructor(db?: KernelDatabase) {
    this.observations = db && new RunGovernanceRepository(db.connection);
  }

  async inspectReport(topic: TopicRecord, run: RunRecord, observe = false): Promise<ReadmeRequirement> {
    const spec = reportSpec(run);
    return inspectRunReadme(spec, topic, run, this.observations, observe);
  }

  async inspectRun(topic: TopicRecord, run: RunRecord, shared?: Map<string, Promise<ReadmeRequirement>>, observe = false): Promise<ReadmeRequirement[]> {
    return Promise.all((await requirementSpecs(topic, run)).map(spec => {
      if (spec.scope === "run") return inspectRunReadme(spec, topic, run, this.observations, observe, !!shared);
      if (!shared) return inspectReadme(spec);
      let result = shared.get(spec.path);
      if (!result) {
        result = inspectReadme(spec);
        shared.set(spec.path, result);
      }
      return result;
    }));
  }

  /** 收口与归档不再因 README 拒绝：返回仍然不完整的 Run 自身条目，供调用方如实记录。 */
  async pendingForClose(topic: TopicRecord, run: RunRecord): Promise<ReadmeRequirement[]> {
    return (await this.inspectRun(topic, run)).filter(blocksClose);
  }
}
