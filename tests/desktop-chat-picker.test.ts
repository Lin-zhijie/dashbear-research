// 使用真实宿主与隔离的 SQLite，以固定模型目录和消息回执代替 CLI。
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatProvider, ChatScope } from "../desktop/renderer-src/chat-types.js";
import { modelChoices, reroutes } from "../desktop/renderer-src/views/sessions/modelChoices.js";

const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");
const codex = randomUUID(),
  claude = randomUUID();
const defaults = { model: undefined, profileId: undefined, effort: undefined };
const model = (id: string) => ({ id, label: id, efforts: ["high"] });
const catalog = (provider: ChatProvider) => ({
  models: [model(provider)],
  commands: [{ name: provider }],
  workModes: ["plan"],
});
const discover = vi.fn(async (s: { provider: ChatProvider }) => catalog(s.provider));
const publish = vi.fn();
let dir: string, host: any, scope: ChatScope;
const call = (op: string, input = {}) => host.call(op, { ...scope, ...input }, dir);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "chat-picker-"));
  writeFileSync(
    join(dir, "providers.json"),
    JSON.stringify({
      active: {},
      items: [
        { id: codex, name: "甲", models: ["shared"], urls: { codex: "https://a.invalid" } },
        { id: claude, name: "乙", models: ["shared"], urls: { claude: "https://b.invalid" } },
      ],
    }),
  );
  host = new Host(dir, publish, (s: any, _: string, emit: Function) => ({
    catalog: catalog("codex"),
    discover: () => discover(s),
    async send() {
      emit({ type: "native", id: "original" });
    },
    close: vi.fn(),
  }));
  const { bot } = await host.call("listBotSessions", "test", dir);
  scope = { topicId: bot.topicId, sessionId: bot.homeChatId };
});
afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

it("跨助手预览只使用目标目录，不带入原生身份、供应商、权限、工作模式或草稿", async () => {
  await call("setOption", { model: "shared", profileId: codex, confirmRoute: true });
  await call("setOption", { permission: "readOnly", workMode: "plan" });
  await call("sendMessage", { text: "原消息", clientOperationId: randomUUID() });
  await call("saveDraft", { text: "草稿", attachmentIds: [] });
  const before = await call("getSnapshot");
  expect(before.session.nativeId).toBe("original");
  const live = host.live.get(scope.sessionId);
  publish.mockClear();
  discover.mockClear();
  const result = await call("getOptions", { provider: "claude", model: "shared", profileId: codex });
  expect(discover).toHaveBeenCalledExactlyOnceWith({
    topicId: "test",
    cwd: dir,
    discovery: true,
    provider: "claude",
    permission: "default",
    workMode: undefined,
    ...defaults,
  });
  expect(result).toMatchObject({
    provider: "claude",
    ...defaults,
    permission: "default",
    permissions: ["default", "autoReview", "fullAccess"],
    workMode: undefined,
    models: [model("claude"), { id: "shared", profileId: claude, group: "乙" }],
  });
  expect(result.commands.map((c: any) => c.name)).toContain("/claude");
  expect(JSON.stringify(result)).not.toMatch(/original|草稿|invalid|codex/);
  expect(live.adapter.close).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  expect(await call("getSnapshot")).toEqual(before);
  expect(await call("getOptions")).toMatchObject({
    provider: "codex",
    profileId: codex,
    model: "shared",
    permission: "readOnly",
    workMode: "plan",
  });
});

it("同目录合并请求，乱序回复和重新探测失败不会串用旧目录", async () => {
  let release!: () => void;
  discover.mockImplementationOnce(async (s) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return catalog(s.provider);
  });
  const preview = (provider: ChatProvider, refresh = false) => call("getOptions", { provider, refresh });
  const a = preview("agy"),
    again = preview("agy");
  expect((await preview("dsh")).models).toEqual([model("dsh")]);
  release();
  for (const result of await Promise.all([a, again, preview("agy")]))
    expect(result.models).toEqual([model("agy")]);
  expect(discover).toHaveBeenCalledTimes(2);
  discover.mockRejectedValueOnce(Error("拒绝访问 token=secret"));
  expect(await preview("agy", true)).toMatchObject({ error: "拒绝访问 token=***", models: [] });
  expect((await preview("dsh")).models).toEqual([model("dsh")]);
  expect((await preview("agy")).models).toEqual([model("agy")]);
  expect(discover).toHaveBeenCalledTimes(4);
});

it("拒绝未经核对的助手、课题和目录，预览不会为无效范围建立主聊天", async () => {
  await expect(call("getOptions", { provider: "other" })).rejects.toThrow("未知 CLI");
  await expect(call("getOptions", { topicId: "other" })).rejects.toThrow();
  await expect(host.call("getOptions", scope, join(dir, "moved"))).rejects.toThrow("目录已变更");
  expect(host.j.db.prepare("SELECT topic FROM bots").all()).toEqual([{ topic: "test" }]);
  expect(discover).not.toHaveBeenCalled();
});

it("一次选择助手、模型和强度，同线路恢复默认保留工作模式，跨线路重置", async () => {
  const choice = { provider: "claude", model: "claude", effort: "high" };
  await call("setOption", { permission: "readOnly", workMode: "plan" });
  await expect(call("setOption", { ...choice, effort: "unknown" })).rejects.toThrow("强度");
  expect((await call("getSnapshot")).session).toMatchObject({ provider: "codex", workMode: "plan" });
  expect(await call("setOption", choice)).toMatchObject({
    ...choice,
    permission: "default",
    workMode: undefined,
  });
  await call("setOption", { workMode: "plan" });
  const reset = { provider: "claude", ...defaults };
  expect(await call("setOption", reset)).toMatchObject({ ...reset, workMode: "plan" });
  const custom = { provider: "codex", model: "shared", profileId: codex };
  await expect(call("setOption", custom)).rejects.toThrow("确认供应商");
  await expect(call("setOption", { ...custom, profileId: claude, confirmRoute: true })).rejects.toThrow(
    "目标模型",
  );
  expect(await call("setOption", { ...custom, confirmRoute: true })).toMatchObject({
    ...custom,
    workMode: undefined,
  });
  expect(await call("setOption", { provider: "codex", ...defaults })).toMatchObject(defaults);
});

it("Codex 与多客户端权限可切换保存，非法值与不支持的权限被拒绝", async () => {
  const permissions = ["default", "autoReview", "fullAccess", "readOnly"];
  expect(await call("getOptions")).toMatchObject({
    provider: "codex",
    permission: "default",
    permissions,
  });
  expect((await call("getOptions", { provider: "claude" })).permissions).toEqual([
    "default",
    "autoReview",
    "fullAccess",
  ]);
  for (const permission of permissions) {
    expect(await call("setOption", { permission })).toMatchObject({ permission });
    expect((await call("getSnapshot")).session.permission).toBe(permission);
  }
  await expect(call("setOption", { permission: "unrestricted" })).rejects.toThrow();
  await expect(call("setOption", { provider: "claude", permission: "readOnly" })).rejects.toThrow();
  expect((await call("getSnapshot")).session).toMatchObject({
    provider: "codex",
    permission: "readOnly",
  });
});

it("仅更改权限不探测模型目录，新供应商和其他助手不继承完全访问", async () => {
  await call("setOption", { model: "shared", profileId: codex, confirmRoute: true });
  discover.mockClear();
  expect(await call("setOption", { permission: "fullAccess" })).toMatchObject({
    model: "shared",
    profileId: codex,
    permission: "fullAccess",
  });
  expect(discover).not.toHaveBeenCalled();
  expect(await call("setOption", defaults)).toMatchObject({ permission: "default" });
  await call("setOption", { permission: "readOnly" });
  expect(await call("setOption", { model: "shared", profileId: codex, confirmRoute: true }))
    .toMatchObject({ permission: "readOnly" });
  await call("setOption", { permission: "fullAccess" });
  expect(await call("setOption", { provider: "claude" })).toMatchObject({
    provider: "claude",
    permission: "default",
  });
  expect(await call("getOptions")).toMatchObject({
    provider: "claude",
    permission: "default",
    permissions: ["default", "autoReview", "fullAccess"],
  });
});

it("已有原生历史时改走独立子会话，显式默认值覆盖 Bot 预设", async () => {
  await call("sendMessage", { text: "原消息", clientOperationId: randomUUID() });
  const before = await call("getSnapshot");
  const choice = { provider: "claude", model: "shared", profileId: claude };
  await expect(call("setOption", { ...choice, confirmRoute: true })).rejects.toThrow("原生历史");
  const child = await call("createSession", choice);
  expect(child).toMatchObject({ ...choice, role: "subchat" });
  expect(child.nativeId).toBeUndefined();
  await call("configureBot", choice);
  expect(await call("createSession", { provider: "claude", ...defaults })).toMatchObject(defaults);
  expect(await call("getSnapshot")).toEqual(before);
});

it("跨助手搜索保留相同模型名的不同服务，并区分预览、选中和换线", async () => {
  const a = await call("getOptions");
  const b = await call("getOptions", { provider: "claude" });
  const current = { provider: "codex" as const, model: "shared", profileId: codex };
  const find = (query: string) => modelChoices(["codex", "claude"], { codex: a, claude: b }, current, query);
  const rows = find(" shared ");
  expect(rows.map(x => x.current)).toEqual([true, false]);
  expect(new Set(rows.map(x => x.key)).size).toBe(2);
  expect(find("CLAUDE 乙 sha")).toEqual([rows[1]]);
  expect(reroutes(current, { ...current, model: "new" })).toBe(false);
  expect(reroutes(current, { ...current, profileId: claude })).toBe(true);
  expect(reroutes(current, { provider: "codex", ...defaults })).toBe(true);
  expect(reroutes(current, { effort: "low" })).toBe(false);
  expect(reroutes(current, { provider: "claude" })).toBe(true);
});

it("大目录将选中项带到首屏，同一路径的重复记录只显示一次", async () => {
  const options = await call("getOptions");
  options.models = Array.from({ length: 2000 }, (_, i) => model("model-" + i));
  options.models.push(model("model-1999"));
  const rows = modelChoices(["codex"], { codex: options }, { provider: "codex", model: "model-1999" }, "");
  expect(rows).toHaveLength(2001);
  expect(rows[0]?.current).toBe(true);
  expect(options.models[0].id).toBe("model-0");
});

it("modelsOnly 跨会话复用同线路模型缓存且 setOption 不重复探测，手动刷新才重读", async () => {
  const child = await call("createSession", { title: "子会话" });
  discover.mockClear();
  const first = await call("getOptions", { provider: "codex", modelsOnly: true });
  expect(first.models.some((m: any) => m.id === "codex")).toBe(true);
  expect(discover).toHaveBeenCalledTimes(1);

  const second = await host.call(
    "getOptions",
    { topicId: scope.topicId, sessionId: child.sessionId, provider: "codex", modelsOnly: true },
    dir,
  );
  expect(second.models.some((m: any) => m.id === "codex")).toBe(true);
  expect(discover).toHaveBeenCalledTimes(1);

  await host.call(
    "setOption",
    { topicId: scope.topicId, sessionId: child.sessionId, provider: "codex", model: "codex", effort: "high" },
    dir,
  );
  expect(discover).toHaveBeenCalledTimes(1);

  await call("getOptions", { provider: "codex", modelsOnly: true, refresh: true });
  expect(discover).toHaveBeenCalledTimes(2);
});
