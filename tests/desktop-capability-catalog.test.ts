import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { commands } from "../src/cli/commands.js";
import { agentNames } from "../src/protocol/core-commands.js";

const load = createRequire(import.meta.url);
const { Roles } = load("../desktop/lib/chat/roles.cjs");
const { capabilityCatalog } = load("../desktop/lib/chat/capability-catalog.cjs");
const { collaborationTools } = load("../desktop/lib/chat/role-tools.cjs");
const { common } = load("../desktop/lib/chat/bot-context.cjs");

let root: string, dir: string, host: any;
const read = (roleId: string, app = root) => capabilityCatalog(host, { roleId }, app);
const rows = (data: any, type?: string) =>
  data.groups.flatMap((g: any) => !type || g.type === type ? g.items : []);
const names = (data: any, type?: string): string[] => rows(data, type).map((t: any) => t.name);
const json = (path: string, data: unknown) => fs.writeFile(path, JSON.stringify(data));

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "dashbear-catalog-"));
  execFileSync(process.execPath, ["--import", "tsx", "scripts/build-cli.mjs", join(root, "dist/cli/dashbear.cjs")]);
});
beforeEach(async () => {
  dir = await fs.mkdtemp(join(root, "isolated-"));
  host = { roles: new Roles({ db: { exec() {} } }) };
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("预览不能发请求"); }));
});
afterEach(() => {
  try { expect(fetch).not.toHaveBeenCalled(); }
  finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
});
afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

async function plugin(id = "probe") {
  const pluginDir = join(dir, id);
  const executable = "dashbear-" + id;
  const guide = id + "_guide";
  const manifest = {
    id, version: "0.1.1", entry: "./never.mjs", displayName: "同名工作台", workspaceDir: "assets",
    layer1: { title: "启动指导", coverage: "材料检查", bootstrapTool: guide + "()", tools: [guide, "annotate"] },
    expert: { name: "同名专家", description: "处理材料", instructions: "./manual.md" },
    cli: { executable, catalog: "./dist/cli/catalog.json" },
  };
  const source = { ready: true, loaded: true, manifest, pluginDir };
  const inputSchema = { type: "object", properties: { key: { type: "string" } }, required: ["key"] };
  const flag = { name: "--key", type: "string", description: "材料编号", required: true };
  const command = {
    command: "item read", title: "阅读", description: "限定本课题",
    examples: [executable + " item read --key example"], flags: [
      { ...flag, privatePath: dir }, { ...flag, name: "--path", required: false, requiredWhen: "未绑定目录" },
    ],
  };
  const catalog = {
    schemaVersion: 1, pluginId: id, pluginVersion: manifest.version,
    tools: [
      { name: guide, description: "读取" + id, inputSchema, token: "private-token" },
      { name: "annotate", description: "批注", inputSchema, condition: "仅已绑定材料时提供。" },
    ],
    commands: [command],
  };
  const file = join(pluginDir, "dist/cli/expert.json");
  const marker = join(pluginDir, "executed");
  await fs.mkdir(join(pluginDir, "dist/cli"), { recursive: true });
  await fs.writeFile(join(pluginDir, "manual.md"), "私有角色手册");
  await fs.writeFile(join(pluginDir, manifest.entry),
    "import fs from 'node:fs'; fs.writeFileSync(" + JSON.stringify(marker) + ", 'bad');");
  await json(join(pluginDir, "dashbear-plugin.json"), manifest);
  await json(join(pluginDir, manifest.cli.catalog), {
    schemaVersion: 1, commands: [{ ...command, command: "external", description: "公开完整目录" }],
  });
  await json(file, catalog);
  return { source, catalog, file, marker, flag };
}

it("uses the shipped operation and command definitions, preserving both directions of handoff", async () => {
  const all = await read("@all");
  expect(all.notices).toEqual([]);
  expect(await read("general")).toEqual(all);
  expect(names(all, "平台内置")).toEqual(["dashbear-html", "link.href", "dashbear_open_pane"]);
  const [interactive, links, pane] = rows(all, "平台内置");
  for (const row of [interactive, links]) expect(common).toContain(row.text);
  expect(links.text).toContain(pane.name);
  expect(pane.inputSchema).toMatchObject({ required: ["href"], additionalProperties: false });
  expect(names(all, "MCP").sort()).toEqual([...agentNames].sort());
  expect(names(all, "CLI")).toEqual([...commands.keys()].map(name => "dashbear " + name));
  expect(names(all, "CLI")).toEqual(expect.arrayContaining(["dashbear handoff in", "dashbear handoff out"]));
  const core = await read("core");
  expect(names(core, "平台内置")).toEqual([...names(all, "平台内置"), ...collaborationTools().map((t: any) => t.name)]);
  expect(names(core, "MCP")).toEqual(names(all, "MCP"));
  expect(names(core, "CLI")).toEqual(names(all, "CLI"));
});

it("scopes tools and flags before serialization, including same-name plugins and conditional tools", async () => {
  const a = await plugin(), b = await plugin("second");
  host.roles.setSources([a.source, b.source]);
  expect(JSON.stringify(await host.roles.list(true))).not.toContain("catalogManifest");
  const reads = vi.spyOn(fs, "readFile");
  const shared = await read("@all"), core = await read("core"), general = await read("general");
  expect(reads.mock.calls.some(([file]) => String(file).startsWith(dir))).toBe(false);
  const first = await read("probe"), second = await read("second");
  expect(first.notices).toEqual([]);
  expect(names(first, "MCP")).toEqual(["probe_guide", "annotate", ...names(shared, "MCP")]);
  expect(rows(first, "MCP")[1]).toMatchObject(a.catalog.tools[1]!);
  expect(rows(first, "CLI")[0]).toEqual({
    name: "dashbear-probe item read", title: "阅读", description: "限定本课题",
    flags: [a.flag, { ...a.flag, name: "--path", required: false, description: "材料编号（未绑定目录时必填）" }],
  });
  expect(names(second)).toContain("dashbear-second item read");
  const commonNames = names(core).filter(key => [general, first, second].every(value => names(value).includes(key)));
  expect(names(shared)).toEqual(commonNames);
  expect(JSON.stringify([shared, core, general, second])).not.toMatch(/probe_guide|dashbear-probe /);
  expect(JSON.stringify(first)).not.toMatch(/private-token|privatePath|私有角色手册|公开完整目录|second_guide|dashbear-second /);
  expect(existsSync(a.marker) || existsSync(b.marker)).toBe(false);
});

it("keeps partial sources separate and never fills a missing catalog from a wider source", async () => {
  const { source, catalog, file } = await plugin();
  host.roles.setSources([source]);
  const noCore = await read("probe", dir);
  expect(names(noCore, "MCP")).toEqual(["probe_guide", "annotate"]);
  expect(names(noCore, "CLI")).toEqual(["dashbear-probe item read"]);
  expect(noCore.notices).toHaveLength(2);
  expect(JSON.stringify(noCore.notices)).not.toContain("isolated-");
  await json(file, { ...catalog, commands: [...catalog.commands, ...catalog.commands] });
  const badCli = await read("probe");
  expect(names(badCli)).toContain("annotate");
  expect(names(badCli, "CLI")).toEqual(names(await read("@all"), "CLI"));
  expect(badCli.notices).toHaveLength(1);
  for (const name of ["probe_guide", "other_guide", "research_fake", "dashbear_fake"]) {
    await json(file, { ...catalog, tools: [catalog.tools[0], { ...catalog.tools[1], name }] });
    const invalid = await read("probe");
    expect(names(invalid, "MCP")).toEqual(names(await read("@all"), "MCP"));
    expect(names(invalid)).toContain("dashbear-probe item read");
    expect(invalid.notices).toHaveLength(1);
  }
});

it("falls back only to a declared bootstrap for old, mismatched, broken and oversized data", async () => {
  const { source, catalog, file } = await plugin();
  host.roles.setSources([source]);
  for (const contents of [JSON.stringify({ ...catalog, pluginId: "other" }),
    JSON.stringify({ ...catalog, pluginVersion: "0.1.2" }), "{", " ".repeat(2_097_153), null]) {
    if (contents === null) await fs.unlink(file);
    else await fs.writeFile(file, contents);
    const result = await read("probe");
    expect(rows(result, "MCP")[0]).toMatchObject({ name: "probe_guide", text: "probe_guide()" });
    expect(rows(result, "MCP")[0]).not.toHaveProperty("inputSchema");
    expect(JSON.stringify(result)).not.toMatch(/annotate|dashbear-probe |公开完整目录/);
    expect(result.notices).toHaveLength(1);
  }
});

it("ignores catalogs outside the plugin root and drops an in-flight result on hot removal", async () => {
  const { source, catalog } = await plugin();
  host.roles.setSources([source]);
  await fs.rename(join(source.pluginDir, "dist"), join(dir, "elsewhere"));
  await fs.symlink(join(dir, "elsewhere"), join(source.pluginDir, "dist"), "junction");
  const outside = await read("probe");
  expect(names(outside)).not.toContain(catalog.tools[1]!.name);
  const pending = read("probe");
  host.roles.setSources([]);
  expect((await pending).groups).toEqual([]);
  expect((await read("probe")).groups).toEqual([]);
  host.roles.setSources([{ ...source, ready: false }]);
  const unavailable = await read("probe");
  expect(unavailable.groups).toEqual([]);
  expect(unavailable.notices[0]).toContain("未就绪");
});

it("checks the bundled fallback against the actual build, never bypassing a broken plugin declaration", async () => {
  const { source, catalog, file } = await plugin("legacy");
  host.roles.setSources([source]);
  await fs.unlink(file);
  const directory = join(root, "dist/cli/experts");
  await fs.mkdir(directory, { recursive: true });
  const bundle = join(directory, "legacy.json");
  const files: Record<string, string> = {};
  for (const name of ["dashbear-plugin.json", "never.mjs", "dist/cli/catalog.json"]) {
    files[name] = createHash("sha256").update(await fs.readFile(join(source.pluginDir, name))).digest("hex");
  }
  const valid = { ...catalog, files };
  const command = "dashbear-legacy item read";
  for (const invalid of [
    catalog, { ...catalog, files: { "never.mjs": files["never.mjs"] } },
    { ...catalog, files: { ...files, "../outside": "invalid" } },
  ]) {
    await json(bundle, invalid);
    expect(names(await read("legacy"))).not.toContain(command);
  }
  await json(bundle, valid);
  expect(names(await read("legacy"))).toContain(command);
  await fs.writeFile(file, "{");
  expect(names(await read("legacy"))).not.toContain(command);
  await fs.unlink(file);
  await fs.appendFile(join(source.pluginDir, source.manifest.entry), "\n// same version, different build");
  expect(names(await read("legacy"))).not.toContain(command);
  await json(file, catalog);
  expect(names(await read("legacy"))).toContain(command);
});
