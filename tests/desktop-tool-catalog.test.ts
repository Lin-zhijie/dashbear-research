import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { commands } from "../src/cli/commands.js";
import { mcpNames } from "../src/protocol/core-commands.js";
import { cliEntries, referenceFor, parameters, searchGroups, sourceView, toolEntries, visibleSources } from "../desktop/renderer-src/tool-catalog.js";

const { listCliCommands } = createRequire(import.meta.url)("../desktop/lib/plugins.cjs");

const { installSelectedPlugins } = createRequire(import.meta.url)("../desktop/lib/plugin-install.cjs");

describe("desktop catalog", () => {
  it("keeps all current operations and their detailed references reachable in the catalog", () => {
    const entries = [
      ...toolEntries([...mcpNames].map(name => ({ name }))),
      ...cliEntries([...commands.keys()].map(command => ({
        command, executable: "dashbear", owner: "DashBear", title: command, description: "", flags: [], examples: [],
      }))),
    ];
    for (const item of entries) {
      expect(existsSync(join("docs", item.cli ? "操作参考" : "MCP接口", referenceFor(item)!)), item.key).toBe(true);
    }
    expect(referenceFor(toolEntries([{ name: "example_test" }])[0]!)).toBeUndefined();
  });

  it("installs only on explicit addition, including collections and prebuilt packages", async () => {
    const root = await mkdtemp(join(tmpdir(), "db 安装 "));
    async function fixture(id: string, installer?: string) {
      const dir = join(root, id);
      await mkdir(join(dir, "scripts"), { recursive: true });
      await writeFile(join(dir, "dashbear-plugin.json"), JSON.stringify({
        schemaVersion: 1, id, displayName: id, standaloneName: id, version: "1", description: id,
        workspaceDir: id, uiIcon: id, entry: "./entry.js", installer,
        layer1: { title: id, coverage: id, assetLocation: id, bootstrapTool: id, tools: [id] },
      }));
      return dir;
    }
    try {
      const dir = await fixture("first", "./scripts/setup.mjs");
      const script = join(dir, "scripts/setup.mjs");
      await writeFile(script, "import {writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';" +
        "const pkg=JSON.parse(readFileSync(join(process.env.DASHBEAR_HOST_PACKAGES,'document-kit/package.json')));" +
        "if(pkg.name==='@dashbear/document-kit')writeFileSync('entry.js', 'built');");
      const ready = await fixture("ready");
      await writeFile(join(ready, "entry.js"), "built");
      await writeFile(join(ready, "scripts/setup.mjs"), "process.exit(9)");
      await listCliCommands(root, ["first"], { pluginPaths: [root] });
      expect(existsSync(join(dir, "entry.js"))).toBe(false);
      expect((await installSelectedPlugins(root)).installed).toEqual(["first"]);
      await writeFile(script, "process.exit(9)");
      await expect(installSelectedPlugins(dir, [root])).rejects.toThrow("已在发现路径");
      await expect(installSelectedPlugins(dir)).rejects.toThrow("退出 9");
      const missing = await fixture("missing", "./scripts/setup.mjs");
      await writeFile(join(missing, "scripts/setup.mjs"), "");
      await expect(installSelectedPlugins(missing)).rejects.toThrow("产物检查失败");
      const unsafe = await fixture("invalid", "../scripts/setup.mjs");
      await expect(installSelectedPlugins(unsafe)).rejects.toThrow("installer");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("searches a single tool list including plugins", () => {
    const entries = toolEntries([{ name: "research_get_topic", title: "读取课题" }, { name: "custom_get" }]);
    expect(entries).toHaveLength(2);
    expect(searchGroups(entries, "custom").get("custom")?.[0]?.key).toBe("custom_get");
    expect(searchGroups(entries, "课题").get("DashBear")?.[0]?.key).toBe("research_get_topic");
  });

  it("scopes MCP tools and falls back when a source is removed", () => {
    const rows = toolEntries([{ name: "research_get_topic" }, { name: "custom_get" }]);
    expect(sourceView(rows, "").active?.matches.map(e => e.key)).toEqual(["research_get_topic"]);
    expect(sourceView(rows, "custom", "research_get_topic").active?.id).toBe("dashbear-custom");
    expect(sourceView(rows.slice(0, 1), "", "custom_get").active?.id).toBe("dashbear");
    expect(sourceView(rows, "nothing").active?.matches).toEqual([]);
  });

  it("keeps shortcuts bounded and isolates identical plugin titles and verbs", () => {
    const entries = cliEntries(Array.from({ length: 51 }, (_, i) => ({
      executable: i ? "dashbear-demo" + i : "dashbear", owner: i ? "插件" : "DashBear",
      command: "list", title: "查看", description: "", examples: [], flags: [],
    })));
    const main = sourceView(entries, "");
    expect(main.active?.matches).toHaveLength(1);
    const plugin = sourceView(entries, "demo42");
    expect(plugin.active?.id).toBe("dashbear-demo42");
    expect(visibleSources(plugin.all, plugin.active!).map(s => s.id)).toEqual(["dashbear", "dashbear-demo42"]);
    expect(visibleSources(main.all, main.active!, "dashbear-demo42").map(s => s.id)).toEqual(["dashbear", "dashbear-demo42"]);
    const exact = sourceView(entries, "dashbear-demo4 list", "dashbear-demo42 list");
    expect(exact.active?.id).toBe("dashbear-demo4");
    expect(exact.all.reduce((sum, s) => sum + s.matches.length, 0)).toBe(1);
    const common = sourceView(entries, "list", "dashbear-demo42 list");
    expect(common.active?.id).toBe("dashbear-demo42");
    expect(common.active?.matches).toHaveLength(1);
    expect(sourceView(entries, "主干").active?.matches[0]?.key).toBe("dashbear list");
    expect(visibleSources(main.all.slice(0, 3), main.active!)).toHaveLength(3);
  });

  it("discovers commands without launching plugin code, isolates broken sources and honors enablement", async () => {
    const root = await mkdtemp(join(tmpdir(), "cli-catalog-"));
    const data = (executable: string) => JSON.stringify({ schemaVersion: 1, commands: [{
      command: "sample list", title: "列表", description: "只读", examples: [executable + " sample list --json"],
      flags: [{ name: "--limit", type: "integer", required: false, description: "数量" }],
    }] });
    try {
      await mkdir(join(root, "dist/cli"), { recursive: true });
      await writeFile(join(root, "dist/cli/catalog.json"), data("dashbear"));
      for (const id of ["demo", "broken"]) {
        await mkdir(join(root, id));
        await writeFile(join(root, id, "dashbear-plugin.json"), JSON.stringify({
          schemaVersion: 1, id, displayName: id, standaloneName: id, version: "1", description: id,
          workspaceDir: id, uiIcon: id, entry: "./never-import.js",
          layer1: { title: id, coverage: id, assetLocation: id, bootstrapTool: id, tools: [id] },
          cli: { executable: "dashbear-" + id, catalog: id === "demo" ? "./catalog.json" : "../dist/cli/catalog.json" },
        }));
      }
      await writeFile(join(root, "demo/catalog.json"), data("dashbear-demo"));
      const scan = (ids: string[]) => listCliCommands(root, ids, { pluginPaths: [root] });
      const result = await scan(["demo", "broken"]);
      const entries = cliEntries(result.commands);
      expect(entries.map(t => t.key)).toEqual(["dashbear sample list", "dashbear-demo sample list"]);
      expect(searchGroups(entries, "demo --limit").size).toBe(1);
      expect(parameters(entries[1])[0]?.name).toBe("--limit");
      expect(result.errors).toHaveLength(1);
      expect((await scan([])).commands).toHaveLength(1);
      await writeFile(join(root, "demo/catalog.json"), "{}");
      expect((await scan(["demo"])).errors).toHaveLength(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
