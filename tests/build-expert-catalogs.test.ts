import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const script = path.resolve("scripts/build-expert-catalogs.mjs");
const zod = pathToFileURL(createRequire(import.meta.url).resolve("zod")).href;
const manifest = {
  schemaVersion: 1, id: "sample", version: "0.1.1", displayName: "Sample", standaloneName: "Sample",
  description: "Example", workspaceDir: "collection", uiIcon: "sample", entry: "./entry.mjs",
  expert: { name: "Sample", description: "Sample", instructions: "./instructions.md" },
  layer1: { title: "Sample", coverage: "test", assetLocation: "collection", bootstrapTool: "sample_guide()",
    tools: ["sample_guide", "sample_note"] },
  cli: { executable: "dashbear-sample", catalog: "./catalog.json" },
};
const command = { command: "view", title: "查看", description: "查看记录", examples: ["dashbear-sample view --id X"],
  flags: [{ name: "--id", required: true, type: "string", description: "编号" }] };
const entry = `
  import z from "${zod}";
  import assert from "node:assert/strict";
  assert(!process.env.DASHBEAR_KERNEL_TOKEN && !process.env.DASHBEAR_EXPERT_PLUGIN);
  assert(process.env.DASHBEAR_HOME === process.env.HOME && process.permission);
  assert(!process.permission.has("fs.write", process.cwd()));
  export const createDashBearPlugin = ({ mode }) => ({
    manifest: ${JSON.stringify(manifest)},
    registerMcpTools() { throw Error("wrong surface"); },
    registerExpertTools(registry, scope) {
      assert.equal(mode, "embedded");
      const add = name => registry.registerTool(name, {
        title: name, description: name, inputSchema: z.object({ id: z.string() })
      }, () => { throw Error("must not invoke"); });
      add("sample_guide");
      if (scope.residentRoot || scope.taskId) add("sample_note");
    }
  });
`;
const help = `
  import assert from "node:assert/strict";
  import path from "node:path";
  const env = process.env;
  assert.deepEqual(process.argv.slice(2), ["--help", "--json"]);
  assert.equal(env.DASHBEAR_EXPERT_PLUGIN, "sample");
  assert(!env.DASHBEAR_KERNEL_TOKEN && env.HOME === env.DASHBEAR_HOME && process.permission);
  assert.equal(env.DASHBEAR_EXPERT_ROOT, process.cwd());
  assert.equal(env.DASHBEAR_EXPERT_RESIDENT_ROOT, path.join(env.DASHBEAR_EXPERT_TOPIC_ROOT, "collection"));
  console.log(JSON.stringify({ catalog: { schemaVersion: 1, commands: [${JSON.stringify(command)}] } }));
`;
let root: string, plugin: string, out: string;
const put = (name: string, value: unknown) => writeFile(path.join(plugin, name),
  typeof value === "string" ? value : JSON.stringify(value));
const build = (...roots: string[]) => spawnSync(process.execPath, [script, "--out", out, ...roots], {
  encoding: "utf8", windowsHide: true, env: { ...process.env, DASHBEAR_KERNEL_TOKEN: "must-not-leak" },
});

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "expert test "));
  plugin = path.join(root, "plugin");
  out = path.join(root, "out");
  await mkdir(plugin);
  await put("dashbear-plugin.json", manifest);
  await put("entry.mjs", entry);
  await put("package.json", { bin: { "dashbear-sample": "./bin.mjs", standalone: "./missing.js" } });
  await put("bin.mjs", help);
  await put("catalog.json", { schemaVersion: 1, commands: [command, { ...command, command: "external-only" }] });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("captures registrations and scoped help with the declared bin, never running a tool", async () => {
  const result = build(plugin);
  expect(result.status, result.stderr).toBe(0);
  const catalog = JSON.parse(await readFile(path.join(out, "sample.json"), "utf8"));
  expect(catalog).toMatchObject({ schemaVersion: 1, pluginId: "sample", pluginVersion: "0.1.1", commands: [command] });
  expect(catalog.tools).toMatchObject([
    { name: "sample_guide", inputSchema: { properties: { id: { type: "string" } } } },
    { name: "sample_note", condition: expect.stringContaining("已绑定任务") },
  ]);
  expect(catalog.tools[0]).not.toHaveProperty("condition");
  const names = ["dashbear-plugin.json", "entry.mjs", "package.json", "catalog.json", "bin.mjs"];
  expect(Object.keys(catalog.files).sort()).toEqual(names.sort());
  for (const file of names)
    expect(catalog.files[file]).toBe(createHash("sha256").update(await readFile(path.join(plugin, file))).digest("hex"));
});

it("never discovers sibling or child plugins, and rejects repeated IDs", () => {
  expect(build().status).not.toBe(0);
  expect(build(root).status).not.toBe(0);
  expect(build(plugin, plugin).stderr).toContain("插件 ID 重复");
  expect(existsSync(out)).toBe(false);
});

it("rejects paths outside the requested build, including a directory link", async () => {
  await put("package.json", { bin: { "dashbear-sample": "../bin.mjs" } });
  expect(build(plugin).stderr).toContain("相对文件路径");
  await mkdir(path.join(root, "other"));
  await writeFile(path.join(root, "other", "entry.mjs"), entry);
  await symlink(path.join(root, "other"), path.join(plugin, "linked"), "junction");
  await put("dashbear-plugin.json", { ...manifest, entry: "./linked/entry.mjs", cli: undefined });
  expect(build(plugin).stderr).toContain("路径越界");
  expect(existsSync(out)).toBe(false);
});

it("does not replace a valid catalog with generic commands if expert help is broken", async () => {
  await mkdir(out);
  const target = path.join(out, "sample.json");
  await writeFile(target, "previous");
  await put("bin.mjs", 'console.log(JSON.stringify({ commands: [{ command: "bad" }] }))');
  expect(build(plugin).stderr).toContain("命令定义无效");
  expect(await readFile(target, "utf8")).toBe("previous");
});
