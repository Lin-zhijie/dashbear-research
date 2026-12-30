import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { writeTextAtomic } from "../infrastructure/filesystem.js";
import type { TraceRecord, TraceSink } from "./trace.js";

// Desktop calls are observed in-process. For other kernel clients publish only
// opaque incident identities and a coarse category, never the trace itself.
type Incident = { key: string; id: string; code: string; topicId?: string };
const limit = 128;

function incident(record: TraceRecord) {
  const raw = (record.input as { topicId?: unknown } | null)?.topicId;
  const topicId = typeof raw === "string" && /^top_[0-9a-f-]{36}$/i.test(raw) ? raw : undefined;
  const key = createHash("sha256").update(JSON.stringify([record.tool, topicId])).digest("hex");
  return { key, ...(topicId && { topicId }) };
}

function category(code = "") {
  if (/DENIED|FORBIDDEN|EACCES|EPERM/.test(code)) return "DENIED";
  if (/NOT_FOUND|ENOENT/.test(code)) return "NOT_FOUND";
  if (/UNAVAILABLE|ECONN/.test(code)) return "UNAVAILABLE";
  if (/BUSY|TIMEOUT|ETIMEDOUT/.test(code)) return "BUSY";
  return "FAILED";
}

export function observeToolFailures(configPath: string, sink: TraceSink): TraceSink {
  const file = configPath + ".tool-faults.json";
  const open = new Map<string, string>();
  let recent: Incident[] | undefined;
  let writing = Promise.resolve();
  async function publish(next: Incident) {
    if (!recent) {
      const data = await readFile(file, "utf8").then(text => JSON.parse(text)).catch(() => []);
      recent = Array.isArray(data) ? data.slice(-limit) : [];
    }
    // Keep a fast failure followed by a successful retry visible to a sleeping shell.
    recent = [...recent.slice(1 - limit), next];
    await writeTextAtomic(file, JSON.stringify(recent));
  }
  return {
    write(record) {
      if (record.callerKind !== "user-ui" && (record.status === "error" || open.size)) {
        const ref = incident(record);
        if (record.status === "ok") open.delete(ref.key);
        else {
          const code = category(record.error?.code);
          if (open.get(ref.key) !== code) {
            if (open.size >= limit) open.delete(open.keys().next().value!);
            open.set(ref.key, code);
            writing = writing.then(() => publish({ ...ref, code, id: randomUUID() })).catch(() => {
              open.delete(ref.key);
              console.warn("内核工具异常通知暂时无法保存");
            });
          }
        }
      }
      return sink.write(record);
    },
  };
}
