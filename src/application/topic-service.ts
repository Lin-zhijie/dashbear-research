import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  CallerIdentity,
  Topic,
  TopicPreferences,
  TopicRecord,
  TopicStatus,
  TopicTrace,
} from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";
import { KernelDatabase } from "../storage/database.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicHandoffRepository } from "../storage/topic-handoff-repository.js";
import { removeTopicAgentsBlock } from "./agent-attachment-sync.js";
import { ensureTopicAuthFile, revokeTopicAuthFile } from "./topic-auth-service.js";

const CREATED_ACTION = "TOPIC_CREATED";
const UPDATED_ACTION = "TOPIC_UPDATED";

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stableValue(child)]),
    );
  }
  return value;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
}

function toVisibleTopic(topic: TopicRecord): Topic {
  return {
    id: topic.id,
    title: topic.title,
    goal: topic.goal,
    workspaceRoot: topic.workspaceRoot,
    status: topic.status,
    version: topic.version,
    owner: topic.owner,
    preferences: topic.preferences,
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
  };
}

function encodeCursor(topic: TopicRecord): string {
  return Buffer.from(JSON.stringify({ updatedAt: topic.updatedAt, id: topic.id })).toString("base64url");
}

function decodeCursor(cursor: string): { updatedAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "updatedAt" in parsed &&
      "id" in parsed &&
      typeof parsed.updatedAt === "string" &&
      typeof parsed.id === "string"
    ) {
      return { updatedAt: parsed.updatedAt, id: parsed.id };
    }
  } catch {
    // The stable validation error below is intentionally the same for all malformed cursors.
  }
  throw new ResearchError("VALIDATION_ERROR", "Invalid topic list cursor");
}

async function canonicalWorkspace(input: string): Promise<{
  workspaceRoot: string;
  workspaceKey: string;
}> {
  if (!path.isAbsolute(input)) {
    throw new ResearchError(
      "TOPIC_WORKSPACE_INVALID",
      "workspaceRoot must be an absolute path",
      { workspaceRoot: input },
    );
  }
  let realpath: string;
  try {
    realpath = await fs.realpath(path.resolve(input));
    const stat = await fs.stat(realpath);
    if (!stat.isDirectory()) throw new Error("not a directory");
  } catch {
    throw new ResearchError(
      "TOPIC_WORKSPACE_INVALID",
      "workspaceRoot must be an existing directory",
      { workspaceRoot: input },
    );
  }
  if (process.env.DASHBEAR_DEV_PROFILE) {
    const base = await fs.realpath(path.join(process.env.DASHBEAR_DEV_PROFILE, "topics"));
    const relative = path.relative(base, realpath);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new ResearchError("TOPIC_WORKSPACE_INVALID", "开发模式只使用测试课题，请在此目录下新建子目录：" + base);
    }
  }
  return {
    workspaceRoot: realpath,
    workspaceKey: realpath.toLowerCase(),
  };
}

export interface CreateTopicCommand {
  title: string;
  goal: string;
  reuseExisting?: boolean | undefined;
  workspaceRoot: string;
  preferences: TopicPreferences;
  idempotencyKey: string;
}

export interface CreateTopicResult {
  topic: TopicRecord;
  reused: boolean;
}

export interface UpdateTopicCommand {
  topicId: string;
  expectedVersion: number;
  title?: string;
  goal?: string;
  preferences?: TopicPreferences;
}

export interface ListTopicsCommand {
  cursor?: string;
  limit: number;
  status?: TopicStatus;
}

export interface DeleteTopicCommand {
  topicId: string;
  expectedVersion: number;
  confirmTopicId: string;
  reason: string;
}

export class TopicService {
  constructor(private readonly database: KernelDatabase) {
    this.repository = new TopicRepository(database.connection);
  }

  private readonly repository: TopicRepository;

  async createTopic(
    caller: CallerIdentity,
    command: CreateTopicCommand,
    trace: TopicTrace,
  ): Promise<CreateTopicResult> {
    const requestHash = digest(command);

    const workspace = await canonicalWorkspace(command.workspaceRoot);
    trace.step("validate_workspace", { workspaceRoot: workspace.workspaceRoot });

    return this.database.immediate(() => {
      const replay = this.repository.getIdempotency(caller.id, "research_create_topic", command.idempotencyKey);
      trace.step("check_idempotency", { replayed: replay !== undefined });
      const existing = this.repository.findActiveByWorkspaceKey(workspace.workspaceKey);
      if (replay !== undefined) {
        // 旧响应只用于比对身份，不能把已删除的课题重新签回工作区。
        if (replay.request_hash !== requestHash || !existing || existing.id !== JSON.parse(replay.response_json).id) {
          throw new ResearchError("IDEMPOTENCY_CONFLICT", "The key belongs to a different request or a removed topic");
        }
        ensureTopicAuthFile(existing);
        return { topic: existing, reused: true };
      }
      const now = new Date().toISOString();
      if (existing && !command.reuseExisting) {
        throw new ResearchError(
          "TOPIC_WORKSPACE_CONFLICT",
          "The workspace is already bound to an active topic",
          { workspaceRoot: workspace.workspaceRoot },
        );
      }
      trace.step("check_workspace_conflict", { reused: !!existing });
      const topic = existing ?? this.repository.insert({
        id: `top_${randomUUID()}`,
        // 名称可以空缺：留空时取工作区文件夹名，避免课题列表出现空标题。
        title: command.title.trim() || path.basename(workspace.workspaceRoot) || workspace.workspaceRoot,
        goal: command.goal.trim(),
        workspaceRoot: command.workspaceRoot,
        workspaceRealpath: workspace.workspaceRoot,
        workspaceKey: workspace.workspaceKey,
        ownerId: caller.id,
        ownerKind: caller.kind,
        preferences: command.preferences,
        createdAt: now,
      });
      if (!existing) trace.step("write_topic", { topicId: topic.id, version: topic.version });
      const action = existing ? "TOPIC_REUSED" : CREATED_ACTION;
      this.repository.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action,
        topicId: topic.id,
        toVersion: topic.version,
        inputDigest: requestHash,
        details: { title: topic.title, workspaceRoot: topic.workspaceRoot },
        createdAt: now,
      });
      trace.step("write_audit", { action });

      this.repository.saveIdempotency({
        callerId: caller.id,
        toolName: "research_create_topic",
        key: command.idempotencyKey,
        requestHash,
        response: topic,
        createdAt: now,
      });
      trace.step("write_idempotency");
      // 同步事务最后一步。签发失败时连同新登记、审计和幂等键一并回滚。
      ensureTopicAuthFile(topic);
      return { topic, reused: !!existing };
    });
  }

  getTopic(_caller: CallerIdentity, topicId: string, trace: TopicTrace): TopicRecord {
    const topic = this.repository.findById(topicId);
    if (topic === undefined) {
      throw new ResearchError("TOPIC_NOT_FOUND", "Topic was not found", { topicId });
    }
    trace.step("read_topic", { topicId, version: topic.version });
    return topic;
  }

  // 不认领交接，也不把报告正文、附件路径或内部操作记录复制到聊天中。
  continuity(topicId: string) {
    const db = this.database.connection;
    const latest = new TopicHandoffRepository(db).findLatestForTopic(topicId);
    return {
      ...(latest && !latest.targetRole && {
        handoff: { summary: latest.summary.slice(0, 800), createdAt: latest.createdAt },
      }),
      runs: new RunRepository(db).recentProgress(topicId),
    };
  }

  topicActivity(topicIds: string[]) {
    const rows = new RunRepository(this.database.connection).activityByTopic(topicIds);
    return new Map(rows.map(row => [row.topic_id, {
      latest: row.latest, active: row.pending - row.unlanded, unlanded: row.unlanded,
    }]));
  }

  listTopics(
    _caller: CallerIdentity,
    command: ListTopicsCommand,
    trace: TopicTrace,
  ): { items: TopicRecord[]; nextCursor?: string } {
    const cursor = command.cursor === undefined ? undefined : decodeCursor(command.cursor);
    const rows = this.repository.list({
      limit: command.limit + 1,
      ...(command.status === undefined ? {} : { status: command.status }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    const hasMore = rows.length > command.limit;
    const items = hasMore ? rows.slice(0, command.limit) : rows;
    trace.step("read_topics", { itemCount: items.length, hasMore });
    return {
      items,
      ...(hasMore && items.length > 0 ? { nextCursor: encodeCursor(items[items.length - 1]!) } : {}),
    };
  }

  updateTopic(
    caller: CallerIdentity,
    command: UpdateTopicCommand,
    trace: TopicTrace,
  ): TopicRecord {
    const requestHash = digest(command);

    return this.database.immediate(() => {
      const current = this.repository.findById(command.topicId);
      if (current === undefined) {
        throw new ResearchError("TOPIC_NOT_FOUND", "Topic was not found", { topicId: command.topicId });
      }
      if (current.status !== "active") {
        throw new ResearchError("TOPIC_STATUS_CONFLICT", "Only active topics can be updated");
      }
      if (current.version !== command.expectedVersion) {
        throw new ResearchError(
          "TOPIC_VERSION_CONFLICT",
          "Topic version does not match",
          { expectedVersion: command.expectedVersion, currentVersion: current.version },
        );
      }
      trace.step("check_version", { version: current.version });

      const now = new Date().toISOString();
      const updated = this.repository.update({
        topicId: command.topicId,
        expectedVersion: command.expectedVersion,
        updatedAt: now,
        ...(command.title === undefined ? {} : { title: command.title.trim() }),
        ...(command.goal === undefined ? {} : { goal: command.goal.trim() }),
        ...(command.preferences === undefined ? {} : { preferences: command.preferences }),
      });
      trace.step("update_topic", { topicId: updated.id, version: updated.version });

      this.repository.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: UPDATED_ACTION,
        topicId: updated.id,
        fromVersion: current.version,
        toVersion: updated.version,
        inputDigest: requestHash,
        details: {
          changedFields: [
            command.title === undefined ? undefined : "title",
            command.goal === undefined ? undefined : "goal",
            command.preferences === undefined ? undefined : "preferences",
          ].filter((field): field is string => field !== undefined),
        },
        createdAt: now,
      });
      trace.step("write_audit", { action: UPDATED_ACTION });
      return updated;
    });
  }

  deleteTopic(
    caller: CallerIdentity,
    command: DeleteTopicCommand,
    trace: TopicTrace,
  ): { topicId: string; workspaceRoot: string; deletedAt: string } {
    return this.database.immediate(() => {
      const current = this.repository.findById(command.topicId);
      if (current === undefined) {
        throw new ResearchError("TOPIC_NOT_FOUND", "Topic was not found", {
          topicId: command.topicId,
        });
      }
      if (command.confirmTopicId !== current.id) {
        throw new ResearchError(
          "VALIDATION_ERROR",
          "confirmTopicId must exactly match topicId",
        );
      }
      if (current.version !== command.expectedVersion) {
        throw new ResearchError(
          "TOPIC_VERSION_CONFLICT",
          "Topic version does not match",
          { expectedVersion: command.expectedVersion, currentVersion: current.version },
        );
      }
      revokeTopicAuthFile(current);
      removeTopicAgentsBlock(current.workspaceRoot);
      const deletedAt = new Date().toISOString();
      this.repository.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: "TOPIC_DELETED",
        topicId: current.id,
        fromVersion: current.version,
        inputDigest: digest(command),
        details: {
          title: current.title,
          workspaceRoot: current.workspaceRoot,
          reason: command.reason,
          workspaceFilesPreserved: true,
        },
        createdAt: deletedAt,
      });
      this.repository.deleteTopicGraph(current.id);
      trace.step("delete_topic_graph", {
        topicId: current.id,
        workspaceFilesPreserved: true,
      });
      return {
        topicId: current.id,
        workspaceRoot: current.workspaceRoot,
        deletedAt,
      };
    });
  }

  /**
   * 撤销一次尚未完成的课题创建。
   *
   * 课题创建与工作区授权记录跨数据库与文件系统，无法组成单一事务。若授权记录
   * 初始化失败，必须同时移除课题登记和本次调用的幂等记录，避免重试时重放
   * 一个没有工作区侧授权记录的课题，因此写入失败只记录，不回滚登记。
   */
  rollbackCreate(
    caller: CallerIdentity,
    topicId: string,
    idempotencyKey: string,
    trace: TopicTrace,
    reason: string,
  ): boolean {
    return this.database.immediate(() => {
      const current = this.repository.findById(topicId);
      if (current === undefined) return false;
      const rolledBackAt = new Date().toISOString();
      this.repository.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: "TOPIC_CREATION_ROLLED_BACK",
        topicId: current.id,
        fromVersion: current.version,
        inputDigest: digest({ topicId, idempotencyKey, reason }),
        details: {
          title: current.title,
          workspaceRoot: current.workspaceRoot,
          reason,
          workspaceFilesPreserved: true,
        },
        createdAt: rolledBackAt,
      });
      this.repository.deleteIdempotency(
        caller.id,
        "research_create_topic",
        idempotencyKey,
      );
      revokeTopicAuthFile(current);
      removeTopicAgentsBlock(current.workspaceRoot);
      this.repository.deleteTopicGraph(current.id);
      trace.step("rollback_topic_creation", {
        topicId: current.id,
        workspaceFilesPreserved: true,
      });
      return true;
    });
  }
}

export function visibleTopic(topic: TopicRecord): Topic {
  return toVisibleTopic(topic);
}
