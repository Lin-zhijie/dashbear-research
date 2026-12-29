import { afterEach, beforeEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { instructions } = load("../desktop/lib/chat/bot-context.cjs");
const topicId = "top_page_roles", pageId = "plugin:probe";
let host: any, dir: string, root: string, pluginDir: string;
const connections: any[] = [];
const call = (op: string, args = {}) => host.call(op, { topicId, ...args }, root);
const preview = (roleId: string, args = {}) =>
  call("previewRole", { roleId, detailed: true, provider: "codex", ...args });
const role = async (id: string) => (await call("listRoles")).find((r: any) => r.id === id);
const edit = (r: any, props: object) => call("saveRole", { roleId: r.id, expectedVersion: r.version, ...props });
const send = (sessionId: string) => call("sendMessage", { sessionId, text: "核对", clientOperationId: randomUUID() });
const sync = (revision: number) => host.syncRoles({ revision, force: true, sources: [{
  pluginDir, ready: true, manifest: {
    id: "probe", displayName: "材料台", workspaceDir: "library", version: "1",
    layer1: { bootstrapTool: 'probe_get_guidance(category="bootstrap")' },
    expert: { name: "材料专家", description: "查阅材料", instructions: "role.md", icon: "missing.png" },
  },
}] });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "dashbear-page-roles-"));
  root = join(dir, "topic");
  pluginDir = join(dir, "plugin");
  await mkdir(root);
  await mkdir(pluginDir);
  await writeFile(join(pluginDir, "role.md"), "默认手册");
  connections.length = 0;
  host = new Host(join(dir, "app"), undefined, (s: any, _: string, emit: Function) => {
    connections.push(s);
    return {
      async send() { emit({ type: "text", delta: "答复" }); },
      async close() {},
    };
  });
});
afterEach(async () => {
  await host.close();
  await rm(dir, { recursive: true, force: true });
});

it("预览专业执行、通用执行和课题 Bot 各自的分工与客户端，文件页与任务页不设常驻 AI，未创建会话或工作目录", async () => {
  await sync(1);
  const before = await readdir(dir, { recursive: true });
  const core = await role("core"), general = await role("general"), probe = await role("probe");
  expect(core.residentPage).toBeUndefined();
  expect(core.pageInstructions).toBeUndefined();
  expect(general.residentPage).toBeUndefined();
  expect(general.pageInstructions).toBeUndefined();
  expect(probe.residentPage).toBeUndefined();
  expect(probe.pageInstructions).toBeUndefined();
  await expect(preview("probe", { residentPage: pageId })).rejects.toThrow("已停用");
  const expert = await preview("probe", { provider: "claude" });
  expect(expert.clientNote).toContain("systemPrompt");
  const additions = Object.fromEntries(expert.additions.map((item:any)=>[item.id,item.text]));
  expect(additions.manifest).toContain("工作区清单");
  expect(additions.dispatch).toContain("独立执行任务");
  expect(expert.text).not.toMatch(/〈选区〉|页面职责|常驻 Bot|dashbear_propose_expert/);
  expect(expert.text).toContain("probe_get_guidance");
  expect(expert.sections.slice(0,3).map((v:any)=>v.id)).toEqual(["common","delegation","manual"]);
  expect(expert.tools).toBeUndefined();
  const worker = await preview("general", { provider: "other" });
  expect(worker.clientNote).toContain("ACP");
  expect(worker.additions.some((item:any)=>item.id==="collaboration")).toBe(false);
  expect(worker.additions.some((item:any)=>item.id==="acp")).toBe(true);
  expect(worker.text).toContain("独立执行者");
  expect(worker.text).not.toMatch(/材料台常驻 Bot|dashbear_propose_expert/);
  const main = await preview("core");
  expect(main.clientNote).toContain("developerInstructions");
  expect(main.sections.map((v:any)=>v.id)).toEqual(["common","delegation","manual"]);
  expect(main.text).toMatch(/任务、报告、文件.*沿用当前会话/);
  expect(main.text).toContain("右栏默认显示目录与大纲");
  expect(main.text).toContain("dashbear://plugin/");
  expect(main.text).not.toContain(main.clientNote);
  await expect(preview("core", { residentPage: "files" })).rejects.toThrow("已停用");
  await expect(preview("general", { residentPage: "tasks" })).rejects.toThrow("已停用");
  await expect(preview("general", { residentPage: pageId })).rejects.toThrow("已停用");
  expect(connections).toHaveLength(0);
  expect(await readdir(dir, { recursive: true })).toEqual(before);
  expect(host.j.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
});

it("插件仍提供专业手册，旧 page.md 缺失、损坏或更新不影响指令版本", async () => {
  await sync(1);
  const legacy = await role("probe");
  expect(legacy).toMatchObject({ available: true, instructions: "默认手册" });
  expect(legacy.pageInstructions).toBeUndefined();
  const file = join(pluginDir, "page.md");
  await writeFile(file, Buffer.from([0xff, 0xff]));
  await sync(2);
  expect((await role("probe")).pageInstructions).toBe(legacy.pageInstructions);
  await expect(edit(legacy, { instructions: "本机手册" })).rejects.toThrow("不支持用户修改");
  await expect(edit(legacy, { pageInstructions: "本机页面职责" })).rejects.toThrow("不支持用户修改");
  await writeFile(file, "随附新版职责");
  await sync(3);
  const updated = await role("probe");
  expect(updated.version).toBe(legacy.version);
  expect(updated.pageInstructions).toBeUndefined();
});

it("专业执行保留手册与工具，热更新页面文件不触发重连或前缀变化", async () => {
  await writeFile(join(pluginDir, "page.md"), "本专业页面知识");
  await sync(1);
  const worker = await call("createSession", { roleId: "probe" });
  const view = await preview("probe", { sessionId: worker.sessionId, systemOnly: true });
  await send(worker.sessionId);
  expect(instructions(connections[0])).toBe(view.text);
  expect(view.text).toContain("默认手册");
  expect(view.text).not.toMatch(/本专业页面知识|常驻 Bot|dashbear_propose_expert/);
  expect(connections[0].onProposeExpert).toBeUndefined();
  await writeFile(join(pluginDir, "page.md"), "新操作说明");
  await sync(2);
  await send(worker.sessionId);
  expect(connections).toHaveLength(1);
  expect(instructions(connections[0])).toBe(view.text);
});
