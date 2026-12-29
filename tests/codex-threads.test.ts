import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite");
const { migrateThreads } = require("../scripts/home/codex-threads.cjs");
const { withServer } = require("../scripts/home/codex-server.cjs");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function directories() {
  const root = fs.mkdtempSync(path.resolve(".codex-migrate-test-"));
  roots.push(root);
  const sourceHome = path.join(root, "source"), targetHome = path.join(root, "target");
  const oldWorkbench = path.join(root, "old"), workbench = path.join(root, "new");
  const cwd = path.join(oldWorkbench, "assignments", "child");
  const moved = path.join(workbench, "assignments", "child");
  for (const dir of [sourceHome, targetHome, cwd, moved, path.join(workbench, "chat")]) fs.mkdirSync(dir, { recursive: true });
  const chat = new DatabaseSync(path.join(workbench, "chat", "sessions.sqlite"));
  chat.exec("CREATE TABLE sessions(data TEXT)");
  chat.close();
  return { sourceHome, targetHome, oldWorkbench, workbench, cwd, moved, log: () => {} };
}

function sql(dir: string, name: string, statement: string, ...params: string[]) {
  const db = new DatabaseSync(path.join(dir, name));
  try {
    if (params.length) db.prepare(statement).run(...params);
    else db.exec(statement);
  } finally { db.close(); }
}

const state = "state_5.sqlite", history = "thread_history_1.sqlite";
function fixture() {
  const options = directories();
  const { sourceHome, targetHome, workbench, cwd, moved } = options;
  const rel = "sessions/2026/12/27/rollout-2026-12-27T09-53-00-a.jsonl";
  const source = path.join(sourceHome, rel), target = path.join(targetHome, rel);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, JSON.stringify({
    type: "session_meta", payload: { id: "a", cwd, originator: "dashbear", dynamic_tools: [{ name: "tool" }] },
  }) + "\n");
  for (const home of [sourceHome, targetHome]) {
    sql(home, state, "CREATE TABLE threads(id,cwd,originator,rollout_path,archived);" +
      "CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id);" +
      "CREATE TABLE thread_dynamic_tools(thread_id,name,position);");
    sql(home, history, "CREATE TABLE thread_turns(thread_id,turn_id,rollout_ordinal);" +
      "CREATE TABLE thread_items(thread_id,turn_id,item_id,item_type,rollout_ordinal)");
  }
  function index(home: string, file: string, dir: string) {
    sql(home, state, "INSERT INTO threads VALUES ('a',?,'dashbear',?,0)", dir, file);
    sql(home, history, "INSERT INTO thread_turns VALUES ('a','1',1),('a','2',2);" +
      "INSERT INTO thread_items VALUES ('a','2','call','dynamicToolCall',3);");
  }
  index(sourceHome, source, cwd);
  sql(sourceHome, state, "INSERT INTO threads VALUES ('b','outside','DashBear','outside',0)");
  const calls: string[] = [];
  const flags = { omitPage: false, changeSource: false };
  async function server(_exe: string, home: string, run: any) {
    calls.push(home);
    await run(async (method: string, p: any) => {
      calls.push(method);
      if (method === "thread/list") return { data: [] };
      if (method === "config/read") return { config: { mcp_servers: { untrusted: {} } } };
      expect(p.threadId).toBe("a");
      if (method === "thread/resume") {
        expect(p.cwd).toBe(moved);
        expect(p.config.mcp_servers.untrusted.enabled).toBe(false);
        index(home, target, moved);
        return { thread: { id: p.threadId, originator: "dashbear" }, cwd: moved };
      }
      if (method === "thread/turns/list") {
        if (flags.changeSource) fs.appendFileSync(source, "{}\n");
        if (p.cursor) return { data: [{ id: "2" }] };
        return { data: [{ id: "1" }], nextCursor: flags.omitPage ? null : "next" };
      }
      if (method === "thread/archive" && home === sourceHome) {
        const dest = path.join(home, "archived_sessions", path.basename(source));
        fs.mkdirSync(path.dirname(dest));
        fs.renameSync(source, dest);
        sql(home, state, "UPDATE threads SET archived=1, rollout_path=? WHERE id='a'", dest);
        return {};
      }
      throw Error(method);
    });
  }
  const bind = (nativeId: string) => sql(path.join(workbench, "chat"), "sessions.sqlite", "INSERT INTO sessions VALUES (?)",
    JSON.stringify({ nativeId, role: "subchat", provider: "codex", sessionId: "child", cwd }));
  return { options: { ...options, server }, calls, flags, bind, source, target };
}

it("只迁移精确来源，逐页核验并重启，重试归档不重复恢复", async () => {
  const { options, calls, source, target, bind } = fixture();
  bind("a");
  expect(await migrateThreads(options)).toMatchObject({ total: 1, verified: 1, turns: 2, tools: 1, calls: 1, archived: 0, failed: [] });
  expect(calls.filter(x => x === options.targetHome)).toHaveLength(2);
  expect(calls.filter(x => x === "thread/turns/list")).toHaveLength(4);
  expect(fs.readFileSync(target)).toEqual(fs.readFileSync(source));
  expect(await migrateThreads({ ...options, archive: true })).toMatchObject({ copied: 0, archived: 1, failed: [] });
  expect(await migrateThreads({ ...options, archive: true })).toMatchObject({ total: 0, existing: 1, failed: [] });
  expect(calls.filter(x => x === "thread/resume")).toHaveLength(1);
});

it.each(["missing", "foreign", "changed", "incomplete", "metadata", "collision", "tool"])(
  "校验失败时保留源线程 %s", async mode => {
    const { options, calls, source, target, flags, bind } = fixture();
    if (mode === "missing") bind("missing");
    if (mode === "foreign") sql(options.sourceHome, state, "INSERT INTO thread_spawn_edges VALUES ('a','b')");
    if (mode === "changed") flags.changeSource = true;
    if (mode === "incomplete") flags.omitPage = true;
    if (mode === "metadata") fs.writeFileSync(source, fs.readFileSync(source, "utf8").replace("dashbear", "other"));
    if (mode === "tool") sql(options.sourceHome, state, "INSERT INTO thread_dynamic_tools VALUES ('a','absent',1)");
    if (mode === "collision") {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "other");
    }
    const result = await migrateThreads({ ...options, archive: true });
    expect(result.failed.length).toBeGreaterThan(0);
    expect(calls).not.toContain("thread/archive");
    expect(fs.existsSync(source)).toBe(true);
    if (mode === "collision") expect(fs.readFileSync(target, "utf8")).toBe("other");
  },
);

// 可选真实 CLI 回归，仅使用本次生成的本地轮次，无登录、无模型请求。
const exe = process.env.DASHBEAR_TEST_CODEX_EXE;
it.skipIf(!exe).each([false, true])("用本机 Codex 重建分页索引、迁移工作目录并归档，已退役模型 %s", async retired => {
  const options = directories();
  const { sourceHome, targetHome, cwd, moved, workbench } = options;
  const threadId = "0194aa99-0a21-7ae0-9880-56598112a090", turn_id = "0194aa99-0a21-7ae0-9880-56598112a091";
  const timestamp = "2026-12-27T09:53:00.000Z";
  const rel = "sessions/2026/12/27/rollout-2026-12-27T09-53-00-" + threadId + ".jsonl";
  const source = path.join(sourceHome, rel);
  const profileId = "9ce6082a-7558-48e6-afe3-b84faf75613c";
  const provider = retired ? "dashbear_" + profileId.replaceAll("-", "") : "openai";
  const lines = [
    ["session_meta", { id: threadId, timestamp, cwd, originator: "dashbear", cli_version: "0.179.0",
      source: "cli", history_mode: "paginated", model_provider: provider, base_instructions: { text: "test" },
      dynamic_tools: [{ name: "fake", description: "test", inputSchema: { type: "object", properties: {} } }] }],
    ["event_msg", { type: "task_started", turn_id, model_context_window: 8000 }],
    ["event_msg", { type: "item_completed", thread_id: threadId, turn_id,
      item: { type: "UserMessage", id: "item-1", content: [{ type: "text", text: "test", text_elements: [] }] } }],
    ["event_msg", { type: "user_message", message: "test", images: [], local_images: [], text_elements: [] }],
    ["event_msg", { type: "task_complete", turn_id, last_agent_message: "test" }],
  ].map(([type, payload], ordinal) => JSON.stringify({ ordinal, timestamp, type, payload }));
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, lines.join("\n") + "\n");
  sql(path.join(workbench, "chat"), "sessions.sqlite", "INSERT INTO sessions VALUES (?)",
    JSON.stringify({ nativeId: threadId, role: "subchat", provider: "codex", sessionId: "child", cwd, archived: retired, profileId }));
  await withServer(exe, sourceHome, async (call: any) => {
    await call("thread/list", { modelProviders: [] });
    await call("thread/resume", { cwd, threadId, excludeTurns: true, modelProvider: provider,
      ...(retired && { config: { model_providers: { [provider]: { name: "test", wire_api: "responses", base_url: "http://127.0.0.1:1/v1" } } } }) });
  });
  const opts = { ...options, exe };
  expect(await migrateThreads(opts)).toMatchObject({ verified: 1, turns: 1, tools: 1, items: 1, historyOnly: Number(retired), failed: [] });
  const copy = fs.readFileSync(path.join(targetHome, rel), "utf8").trim().split("\n");
  expect(JSON.parse(copy[0]!).payload.cwd).toBe(cwd);
  expect(JSON.parse(copy.at(-1)!).payload.thread_settings.cwd).toBe(moved);
  expect(await migrateThreads({ ...opts, archive: true })).toMatchObject({ copied: 0, archived: 1, failed: [] });
  expect(fs.existsSync(path.join(sourceHome, "archived_sessions", path.basename(source)))).toBe(true);
}, 45_000);
