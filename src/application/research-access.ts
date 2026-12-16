import type { TopicRecord } from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";
import { TopicRepository } from "../storage/topic-repository.js";

export function requireTopic(
  repository: TopicRepository,
  topicId: string,
): TopicRecord {
  const topic = repository.findById(topicId);
  if (topic === undefined) {
    throw new ResearchError("TOPIC_NOT_FOUND", "Topic was not found", { topicId });
  }
  return topic;
}

export function requireActiveTopic(
  repository: TopicRepository,
  topicId: string,
): TopicRecord {
  const topic = requireTopic(repository, topicId);
  if (topic.status !== "active") {
    throw new ResearchError("TOPIC_STATUS_CONFLICT", "Topic is not active", { topicId });
  }
  return topic;
}
