import { promises as fs, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface DirectoryReadme {
  title: string;
  purpose: string;
  requireAgentContent?: boolean;
}

function directoryContent(readme: DirectoryReadme): string {
  return [
    `# ${readme.title}`,
    "",
    readme.purpose,
    "",
    ...(readme.requireAgentContent === true
      ? [
          "<!-- dashbear-readme:pending -->",
          "## 内容",
          "",
          "待 Agent 根据实际内容补充，并删除 pending 标记。",
          "",
          "## 一级资产",
          "",
          "| 资产 | 用途 |",
          "|---|---|",
          "",
        ]
      : []),
  ].join("\n");
}

/** 只创建缺失的 README，避免覆盖用户或 Agent 后续维护的内容。 */
export async function ensureDirectoryWithReadme(
  directoryPath: string,
  readme: DirectoryReadme,
): Promise<void> {
  await fs.mkdir(directoryPath, { recursive: true });
  const readmePath = path.join(directoryPath, "README.md");
  try {
    await fs.writeFile(readmePath, directoryContent(readme), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/** 供不能跨 await 的 SQLite 同步事务使用。 */
export function ensureDirectoryWithReadmeSync(directoryPath: string, readme: DirectoryReadme): void {
  mkdirSync(directoryPath, { recursive: true });
  try {
    writeFileSync(path.join(directoryPath, "README.md"), directoryContent(readme), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
