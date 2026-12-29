// node scripts/test-chat-delegation.mjs · 需 PATH 上有 Codex CLI（按 0.179.0 协议验证）。
// 只模拟 Responses API 的模型决策。线程、工具执行、回执与历史均由真实 CLI 和宿主生成。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Host } from "../desktop/lib/chat/host.cjs";
import { launch } from "../desktop/lib/chat/transport.cjs";

const topicId = "top_offline_demo";
const task = "核查样本的观测总数";
const command = "/delegate " + task;
const secondTask = "复核另一个样本";
const falseClaim = "已派发第二次复核。";
const assignment = "虚构样本 A 有 19 条，B 有 23 条，请独立核对总数。";
const answer = "A+B=42";
const summary = "已核对，共 42 条观测。";
const namespace = "multi_agent_v1";
let agentId, modelError;
const calls = [];

function tool(name, args) {
  return {
    type: "function_call", namespace, name, call_id: name, id: "fc_" + name,
    arguments: JSON.stringify(args), status: "completed",
  };
}
function reply(id, text) {
  return {
    type: "message", role: "assistant", id, status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
}

// 父线程取回派工回执与子线程请求的先后不固定。按上下文识别请求，不按 HTTP 到达顺序应答。
function respond({ input, tools }) {
  const text = (role) => input.filter((m) => m.role === role)
    .flatMap((m) => m.content.map((part) => part.text)).join("\n");
  const output = (name) => input.find((m) => m.type === "function_call_output" && m.call_id === name)?.output;
  const request = text("user");
  if (request.includes(secondTask)) return reply("msg_claim", falseClaim);
  const waited = output("wait_agent");
  if (waited) {
    const { status, timed_out } = JSON.parse(waited);
    assert.equal(timed_out, false);
    assert.equal(status[agentId].completed, answer);
    console.log("wait_agent →", waited);
    return reply("msg_summary", summary);
  }
  const spawned = output("spawn_agent");
  if (spawned) {
    agentId = JSON.parse(spawned).agent_id;
    assert.ok(agentId, "缺少真实子线程 ID");
    console.log("spawn_agent →", spawned);
    return tool("wait_agent", { targets: [agentId] });
  }
  if (request.includes(assignment)) return reply("msg_child", answer);
  const role = text("developer");
  for (const fragment of ["DashBear", topicId, "课题 Bot", "委派", "客户端原生子 Agent", "只读核查"])
    assert.ok(role.includes(fragment), "主聊天开发者指令缺少 " + fragment);
  assert.ok(request.includes(task) && request.includes("请实际调用当前助手的原生子 Agent"));
  assert.ok(!request.includes("/delegate"));
  const offered = tools.find((t) => t.name === namespace)?.tools;
  for (const name of ["spawn_agent", "wait_agent"])
    assert.ok(offered?.some((t) => t.name === name), "CLI 未提供 " + namespace + "." + name);
  return tool("spawn_agent", { message: assignment });
}

const server = createServer(async (req, res) => {
  try {
    assert.ok(!req.headers.authorization, "离线请求不应携带认证头");
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/responses");
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const item = respond(JSON.parse(Buffer.concat(chunks)));
    calls.push(item.id);
    const id = "resp_" + calls.length;
    const events = [
      { type: "response.created", response: { id, status: "in_progress", output: [] } },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id, status: "completed", output: [item] } },
    ];
    res.setHeader("Content-Type", "text/event-stream");
    res.end(events.map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""));
  } catch (error) {
    modelError ??= error;
    res.writeHead(400).end();
  }
});

async function runTurn(host, main, text, clientOperationId) {
  const { turnId } = await host.call("sendMessage", { ...main, text, clientOperationId });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (modelError) throw modelError;
    const { session, messages } = await host.call("getSnapshot", main);
    if (session.status === "idle") {
      const turn = messages.filter((m) => m.turnId === turnId);
      assert.equal(turn.find((m) => m.type === "error")?.text, undefined);
      assert.equal(turn.find((m) => m.type === "user").text, text);
      return {
        replies: turn.filter((m) => m.type === "assistant").map((m) => m.text),
        unconfirmed: turn.some((m) => m.type === "notice" && m.text.includes("无法确认是否实际委派")),
      };
    }
    await delay(50);
  }
  assert.fail("原生委派未在 30 秒内结束");
}

async function replay(host, main) {
  const cards = await host.call("listChildTasks", main);
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.agentId, agentId);
  assert.equal(card.status, "completed");
  const history = await host.call("readChildHistory", { ...main, card: card.id });
  assert.equal(history.status, "completed");
  assert.ok(history.events.some((e) => e.text.includes(assignment) && e.text.includes("gpt-5.4")));
  assert.ok(history.events.some((e) => e.text.includes("等待结果")));
  assert.ok(!history.events.some((e) => e.text === "等待结果" && e.status === "unknown"));
  assert.ok(history.events.some((e) => e.text.includes(answer)));
  return history;
}

const dir = await mkdtemp(join(tmpdir(), "offline-codex-"));
const cwd = join(dir, "task");
const home = join(dir, ".codex");
const tmp = join(dir, "tmp");
let host;
try {
  await mkdir(home);
  await mkdir(tmp);
  await mkdir(join(cwd, ".git"), { recursive: true });
  // 仅此独立测试进程。白名单隔离真实账号、凭据、本机配置与代理，CLI 只访问回环服务。
  process.env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
    HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, CODEX_HOME: home,
    TEMP: tmp, TMP: tmp, TMPDIR: tmp, GIT_CONFIG_NOSYSTEM: "1",
    HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1",
  };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  await writeFile(join(home, "config.toml"), `
model = "gpt-5.4"
model_provider = "loopback"
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"
check_for_update_on_startup = false
project_doc_max_bytes = 0
[features]
multi_agent = true
[analytics]
enabled = false
[model_providers.loopback]
name = "loopback"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
requires_openai_auth = false
`);
  const { file, env: childEnv } = await launch({ provider: "codex" }, dir);
  const privateHome = join(dir, "agents", "codex-home");
  assert.equal(childEnv.CODEX_HOME, privateHome);
  assert.equal(childEnv.CODEX_SQLITE_HOME, privateHome);
  const version = execFileSync(file, ["--version"], { cwd, encoding: "utf8", windowsHide: true, timeout: 6000 });
  console.log(version.trim(), "· Node", process.version, "· 127.0.0.1:" + server.address().port);
  host = new Host(dir);
  const { sessions: [main] } = await host.call("listBotSessions", topicId, cwd);
  assert.equal(main.role, "home");
  const first = await runTurn(host, main, command, "audit");
  assert.deepEqual(first, { replies: [summary], unconfirmed: false });
  assert.deepEqual(calls.sort(), ["fc_spawn_agent", "fc_wait_agent", "msg_child", "msg_summary"]);
  const history = await replay(host, main);

  // 同一会话上一轮有真实回执，本轮仅有模型自述，不能沿用上次证据。
  const second = await runTurn(host, main, "/delegate " + secondTask, "claim");
  assert.deepEqual(second, { replies: [falseClaim], unconfirmed: true });
  assert.deepEqual(await replay(host, main), history);
  assert.equal(calls.length, 5);
  await host.close();
  assert.ok((await stat(join(privateHome, "sessions"))).isDirectory());
  assert.ok((await stat(join(privateHome, "state_5.sqlite"))).isFile());
  for (const name of ["sessions", "state_5.sqlite", "session_index.jsonl"])
    await assert.rejects(stat(join(home, name)), { code: "ENOENT" });
  host = new Host(dir);
  assert.deepEqual(await replay(host, main), history);
  const { messages } = await host.call("getSnapshot", main);
  assert.ok(!messages.some((m) => m.tool?.status === "running"), "仍有未结束的工具卡");
  if (modelError) throw modelError;
} finally {
  await host?.close();
  server.close();
  server.closeAllConnections();
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
}
console.log("PASS /delegate · 主聊天角色、模拟模型与真实 CLI 派工回传、无回执提示、宿主重开后回看");
