import { randomUUID } from "node:crypto";
import path from "node:path";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";
import { appendJsonLine } from "./jsonl-retention.js";

export interface WireRecord {
  wireId: string;
  at: string;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  requestBody: string;
  responseBody: string;
}

export class JsonlWireSink {
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly logPath: string) {}

  write(record: WireRecord): Promise<void> {
    const operation = async () => {
      await ensureDirectoryWithReadme(path.dirname(this.logPath), {
        title: "DashBear MCP Wire 轨迹",
        purpose: "保存 MCP 客户端与服务端之间的 JSON-RPC 请求和响应。",
      });
      await appendJsonLine(this.logPath, JSON.stringify({
        ...record,
        wireId: record.wireId || randomUUID(),
      }));
    };
    // 前一次写入失败时，下一次仍必须执行；失败只回传给对应调用，不能永久
    // 阻断同一 sink 后续的日志写入。
    this.pending = this.pending.then(operation, operation);
    return this.pending;
  }

  flush(): Promise<void> {
    return this.pending;
  }
}
