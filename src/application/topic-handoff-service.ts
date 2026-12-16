import { randomUUID } from "node:crypto";
import type {
  HandoffState,
  TopicHandoffRecord,
} from "../domain/handoff.js";
import type { CallerIdentity, TopicTrace } from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";
import { KernelDatabase } from "../storage/database.js";
import { TopicHandoffRepository } from "../storage/topic-handoff-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { requireTopic } from "./research-access.js";

export interface CreateTopicHandoffCommand {
  topicId: string;
  summary: string;
  state: HandoffState;
  targetRole?: string;
}

export interface ReadTopicHandoffCommand {
  topicId: string;
  handoffId?: string;
  claim: boolean;
}

/** 课题级交接；Run 级接续由 RunProgressService 的进展报告承担。 */
export class TopicHandoffService {
  private readonly handoffs: TopicHandoffRepository;
  private readonly topics: TopicRepository;

  constructor(database: KernelDatabase) {
    this.handoffs = new TopicHandoffRepository(database.connection);
    this.topics = new TopicRepository(database.connection);
  }

  create(
    caller: CallerIdentity,
    command: CreateTopicHandoffCommand,
    trace: TopicTrace,
  ): TopicHandoffRecord {
    const topic = requireTopic(this.topics, command.topicId);
    if (topic.status !== "active") {
      throw new ResearchError("TOPIC_STATUS_CONFLICT", "Only active topics can create a topic handoff", {
        status: topic.status,
      });
    }
    const now = new Date().toISOString();
    const record = this.handoffs.insert({
      id: `thof_${randomUUID()}`,
      topicId: topic.id,
      status: "pending",
      summary: command.summary,
      state: command.state,
      ...(command.targetRole === undefined ? {} : { targetRole: command.targetRole }),
      createdBy: caller.id,
      createdByKind: caller.kind,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    trace.step("create_topic_handoff", { handoffId: record.id, topicId: topic.id });
    return record;
  }

  read(
    caller: CallerIdentity,
    command: ReadTopicHandoffCommand,
    trace: TopicTrace,
  ): TopicHandoffRecord {
    const topic = requireTopic(this.topics, command.topicId);
    const current = command.handoffId === undefined
      ? this.handoffs.findLatestForTopic(topic.id)
      : this.handoffs.findById(command.handoffId);
    if (current === undefined || current.topicId !== topic.id) {
      throw new ResearchError("TOPIC_HANDOFF_NOT_FOUND", "No topic handoff was found", {
        topicId: topic.id,
        ...(command.handoffId === undefined ? {} : { handoffId: command.handoffId }),
      });
    }
    if (!command.claim) {
      trace.step("read_topic_handoff", { handoffId: current.id, claimed: false });
      return current;
    }
    if (current.status === "claimed") {
      if (current.claimedBy === caller.id && current.claimedByKind === caller.kind) {
        trace.step("read_topic_handoff", {
          handoffId: current.id,
          claimed: true,
          alreadyMine: true,
        });
        return current;
      }
      throw new ResearchError("HANDOFF_ALREADY_CLAIMED", "Handoff was already claimed", {
        handoffId: current.id,
        claimedBy: current.claimedBy,
        claimedByKind: current.claimedByKind,
      });
    }
    const claimed = this.handoffs.claim({
      handoffId: current.id,
      callerId: caller.id,
      callerKind: caller.kind,
      claimedAt: new Date().toISOString(),
    });
    if (claimed === undefined) {
      throw new ResearchError("HANDOFF_ALREADY_CLAIMED", "Handoff was claimed concurrently");
    }
    trace.step("claim_topic_handoff", { handoffId: claimed.id, topicId: topic.id });
    return claimed;
  }
}
