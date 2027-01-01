import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { tempDir } from "../../packages/user-data/index.cjs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 一个无法干净合并的路径及其结构化原因，供 AI 在本轮解决冲突。 */
export interface MergeConflict {
  path: string;
  reason: string;
  baseOid: string | null;
  currentOid: string | null;
  resultOid: string | null;
  /** 冲突块预览（带标记，只用于诊断，绝不写进主干）。 */
  conflictPreview?: string;
}

export interface MergedFile {
  path: string;
  content: Buffer;
  mode: string;
}

export interface MergeOutcome {
  clean: boolean;
  content?: Buffer;
  conflictPreview?: string;
}

function looksBinary(value: Buffer): boolean {
  return value.includes(0);
}

/**
 * 三方合并：只接受能干净解决的结果。
 * 冲突时只返回带标记的预览供诊断，绝不把冲突标记写进任何正式文件。
 */
export async function threeWayMerge(
  ours: Buffer,
  base: Buffer,
  theirs: Buffer,
  labels: { ours: string; base: string; theirs: string },
): Promise<MergeOutcome> {
  if (looksBinary(ours) || looksBinary(base) || looksBinary(theirs)) {
    return { clean: false, conflictPreview: "binary content cannot be merged automatically" };
  }
  const directory = await fs.mkdtemp(path.join(tempDir(), "dashbear-merge-"));
  try {
    const oursPath = path.join(directory, "ours");
    const basePath = path.join(directory, "base");
    const theirsPath = path.join(directory, "theirs");
    await fs.writeFile(oursPath, ours);
    await fs.writeFile(basePath, base);
    await fs.writeFile(theirsPath, theirs);
    try {
      const result = await execFileAsync(
        "git",
        ["merge-file", "-p", "-L", labels.ours, "-L", labels.base, "-L", labels.theirs, oursPath, basePath, theirsPath],
        { windowsHide: true, maxBuffer: 50 * 1024 * 1024, encoding: "buffer" },
      );
      return { clean: true, content: Buffer.from(result.stdout as unknown as Buffer) };
    } catch (error) {
      const failed = error as Error & { stdout?: Buffer | string };
      const preview = Buffer.from(failed.stdout ?? "").toString("utf8");
      return { clean: false, conflictPreview: preview.slice(0, 4_000) };
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
