import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  assertHomeReady, configPath, desktopDir, homeDir, kernelDir, legacyDesktopDir, legacyHomeDir, migratedAlias,
  useLegacyHome, workbenchDir,
} from "../shared/dashbear-home.cjs";
import { defaultConfigPath, loadKernelConfig, resolveKernelConfigPath } from "../src/config.js";
import { discoverPluginClis } from "../src/cli/plugin-dispatch.js";

const desktop = createRequire(import.meta.url)("../desktop/lib/config.cjs");
const { registration } = createRequire(import.meta.url)("../desktop/lib/managed-plugins.cjs");
let root: string, home: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "dashbear-home-"));
  home = path.join(root, ".dashbear");
  for (const name of ["DASHBEAR_HOME", "DASHBEAR_DEV_PROFILE", "DASHBEAR_KERNEL_CONFIG", "DASHBEAR_USER_DATA_DIR", "DASHBEAR_PLUGIN_PATHS"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("HOME", root);
  vi.stubEnv("APPDATA", path.join(root, "roaming"));
  vi.stubEnv("LOCALAPPDATA", path.join(root, "local"));
  vi.stubEnv("XDG_CONFIG_HOME", path.join(root, ".config"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 2 });
});

test("首次配置、内核、桌面与插件 CLI 使用同一用户目录，保留相对插件路径", async () => {
  const config = path.join(home, "research-kernel", "config.json");
  expect(defaultConfigPath()).toBe(config);
  expect(desktop.configPath()).toBe(config);
  expect(desktopDir()).toBe(path.join(home, "desktop"));
  expect(workbenchDir(desktopDir())).toBe(path.join(home, "workbench"));
  expect(await readdir(root)).toEqual([]);
  const init = () => execFileSync(process.execPath, ["scripts/init-local-config.mjs"], { windowsHide: true });
  init();
  const raw = JSON.parse(await readFile(config, "utf8"));
  const plugin = path.join(home, "plugins", "probe");
  await mkdir(plugin, { recursive: true });
  await writeFile(path.join(plugin, "dashbear-plugin.json"), JSON.stringify({ id: "probe", cli: { executable: "probe" } }));
  await writeFile(path.join(plugin, "package.json"), JSON.stringify({ bin: "main.cjs" }));
  await writeFile(path.join(plugin, "main.cjs"), "");
  raw.plugins = { paths: ["../plugins/probe"] };
  await writeFile(config, JSON.stringify(raw));
  init();
  const kernel = await loadKernelConfig();
  const summary = await desktop.getConfigSummary();
  expect(kernel.dataDirectory).toBe(path.dirname(config));
  expect(kernel.databasePath).toBe(path.join(kernelDir(), "kernel.sqlite3"));
  expect(summary.databasePath).toBe(kernel.databasePath);
  expect(summary.traceLogPath).toBe(kernel.traceLogPath);
  expect(summary.plugins.paths).toEqual(kernel.pluginPaths);
  expect(discoverPluginClis()).toMatchObject([{ id: "probe", pluginDir: plugin }]);
  expect(JSON.parse(await readFile(config, "utf8"))).toEqual(raw);
});

test("切换之前保留旧配置、桌面和工作台，提交标记后统一选择新目录", async () => {
  const old = path.join(root, "local", "DashBear");
  const previous = path.join(old, "research-kernel", "config.json");
  await mkdir(path.dirname(previous), { recursive: true });
  await writeFile(previous, "preserved");
  await mkdir(home);
  await writeFile(path.join(home, ".home-v1.json.tmp"), "{}");
  expect(useLegacyHome()).toBe(true);
  expect(homeDir()).toBe(old);
  expect(resolveKernelConfigPath()).toBe(previous);
  expect(desktop.configPath()).toBe(previous);
  expect(desktopDir()).toBe(legacyDesktopDir());
  expect(workbenchDir(desktopDir())).toBe(path.join(legacyDesktopDir(), "workbench"));
  await writeFile(path.join(home, ".home-v1.json"), "{}");
  expect(useLegacyHome()).toBe(false);
  expect(homeDir()).toBe(home);
  expect(resolveKernelConfigPath()).toBe(path.join(home, "research-kernel", "config.json"));
  expect(desktopDir()).toBe(path.join(home, "desktop"));
  expect(await readFile(previous, "utf8")).toBe("preserved");
});

test("空 Electron 目录不阻碍新装，单独存在的桌面历史也不会被跳过", async () => {
  await mkdir(legacyDesktopDir(), { recursive: true });
  expect(homeDir()).toBe(home);
  await mkdir(path.join(legacyDesktopDir(), "workbench"));
  expect(homeDir()).toBe(legacyHomeDir());
  expect(desktopDir()).toBe(legacyDesktopDir());
});

test("仅迁移后保留的原路径可接续托管插件和登录任务，第三方联接仍为手工挂载", async () => {
  const legacy = legacyHomeDir();
  const plugin = path.join(home, "plugins", "probe", "1.0.0");
  const old = path.join(legacy, "plugins", "probe", "1.0.0");
  const oldConfig = path.join(legacy, "research-kernel", "config.json");
  const target = path.join(home, "research-kernel", "config.json");
  await mkdir(plugin, { recursive: true });
  await mkdir(legacy, { recursive: true });
  await mkdir(path.dirname(target));
  await writeFile(target, "{}");
  await symlink(path.dirname(target), path.dirname(oldConfig), "junction");
  await symlink(path.join(home, "plugins"), path.join(legacy, "plugins"), "junction");
  await writeFile(path.join(plugin, "dashbear-plugin.json"), JSON.stringify({
    schemaVersion: 1, id: "probe", version: "1.0.0", displayName: "示例", standaloneName: "Probe",
    description: "Test", workspaceDir: "samples", uiIcon: "probe", entry: "./entry.js",
    layer1: { title: "probe", coverage: "probe", assetLocation: "probe", bootstrapTool: "probe", tools: ["probe"] },
  }));
  const managed = { probe: { version: "1.0.0", sha256: "0".repeat(64) } };
  expect(migratedAlias(oldConfig)).toBe(oldConfig);
  expect(migratedAlias(old)).toBe(old);
  await writeFile(path.join(home, ".home-v1.json"), "{}");
  expect(migratedAlias(oldConfig)).toBe(target);
  expect(migratedAlias(old)).toBe(plugin);
  expect(registration({ paths: [old], managed }, "probe")).toEqual({ current: "1.0.0" });
  const manual = path.join(root, "manual");
  await symlink(plugin, manual, "junction");
  expect(registration({ paths: [manual], managed }, "probe").note).toContain("保留现有挂载");
  expect(registration({ paths: [old] }, "probe").note).toContain("保留现有挂载");
});

test("迁移中暂缓启动日常桌面、内核和登录任务，允许查询、恢复和独立配置", async () => {
  await mkdir(home);
  await writeFile(path.join(home, ".home-pending.json"), "{}");
  expect(homeDir()).toBe(home);
  expect(() => assertHomeReady()).toThrow("迁移");
  for (const location of [home, legacyHomeDir()]) {
    const config = path.join(location, "research-kernel", "config.json");
    expect(() => assertHomeReady(process.env, { config })).toThrow("迁移");
  }
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", path.join(root, "isolated.json"));
  expect(() => assertHomeReady()).not.toThrow();
  expect(() => assertHomeReady(process.env, { desktop: true })).toThrow("迁移");
  vi.stubEnv("DASHBEAR_USER_DATA_DIR", path.join(root, "isolated"));
  expect(() => assertHomeReady(process.env, { desktop: true })).not.toThrow();
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", undefined);
  await writeFile(path.join(home, ".home-v1.json"), "{}");
  expect(() => assertHomeReady()).not.toThrow();
});

test("环境覆盖彼此独立，开发版及自定义 userData 的工作台不进入日常目录", async () => {
  await mkdir(path.join(legacyHomeDir(), "plugins"), { recursive: true });
  expect(useLegacyHome()).toBe(true);
  const custom = path.join(root, "自定义 profile");
  vi.stubEnv("DASHBEAR_HOME", custom);
  expect(homeDir()).toBe(custom);
  expect(desktopDir()).toBe(path.join(custom, "desktop"));
  expect(workbenchDir(desktopDir())).toBe(path.join(custom, "workbench"));
  vi.stubEnv("DASHBEAR_USER_DATA_DIR", path.join(root, "fixture"));
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", path.join(root, "other.json"));
  expect(configPath()).toBe(path.join(root, "other.json"));
  expect(desktop.configPath()).toBe(resolveKernelConfigPath());
  expect(workbenchDir(desktopDir())).toBe(path.join(root, "fixture", "workbench"));
  expect(kernelDir()).toBe(path.join(custom, "research-kernel"));
  const dev = path.join(root, "dev");
  vi.stubEnv("DASHBEAR_DEV_PROFILE", dev);
  expect(homeDir()).toBe(path.join(dev, "DashBear"));
  expect(workbenchDir(desktopDir())).toBe(path.join(dev, "desktop", "workbench"));
});
