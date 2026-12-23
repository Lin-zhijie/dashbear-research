import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";

const load = createRequire(import.meta.url);
const { developmentEnvironment, prepareDevelopment } = load("../scripts/development.cjs");
const { validateDevelopmentConfig } = load("../shared/development.cjs");
const { inspectEndpoint, runtimePaths } = load("../desktop/lib/kernel-runtime.cjs");
const { ensurePersistentToken } = load("../desktop/lib/agent-token-env.cjs");
const { ensurePluginStandaloneRunning } = load("../desktop/lib/plugins.cjs");
let dir: string;
let parent: NodeJS.ProcessEnv;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "dashbear-dev-test-"));
  parent = { ...process.env, LOCALAPPDATA: dir, DASHBEAR_KERNEL_TOKEN: "daily", DASHBEAR_KERNEL_CONFIG: path.join(dir, "normal.json"),
    DASHBEAR_KERNEL_URL: "http://127.0.0.1:37621/mcp", DASHBEAR_KERNEL_TASK_RUNNER: "1", CODEX_HOME: dir,
    OPENCODE_CONFIG_DIR: dir, HERDR_SESSION: "other", CLAUDE_CONFIG_DIR: dir, NODE_OPTIONS: "--invalid" };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

test("同一检出复用开发身份，其他检出分开，日常环境和令牌保持原样", async () => {
  await writeFile(parent.DASHBEAR_KERNEL_CONFIG!, "untouched");
  const { env, raw } = await prepareDevelopment(parent);
  const again = await prepareDevelopment(parent);
  expect(again.env).toEqual(env);
  expect(again.raw).toEqual(raw);
  expect(developmentEnvironment(dir, parent).DASHBEAR_DEV_PROFILE).not.toBe(env.DASHBEAR_DEV_PROFILE);
  expect(env.LOCALAPPDATA).toBe(env.DASHBEAR_DEV_PROFILE);
  expect(env.DASHBEAR_KERNEL_URL).toBe("http://127.0.0.1:" + raw.port + "/mcp");
  expect(raw.port).not.toBe(37621);
  for (const key of ["HOME", "APPDATA", "TEMP", "USERPROFILE", "XDG_CONFIG_HOME", "DASHBEAR_USER_DATA_DIR", "DASHBEAR_KERNEL_CONFIG"]) {
    expect(env[key].startsWith(env.LOCALAPPDATA + path.sep)).toBe(true);
  }
  for (const key of ["NODE_OPTIONS", "HERDR_SESSION", "CODEX_HOME", "OPENCODE_CONFIG_DIR", "CLAUDE_CONFIG_DIR", "DASHBEAR_KERNEL_TOKEN", "DASHBEAR_KERNEL_TASK_RUNNER"]) {
    expect(env[key]).toBeUndefined();
  }
  expect(await readFile(parent.DASHBEAR_KERNEL_CONFIG!, "utf8")).toBe("untouched");
  expect(parent.DASHBEAR_KERNEL_TOKEN).toBe("daily");
  await expect(prepareDevelopment(parent, "cli")).rejects.toThrow("开发内核未运行");
});

test("外部数据库、日志、用户目录、计划任务或日常端口不会被开发配置采用", async () => {
  const { env, raw } = await prepareDevelopment(parent);
  for (const override of [{ databasePath: dir }, { traceLogPath: dir }, { port: 37621 }, { runtime: { mode: "windows-task" } }]) {
    expect(() => validateDevelopmentConfig(env.LOCALAPPDATA, env.DASHBEAR_KERNEL_CONFIG, { ...raw, ...override }, env)).toThrow("开发配置");
  }
  expect(() => validateDevelopmentConfig(env.LOCALAPPDATA, env.DASHBEAR_KERNEL_CONFIG, raw, { ...env, APPDATA: dir })).toThrow("APPDATA");
  vi.stubEnv("DASHBEAR_DEV_PROFILE", env.LOCALAPPDATA);
  await expect(ensurePersistentToken("fake")).rejects.toThrow("系统用户令牌");
  await expect(ensurePluginStandaloneRunning("literature")).rejects.toThrow("嵌入式");
});

test("拒绝透过目录链接把开发配置写入其他目录", async () => {
  const { DASHBEAR_DEV_PROFILE: root } = developmentEnvironment(process.cwd(), parent);
  const outside = path.join(dir, "daily");
  await mkdir(outside);
  await mkdir(root, { recursive: true });
  await symlink(outside, path.join(root, "DashBear"), "junction");
  await expect(prepareDevelopment(parent)).rejects.toThrow("不能是链接");
  await expect(readFile(path.join(outside, "research-kernel/config.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("端口被陌生服务占用时，不发认证、不接管、不停止", async () => {
  const { env, raw } = await prepareDevelopment(parent);
  const file = env.DASHBEAR_KERNEL_CONFIG;
  let bytes = 0;
  const server = createServer(socket => socket.on("data", data => { bytes += data.length; socket.end(); }));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(raw.port, raw.host, resolve));
  try {
    await expect(prepareDevelopment(parent)).rejects.toThrow("已被占用");
    await expect(prepareDevelopment(parent, "cli")).rejects.toThrow("已被占用");
    vi.stubEnv("DASHBEAR_DEV_PROFILE", env.LOCALAPPDATA);
    const status = await inspectEndpoint({ ...raw, configPath: file, endpoint: env.DASHBEAR_KERNEL_URL });
    expect(status).toMatchObject({ open: true, healthy: false });
    expect(bytes).toBe(0);
    expect(server.listening).toBe(true);
    await expect(readFile(runtimePaths(file).stopped)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
