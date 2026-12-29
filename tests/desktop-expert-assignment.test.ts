import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const local = createRequire(import.meta.url);
const { Host } = local("../desktop/lib/chat/host.cjs");
const { instructions, canonicalManifest } = local("../desktop/lib/chat/bot-context.cjs");
let dir: string, cwd: string, host: any, home: any, sources: any[], run: any;
const topicId = "top_test_private";
const connections: any[] = [];
const sub = (options = {}) => host.call("createSession", { topicId, roleId: "probe", ...options }, cwd);
async function send(s: any, text = "找五篇综述") {
  const result = await host.call(
    "sendMessage",
    { topicId, sessionId: s.sessionId, text, clientOperationId: crypto.randomUUID() },
    cwd,
  );
  await host.locks.get(s.sessionId);
  return result;
}
const open = (s: any, folder: string) =>
  host.call("openOutput", { topicId, sessionId: s.sessionId, folder }, cwd);

beforeEach(async () => {
  connections.length = 0;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "expert-assignment-"));
  cwd = path.join(dir, "project");
  const pluginDir = path.join(dir, "plugins", "probe");
  const directoryPath = path.join(cwd, "runs", "explore", "test");
  run = { topicId, directoryPath, id: "run_test_private", status: "active" };
  await fs.mkdir(directoryPath, { recursive: true });
  await fs.mkdir(pluginDir, { recursive: true });
  await fs.writeFile(
    path.join(cwd, "AGENTS.md"),
    "<!-- DASHBEAR:AGENTS:BEGIN version=1 -->\nmain_only\n<!-- DASHBEAR:AGENTS:END -->\n用户约定 1",
  );
  await fs.writeFile(path.join(directoryPath, "run.json"), JSON.stringify(run));
  await fs.writeFile(path.join(pluginDir, "role.md"), "检查证据并返回结果");
  sources = [
    {
      pluginDir,
      ready: true,
      manifest: {
        id: "probe",
        displayName: "第四台",
        version: "1",
        workspaceDir: "library",
        layer1: { bootstrapTool: "probe_get_guidance" },
        entry: "entry.mjs",
        expert: { name: "第四专家", description: "查找资料", instructions: "role.md", icon: "missing.png" },
      },
    },
  ];
  host = new Host(
    path.join(dir, "user"),
    () => {},
    (s: any, _dir: string, emit: Function) => {
      connections.push(s);
      return {
        async send() {
          emit({ type: "text", delta: "已完成" });
        },
        async close() {},
      };
    },
  );
  host.lookupRun = vi.fn(async (_topic: string, id: string) => id === run.id ? run : undefined);
  await host.syncRoles({ sources, revision: 0 });
  home = (await host.call("listBotSessions", topicId, cwd)).sessions[0];
});
afterEach(async () => {
  await host.close();
  await fs.rm(dir, { recursive: true, force: true });
});

it("创建与预览不发送指令，派工草稿按来源去重，两个会话的资料与交付分离", async () => {
  const a = await sub({ assignment: "核实标题", parentSessionId: home.sessionId, requestId: "card" });
  expect(
    (await sub({ assignment: "核实标题", parentSessionId: home.sessionId, requestId: "card" })).sessionId,
  ).toBe(a.sessionId);
  const b = await sub();
  expect(connections).toHaveLength(0);
  expect((await host.call("getSnapshot", a)).draft.text).toBe("核实标题");
  await send(a);
  await send(b);
  expect(connections[0].cwd).not.toEqual(connections[1].cwd);
  expect(connections[0].cwd.startsWith(cwd)).toBe(false);
  expect(instructions(connections[0])).toContain("用户约定 1");
  expect(instructions(connections[0])).not.toContain("main_only");
  expect(instructions(connections[0])).toContain(topicId);
  expect(instructions(connections[0])).toContain("research_get_guidance");
  expect(instructions(connections[0])).toContain("probe_get_guidance");
  expect(connections[0].guidance.runs).toEqual([]);
  await send(a);
  expect(host.live.get(a.sessionId).connection).toBe(connections[0]);
  expect(connections).toHaveLength(2);
  await host.syncRoles({ sources: [], revision: 1 });
  await expect(send(a)).rejects.toThrow(/停用/);
  expect((await host.call("getSnapshot", a)).session.roleName).toBe("第四专家");
  expect((await host.call("getSnapshot", a)).session.roleIcon).toMatch(/^data:image\/png/);
});

it("系统注入只读托管，拒绝用户通过 saveRole 覆盖系统角色手册", async () => {
  const current = (await host.call("listRoles")).at(-1);
  await expect(
    host.call("saveRole", { roleId: current.id, expectedVersion: current.version, instructions: "甲" }),
  ).rejects.toThrow("不支持用户修改");
  expect((await host.call("listRoles")).at(-1).instructions).toBe(current.instructions);
});

it("插件资源更新不强杀已建立连接，拒绝越界插件资源路径", async () => {
  const current = (await host.call("listRoles")).at(-1);
  const s = await sub();
  await send(s);
  const beforeVer = connections[0].guidance.systemVersion;
  await fs.writeFile(path.join(sources[0].pluginDir, "role.md"), "插件升级后的新版手册");
  await host.syncRoles({ sources, revision: 1, force: true });
  await send(s);
  expect(connections).toHaveLength(1);
  expect(connections[0].guidance.systemVersion).not.toBe(beforeVer);
  expect(instructions(connections[0])).toContain("插件升级后的新版手册");
  sources[0].manifest.expert.instructions = "../../project/AGENTS.md";
  await host.syncRoles({ sources, revision: 2 });
  await expect(sub()).rejects.toThrow(/无效/);
});

const setLinks = (s: any, runIds: string[], currentRunId?: string, options = {}) =>
  host.call("setSessionRuns", { topicId, sessionId: s.sessionId, runIds, currentRunId, ...options }, cwd);

async function secondRun() {
  const other = { ...run, id: "run_two", title: "研究二", directoryPath: path.join(cwd, "runs", "change", "two") };
  await fs.mkdir(other.directoryPath, { recursive: true });
  await fs.writeFile(path.join(other.directoryPath, "run.json"), JSON.stringify(other));
  host.lookupRun = vi.fn(async (_topic: string, id: string) => [run, other].find(r => r.id === id));
  return other;
}

it("无需任务即可共享真实常驻目录，两个会话私有成果互不复制，通用会话没有插件常驻目录", async () => {
  const a = await sub(), b = await sub(), general = await sub({ roleId: "general" });
  const library = path.join(cwd, "library");
  expect(await open(a, "resident")).toEqual(library);
  await fs.writeFile(path.join(library, "paper.md"), "old");
  await send(a);
  await send(b);
  expect(connections[0].guidance.residentRoot).toBe(library);
  expect(await open(b, "resident")).toBe(library);
  expect(await open(a, "session")).toBe(connections[0].cwd);
  expect(await open(b, "session")).not.toBe(connections[0].cwd);
  await fs.writeFile(path.join(connections[0].guidance.residentRoot, "paper.md"), "new");
  expect(await fs.readFile(path.join(connections[1].guidance.residentRoot, "paper.md"), "utf8")).toBe("new");
  expect(await fs.readdir(await open(a, "work"))).toEqual([]);
  await expect(open(general, "resident")).rejects.toThrow();
  await send(general);
  expect(connections[2].guidance.residentRoot).toBeUndefined();
  expect(instructions(connections[2])).toContain("无需层层请示");
  expect(host.lookupRun).not.toHaveBeenCalled();
});

it("多个任务直接工作，切换默认落点不重连不改系统前缀，增删插件专家路径才重连，解除后保留文件", async () => {
  const other = await secondRun();
  const runIds = [run.id, other.id];
  const a = await sub({ runIds: [...runIds, other.id], currentRunId: other.id });
  expect(a).toMatchObject({ runIds, currentRunId: other.id, residentDir: "library" });
  const output = await open(a, "output");
  await fs.writeFile(path.join(output, "personal.md"), "local");
  await send(a);
  const first = connections[0];
  expect(first.guidance.runs.map((r: any) => r.id)).toEqual(runIds);
  expect(first.guidance.currentRunId).toBe(other.id);
  expect(canonicalManifest(first)).toContain(JSON.stringify(other.directoryPath));
  expect(instructions(first)).not.toContain("研究二");
  expect(await host.call("openOutput", { ...a, folder: "run", runId: run.id }, cwd)).toBe(run.directoryPath);
  await fs.writeFile(path.join(first.guidance.runs[1].directoryPath, "notes.md"), "research");
  await setLinks(a, runIds, run.id);
  await send(a);
  // 仅切换 currentRunId 时活跃路径集合未变，不重连且系统前缀逐字节不变。
  expect(connections).toHaveLength(1);
  expect(connections[0].guidance.currentRunId).toBe(run.id);
  expect(host.lookupRun.mock.calls.length).toBeGreaterThan(2);
  const detached = await setLinks(a, []);
  expect(detached.runIds).toEqual([]);
  expect(detached.currentRunId).toBeUndefined();
  await send(a);
  // 插件专家移除了活跃 Run 路径，重连刷新子进程环境变量，但系统前缀依旧逐字节一致。
  expect(connections).toHaveLength(2);
  expect(instructions(connections[1])).toBe(instructions(first));
  expect(canonicalManifest(connections[1])).not.toContain(other.id);
  expect(await fs.readFile(path.join(other.directoryPath, "notes.md"), "utf8")).toBe("research");
  expect(await fs.readdir(run.directoryPath)).toEqual(["run.json"]);
  expect(await fs.readdir(output)).toEqual(["personal.md"]);
});

it("运行中切换不打断当前轮，下一轮才生效且系统前缀保持不变", async () => {
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => { finish = resolve; });
  const factory = host.factory;
  host.factory = (s: any, ...rest: any[]) => {
    const client = factory(s, ...rest);
    const send = client.send;
    client.send = async () => { await blocked; return send(); };
    return client;
  };
  const a = await sub({ runIds: [run.id] });
  const other = await secondRun();
  try {
    await send(a);
    await setLinks(a, [other.id], other.id);
    const old = host.live.get(a.sessionId);
    expect(old.active()).toBe(true);
    expect(canonicalManifest(old.connection)).toContain(run.id);
    expect(canonicalManifest(old.connection)).not.toContain(other.id);
  } finally {
    finish();
  }
  await vi.waitFor(() => expect(host.j.session(a).status).toBe("idle"));
  await send(a);
  expect(connections).toHaveLength(2);
  expect(instructions(connections[1])).toBe(instructions(connections[0]));
  expect(canonicalManifest(connections[1])).not.toContain(run.id);
  expect(canonicalManifest(connections[1])).toContain(other.id);
  expect(connections[1].guidance.currentRunId).toBe(other.id);
});

it("相同派工卡重复打开已创建的会话，不要求重新解析已归档的原任务", async () => {
  const data = { requestId: "retry", runIds: [run.id], assignment: "查阅", parentSessionId: home.sessionId };
  const results = await Promise.all([sub(data), sub(data)]);
  expect(results[1].sessionId).toBe(results[0].sessionId);
  run.status = "archived";
  expect((await sub(data)).sessionId).toBe(results[0].sessionId);
});

it("旧目录可继续写入，登记或标记失效时剔除权限，恢复后可重新关联", async () => {
  const other = await secondRun();
  const a = await sub({ runIds: [run.id, other.id] });
  await send(a);
  run.status = "archived";
  await fs.writeFile(path.join(run.directoryPath, "run.json"), JSON.stringify(run));
  await send(a);
  expect(connections).toHaveLength(1);
  await fs.writeFile(path.join(run.directoryPath, "run.json"), "{}");
  await send(a);
  expect(connections[1].guidance.runs.map((r: any) => r.id)).toEqual([other.id]);
  expect(canonicalManifest(connections[1])).not.toContain(run.id);
  const snap = (await host.call("getSnapshot", a)).session;
  expect(snap.linkedRuns[0].unavailable).toBe(true);
  expect(snap.currentRunId).toBe(other.id);
  await expect(setLinks(a, a.runIds, run.id)).rejects.toThrow("不可用");
  run.status = "active";
  await fs.writeFile(path.join(run.directoryPath, "run.json"), JSON.stringify(run));
  const back = await host.call("refreshSessionRuns", a, cwd);
  expect(back.linkedRuns[0].unavailable).toBeUndefined();
  expect(back.currentRunId).toBe(other.id);
});

it("即使旧标记留在原位，取消登记也会撤销下一轮写入范围", async () => {
  const a = await sub({runIds:[run.id]});
  await send(a);
  host.lookupRun = vi.fn(async () => undefined);
  await send(a);
  const snapshot = (await host.call("getSnapshot", a)).session;
  expect(snapshot.linkedRuns[0]).toMatchObject({id:run.id, unavailable:true});
  expect(snapshot.linkedRuns[0].directoryPath).toBeUndefined();
  expect(snapshot.currentRunId).toBeUndefined();
  expect(await fs.readdir(run.directoryPath)).toContain("run.json");
});

it("工作区编辑拒绝跨课题、伪造路径与旧窗口覆盖，不把选择结果当作文件权限", async () => {
  const a = await sub();
  const other = await secondRun();
  const expected = { expectedRunIds: [], expectedCurrentRunId: null };
  const edits = await Promise.allSettled([
    setLinks(a, [run.id], run.id, expected), setLinks(a, [other.id], other.id, expected),
  ]);
  expect(edits.map(e => e.status)).toEqual(["fulfilled","rejected"]);
  await expect(setLinks(a, [run.id], other.id)).rejects.toThrow("已关联");
  await expect(setLinks(a, ["run_forged"], undefined, { linkedRuns: [other] })).rejects.toThrow();
  other.topicId = "another";
  await expect(setLinks(a, [other.id])).rejects.toThrow();
  await expect(setLinks(home, [run.id])).rejects.toThrow("子会话");
  expect((await host.call("getSnapshot", a)).session.runIds).toEqual([run.id]);
});

it("派工材料指向来源任务，即使切换默认任务也不复制，解除原任务后移除提示", async () => {
  const other = await secondRun();
  const from = path.join(run.directoryPath, "artifacts", "reviews");
  await fs.mkdir(from, { recursive: true });
  await fs.writeFile(path.join(from, "table.csv"), "title,doi");
  const args = {
    runIds: [run.id, other.id], currentRunId: other.id, inputRunId: run.id,
    assignment: "制图", parentSessionId: home.sessionId,
  };
  await expect(sub({ ...args, inputs: ["../README.md"] })).rejects.toThrow();
  await expect(sub({ ...args, inputs: ["table.csv"], inputRunId:"run_missing" })).rejects.toThrow();
  const a = await sub({ ...args, inputs: ["reviews/table.csv"] });
  await send(a);
  expect(connections[0].guidance.materials).toEqual([path.join(from, "table.csv")]);
  expect(await fs.readdir(await open(a, "input"))).toEqual([]);
  expect(canonicalManifest(connections[0])).toContain("table.csv");
  expect((await setLinks(a, [other.id])).inputs).toBeUndefined();
  await send(a);
  expect(connections[1].guidance.materials).toBeUndefined();
});

it("旧版单任务和资料快照原地保留，重连与分支携带关联，不再使用旧副本作为常驻目录", async () => {
  const a = await sub();
  const old = host.j.session(a);
  delete old.linkedRuns;
  Object.assign(old, { boundRun: run, runId: run.id, libraryMode: "read", libraryFolder: "books" });
  host.j.save(old);
  const place = await open(a, "work");
  await fs.writeFile(path.join(place, "old.txt"), "unchanged");
  host.j.cache.delete(a.sessionId);
  const legacy = (await host.call("getSnapshot", a)).session;
  expect(legacy.runIds).toEqual([run.id]);
  expect(legacy.libraryMode).toBeUndefined();
  await send(a);
  const messageId = (await host.call("getSnapshot", a)).messages.at(-1).id;
  const branch = await host.call("branchSession", { ...a, mode: "public", messageId, clientOperationId: crypto.randomUUID() }, cwd);
  const child = host.j.session({ topicId, sessionId: branch.sessionId });
  expect(child.linkedRuns[0].id).toBe(run.id);
  expect(await open(child, "work")).not.toBe(place);
  expect(await fs.readFile(path.join(place, "old.txt"), "utf8")).toBe("unchanged");
  expect(connections[0].guidance.residentRoot).toBe(path.join(cwd, "library"));
});
