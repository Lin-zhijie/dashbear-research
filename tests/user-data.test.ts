import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { canImportLegacy, guidancePath, homeDir, pluginDataDir, tempDir } from "../packages/user-data/index.cjs";
import { homeDir as kernelHome } from "../shared/dashbear-home.cjs";

const load = createRequire(import.meta.url);
const { migrateProfiles, updaterCache } = load("../scripts/home/compat.cjs");
const { configureCache } = load("../desktop/lib/windows-update.cjs");
let root: string, home: string, env: NodeJS.ProcessEnv, old: string, cache: string;
function put(file: string, text = "placeholder") {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dashbear-paths-"));
  home = join(root, ".dashbear");
  env = { HOME: root, USERPROFILE: root, APPDATA: join(root, "roaming"), LOCALAPPDATA: join(root, "local") };
  old = join(root, "roaming", "dashbear-research-kernel");
  cache = join(root, "local", "dashbear-research-kernel-updater");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

test("用户目录解析无副作用，插件数据、偏好、临时目录跟随自定义和开发环境", () => {
  expect(homeDir(env)).toBe(home);
  expect(kernelHome(env)).toBe(home);
  expect(canImportLegacy(env)).toBe(true);
  expect(pluginDataDir("a-1", env)).toBe(join(home, "plugin-data", "a-1"));
  expect(guidancePath("sample", { flat: true }, env)).toBe(join(home, "sample-guidance-overrides.json"));
  expect(existsSync(home)).toBe(false);
  expect(() => pluginDataDir("../etc", env)).toThrow();
  env.DASHBEAR_HOME = join(root, "custom root");
  expect(canImportLegacy(env)).toBe(false);
  expect(guidancePath("a", {}, env)).toBe(join(env.DASHBEAR_HOME, "guidance-overrides", "a.json"));
  env.DASHBEAR_A_GUIDANCE_OVERRIDES_PATH = join(root, "own.json");
  expect(guidancePath("a", {}, env)).toBe(env.DASHBEAR_A_GUIDANCE_OVERRIDES_PATH);
  expect(tempDir(env)).toBe(join(env.DASHBEAR_HOME, "tmp"));
  env.DASHBEAR_DEV_PROFILE = join(root, "dev");
  expect(tempDir(env)).toBe(join(root, "dev", "DashBear", "tmp"));
  expect(homeDir(env)).toBe(kernelHome(env));
  expect(canImportLegacy(env)).toBe(false);
  expect(existsSync(home)).toBe(false);
});

test("旧内核继续使用原布局，已有用户偏好不会改读旧内核目录", () => {
  put(join(root, "local", "DashBear", "research-kernel", "config.json"));
  expect(kernelHome(env)).toBe(join(root, "local", "DashBear"));
  expect(homeDir(env)).toBe(home);
  expect(() => migrateProfiles(env, true)).toThrow();
  mkdirSync(home);
  symlinkSync(root, join(home, "tmp"), "junction");
  expect(() => tempDir(env)).toThrow();
});

test("旧 Electron 与更新缓存同卷切换，历史登录不覆盖当前登录，能重复运行", () => {
  put(join(old, "Preferences"));
  put(join(old, "Network", "Cookies"), "old");
  put(join(home, "desktop", "Network", "Cookies"), "new");
  put(join(cache, "installer.exe"));
  const plan = migrateProfiles(env);
  expect(plan.desktop).toBe("ready");
  expect(existsSync(plan.target)).toBe(false);
  expect(migrateProfiles(env, true)).toMatchObject({ desktop: "linked", updater: "linked" });
  expect(migrateProfiles(env, true)).toMatchObject({ desktop: "linked", updater: "linked" });
  expect(realpathSync(cache)).toBe(realpathSync(join(home, "cache", "dashbear-research-kernel-updater")));
  expect(realpathSync(old)).toBe(realpathSync(join(home, "backups", "dashbear-research-kernel")));
  expect(readFileSync(join(old, "Network", "Cookies"), "utf8")).toBe("old");
  expect(readFileSync(join(home, "desktop", "Network", "Cookies"), "utf8")).toBe("new");
});

test("只有旧资料时沿用旧账户，锁定时不动原件", () => {
  put(join(old, "Preferences"));
  put(join(old, "lockfile"));
  expect(() => migrateProfiles(env, true)).toThrow(/退出/);
  rmSync(join(old, "lockfile"));
  expect(migrateProfiles(env, true).target).toBe(join(home, "desktop"));
  expect(migrateProfiles(env, true).desktop).toBe("linked");
  expect(realpathSync(old)).toBe(realpathSync(join(home, "desktop")));
});

test("冲突或自定义配置不接管另一套资料，下载仍使用当前用户缓存", () => {
  put(join(old, "Preferences"));
  put(join(cache, "installer.exe"));
  put(join(home, "cache", "dashbear-research-kernel-updater", "pending", "fixture"));
  expect(() => migrateProfiles(env, true)).toThrow(/冲突/);
  expect(existsSync(join(home, "desktop"))).toBe(false);
  env.DASHBEAR_HOME = join(root, "custom");
  expect(updaterCache(env, true)).toBe("isolated");
  expect(() => migrateProfiles(env, true)).toThrow();
  const updater = { app: { get baseCachePath() { return root; } } };
  configureCache(updater, env);
  expect(updater.app.baseCachePath).toBe(join(root, "custom", "cache"));
});
