import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { cliOperations, mcpNames } from "../src/protocol/core-commands.js";
import { commands } from "../src/cli/commands.js";
import { connectTestClient, startTestKernel, TOKEN_A, TOKEN_UI } from "./helpers.js";

const exec = promisify(execFile);
const { probeMcpReadiness } = createRequire(import.meta.url)("../desktop/lib/mcp-readiness.cjs");

describe("single MCP surface and distinct CLI", { timeout: 60000 }, () => {
  it("uses one MCP catalog, keeps templates and supports full details", async () => {
    const k = await startTestKernel();
    const endpoint = k.running.endpoint;
    const core = await connectTestClient(endpoint, TOKEN_A);
    const manager = await connectTestClient(k.running.endpoint, TOKEN_UI);
    try {
      const list = await core.listTools();
      expect(list.tools.map(t => t.name).sort()).toEqual([...mcpNames].sort());
      expect(list.tools).toHaveLength(15);
      expect(list.tools.every(t => t.inputSchema && !t.outputSchema)).toBe(true);
      const regular = await k.client.listTools();
      expect(regular.tools).toEqual(list.tools);
      expect((await manager.listTools()).tools).toEqual(list.tools);
      expect((await fetch(endpoint + "/core")).status).toBe(404);
      for (const name of [...Object.keys(cliOperations), "research_upsert_guidance_entry", "research_upsert_guidance_category"]) {
        await expect(manager.callTool({ name, arguments: {} })).rejects.toThrow(/not found/i);
      }
      expect(await probeMcpReadiness(endpoint, TOKEN_A)).toMatchObject({ ready: true, toolCount: 15 });
      expect(await probeMcpReadiness(endpoint, "bad-token")).toMatchObject({ ready: false });
      await expect(core.callTool({ name: "research_archive_run", arguments: {} })).rejects.toThrow(/not found/i);
      async function call(name: string, args: Record<string, unknown>, client = core) {
        const input = { name: "research_" + name, arguments: args };
        const result = client === core ? await client.callTool(input) : await client.invoke(input);
        expect(result.isError, JSON.stringify(result.content).slice(0, 300)).not.toBe(true);
        const actual = result.structuredContent as any;
        expect(JSON.parse((result.content as any)[0].text)).toEqual(actual);
        return actual;
      }
      const boot = await call("get_guidance", {});
      expect(boot.access).toMatchObject({ endpoint: "/mcp", cli: cliOperations });
      expect(boot.access.hint).toContain("dashbear --help --json");
      expect(boot.access.commands).toEqual(expect.arrayContaining(["handoff in","handoff out"]));
      expect(boot.access.commands).toEqual([...commands.keys()]);
      expect(boot.entryIndex.length).toBeGreaterThan(0);
      const { topic } = await call("create_topic", { workspaceRoot: k.workspaceA, idempotencyKey: "profile-topic" }, k.client);
      const { run, workflowGuidance, reportingGuidance } = await call("create_run", {
        topicId: topic.id, runType: "explore", title: "handover", goal: "a".repeat(500), idempotencyKey: "profile-run",
      });
      const runId = run.id;
      expect(workflowGuidance.lightPatch.createPatch.arguments.runId).toBe(runId);
      expect(reportingGuidance.writeCount).toBe(2);
      expect(reportingGuidance.updateProgressTemplate.arguments).not.toHaveProperty("status");
      const brief = await call("list_runs", {});
      const full = await call("list_runs", { view: "full" });
      expect(brief.items[0].run.goalTruncated).toBe(true);
      expect(brief.items[0].nextAction).toBeTruthy();
      expect(brief.items[0].queue).toBe(full.items[0].queue);
      expect(full.items[0].run.goal.length).toBe(500);
      expect(JSON.stringify(brief).length).toBeLessThan(JSON.stringify(full).length);
      expect((await call("list_runs", { view: "counts" })).items).toEqual([]);
      expect((await call("list_runs", { view: "navigation" })).items[0].run.id).toBe(runId);
      const detail = await call("get_run", { runId });
      expect(detail.reportingGuidance).toBeDefined();
      expect(detail.cliActions).toContain("run archive");
      expect(detail.allowedActions).not.toContain("research_archive_run");
      expect((await call("get_run", { runId, detail: "full" })).summary.checklist).toBeDefined();
      const ref = join(run.directoryPath, "README.md");
      await call("update_run_progress", { ...reportingGuidance.updateProgressTemplate.arguments, artifacts: [{ path: ref }] });
      await call("archive_run", { runId, category: "adopted" }, k.client);
      const restored = await call("resume_run", { runId });
      const { progress } = await call("get_run_progress", { runId });
      const mirror = JSON.parse(await readFile(join(restored.run.directoryPath, "progress.json"), "utf8"));
      expect(progress.version).toBe(restored.progress.version);
      expect(progress.version).toBe(restored.reportingGuidance.progressVersion);
      expect(mirror.version).toBe(progress.version);
      expect(normalize(progress.artifacts[0].path)).toBe(join(restored.run.directoryPath, "README.md"));
    } finally { await core.close(); await manager.close(); await k.close(); }
  });

  it("rejects MCP names and desktop writes on the CLI route", async () => {
    const k = await startTestKernel();
    try {
      const post = (path: string, command: string, token = TOKEN_A) => fetch(new URL(path, k.running.endpoint), {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ command, arguments: {} }),
      });
      expect((await post("/cli", "research_get_run")).status).toBe(404);
      expect((await post("/cli", "research_upsert_guidance_entry", TOKEN_UI)).status).toBe(404);
      expect((await post("/desktop/guidance/entry", "")).status).toBe(403);
      expect((await post("/cli", "doctor", "invalid")).status).toBe(401);
      expect((await post("/cli", "topic create")).status).toBe(400);
    } finally { await k.close(); }
  });

  it("runs the bundled command against HTTP, including errors, dry run and output delivery", async () => {
    const k = await startTestKernel();
    try {
      await exec("git", ["init", "-q", k.workspaceA]);
      const bundle = join(k.tempRoot, "dashbear.cjs");
      await exec(process.execPath, ["--import", "tsx", "scripts/build-cli.mjs", bundle]);
      async function command(args: string[], code = 0) {
        const result = await exec(process.execPath, [bundle, ...args, "--json"], {
          env: { ...process.env, DASHBEAR_KERNEL_TOKEN: TOKEN_A, DASHBEAR_KERNEL_URL: k.running.endpoint },
        }).then(r => ({ code: 0, ...r }), (e: {code:number; stdout:string; stderr:string}) => e);
        expect(result.code, result.stderr + result.stdout.slice(0, 300)).toBe(code);
        expect(result.stdout).not.toContain(TOKEN_A);
        return JSON.parse(result.stdout);
      }
      expect((await command(["doctor"])).commands).toBe(13);
      await command(["run", "get"], 2);
      const help = await command(["--help"]);
      const catalog = JSON.parse(await readFile(join(k.tempRoot, "catalog.json"), "utf8"));
      expect(catalog.commands).toHaveLength(13);
      const agent = JSON.parse(await readFile(join(k.tempRoot, "agent-tools.json"), "utf8"));
      expect(agent.version).toBe(1);
      expect(agent.tools.map((t: {name: string}) => t.name).sort()).toEqual([...mcpNames].sort());
      expect(JSON.stringify(agent)).not.toContain(TOKEN_A);
      for (const cmd of catalog.commands) {
        expect(cmd.title).toBeTruthy();
        expect(help.commands.find((c: { command: string }) => c.command === cmd.command).flags)
          .toEqual(cmd.flags.map((f: { name: string; required: boolean }) => f.name + (f.required ? "*" : "")));
      }
      expect(new Set(help.commands.map((c: {name:string}) => c.name))).toEqual(new Set(Object.keys(cliOperations)));
      expect([...commands.keys()]).toEqual(help.commands.map((c: {command:string}) => c.command));
      expect((await command(["schema", "topic", "unregister"])).input.required).toContain("confirmTopicId");
      const input = join(k.tempRoot, "含 空格.json");
      await writeFile(input, JSON.stringify({ workspaceRoot: k.workspaceA, title: "中文 & 试验", idempotencyKey: "cli-topic" }));
      const { topic } = await command(["topic", "create", "--input", input]);
      expect(topic.title).toBe("中文 & 试验");
      await command(["topic", "create", "--input", input, "--title", "collision"], 2);
      const created = await k.client.callTool({ name: "research_create_run", arguments: {
        topicId: topic.id, runType: "explore", title: "test", goal: "test", idempotencyKey: "cli-run-probe",
      } });
      const id = (created.structuredContent as any).run.id;
      const relative = (created.structuredContent as any).run.relativeDirectory;
      const schema = await command(["schema", "run", "update"]);
      expect(schema.input.properties.patch.properties.appendAcceptance.required).toEqual(["criterion", "source"]);
      const version = (created.structuredContent as any).run.version;
      const addition = { criterion: "复查样本量", source: "docs/plan.md#样本" };
      const update = ["run", "update", "--run-id", id, "--expected-version", String(version),
        "--patch", JSON.stringify({ appendAcceptance: addition })];
      expect((await command(update)).receipt.version).toBe(version + 1);
      expect((await command(update, 4)).error.code).toBe("RUN_VERSION_CONFLICT");
      await writeFile(join(k.workspaceA, "README.md"), "[入口](" + relative + "/README.md)");
      const draft = ["run", "archive", "--run-id", id, "--category", "adopted", "--dry-run", "--out", join(k.tempRoot, "result.json")];
      const preview = await command(draft);
      expect(preview).toMatchObject({ dryRun: true, warnings: expect.any(Array), traceId: expect.any(String),
        linkImpact: { incoming: [{ source: "README.md", line: 1 }], outgoing: [] } });
      expect(JSON.parse(await readFile(join(k.tempRoot, "result.json"), "utf8")).linkImpact).toEqual(preview.linkImpact);
      expect(await command(draft, 5)).toMatchObject({ kernelSucceeded: true });
      expect(((await k.client.callTool({name: "research_get_run", arguments:{runId:id}})).structuredContent as any).run.status).toBe("active");
      const archived = await command(["run", "archive", "--run-id", id, "--category", "adopted"]);
      expect(archived.linkImpact).toEqual(preview.linkImpact);
      expect(preview.acceptanceHistory).toMatchObject({ state: "supplemented", additions: [addition] });
      expect(archived.acceptanceHistory).toEqual(preview.acceptanceHistory);
      expect((await command(["run", "reconcile", "--topic-id", topic.id])).dryRun).toBe(true);
      const missing = await command(["run", "reconcile", "--topic-id", "top_00000000-0000-4000-8000-000000000000"], 4);
      expect(missing.error.code).toBe("TOPIC_NOT_FOUND");
      expect(k.traceSink.records.at(-1)?.callerKind).toBe("external-agent");
    } finally { await k.close(); }
  });
});
