import Database from "better-sqlite3";
import { setTimeout as wait } from "node:timers/promises";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import { digest } from "../domain/values.js";
import { extractRelativeMarkdownTargets } from "./readme-service.js";
import { ResearchError } from "../errors/research-error.js";

/**
 * 每课题的空 SQLite 文件仅承载操作系统文件锁，永远不删锁文件、不按时间抢锁。
 * 业务库仅做短事务。进程被杀时 OS 释放锁，业务库里的未完成预留仍可核查。
 */
export async function withCreationLock<T>(databasePath: string, topicId: string, action: () => Promise<T>): Promise<T> {
  if (databasePath === ":memory:") return action();
  const file = databasePath + ".create-" + digest(topicId).slice(0, 32) + ".lock";
  const lock = new Database(file, { timeout: 0 });
  try {
    const deadline = Date.now() + 30_000;
    let backoff = 5;
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "SQLITE_BUSY") throw error;
        if (Date.now() >= deadline) {
          throw new ResearchError("RUN_STATUS_CONFLICT", "同课题仍在创建，请保持请求键与参数重试。", { topicId });
        }
        // 等待仅用于降低争锁开销，只有成功取得锁才进入创建流程。
        await wait(backoff);
        backoff = Math.min(200, backoff * 2);
      }
    }
    return await action();
  } finally {
    lock.close();
  }
}

/** 旧内核可能留下已登记却未落盘的回执。只核查，不通过补建文件伪装成功。 */
export async function verifyCreation(run: RunRecord) {
  const dir = run.directoryPath;
  try {
    const mirror = JSON.parse(await fs.readFile(path.join(dir, "run.json"), "utf8"));
    if (mirror.id !== run.id) throw Error("run.json 身份不符");
    // 旧版和跨端导入的目录可能没有进展、契约镜像，沿用其原有最低要求。
    const portable = run.legacy || run.syncOrigin === "imported";
    for (const name of portable ? ["README.md"] : ["README.md", "contract.json", "progress.json"]) {
      if (!(await fs.stat(path.join(dir, name))).isFile()) throw Error(name + " 不是普通文件");
    }
    if (!portable) {
      const index = await fs.readFile(path.join(path.dirname(dir), "README.md"), "utf8");
      const name = path.basename(dir);
      const links = extractRelativeMarkdownTargets(index);
      if (!links.some(link => link === name || link === name + "/" || link === name + "/README.md")) {
        throw Error("父索引缺少 Run 链接");
      }
    }
  } catch (error) {
    throw new ResearchError("RUN_STATUS_CONFLICT", "创建结果无法确认，请用 dashbear run reconcile 核对。", {
      runId: run.id, reason: String(error),
    });
  }
}
