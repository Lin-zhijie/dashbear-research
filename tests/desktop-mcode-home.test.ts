import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createRequire } from "node:module";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = createRequire(import.meta.url);
const { mcodePaths, mcodeEnvironment } = load("../desktop/lib/chat/mcode-home.cjs");
const transport = load("../desktop/lib/chat/transport.cjs");
const rpc: { runMemoryRpc(request: { spec: { env: NodeJS.ProcessEnv } }): Promise<string> } =
  load("../desktop/lib/chat/memory-rpc.cjs");
const { runMemoryCli } = load("../desktop/lib/chat/memory-cli.cjs");
let root: string, home: string, workbench: string, target: string, source: string, env: Record<string, string>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dashbear-mcode-"));
  home = join(root, "DashBear");
  workbench = join(home, "workbench");
  target = join(home, "agents", "mcode-home");
  source = join(root, ".minimax");
  env = { HOME: root, USERPROFILE: root, DASHBEAR_HOME: home };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

test("日常、开发、专用桌面和临时工作台各自持有 MiniMax 数据", () => {
  expect(mcodePaths(workbench, env)).toMatchObject({ source, target, workbench });
  const dev = join(root, "dev"), custom = join(root, "custom"), scratch = join(root, "scratch");
  expect(mcodePaths(join(dev, "desktop", "workbench"), { ...env, DASHBEAR_DEV_PROFILE: dev }).target)
    .toBe(join(dev, "DashBear", "agents", "mcode-home"));
  expect(mcodePaths(join(custom, "workbench"), { ...env, DASHBEAR_USER_DATA_DIR: custom }).target)
    .toBe(join(custom, "agents", "mcode-home"));
  expect(mcodePaths(scratch, env).target).toBe(join(scratch, "agents", "mcode-home"));
  expect(existsSync(home)).toBe(false);
});

test("识别外部配置名与旧目录变量，拒绝歧义路径", () => {
  const profile = { ...env, MINIMAX_PROFILE: "lab" };
  expect(mcodePaths(workbench, profile).source).toBe(join(root, ".minimax-lab"));
  const legacy = { ...profile, MAVIS_DATA_DIR: join(root, "legacy") };
  expect(mcodePaths(workbench, legacy).source).toBe(legacy.MAVIS_DATA_DIR);
  expect(mcodePaths(workbench, { ...legacy, MINIMAX_DATA_DIR: source }).source).toBe(source);
  expect(() => mcodeEnvironment(workbench, { ...env, MINIMAX_DATA_DIR: "./external" })).toThrow("绝对路径");
  expect(() => mcodeEnvironment(workbench, { ...env, MINIMAX_PROFILE: "../external" })).toThrow("配置名称");
});

test("首次启动不复制日常登录或历史，再次启动保留独立目录内的状态", () => {
  mkdirSync(join(source, "auth"), { recursive: true });
  mkdirSync(join(source, "v2", "sqlite"), { recursive: true });
  writeFileSync(join(source, "auth", "token"), "external");
  writeFileSync(join(source, "v2", "sqlite", "runtime-state.sqlite"), "history");
  mcodeEnvironment(workbench, env);
  expect(readdirSync(target)).toEqual([]);
  mkdirSync(join(target, "auth"));
  writeFileSync(join(target, "auth", "token"), "internal");
  mcodeEnvironment(workbench, env);
  expect(readFileSync(join(target, "auth", "token"), "utf8")).toBe("internal");
  expect(readFileSync(join(source, "auth", "token"), "utf8")).toBe("external");
  expect(readFileSync(join(source, "v2", "sqlite", "runtime-state.sqlite"), "utf8")).toBe("history");
});

test("目录重叠或有未完成的导入时不创建独立目录", () => {
  for (const dir of [home, target, join(target, "nested")])
    expect(() => mcodeEnvironment(workbench, { ...env, MINIMAX_DATA_DIR: dir })).toThrow("重叠");
  mkdirSync(target + ".importing", { recursive: true });
  expect(() => mcodeEnvironment(workbench, env)).toThrow("迁移");
  expect(existsSync(target)).toBe(false);
});

test("拒绝经目录链接共享登录或经硬链接共享数据库", () => {
  mkdirSync(source);
  mkdirSync(target, { recursive: true });
  symlinkSync(source, join(target, "auth"), "junction");
  expect(() => mcodeEnvironment(workbench, env)).toThrow("链接");
  const scratch = join(root, "scratch");
  const sqlite = join(scratch, "agents", "mcode-home", "v2", "sqlite");
  mkdirSync(sqlite, { recursive: true });
  writeFileSync(join(source, "db"), "external");
  linkSync(join(source, "db"), join(sqlite, "runtime-state.sqlite"));
  expect(() => mcodeEnvironment(scratch, env)).toThrow("链接");
});

const task = { provider: "mcode", kind: "tidy", items: [] };
test("聊天和记忆任务共用独立目录，清除子进程的外部配置名，保留父进程设置", async () => {
  const file = join(root, process.platform === "win32" ? "mcode.exe" : "mcode");
  writeFileSync(file, "", { mode: 0o700 });
  mkdirSync(workbench, { recursive: true });
  writeFileSync(join(workbench, "tools.json"), JSON.stringify({ mcode: file }));
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const key of ["DASHBEAR_USER_DATA_DIR", "DASHBEAR_DEV_PROFILE", "DASHBEAR_SMOKE_AGENT_HOME"])
    vi.stubEnv(key, undefined);
  vi.stubEnv("MINIMAX_PROFILE", "lab");
  vi.stubEnv("MINIMAX_DATA_DIR", source);
  vi.stubEnv("MAVIS_DATA_DIR", join(root, "legacy"));
  const launch = await transport.invocation("mcode", workbench);
  expect(launch.file).toBe(file);
  const run = vi.spyOn(rpc, "runMemoryRpc").mockResolvedValue('{"changes":[]}');
  await expect(runMemoryCli({ ...task, dir: workbench })).resolves.toEqual([]);
  for (const child of [launch.env, run.mock.calls[0]![0].spec.env]) {
    expect(child).toMatchObject({ MINIMAX_DATA_DIR: target, MAVIS_DATA_DIR: target });
    expect(child.MINIMAX_PROFILE).toBeUndefined();
  }
  expect(process.env.MINIMAX_PROFILE).toBe("lab");
  expect(process.env.MINIMAX_DATA_DIR).toBe(source);
  expect(existsSync(source)).toBe(false);
});

test("记忆任务拿不到可信的绝对路径时不回退到日常目录", async () => {
  vi.stubEnv("MINIMAX_DATA_DIR", source);
  const run = vi.spyOn(rpc, "runMemoryRpc").mockResolvedValue('{"changes":[]}');
  const launch = vi.spyOn(transport, "invocation");
  for (const dir of [undefined, "relative"]) {
    launch.mockResolvedValue({ file: "stub", env: { MINIMAX_DATA_DIR: dir } });
    await expect(runMemoryCli({ ...task, dir: workbench })).rejects.toMatchObject({
      memoryHint: expect.stringContaining("独立目录"),
    });
  }
  expect(run).not.toHaveBeenCalled();
});
