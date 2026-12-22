import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { TopicRecord } from "../domain/types.js";
import { ensureDirectoryWithReadmeSync } from "../infrastructure/directory-readme.js";

export const TOPIC_AUTH_RELATIVE_PATH = ".dashbear/topic-auth.json";
export const TOPIC_AUTH_PROTOCOL = "dashbear-topic-auth/v1";

export interface TopicAuthFile {
  protocol: typeof TOPIC_AUTH_PROTOCOL;
  topicId: string;
  workspaceRoot: string;
  status: "active" | "revoked";
  managedBy: "dashbear-research-kernel";
  issuedAt: string;
  nonce: string;
  revokedAt?: string;
}

export function topicAuthPath(topic: Pick<TopicRecord, "workspaceRoot">): string {
  return path.join(topic.workspaceRoot, TOPIC_AUTH_RELATIVE_PATH);
}

function activeRecord(topic: TopicRecord, issuedAt = new Date().toISOString()): TopicAuthFile {
  return {
    protocol: TOPIC_AUTH_PROTOCOL,
    topicId: topic.id,
    workspaceRoot: topic.workspaceRoot,
    status: "active",
    managedBy: "dashbear-research-kernel",
    issuedAt,
    nonce: randomUUID(),
  };
}

export function validForTopic(value: unknown, topic: TopicRecord): value is TopicAuthFile {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<TopicAuthFile>;
  return record.protocol === TOPIC_AUTH_PROTOCOL
    && record.topicId === topic.id
    && record.workspaceRoot === topic.workspaceRoot
    && record.status === "active"
    && record.managedBy === "dashbear-research-kernel"
    && typeof record.issuedAt === "string"
    && typeof record.nonce === "string"
    && record.nonce.length > 0;
}

function readExistingRecord(target: string): unknown {
  try {
    return JSON.parse(readFileSync(target, "utf8")) as unknown;
  } catch (error) {
    // 文件不存在或内容不是合法 JSON 都视为「没有可复用记录」：这份文件由内核签发，
    // 损坏时覆盖重签即可恢复，不必让课题登记失败。
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * 确保工作区里的课题授权记录属于当前课题。
 *
 * 这份文件是内核元数据：签发与撤销都由内核完成，数据库里的 active 课题是唯一真值。
 * 文件已存在但不属于当前课题时（删除课题留下的 revoked、上一轮登记的旧 topicId、
 * 工作区路径不一致、内容损坏）一律覆盖重签，而不是拒绝登记——否则「删掉课题再把
 * 同一目录加回来」这条最普通的路径会直接撞上内核自己写下的记录。
 */
export function ensureTopicAuthFile(topic: TopicRecord): TopicAuthFile {
  const target = topicAuthPath(topic);
  const existing = readExistingRecord(target);
  if (existing !== undefined && validForTopic(existing, topic)) return existing;

  ensureDirectoryWithReadmeSync(path.dirname(target), {
    title: "DashBear 项目配置",
    purpose: "保存内核维护的课题认证记录。",
    requireAgentContent: true,
  });
  const record = activeRecord(topic);
  const temporary = target + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, target);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* 保留最初的写入错误 */ }
    throw error;
  }
  return record;
}

export function revokeTopicAuthFile(topic: TopicRecord): void {
  const target = topicAuthPath(topic);
  try {
    const existing = JSON.parse(readFileSync(target, "utf8")) as Partial<TopicAuthFile>;
    const revoked: TopicAuthFile = {
      protocol: TOPIC_AUTH_PROTOCOL,
      topicId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      status: "revoked",
      managedBy: "dashbear-research-kernel",
      issuedAt: typeof existing.issuedAt === "string" ? existing.issuedAt : new Date().toISOString(),
      nonce: typeof existing.nonce === "string" && existing.nonce.length > 0 ? existing.nonce : randomUUID(),
      revokedAt: new Date().toISOString(),
    };
    writeFileSync(target, JSON.stringify(revoked, null, 2) + "\n", "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
