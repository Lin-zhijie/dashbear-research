/**
 * AI 帮忙新建课题的纯逻辑：目录语义推断、目标路径实时预览、目录摘要与常用父目录记忆。
 */
import type { TopicCreatorFolderMode } from "./chat-types.js";
import type { DirectoryInspection } from "./types.js";

export const LAST_PARENT_DIR_KEY = "dashbear.aiTopicCreator.lastParentDir.v1";

export type CreationIntent = "scratch" | "existing";

export interface FolderModeInference {
  mode: Exclude<TopicCreatorFolderMode, "unset">;
  reason: string;
  tone: "neutral" | "info" | "warn";
}

export function readRememberedParentDir(): string {
  if (typeof localStorage === "undefined") return "";
  try {
    const value = localStorage.getItem(LAST_PARENT_DIR_KEY);
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}

export function rememberParentDir(dir: string): void {
  if (typeof localStorage === "undefined") return;
  const trimmed = dir.trim();
  if (!trimmed) return;
  try {
    localStorage.setItem(LAST_PARENT_DIR_KEY, trimmed);
  } catch {}
}

export function joinPreviewPath(base: string, child: string): string {
  const cleanBase = base.trim().replace(/[\\/]+$/, "");
  const cleanChild = child.trim().replace(/^[\\/]+|[\\/]+$/g, "");
  if (!cleanBase) return cleanChild;
  if (!cleanChild) return cleanBase;
  const sep = cleanBase.includes("\\") && !cleanBase.includes("/") ? "\\" : "/";
  return `${cleanBase}${sep}${cleanChild}`;
}

export function formatSampleNames(inspection: DirectoryInspection, max = 3): string {
  const names = (inspection.sampleEntries || [])
    .slice(0, max)
    .map((e) => (e.directory ? `${e.name}/` : e.name));
  if (!names.length) return "";
  const more = inspection.fileCount + inspection.dirCount > names.length ? " 等" : "";
  return `${names.join("、")}${more}`;
}

export function describeFolderSummary(inspection: DirectoryInspection): string {
  if (inspection.outsideDevBase) {
    return "不在开发模式测试课题目录内";
  }
  if (inspection.existingTopic) {
    return `已是课题「${inspection.existingTopic.title}」`;
  }
  if (!inspection.exists) {
    return "路径尚不存在（将自动创建）";
  }
  if (!inspection.isDirectory) {
    return "所选路径不是文件夹";
  }
  if (inspection.looksLikeTopicsParent) {
    return "课题上级目录（其下含已有课题）";
  }
  if (inspection.isEmpty) {
    return "空文件夹";
  }
  const parts: string[] = [];
  if (inspection.fileCount > 0) parts.push(`${inspection.fileCount} 个文件`);
  if (inspection.dirCount > 0) parts.push(`${inspection.dirCount} 个子目录`);
  if (inspection.hasGit) parts.push("Git 仓库");
  return parts.length ? `已有 ${parts.join(" · ")}` : "已有内容";
}

/**
 * 结合目录体检事实与用户出发意图，自动推荐最符合直觉的目录模式：
 * - 已有项目文件 → 优先「设为当前文件夹」
 * - 课题总目录 / 开发版 topics 根 / 已是课题 → 优先「在此文件夹下新建」
 * - 从无到有意图 + 空/非空目录 → 优先「在此文件夹下新建」
 * 用户随时可在界面一键切换，不隐藏也不猜测。
 */
export function inferFolderMode(
  inspection: DirectoryInspection,
  intent?: CreationIntent,
): FolderModeInference {
  if (inspection.outsideDevBase) {
    return {
      mode: "child",
      reason: `开发模式仅允许在测试课题目录下新建子目录：${inspection.devModeBase || ""}`,
      tone: "warn",
    };
  }
  if (inspection.existingTopic) {
    return {
      mode: "child",
      reason: `该目录已登记为课题「${inspection.existingTopic.title}」：可直接打开原课题，或改在其下新建子课题。`,
      tone: "warn",
    };
  }
  if (inspection.looksLikeTopicsParent) {
    return {
      mode: "child",
      reason: "检测到课题上级目录，已默认设为「在此文件夹下新建」子目录。",
      tone: "info",
    };
  }
  if (!inspection.exists) {
    return {
      mode: "current",
      reason: "该路径尚不存在，将按此路径自动新建文件夹并设为课题。",
      tone: "info",
    };
  }
  if (!inspection.isEmpty) {
    if (intent === "scratch") {
      return {
        mode: "child",
        reason: "所选文件夹已有其他内容，已设为在此文件夹下新建独立子目录。",
        tone: "info",
      };
    }
    const sample = formatSampleNames(inspection);
    return {
      mode: "current",
      reason: sample
        ? `检测到已有资料（${sample}），已默认把当前文件夹直接设为课题。`
        : "检测到已有文件，已默认把当前文件夹直接设为课题。",
      tone: "info",
    };
  }
  if (intent === "scratch") {
    return {
      mode: "child",
      reason: "空文件夹 · 将在此文件夹下新建子文件夹，也可一键改为「设为当前文件夹」。",
      tone: "neutral",
    };
  }
  return {
    mode: "current",
    reason: "空文件夹 · 将直接把当前文件夹设为课题，也可一键改为「在此文件夹下新建」。",
    tone: "neutral",
  };
}

export function previewTargetPath(
  folderPath: string,
  mode: TopicCreatorFolderMode,
  subfolderName: string,
): string {
  const base = folderPath.trim();
  if (!base || mode === "unset") return "";
  if (mode === "current") return base;
  const sub = subfolderName.trim();
  return joinPreviewPath(base, sub || "<由 AI 按课题命名>");
}

export function friendlyCreatorToolName(name: string): string {
  if (name === "dashbear_create_topic") return "创建并登记课题";
  if (/read|cat|view/i.test(name)) return "查看文件";
  if (/list|ls|glob|find|dir/i.test(name)) return "浏览目录";
  if (/write|edit|create/i.test(name)) return "准备课题文件";
  if (/bash|shell|exec|command/i.test(name)) return "运行命令";
  return name;
}
