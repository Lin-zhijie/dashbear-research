import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CallerIdentity, TopicTrace } from "../domain/types.js";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";
import { appendJsonLine } from "./jsonl-retention.js";

export interface TraceStep {
  at: string;
  name: string;
  details?: Record<string, unknown>;
}

export interface TraceRecord {
  traceId: string;
  tool: string;
  callerId: string;
  callerKind: CallerIdentity["kind"];
  startedAt: string;
  durationMs: number;
  status: "ok" | "error";
  input: unknown;
  output?: unknown;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
  steps: TraceStep[];
}

export interface TraceSink {
  write(record: TraceRecord): Promise<void>;
}

export class JsonlTraceSink implements TraceSink {
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly logPath: string) {}

  write(record: TraceRecord): Promise<void> {
    const operation = async () => {
      await ensureDirectoryWithReadme(path.dirname(this.logPath), {
        title: "DashBear MCP 轨迹",
        purpose: "保存科研内核 MCP 工具输入、输出和内部步骤的 JSONL 轨迹。",
      });
      await appendJsonLine(this.logPath, JSON.stringify(record));
    };
    // 单次持久化失败后恢复队列，后续工具调用仍能继续留下审计轨迹。
    this.pending = this.pending.then(operation, operation);
    return this.pending;
  }
}

export class MemoryTraceSink implements TraceSink {
  readonly records: TraceRecord[] = [];

  async write(record: TraceRecord): Promise<void> {
    this.records.push(record);
  }
}

function redact(value: unknown, key = ""): unknown {
  if (/(token|password|secret|cookie|authorization)/i.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map(item => redact(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([childKey, childValue]) => [childKey, redact(childValue, childKey)]),
    );
  }
  return value;
}

export class TraceRecorder implements TopicTrace {
  readonly traceId = randomUUID();
  private readonly started = Date.now();
  private readonly startedAt = new Date(this.started).toISOString();
  private readonly steps: TraceStep[] = [];

  constructor(
    private readonly sink: TraceSink,
    private readonly tool: string,
    private readonly caller: CallerIdentity,
    private readonly input: unknown,
  ) {}

  step(name: string, details?: Record<string, unknown>): void {
    this.steps.push({
      at: new Date().toISOString(),
      name,
      ...(details === undefined ? {} : { details: redact(details) as Record<string, unknown> }),
    });
  }

  async success(output: unknown): Promise<void> {
    await this.sink.write({
      traceId: this.traceId,
      tool: this.tool,
      callerId: this.caller.id,
      callerKind: this.caller.kind,
      startedAt: this.startedAt,
      durationMs: Date.now() - this.started,
      status: "ok",
      input: redact(this.input),
      output: redact(output),
      steps: this.steps,
    });
  }

  async failure(error: {
    code: string;
    message: string;
    details: Record<string, unknown> | undefined;
  }): Promise<void> {
    await this.sink.write({
      traceId: this.traceId,
      tool: this.tool,
      callerId: this.caller.id,
      callerKind: this.caller.kind,
      startedAt: this.startedAt,
      durationMs: Date.now() - this.started,
      status: "error",
      input: redact(this.input),
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: redact(error.details) as Record<string, unknown> }),
      },
      steps: this.steps,
    });
  }
}
