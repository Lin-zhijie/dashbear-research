import { afterEach, beforeEach, expect, test } from "vitest";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "smol-toml";

const req = createRequire(import.meta.url);
const { prepareCodexHome, codexProfile, isolateCodex } = req("../desktop/lib/chat/codex-home.cjs");
const { officialRoute, loginCodex } = req("../desktop/lib/chat/codex-login.cjs");
const { routeKey } = req("../desktop/lib/chat/codex-recovery.cjs");
const { RpcAdapter } = req("../desktop/lib/chat/rpc-adapter.cjs");
const { desktopDir, workbenchDir } = req("../shared/dashbear-home.cjs");
let root: string, sourceHome: string, targetHome: string, env: Record<string, string>;
const join = path.join;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codex-home-"));
  sourceHome = join(root, "external");
  targetHome = join(root, ".dashbear", "agents", "codex-home");
  mkdirSync(sourceHome);
  env = { HOME: root, USERPROFILE: root, APPDATA: join(root, "roaming"), LOCALAPPDATA: join(root, "local"),
    CODEX_HOME: sourceHome, CODEX_SQLITE_HOME: join(root, "external-store") };
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

test("独立配置跟随日常偏好与模型设置，原文件、登录、旧会话与数据库不共享", () => {
  const config = 'model = "custom"' + '\nsqlite_home="external-store"\nlog_dir="external-log"\n' +
    'model_catalog_json="catalog.json"\n[profiles.pro]\nsqlite_home="elsewhere"\n' +
    '[mcp_servers.dashbear-research]\nurl="private"\n[profiles.pro.mcp_servers.other]\ncommand="test"\n' +
    '[model_providers.custom]\nname="custom"\nbase_url="http://127.0.0.1:2222"';
  writeFileSync(join(sourceHome, "config.toml"), config);
  writeFileSync(join(sourceHome, "AGENTS.md"), "hello");
  for (const file of ["auth.json", "history.jsonl", "state_5.sqlite", "session_index.jsonl"])
    writeFileSync(join(sourceHome, file), "private");
  mkdirSync(join(sourceHome, "sessions"));
  prepareCodexHome({ sourceHome, targetHome });
  const read = () => parse(readFileSync(join(targetHome, "config.toml"), "utf8"));
  expect(read()).not.toHaveProperty("mcp_servers");
  expect(read()).not.toHaveProperty("profiles.pro.mcp_servers");
  expect(read()).toMatchObject({
    model: "custom", model_catalog_json: join(sourceHome, "catalog.json"),
    cli_auth_credentials_store: "ephemeral", model_providers: { custom: { name: "custom" } },
  });
  expect(read()).not.toHaveProperty("sqlite_home");
  expect(read()).not.toHaveProperty("profiles.pro.sqlite_home");
  expect(read()).not.toHaveProperty("log_dir");
  expect(readFileSync(join(sourceHome, "config.toml"), "utf8")).toBe(config);
  expect(readFileSync(join(targetHome, "AGENTS.md"), "utf8")).toBe("hello");
  for (const file of ["sessions", "auth.json", "history.jsonl", "state_5.sqlite", "session_index.jsonl"])
    expect(existsSync(join(targetHome, file))).toBe(false);
  writeFileSync(join(targetHome, "history.jsonl"), "internal");
  writeFileSync(join(sourceHome, "AGENTS.md"), "second");
  prepareCodexHome({ sourceHome, targetHome });
  expect(readFileSync(join(targetHome, "AGENTS.md"), "utf8")).toBe("second");
  expect(readFileSync(join(sourceHome, "history.jsonl"), "utf8")).toBe("private");
  expect(readFileSync(join(targetHome, "history.jsonl"), "utf8")).toBe("internal");
});

test("拒绝嵌套目录与回指日常数据的目录链接", () => {
  expect(() => prepareCodexHome({ sourceHome, targetHome: sourceHome })).toThrow(/重叠/);
  expect(() => prepareCodexHome({ sourceHome, targetHome: join(sourceHome, "nested") })).toThrow(/重叠/);
  mkdirSync(targetHome, { recursive: true });
  symlinkSync(sourceHome, join(targetHome, "sessions"), "junction");
  expect(() => prepareCodexHome({ sourceHome, targetHome })).toThrow(/链接/);
});

test("旧工作台保持原启动方式，开发与临时工作台各有独立目录", () => {
  const custom = join(root, "smoke");
  expect(codexProfile(custom, env).targetHome).toBe(join(custom, "agents", "codex-home"));
  expect(codexProfile(custom, { ...env, DASHBEAR_SMOKE_AGENT_HOME: custom }).sourceHome)
    .toBe(join(custom, ".codex"));
  const dev = { ...env, DASHBEAR_DEV_PROFILE: join(root, "dev") };
  expect(codexProfile(workbenchDir(desktopDir(dev), dev), dev).targetHome)
    .toBe(join(root, "dev", "DashBear", "agents", "codex-home"));
  const legacy = join(root, "local", "DashBear", "research-kernel");
  mkdirSync(legacy, { recursive: true });
  const spec = { env: { ...env }, args: [] };
  isolateCodex(spec, workbenchDir(desktopDir(env), env));
  expect(spec).toEqual({ env, args: [] });
  expect(existsSync(targetHome)).toBe(false);
});

test("接续仍按原登录目录、原服务与提供商核对，启动与探测只用独立目录", async () => {
  const dir = workbenchDir(desktopDir(env), env);
  const spec: any = { env: { ...env }, args: [] };
  const old = routeKey({}, spec);
  isolateCodex(spec, dir);
  expect(spec.env).toMatchObject({ CODEX_HOME: targetHome, CODEX_SQLITE_HOME: targetHome });
  expect(spec.prefix).toContain("sqlite_home=" + JSON.stringify(targetHome));
  expect(routeKey({}, spec)).toBe(old);
  expect(routeKey({}, spec, { model_provider: "custom" })).not.toBe(old);
  expect(routeKey({}, { ...spec, codexProfile: { sourceHome: root } })).not.toBe(old);
  const calls: string[] = [];
  const conn = { notify() {}, async call(method: string) {
    calls.push(method);
    if (method === "initialize") return { codexHome: targetHome };
    if (method === "config/read") return { config: { model_provider: "custom",
      cli_auth_credentials_store: "ephemeral", sqlite_home: targetHome } };
    return { data: [] };
  }};
  const adapter = new RpcAdapter({ provider: "codex", discovery: true, cwd: root }, dir,
    () => {}, () => {}, () => conn, async () => spec);
  await adapter.discover();
  expect(calls).toContain("model/list");
  expect(calls).not.toContain("account/login/start");
  expect(calls).not.toContain("thread/start");
});

test("非官方服务、自定义模型与临时配置覆盖不接收日常 Codex 登录", async () => {
  expect(officialRoute({ chatgpt_base_url: "https://chatgpt.com/backend-api/" }, {})).toBe(true);
  expect(officialRoute({}, { OPENAI_BASE_URL: "https://example.com" })).toBe(false);
  for (const config of [
    { model_provider: "local" }, { openai_base_url: "https://example.com" },
    { profile: "local", profiles: { local: { model_provider: "external" } } },
    { chatgpt_base_url: "https://chatgpt.com.example.com" }, { model_providers: { openai: {} } },
  ]) {
    expect(officialRoute(config, env)).toBe(false);
    expect(await loginCodex({ env, codexProfile: { sourceHome, targetHome } }, null,
      { ...config, cli_auth_credentials_store: "ephemeral", sqlite_home: targetHome })).toBeUndefined();
  }
});

test("不把自定义命令视作可信登录端，不接受意外的 SQLite 目录", async () => {
  const spec = { env, file: process.execPath, codexProfile: { sourceHome, targetHome, store: "file" } };
  writeFileSync(join(sourceHome, "auth.json"), "{}");
  const config = { sqlite_home: targetHome, cli_auth_credentials_store: "ephemeral" };
  await expect(loginCodex(spec, null, config)).rejects.toThrow(/官方 CLI/);
  await expect(loginCodex(spec, null, { ...config, sqlite_home: sourceHome })).rejects.toThrow(/独立数据库/);
});
