import { parseAst } from "vite";
import type { Node } from "estree";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginsLib = require(path.join(projectRoot, "desktop", "lib", "plugins.cjs")) as {
  listPlugins: (enabledIds: string[] | undefined, options?: Record<string, unknown>) => Promise<
    Array<{ manifest: { id: string; ui?: { entryHtml?: string } }; enabled: boolean; loadError?: string }>
  >;
  resolvePluginUiAssetPath: (pluginId: string, relPath: string, options?: Record<string, unknown>) => Promise<string>;
  PLUGIN_UI_ERROR_NOT_FOUND: string;
};

const tempDirs: string[] = [];

afterAll(async () => {
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
});

/**
 * 造一个最小的合法插件目录：清单合法、dist-ui/ 里有一份 index.html。
 * entry 故意指向不存在的文件：清单发现与 UI 资源解析都不应依赖入口是否已编译，
 * 加载失败只作为 loadError 诊断出现。
 */
async function createFakePlugin(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-plugin-paths-"));
  tempDirs.push(root);
  const pluginDir = path.join(root, "literature");
  await fs.mkdir(path.join(pluginDir, "dist-ui"), { recursive: true });
  await fs.writeFile(path.join(pluginDir, "dist-ui", "index.html"), "<!doctype html><title>lit</title>", "utf8");
  await fs.writeFile(
    path.join(pluginDir, "dashbear-plugin.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "literature",
      displayName: "文献台",
      standaloneName: "文献台独立小核",
      version: "0.1.0",
      description: "测试用插件",
      workspaceDir: "literature",
      entry: "dist/index.js",
      uiIcon: "book",
      layer1: {
        title: "文献台",
        coverage: "文献检索",
        assetLocation: "literature/papers/",
        bootstrapTool: "literature_get_guidance",
        tools: ["literature_get_guidance"],
      },
      ui: { mode: "iframe", distDir: "dist-ui", entryHtml: "index.html" },
    }),
    "utf8",
  );
  return root;
}

describe("插件发现只认配置路径，且不同路径组的扫描互不覆盖", () => {
  it("带 pluginPaths 能找到插件，空路径扫不到任何插件", async () => {
    const pluginRoot = await createFakePlugin();

    const withPaths = await pluginsLib.listPlugins(undefined, { pluginPaths: [pluginRoot] });
    expect(withPaths.map(item => item.manifest.id)).toEqual(["literature"]);

    // 插件发现只认配置路径：漏传路径就是扫到空列表，这正是插件 iframe 报「未找到插件」的根因。
    const withoutPaths = await pluginsLib.listPlugins(undefined, {});
    expect(withoutPaths).toEqual([]);
  });

  it("插件 UI 资源解析遵循同一份路径：传了能解析，没传按未找到处理", async () => {
    const pluginRoot = await createFakePlugin();

    const resolved = await pluginsLib.resolvePluginUiAssetPath("literature", "index.html", {
      pluginPaths: [pluginRoot],
    });
    expect(await fs.readFile(resolved, "utf8")).toContain("lit");

    await expect(pluginsLib.resolvePluginUiAssetPath("literature", "index.html", {}))
      .rejects.toMatchObject({ code: pluginsLib.PLUGIN_UI_ERROR_NOT_FOUND });
  });

  it("带路径与不带路径交替调用后，结果稳定且不互相清空", async () => {
    const pluginRoot = await createFakePlugin();
    for (let round = 0; round < 5; round += 1) {
      expect(await pluginsLib.listPlugins(undefined, { pluginPaths: [pluginRoot] }))
        .toHaveLength(1);
      expect(await pluginsLib.listPlugins(undefined, {})).toEqual([]);
      // 中间插入一次资源解析（协议路径），确认它不会把带路径那组的缓存顶掉。
      await expect(pluginsLib.resolvePluginUiAssetPath("literature", "index.html", { pluginPaths: [pluginRoot] }))
        .resolves.toContain("index.html");
    }
    expect(await pluginsLib.listPlugins(undefined, { pluginPaths: [pluginRoot] })).toHaveLength(1);
  });
});

describe("桌面宿主：所有插件读取都必须带配置路径", () => {
  /** 这些 API 的第一个参数是插件标识，路径必须由 pluginOptions() 提供。 */
  const callNames = [
    "listPlugins",
    "reloadPlugins",
    "getPluginGuidanceSnapshots",
    "invokePluginAction",
    "resolvePluginUiAssetPath",
    "resolvePluginWorkspacePath",
    "ensurePluginStandaloneRunning",
  ];

  it("main.cjs 的每个插件调用都通过 pluginOptions() 取 plugins.paths", async () => {
    const source = await fs.readFile(path.join(projectRoot, "desktop", "main.cjs"), "utf8");
    const file = parseAst(source, { allowReturnOutsideFunction: true });
    const offenders: string[] = [];
    // 同一请求中的查找和调用可以共用一次配置读取。只认当前作用域内已声明的常量。
    function fromConfig(node: Node, locals: Set<string>): boolean {
      if (node.type === "Identifier") return locals.has(node.name);
      if (node.type === "ObjectExpression") return node.properties.some(p =>
        p.type === "SpreadElement" && fromConfig(p.argument, locals));
      return node.type === "AwaitExpression" && node.argument.type === "CallExpression"
        && node.argument.callee.type === "Identifier" && node.argument.callee.name === "pluginOptions";
    }
    function visit(node: Node, locals: Set<string>) {
      if (node.type === "BlockStatement") locals = new Set(locals);
      if (node.type === "VariableDeclaration") {
        for (const { id, init } of node.declarations) {
          if (id.type !== "Identifier") continue;
          if (node.kind === "const" && init && fromConfig(init, locals)) locals.add(id.name);
          else locals.delete(id.name);
        }
      }
      if (node.type === "CallExpression" && node.callee.type === "Identifier" && callNames.includes(node.callee.name)) {
        const last = node.arguments.at(-1);
        if (!last || !fromConfig(last, locals)) {
          const line = source.slice(0, (node as Node & { start: number }).start).split("\n").length;
          offenders.push(node.callee.name + " @ line " + line);
        }
      }
      for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          if (typeof child?.type === "string") visit(child, locals);
        }
      }
    }
    visit(file, new Set());
    expect(offenders).toEqual([]);
  });
});
