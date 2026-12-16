import type { TopicRecord } from "../domain/types.js";
import type { RunRecord } from "../domain/run.js";
import { ResearchError } from "../errors/research-error.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { requireTopic } from "./research-access.js";

export interface RunWithTopic {
  run: RunRecord;
  topic: TopicRecord;
}

export function requireRun(
  runs: RunRepository,
  topics: TopicRepository,
  runId: string,
): RunWithTopic {
  const run = runs.findById(runId);
  if (run === undefined) {
    throw new ResearchError("RUN_NOT_FOUND", "Run was not found", { runId });
  }
  const topic = requireTopic(topics, run.topicId);
  return { run, topic };
}

export function requireActiveRun(
  runs: RunRepository,
  topics: TopicRepository,
  runId: string,
): RunWithTopic {
  const result = requireRun(runs, topics, runId);
  if (result.run.status !== "active") {
    throw new ResearchError("RUN_STATUS_CONFLICT", "Run is not active", {
      runId,
      status: result.run.status,
    });
  }
  return result;
}
