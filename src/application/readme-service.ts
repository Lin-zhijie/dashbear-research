import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";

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
}

/**
 * 收口与归档都不再因 README 拒绝：Run 根 README 采用自由叙事检查（存在、已删 pending、有正文且无断链），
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

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.replaceAll("\r", "").split("\n");
  const out: string[] = [];
  let fenceChar: "`" | "~" | undefined;
  let fenceLen = 0;
  for (const line of lines) {
    if (fenceChar === undefined) {
      const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (open !== null) {
        fenceChar = open[1]![0] as "`" | "~";
        fenceLen = open[1]!.length;
        continue;
      }
      out.push(line);
    } else {
      const close = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (close.test(line)) {
        fenceChar = undefined;
        fenceLen = 0;
      }
    }
  }
  return out.join("\n");
}

function normalizeRelativeTarget(rawTarget: string): string | undefined {
  let target = rawTarget.trim();
  if (target.length === 0) return undefined;
  if (target.startsWith("<")) {
    const end = target.indexOf(">");
    if (end > 1) {
      target = target.slice(1, end).trim();
    }
  } else {
    target = target.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "").trim();
  }
  if (target.length === 0) return undefined;
  if (/^(?:[a-z][a-z0-9+.-]+:|#|\/\/)/i.test(target)) return undefined;
  target = target.split(/[?#]/, 1)[0]!.trim();
  if (target.length === 0) return undefined;
  target = target.replace(/^\.\//, "").replaceAll("\\", "/");
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

export function extractRelativeMarkdownTargets(markdown: string): string[] {
  const withoutFences = stripFencedCodeBlocks(markdown);
  const withoutInlineCode = withoutFences.replace(/(`+)[^`\n]*?\1/g, "");
  const targets: string[] = [];
  for (const match of withoutInlineCode.matchAll(/\[[^\]]*\]\((<[^>\n]+>|[^)\n]+)\)/g)) {
    const normalized = normalizeRelativeTarget(match[1]!);
    if (normalized !== undefined) targets.push(normalized);
  }
  return targets;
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

function markdownTargets(markdown: string): string[] {
  return [...markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)]
    .map(match => match[1]!.trim())
    .map(target => target.replace(/^\.\//, "").replaceAll("\\", "/"))
    .map(target => {
      try {
        return decodeURIComponent(target);
      } catch {
        return target;
      }
    });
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

async function inspectRunReadme(spec: RequirementSpec): Promise<ReadmeRequirement> {
  const assets = await directAssets(spec.directoryPath, {
    excludeNames: new Set(["tmp"]),
  });
  const base = {
    path: spec.path,
    scope: spec.scope,
    requiredForApply: spec.requiredForApply,
    requiredSections: [] as string[],
    assets,
    missingAssets: [] as string[],
    danglingAssets: [] as string[],
  };
  let markdown: string;
  try {
    markdown = await fs.readFile(spec.path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...base, status: "missing" };
    }
    throw error;
  }
  if (markdown.includes(PENDING_MARKER) || PLACEHOLDERS.some(value => markdown.includes(value))) {
    return { ...base, status: "pending" };
  }
  const narrative = meaningfulRunNarrative(markdown);
  const targets = extractRelativeMarkdownTargets(markdown);
  const danglingAssets = [...new Set(
    (await Promise.all(targets.map(async target => {
      const resolved = path.resolve(path.dirname(spec.path), target);
      return await fs.stat(resolved).then(() => undefined, () => target);
    }))).filter((target): target is string => target !== undefined),
  )];
  if (narrative.length < spec.minimumCharacters || danglingAssets.length > 0) {
    return { ...base, danglingAssets, status: "incomplete" };
  }
  return { ...base, danglingAssets: [], status: "complete" };
}

async function inspectReadme(spec: RequirementSpec): Promise<ReadmeRequirement> {
  if (spec.scope === "run") {
    return inspectRunReadme(spec);
  }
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
  if (markdown.includes(PENDING_MARKER) || PLACEHOLDERS.some(value => markdown.includes(value))) {
    return { ...base, missingAssets: assets.map(asset => asset.name), status: "pending" };
  }
  const content = spec.requiredHeading === undefined ? undefined : sectionBody(markdown, spec.requiredHeading);
  const assetSection = sectionBody(markdown, "## 一级资产");
  const targets = markdownTargets(assetSection ?? "");
  const missingAssets = assets
    .filter(asset => !assetIsIndexed(asset, targets))
    .map(asset => asset.name);
  const danglingAssets = (await Promise.all(targets.map(async target => {
    if (/^(?:[a-z]+:|#)/i.test(target)) return undefined;
    const resolved = path.resolve(path.dirname(spec.path), target);
    return await fs.stat(resolved).then(() => undefined, () => target);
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
    {
      path: path.join(run.directoryPath, "README.md"),
      scope: "run",
      directoryPath: run.directoryPath,
      requiredSections: [],
      minimumCharacters: 20,
      requiredForApply: true,
    },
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
  async inspectRun(topic: TopicRecord, run: RunRecord, shared?: Map<string, Promise<ReadmeRequirement>>): Promise<ReadmeRequirement[]> {
    return Promise.all((await requirementSpecs(topic, run)).map(spec => {
      if (!shared) return inspectReadme(spec);
      let result = shared.get(spec.path);
      if (!result) {
        result = inspectReadme(spec);
        shared.set(spec.path, result);
      }
      return result;
    }));
  }

  async requireForApply(topic: TopicRecord, run: RunRecord): Promise<void> {
    const pending = (await this.inspectRun(topic, run))
      .filter(requirement => requirement.requiredForApply && requirement.status !== "complete");
    if (pending.length > 0) {
      throw new ResearchError(
        "README_REQUIRED",
        "Run README must be completed before applying a patch",
        { pending },
      );
    }
  }

  /** 收口与归档不再因 README 拒绝：返回仍然不完整的 Run 自身条目，供调用方如实记录。 */
  async pendingForClose(topic: TopicRecord, run: RunRecord): Promise<ReadmeRequirement[]> {
    return (await this.inspectRun(topic, run)).filter(blocksClose);
  }
}
