import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  JSONL_RETENTION_LIMIT,
  appendJsonLine,
} from "../src/audit/jsonl-retention.js";
import { JsonlTraceSink } from "../src/audit/trace.js";
import { JsonlWireSink } from "../src/audit/wire-trace.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root =>
    fs.rm(root, { recursive: true, force: true })));
});

async function temporaryLog(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-jsonl-lock-"));
  temporaryRoots.push(root);
  return path.join(root, name);
}

function wireRecord(index: number) {
  return {
    wireId: `wire-${index}`,
    at: new Date(1_700_000_000_000 + index).toISOString(),
    method: "POST",
    url: "/mcp",
    status: 200,
    durationMs: 1,
    requestBody: JSON.stringify({ index }),
    responseBody: JSON.stringify({ ok: true, index }),
  };
}

function traceRecord(index: number) {
  return {
    traceId: `trace-${index}`,
    tool: "research_get_topic",
    callerId: "test-agent",
    callerKind: "external-agent" as const,
    startedAt: new Date(1_700_000_000_000 + index).toISOString(),
    durationMs: 1,
    status: "ok" as const,
    input: { index },
    steps: [],
  };
}

describe("JSONL log durability", () => {
  it("continues wire logging after one failed write", async () => {
    const logPath = await temporaryLog("wire.ndjson");
    await fs.mkdir(logPath);
    const sink = new JsonlWireSink(logPath);

    await expect(sink.write(wireRecord(0))).rejects.toBeDefined();
    await fs.rmdir(logPath);
    await sink.write(wireRecord(1));
    await sink.write(wireRecord(2));

    const records = (await fs.readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map(line => JSON.parse(line) as { wireId: string });
    expect(records.map(record => record.wireId)).toEqual(["wire-1", "wire-2"]);
    await expect(fs.access(`${logPath}.lock`)).rejects.toBeDefined();
  });

  it("continues application tracing after one failed write", async () => {
    const logPath = await temporaryLog("trace.ndjson");
    await fs.mkdir(logPath);
    const sink = new JsonlTraceSink(logPath);

    await expect(sink.write(traceRecord(0))).rejects.toBeDefined();
    await fs.rmdir(logPath);
    await sink.write(traceRecord(1));
    await sink.write(traceRecord(2));

    const records = (await fs.readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map(line => JSON.parse(line) as { traceId: string });
    expect(records.map(record => record.traceId)).toEqual(["trace-1", "trace-2"]);
  });

  it("serializes concurrent sinks and keeps only the newest records", async () => {
    const logPath = await temporaryLog("concurrent.ndjson");
    const sinks = [new JsonlWireSink(logPath), new JsonlWireSink(logPath)];
    const total = JSONL_RETENTION_LIMIT + 60;

    await Promise.all(Array.from({ length: total }, (_, index) =>
      sinks[index % sinks.length]!.write(wireRecord(index))));

    const records = (await fs.readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map(line => JSON.parse(line) as { wireId: string });
    expect(records).toHaveLength(JSONL_RETENTION_LIMIT);
    const indexes = records.map(record => Number(record.wireId.slice("wire-".length)));
    expect(indexes.every(index => Number.isInteger(index) && index >= 0 && index < total)).toBe(true);
    expect(new Set(indexes).size).toBe(JSONL_RETENTION_LIMIT);
  });

  it("recovers an abandoned stale lock", async () => {
    const logPath = await temporaryLog("stale-lock.ndjson");
    const lockPath = `${logPath}.lock`;
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.writeFile(lockPath, `${JSON.stringify({
      token: "abandoned",
      pid: 2_147_483_646,
      createdAt: "2020-01-01T00:00:00.000Z",
    })}\n`, "utf8");
    const old = new Date(Date.now() - 120_000);
    await fs.utimes(lockPath, old, old);

    await appendJsonLine(logPath, JSON.stringify({ recovered: true }));

    expect(JSON.parse((await fs.readFile(logPath, "utf8")).trim())).toEqual({ recovered: true });
    await expect(fs.access(lockPath)).rejects.toBeDefined();
  });

  it("keeps appends available when temporary Windows rename failures exhaust retries", async () => {
    const logPath = await temporaryLog("rename-failure.ndjson");
    await fs.writeFile(
      logPath,
      `${Array.from({ length: JSONL_RETENTION_LIMIT }, (_, index) => JSON.stringify({ index })).join("\n")}\n`,
      "utf8",
    );
    const renameError = Object.assign(new Error("simulated Windows sharing violation"), {
      code: "EPERM",
    });
    const rename = vi.spyOn(fs, "rename").mockRejectedValue(renameError);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(appendJsonLine(logPath, JSON.stringify({ index: 100 }))).resolves.toBeUndefined();
    expect(rename).toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to compact JSONL history",
      expect.objectContaining({ code: "EPERM" }),
    );

    rename.mockRestore();
    await appendJsonLine(logPath, JSON.stringify({ index: 101 }));
    const retained = (await fs.readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map(line => JSON.parse(line) as { index: number });
    expect(retained).toHaveLength(JSONL_RETENTION_LIMIT);
    expect(retained.at(-1)).toEqual({ index: 101 });
    consoleError.mockRestore();
  });
});
