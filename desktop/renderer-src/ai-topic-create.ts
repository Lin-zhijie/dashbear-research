import type { TopicCreatorContext } from "./chat-types.js";
import type { DirectoryInspection } from "./types.js";

export type CreatorTarget = TopicCreatorContext & {
  folderMode: "current" | "child";
  folderPath: string;
};

export interface SelectionIssue {
  error: string;
  existingTopic?: DirectoryInspection["existingTopic"];
}

// 目录检查只核对用户的选择，不能根据目录内容改换创建方式。
export function selectCreatorTarget(
  mode: CreatorTarget["folderMode"],
  picked: string,
  inspection: DirectoryInspection,
  categoryId: string,
): { target: CreatorTarget } | SelectionIssue {
  const { canonicalPath, devModeBase, outsideDevBase, existingTopic } = inspection;
  const folderPath = canonicalPath || picked;
  if (!inspection.exists || !inspection.isDirectory) {
    return { error: "无法访问这个文件夹，请重新选择。" };
  }
  if (outsideDevBase || (mode === "current" && folderPath === devModeBase)) {
    return { error: `开发模式下，请在测试课题目录中选择${mode === "current" ? "已有项目" : "存放位置"}。${devModeBase || ""}` };
  }
  if (mode === "current" && existingTopic) {
    return { error: `这个项目已登记为课题「${existingTopic.title}」。`, existingTopic };
  }
  return {
    target: {
      folderPath,
      folderMode: mode,
      ...(categoryId ? { categoryId } : {}),
      ...(devModeBase ? { devModeBase } : {}),
      ...(mode === "current" ? { inspection } : {}),
    },
  };
}

export function previewTargetPath(folderPath: string, subfolderName: string): string {
  const sep = folderPath.includes("\\") ? "\\" : "/";
  return folderPath.replace(/[\\/]+$/, "") + sep + (subfolderName.trim() || "〈由 AI 命名〉");
}

export function friendlyCreatorToolName(name: string): string {
  if (name === "dashbear_create_topic") return "创建并登记课题";
  if (/read|cat|view/i.test(name)) return "查看文件";
  if (/list|ls|glob|find|dir/i.test(name)) return "浏览目录";
  if (/write|edit|create/i.test(name)) return "准备课题文件";
  if (/bash|shell|exec|command/i.test(name)) return "运行命令";
  return name;
}
