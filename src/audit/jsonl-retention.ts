import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

/** Number of interaction records retained in each local JSONL history file. */
export const JSONL_RETENTION_LIMIT = 100;

const LOCK_RETRY_INTERVAL_MS = 20;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_STALE_AFTER_MS = 60_000;
const RENAME_RETRY_DELAYS_MS = [10, 25, 50, 100, 200] as const;
const WINDOWS_RETRYABLE_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

interface JsonlLockOwner {
  token: string;
  pid: number;
  createdAt: string;
}

interface JsonlFileLock {
  release(): Promise<void>;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function isRetryableWindowsFileError(error: unknown): boolean {
  return error instanceof Error
    && WINDOWS_RETRYABLE_CODES.has((error as NodeJS.ErrnoException).code ?? "");
}

function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function removeStaleLock(lockPath: string): Promise<boolean> {
  let owner: JsonlLockOwner | undefined;
  let ageMs: number;
  try {
    const [text, stat] = await Promise.all([
      fs.readFile(lockPath, "utf8"),
      fs.stat(lockPath),
    ]);
    ageMs = Date.now() - stat.mtimeMs;
    try {
      owner = JSON.parse(text) as JsonlLockOwner;
    } catch {
      owner = undefined;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    // 活跃写入者可能仍以独占方式持有空锁文件，此时 readFile 会短暂返回
    // EPERM。它不是陈旧锁，等待下一次重试即可。
    if (isRetryableWindowsFileError(error)) return false;
    throw error;
  }

  // 有效锁元数据指向存活进程时不抢占；进程已经不存在时可立即回收。
  if (owner !== undefined) {
    if (processIsAlive(owner.pid)) return false;
  } else if (ageMs <= LOCK_STALE_AFTER_MS) {
    // 锁文件刚创建、元数据尚未写完时也可能短暂不可读或不是完整 JSON。
    return false;
  }
  try {
    await fs.unlink(lockPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

/**
 * 同一目标文件的跨进程短锁。
 *
 * JSONL 的追加与保留窗口压缩必须互斥，否则一个进程压缩时可能覆盖另一个
 * 进程刚追加的记录。锁使用独占创建，进程异常退出后由有界陈旧检测回收。
 */
async function acquireFileLock(filePath: string): Promise<JsonlFileLock> {
  const lockPath = `${filePath}.lock`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const owner: JsonlLockOwner = {
    token: randomUUID(),
    pid: process.pid,
    createdAt: new Date().toISOString(),
  };

  while (true) {
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    let createdByThisAttempt = false;
    try {
      handle = await fs.open(lockPath, "wx", 0o600);
      createdByThisAttempt = true;
      await handle.writeFile(`${JSON.stringify(owner)}\n`, "utf8");
      return {
        async release() {
          await handle?.close().catch(() => undefined);
          await fs.unlink(lockPath).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          });
        },
      };
    } catch (error) {
      await handle?.close().catch(() => undefined);
      if (createdByThisAttempt) {
        await fs.unlink(lockPath).catch(unlinkError => {
          if ((unlinkError as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error("Failed to remove incomplete JSONL lock", unlinkError);
          }
        });
      }
      const code = (error as NodeJS.ErrnoException).code;
      // Windows 在同一路径刚被另一句柄创建时，有时返回 EPERM 而不是 EEXIST。
      // 两者都表示锁正在被占用，必须走同一套陈旧检测和等待逻辑。
      if (code !== "EEXIST" && !isRetryableWindowsFileError(error)) throw error;
      if (await removeStaleLock(lockPath)) continue;
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for JSONL log lock: ${lockPath}`);
      }
      await delay(LOCK_RETRY_INTERVAL_MS);
    }
  }
}

async function withFileLock<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
  const lock = await acquireFileLock(filePath);
  try {
    return await operation();
  } finally {
    await lock.release();
  }
}

async function readLines(filePath: string): Promise<string[]> {
  try {
    return (await fs.readFile(filePath, "utf8"))
      .split(/\r?\n/)
      .filter(Boolean);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeLinesAtomic(filePath: string, lines: readonly string[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(
      temporary,
      lines.length === 0 ? "" : `${lines.join("\n")}\n`,
      { encoding: "utf8", flag: "wx" },
    );

    // Windows 上读取历史页或安全软件可能短暂占用目标文件，导致替换返回
    // EPERM/EBUSY。记录已经独立存在时才执行压缩，因此这里允许有界重试；
    // 最终失败也不会把日志队列永久毒化或删除待保留的历史。
    for (const [index, waitMs] of RENAME_RETRY_DELAYS_MS.entries()) {
      try {
        await fs.rename(temporary, filePath);
        return;
      } catch (error) {
        const finalAttempt = index === RENAME_RETRY_DELAYS_MS.length - 1;
        if (finalAttempt || !isRetryableWindowsFileError(error)) throw error;
        await delay(waitMs);
      }
    }
  } finally {
    await fs.unlink(temporary).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("Failed to remove JSONL temporary file", error);
      }
    });
  }
}

/** Compact an existing JSONL history file to its newest records. */
export async function compactJsonLines(
  filePath: string,
  limit = JSONL_RETENTION_LIMIT,
): Promise<void> {
  await withFileLock(filePath, async () => {
    const lines = await readLines(filePath);
    if (lines.length <= limit) return;
    await writeLinesAtomic(filePath, lines.slice(-limit));
  });
}

/**
 * Append one JSONL record while retaining only the configured history window.
 *
 * 高频写入先通过追加完成，避免每次覆盖正式日志。只有追加后超过保留上限时
 * 才压缩；压缩失败不会撤销已经写入的记录，也不会阻断下一次追加。
 */
export async function appendJsonLine(
  filePath: string,
  line: string,
  limit = JSONL_RETENTION_LIMIT,
): Promise<void> {
  const normalizedLine = line.replace(/\r?\n/gu, " ");
  await withFileLock(filePath, async () => {
    await fs.appendFile(filePath, `${normalizedLine}\n`, {
      encoding: "utf8",
      flag: "a",
    });
    try {
      const lines = await readLines(filePath);
      if (lines.length > limit) {
        await writeLinesAtomic(filePath, lines.slice(-limit));
      }
    } catch (error) {
      // 追加已成功，诊断日志不能因后续压缩失败而向业务调用方报错。
      console.error("Failed to compact JSONL history", error);
    }
  });
}
