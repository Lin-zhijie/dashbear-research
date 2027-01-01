import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Use an isolated installation, a real local archive, and an unrelated caller config.
// No npm, user profile, external URL, or running kernel is involved.
describe("官方插件选装", () => {
  let root: string, source: string, installed: string, config: string;
  let env: NodeJS.ProcessEnv;
  const id = "sample";
  const version = "1.2.3";
  const manifest = {
    schemaVersion: 1, id, version, displayName: "示例", standaloneName: "Sample",
    description: "Test", workspaceDir: "samples", uiIcon: id, entry: "./entry.js",
    installer: "./scripts/setup.mjs",
    layer1: { title: id, coverage: id, assetLocation: id, bootstrapTool: id, tools: [id] },
  };
  const original = { callers: [{ token: "test" }], other: 42, plugins: { paths: ["../other"], enabled: [], extra: 5 } };
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8" });
  const install = (...args: string[]) => run("scripts/install-plugin.mjs", id, ...args);
  const read = async () => JSON.parse(await readFile(config, "utf8"));

  async function pack() {
    const archive = path.join(root, "package.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", source, "package.json", "dashbear-plugin.json", "entry.js", "scripts"]);
    const sha256 = createHash("sha256").update(await readFile(archive)).digest("hex");
    await writeFile(path.join(root, "distribution/official-plugins.v1.json"), JSON.stringify({
      schemaVersion: 1, plugins: [{ id, version, displayName: "示例", manifestSchema: 1, source: "package.tar.gz", sha256 }],
    }));
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "DashBear 选装 "));
    source = path.join(root, "source");
    config = path.join(root, "profile", "config.json");
    installed = path.join(root, ".dashbear/plugins", id, version);
    env = {
      ...process.env, LOCALAPPDATA: root, USERPROFILE: root, HOME: root, DASHBEAR_HOME: path.join(root, ".dashbear"),
      DASHBEAR_KERNEL_CONFIG: config, DASHBEAR_NODE_EXE: process.execPath,
    };
    for (const name of ["scripts", "desktop/lib", "distribution", "shared", "packages/user-data", "source/scripts", "profile"]) {
      await mkdir(path.join(root, name), { recursive: true });
    }
    for (const name of ["scripts/official-plugins.mjs", "scripts/install-plugin.mjs", "desktop/lib/config.cjs",
      "desktop/lib/plugin-install.cjs", "shared/plugin-discovery.cjs", "shared/dashbear-home.cjs", "packages/user-data/index.cjs"]) {
      await copyFile(name, path.join(root, name));
    }
    await writeFile(config, JSON.stringify(original));
    await writeFile(path.join(source, "entry.js"), "// fixture");
    await writeFile(path.join(source, "package.json"), JSON.stringify({ name: "dashbear-plugin-" + id, version }));
    await writeFile(path.join(source, "dashbear-plugin.json"), JSON.stringify(manifest));
    await writeFile(path.join(source, "scripts/setup.mjs"),
      "if(process.argv[2] !== '--embedded' || process.argv[3] !== '--no-shortcuts') process.exit(9);");
    await pack();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 2 });
  });

  it("无终端默认跳过，命令只选择明确指定的插件", async () => {
    const selection = run("--input-type=module", "-e",
      "import {selectPlugins} from './scripts/official-plugins.mjs';" +
      "for (const args of [['--select-plugins'],['--plugins=none'],['--plugins=sample']])" +
      "console.log((await selectPlugins(args)).length);");
    expect(selection.stdout.trim().split(/\r?\n/)).toEqual(["0", "0", "1"]);
    expect(run("scripts/install-plugin.mjs", "unknown").status).not.toBe(0);
    expect(await read()).toEqual(original);
  });

  it("逐个登记精确目录，保留相对路径、未知字段和白名单语义，重复安装不重复写入", async () => {
    const first = install();
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(install("--source=" + path.join(root, "package.tar.gz")).status).toBe(0);
    expect(await read()).toEqual({
      ...original, plugins: { ...original.plugins, paths: ["../other", installed], enabled: [id] },
    });
    await writeFile(path.join(installed, "entry.js"), "// user edit");
    expect(install().status).not.toBe(0);
    expect(await readFile(path.join(installed, "entry.js"), "utf8")).toEqual("// user edit");
  });

  it("支持官方清单提供的 HTTPS 包地址，只下载所选插件", async () => {
    const file = path.join(root, "distribution/official-plugins.v1.json");
    const catalog = JSON.parse(await readFile(file, "utf8"));
    catalog.plugins[0].source = "https://plugins.example.invalid/sample.tar.gz";
    await writeFile(file, JSON.stringify(catalog));
    const result = run("--input-type=module", "-e",
      "import {readFile} from 'node:fs/promises';" +
      "globalThis.fetch=async url=>{if(url!=='https://plugins.example.invalid/sample.tar.gz')throw Error(url);" +
      "return new Response(await readFile('package.tar.gz'))};" +
      "process.argv=[process.execPath,'install-plugin.mjs','sample'];" +
      "await import('./scripts/install-plugin.mjs');");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect((await read()).plugins.paths).toEqual(["../other", installed]);
  });

  it("未配置 enabled 时保留默认启用行为", async () => {
    await writeFile(config, JSON.stringify({ callers: original.callers }));
    expect(install().status).toBe(0);
    expect((await read()).plugins).toEqual({ paths: [installed] });
  });

  it("拒绝同一 ID 从另一目录挂载，包含集合路径", async () => {
    await mkdir(path.join(root, "other/sample"), { recursive: true });
    await writeFile(path.join(root, "other/sample/dashbear-plugin.json"), JSON.stringify(manifest));
    expect(install().stderr).toContain("其他目录");
    expect(await read()).toEqual(original);
  });

  it("摘要、版本、安装任一失败均不登记", async () => {
    expect(install("--source=" + config).stderr).toContain("SHA-256");
    await writeFile(path.join(source, "dashbear-plugin.json"), JSON.stringify({ ...manifest, version: "8.0.0" }));
    await pack();
    expect(install().stderr).toContain("版本");
    await writeFile(path.join(source, "dashbear-plugin.json"), JSON.stringify(manifest));
    await writeFile(path.join(source, "scripts/setup.mjs"), "process.exit(9)");
    await pack();
    expect(install().stderr).toContain("退出 9");
    expect(await read()).toEqual(original);
    await expect(readFile(path.join(installed, "entry.js"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
