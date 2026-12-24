// 用隔离的 SQLite 和受控客户端检查消息投递与历史兼容性。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const req = createRequire(import.meta.url);
const { Host } = req("../desktop/lib/chat/host.cjs");
const { instructions, contextBlocks } = req("../desktop/lib/chat/bot-context.cjs");
const { clean } = req("../desktop/lib/chat/tool-activity.cjs");
const topicId = "top_demo";
const legacy = ["guidance_events", "context_turns", "context_text", "context_events"];
const received: { prompt: string; blocks: string[]; text: string; sessionId: string }[] = [];
let dir: string, host: any, home: string;

async function boot() {
  host = new Host(dir, () => {}, (s: any, _root: string, emit: Function) => {
    const adapter: any = { session: s, codex: true };
    const prompt = instructions(s);
    adapter.send = async (text: string) => {
      const blocks = contextBlocks(adapter, text).map((b: any) => b.text);
      received.push({ prompt, blocks, text, sessionId: s.sessionId });
      emit({ type: "text", delta: "完成" });
    };
    adapter.close = async () => {};
    return adapter;
  });
  home = (await host.call("listBotSessions", topicId, dir)).bot.homeChatId;
}
const call = (op: string, d: object = {}) => host.call(op, { topicId, sessionId: home, ...d }, dir);
const idle = (sessionId: string) => vi.waitFor(() => expect(host.j.session({ topicId, sessionId }).status).toBe("idle"));
async function send(text: string, clientOperationId = randomUUID()) {
  const result = await call("sendMessage", { text, clientOperationId });
  await idle(home);
  return result.turnId;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chat-privacy-"));
  received.length = 0;
  await boot();
});
afterEach(async () => {
  await host.close();
  await rm(dir, { recursive: true, force: true });
});

it("SOUL.md 走正常会话增量注入且禁止修改系统注入，普通消息保留，聊天库不建立逐轮副本和指导回执", async () => {
  const role = (await call("listRoles")).find((r: any) => r.id === "core");
  const root = join(dir, ".dashbear", "roles", "core");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "SOUL.md"), "只属于旧轮的偏好");
  const op = randomUUID();
  const first = await send("第一轮", op);
  expect(await send("第一轮", op)).toBe(first);
  await expect(
    call("saveRole", { roleId: "core", expectedVersion: role.version, instructions: "新的主聊角色手册" }),
  ).rejects.toThrow("不支持用户修改");
  await writeFile(join(root, "SOUL.md"), "只属于新轮的偏好");
  await send("第二轮");
  expect(received.map(r => r.text)).toEqual(["第一轮", "第二轮"]);
  // 系统前缀中不含 SOUL.md，SOUL.md 随增量块送达
  expect(received[0]!.prompt).not.toContain("只属于旧轮的偏好");
  expect(received[0]!.blocks.join("\n")).toContain("只属于旧轮的偏好");
  expect(received[1]!.blocks.join("\n")).toContain("只属于新轮的偏好");
  const snapshot = JSON.stringify(await call("getSnapshot"));
  expect(snapshot).toMatch(/第一轮.*完成.*第二轮.*完成/);
  expect(snapshot).not.toContain("只属于");
  const tables = host.j.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  expect(tables.filter((r: any) => legacy.includes(r.name))).toEqual([]);
  for (const op of ["listGuidance", "listTurnContexts", "readTurnContext", "readContextText"])
    await expect(call(op, { turnId: first })).rejects.toThrow("未知操作");
});

it("旧表随数据库原样保留，重启和继续聊天不改写历史", async () => {
  for (const table of legacy) {
    host.j.db.exec(`CREATE TABLE ${table}(data TEXT); INSERT INTO ${table} VALUES ('原始资料');`);
  }
  await host.close();
  await boot();
  await send("重启后继续");
  for (const table of legacy)
    expect(host.j.db.prepare(`SELECT * FROM ${table}`).all()).toEqual([{ data: "原始资料" }]);
  expect(JSON.stringify(await call("getSnapshot"))).not.toContain("原始资料");
});

it("页面选区仅随目标会话输入，主聊天仍按自身会话发送", async () => {
  const pluginDir = await mkdtemp(join(tmpdir(), "turn-ctx-plugin-"));
  try {
    await writeFile(join(pluginDir, "role.md"), "材料台手册");
    await host.syncRoles({ revision: 1, force: true, sources: [{
      pluginDir, ready: true, manifest: {
        id: "probe", displayName: "材料台", workspaceDir: "library", version: "1",
        layer1: { bootstrapTool: 'probe_get_guidance(category="bootstrap")' },
        expert: { name: "材料专家", description: "查阅材料", instructions: "role.md" },
      },
    }] });
    const page = await call("pageChat", { action: "send", pageId: "plugin:probe", text: "核查材料", clientOperationId: randomUUID(),
      context: { key: "a", title: "实验记录", path: "runs/a.md", selection: "原先选择的段落" } });
    await idle(page.activeId);
    await send("继续");
    expect(received[0]!.sessionId).toBe(page.activeId);
    expect(received[0]!.text).toContain("原先选择的段落");
    expect(received[1]).toMatchObject({ sessionId: home, text: "继续" });
    expect(received[1]!.prompt).not.toContain("原先选择的段落");
  } finally {
    await rm(pluginDir, { recursive: true, force: true });
  }
});

it("工具活动仍会遮盖凭据，普通文本保持原样", () => {
  expect(clean('Bearer abc1234567 OPENAI_API_KEY=abcdefghijk {"password":"words with spaces"}')).not.toMatch(/abc|words|spaces/);
  expect(clean("这是正常的选择")).toBe("这是正常的选择");
});
