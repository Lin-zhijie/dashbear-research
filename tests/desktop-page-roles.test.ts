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

it("预览插件页接待、通用执行和课题 Bot 各自的分工与客户端，文件页与任务页不设常驻 AI，未创建会话或工作目录", async () => {
  await sync(1);
  const before = await readdir(dir, { recursive: true });
  const core = await role("core"), general = await role("general"), probe = await role("probe");
  expect(core.residentPage).toBeUndefined();
  expect(core.pageInstructions).toBeUndefined();
  expect(general.residentPage).toBeUndefined();
  expect(general.pageInstructions).toBeUndefined();
  expect(probe.residentPage).toBe(pageId);
  const resident = await preview("probe", { residentPage: pageId, provider: "claude" });
  expect(resident.clientNote).toContain("systemPrompt");
  const additions = Object.fromEntries(resident.additions.map((item:any)=>[item.id,item.text]));
  expect(additions.experts).toContain("可委派角色目录");
  expect(additions.manifest).toContain("工作区清单");
  expect(additions.page).toContain("〈选区〉");
  expect(additions.consult).toContain("不要转询或派工");
  expect(additions.dispatch).toContain("独立执行任务");
  expect(additions.collaboration).toContain("dashbear_propose_expert");
  expect(resident.text).not.toContain("〈选区〉");
  expect(resident.text).toContain("材料台常驻 Bot");
  expect(resident.text).not.toContain("独立子会话");
  expect(resident.sections.slice(0,4).map((v:any)=>v.id)).toEqual(["common","delegation","manual","page"]);
  expect(resident.tools).toBeUndefined();
  expect(resident.text).not.toMatch(/--help|schema |research_prepare_run_workspace/);
  const worker = await preview("general", { provider: "other" });
  expect(worker.clientNote).toContain("ACP");
  expect(worker.additions.some((item:any)=>item.id==="collaboration")).toBe(false);
  expect(worker.additions.some((item:any)=>item.id==="acp")).toBe(true);
  expect(worker.text).toContain("独立执行者");
  expect(worker.text).not.toMatch(/材料台常驻 Bot|dashbear_propose_expert/);
  const main = await preview("core");
  expect(main.clientNote).toContain("developerInstructions");
  expect(main.sections.map((v:any)=>v.id)).toEqual(["common","delegation","manual"]);
  expect(main.text).toMatch(/任务、报告、文件.*不设额外常驻 AI/);
  expect(main.text).toContain("右栏默认显示目录与大纲");
  expect(main.text).toContain("dashbear://plugin/");
  expect(main.text).not.toContain(main.clientNote);
  await expect(preview("core", { residentPage: "files" })).rejects.toThrow("不匹配");
  await expect(preview("general", { residentPage: "tasks" })).rejects.toThrow("不匹配");
  await expect(preview("general", { residentPage: pageId })).rejects.toThrow("不匹配");
  expect(connections).toHaveLength(0);
  expect(await readdir(dir, { recursive: true })).toEqual(before);
  expect(host.j.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
});

it("旧插件与不可用的可选资源保留通用职责，系统注入只读禁止用户修改，插件升级即时生效", async () => {
  await sync(1);
  const legacy = await role("probe");
  expect(legacy).toMatchObject({ available: true, residentPage: pageId, instructions: "默认手册" });
  expect(legacy.pageInstructions).toContain("页面职责");
  const file = join(pluginDir, "page.md");
  await writeFile(file, Buffer.from([0xff, 0xff]));
  await sync(2);
  expect((await role("probe")).pageInstructions).toBe(legacy.pageInstructions);
  await expect(edit(legacy, { instructions: "本机手册" })).rejects.toThrow("不支持用户修改");
  await expect(edit(legacy, { pageInstructions: "本机页面职责" })).rejects.toThrow("不支持用户修改");
  await writeFile(file, "随附新版职责");
  await sync(3);
  const updated = await role("probe");
  expect(updated.version).not.toBe(legacy.version);
  expect(updated).toMatchObject({ defaultPageInstructions: "随附新版职责", pageInstructions: "随附新版职责" });
});

it("同一角色的常驻与执行身份按真实会话分开注入，插件更新页面职责不断线且不影响执行者", async () => {
  await writeFile(join(pluginDir, "page.md"), "本专业页面知识");
  await sync(1);
  const pre = await preview("probe", { residentPage: pageId });
  expect(pre.text).toContain("本专业页面知识");
  expect(pre.text).toContain("dashbear_collaborate");
  expect(pre.text).toContain("材料台常驻 Bot");
  expect(pre.text).toContain("probe_get_guidance");
  expect(pre.text).not.toMatch(/--help|schema /);
  expect(pre.text).toBe(pre.sections.map((s:any)=>s.text).join("\n\n"));
  const system = await preview("probe", { residentPage: pageId, systemOnly: true });
  expect(system.sections).toEqual(pre.sections);
  expect(system.sections.find((s: any) => s.id === "delegation").text).toContain("probe_get_guidance");
  expect(await role("probe")).not.toHaveProperty("fragments");
  expect((await preview("core")).text).not.toContain("本专业页面知识");
  const resident = await call("openResident", { pageId });
  const worker = await call("createSession", { roleId: "probe" });
  for (const { sessionId } of [worker, resident]) {
    const actual = await preview("probe", { sessionId, residentPage: sessionId === worker.sessionId ? pageId : "tasks" });
    await send(sessionId);
    const current = connections.at(-1);
    expect(instructions(current)).toBe(actual.text);
    const mayPropose = sessionId === resident.sessionId;
    expect(actual.text.includes("本专业页面知识")).toBe(mayPropose);
    expect(actual.text.includes("默认手册")).toBe(true);
    expect(actual.text.includes("材料台常驻 Bot")).toBe(mayPropose);
    expect(!!current.onProposeExpert).toBe(mayPropose);
    expect(actual.tools).toBeUndefined();
    expect(actual.text.includes("dashbear_propose_expert")).toBe(mayPropose);
  }
  const beforeResidentVersion = connections[1].guidance.systemVersion;
  await writeFile(join(pluginDir, "page.md"), "新操作说明");
  await sync(2);
  await send(worker.sessionId);
  expect(instructions(connections[0])).not.toContain("新操作说明");
  expect(connections).toHaveLength(2);
  await send(resident.sessionId);
  // 常驻会话不断线复用活连接，并已更新内存中的最新系统版本供热注入使用
  expect(connections).toHaveLength(2);
  expect(instructions(connections[1])).toContain("新操作说明");
  expect(connections[1].guidance.systemVersion).not.toBe(beforeResidentVersion);
});
