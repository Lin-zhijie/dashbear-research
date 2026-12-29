import { isDeepStrictEqual } from "node:util";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { RunProgressRecord } from "../domain/run-progress.js";
import type { TopicRecord } from "../domain/types.js";
import { visibleRun } from "../domain/run.js";
import { writeJsonAtomic } from "../infrastructure/filesystem.js";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";
import type { CustomL4Hint } from "./workflow-guidance.js";

/** 根级临时目录独立清理，预演与引用检查使用同一个名称和目录边界。 */
export const RUN_TEMPORARY_DIRECTORY = "tmp";
export function isRunTemporary(relative: string): boolean {
  const first = relative.split("/", 1)[0]!;
  return (process.platform === "win32" ? first.toLowerCase() : first) === RUN_TEMPORARY_DIRECTORY;
}

export interface RunDirectoryConvention {
  name: "docs" | "inputs" | "evidence" | "artifacts" | "patches" | "releases" | "tmp";
  title: string;
  purpose: string;
  requireAgentContent: boolean;
}

/**
 * Run 子目录的稳定语义。这里只定义“内容应放在哪里”，不代表创建 Run 时
 * 就要实例化全部目录；目录由对应工作流首次真正使用时再创建。
 */
export const RUN_DIRECTORY_CONVENTIONS: readonly RunDirectoryConvention[] = [
  {
    name: "docs",
    title: "Run 文档",
    purpose: "保存规划、报告、研究记录和交接说明。",
    requireAgentContent: true,
  },
  {
    name: "inputs",
    title: "Run 输入",
    purpose: "保存输入文件或轻量引用清单。",
    requireAgentContent: true,
  },
  {
    name: "evidence",
    title: "Run 证据",
    purpose: "保存测试日志、轨迹、运行结果和支撑证据。",
    requireAgentContent: true,
  },
  {
    name: "artifacts",
    title: "Run 产物",
    purpose: "保存候选产物、交付物和导出结果。",
    requireAgentContent: true,
  },
  {
    name: "patches",
    title: "Run Patches",
    purpose: "保存最终 patch 和对应 manifest。",
    requireAgentContent: true,
  },
  {
    name: "releases",
    title: "Run 工作区释放",
    purpose: "保存候选 worktree 释放前的完整保全快照；该快照不等于已应用正式 patch。",
    requireAgentContent: false,
  },
  {
    name: RUN_TEMPORARY_DIRECTORY,
    title: "Run 临时目录",
    purpose: "仅存放可重建的临时材料，闲置后自动清理。候选 worktree 由内核单独释放。",
    requireAgentContent: false,
  },
] as const;

export function runJsonPath(run: Pick<RunRecord, "directoryPath">): string {
  return path.join(run.directoryPath, "run.json");
}

export function runProgressJsonPath(run: Pick<RunRecord, "directoryPath">): string {
  return path.join(run.directoryPath, "progress.json");
}

export async function writeRunMirror(run: RunRecord): Promise<void> {
  // 收藏是本机保留标记，不随 run.json 流转：写入前显式剔除，避免改脏工作区文件。
  const portable: Record<string, unknown> = { ...visibleRun(run) };
  delete portable.favorite;
  await writeJsonAtomic(runJsonPath(run), {
    schemaVersion: 3,
    ...portable,
    runDate: run.runDate,
    sequenceNumber: run.sequenceNumber,
    ...(run.bucketKey === undefined ? {} : { bucketKey: run.bucketKey }),
  });
}

/**
 * 进展报告磁盘镜像：与 run.json 一并作为跨端可移植事实载体随 Git 流转。
 * 不写入 topicId 或本机绝对路径；他端导入时按当前课题与 Run 目录重建投影。
 */
export async function writeProgressMirror(
  run: Pick<RunRecord, "directoryPath">,
  progress: RunProgressRecord,
  preserveMatchingBytes = false,
): Promise<void> {
  const file = runProgressJsonPath(run);
  const mirror = {
    schemaVersion: 1,
    id: progress.id,
    runId: progress.runId,
    summary: progress.summary,
    completed: progress.completed,
    inProgress: progress.inProgress,
    nextSteps: progress.nextSteps,
    decisions: progress.decisions,
    evidence: progress.evidence,
    artifacts: progress.artifacts,
    version: progress.version,
    createdBy: progress.createdBy,
    createdByKind: progress.createdByKind,
    updatedBy: progress.updatedBy,
    updatedByKind: progress.updatedByKind,
    createdAt: progress.createdAt,
    updatedAt: progress.updatedAt,
  };
  // 语义相同的旧镜像保留原缩进、行尾和键顺序。缺失或过期仍按数据库修复。
  if (preserveMatchingBytes) {
    try {
      if ((await fs.lstat(file)).isFile() && isDeepStrictEqual(JSON.parse(await fs.readFile(file, "utf8")), mirror)) return;
    } catch { /* 沿用原来的镜像修复路径。 */ }
  }
  await writeJsonAtomic(file, mirror);
}

/**
 * 按需创建一个标准 Run 子目录和对应 README。
 *
 * 这是懒创建的唯一入口，避免不同调用方对目录名称、用途和 README 规则
 * 产生分叉。
 */
export async function ensureRunDirectory(
  run: RunRecord,
  name: RunDirectoryConvention["name"],
): Promise<void> {
  const convention = RUN_DIRECTORY_CONVENTIONS.find(item => item.name === name);
  if (convention === undefined) throw new Error(`Unknown run directory: ${name}`);
  await ensureDirectoryWithReadme(path.join(run.directoryPath, convention.name), {
    title: convention.title,
    purpose: convention.purpose,
    requireAgentContent: convention.requireAgentContent,
  });
}

/**
 * 内核内部用完 Run 临时目录后，清理已经没有实际内容的 `tmp/`。
 *
 * `tmp/` 是按需临时目录：worktree 释放或 patch 提取用完后，若目录为空或仅剩
 * 内核历史生成的 `tmp/README.md`，一并删除以免留下空壳目录；用户或 Agent 放入的
 * 任意其他文件或子目录保持原样，绝不误删。
 */
export async function removeRunTemporaryDirectoryIfEmpty(run: RunRecord): Promise<void> {
  const tmpDir = path.join(run.directoryPath, "tmp");
  let entries;
  try {
    if (!(await fs.lstat(tmpDir)).isDirectory()) return;
    entries = await fs.readdir(tmpDir, { withFileTypes: true });
  } catch {
    return;
  }
  if (entries.length === 1 && entries[0]!.isFile() && entries[0]!.name === "README.md") {
    const readme = path.join(tmpDir, "README.md");
    const text = await fs.readFile(readme, "utf8").catch(() => "");
    const generated = ["保存可删除的 worktree、缓存和一次性文件；归档时清理。",
      RUN_DIRECTORY_CONVENTIONS.find(dir => dir.name === "tmp")!.purpose];
    if (!generated.some(line => text === `# Run 临时目录\n\n${line}\n`)) return;
    await fs.unlink(readme).catch(() => undefined);
  }
  await fs.rmdir(tmpDir).catch(() => undefined);
}

export async function createRunScaffold(input: {
  run: RunRecord;
  topic: TopicRecord;
  workspaceMode: "none" | "direct" | "isolated";
  acceptance: string[];
  nonGoals: string[];
  customHints?: readonly CustomL4Hint[];
}): Promise<void> {
  await ensureDirectoryWithReadme(path.join(input.topic.workspaceRoot, "runs"), {
    title: "Run 任务记录",
    purpose: "按 explore、change 和 daily 类型保存项目任务，历史目录保留原位。",
    requireAgentContent: true,
  });
  await ensureDirectoryWithReadme(path.join(input.topic.workspaceRoot, "runs", input.run.runType), {
    title: `${input.run.runType} Runs`,
    purpose: `保存 ${input.run.runType} 类型 Run。`,
    requireAgentContent: true,
  });
  await ensureDirectoryWithReadme(input.run.directoryPath, {
    title: input.run.title,
    purpose: input.run.goal,
  });
  await writeRunMirror(input.run);
  await writeJsonAtomic(path.join(input.run.directoryPath, "contract.json"), {
    objective: input.run.goal,
    nonGoals: input.nonGoals,
    acceptance: input.acceptance,
    workspaceMode: input.workspaceMode,
  });
  const customHintLines = input.customHints !== undefined && input.customHints.length > 0
    ? [
      ">",
      "> **用户自定义汇报提醒**：",
      ...input.customHints.map(item => `> - **${item.title}**：${item.hint}`),
    ]
    : [];
  await fs.writeFile(path.join(input.run.directoryPath, "README.md"), [
    `# ${input.run.title}`,
    "",
    "<!-- dashbear-readme:pending -->",
    "",
    "> **给 AI 的汇报要求（写正式汇报时删掉本段与上面的 pending 标记）**",
    ">",
    "> 开局说明前因后果与思路。收口时写清在做什么、做到哪了、目前的结果与依据、适用边界，链接关键成果和证据。",
    "> 用有意义的小标题组织复杂报告，禁止机械堆砌固定小标题。收口后删除本提示和 pending 标记。",
    ...customHintLines,
    "",
  ].join("\n"), "utf8");
}
