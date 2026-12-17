import { it, expect } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDocumentPath, prepareMarkdown } from "@dashbear/document-kit";

const { createEmbeddedPlugins } = createRequire(import.meta.url)("../desktop/lib/embedded-plugins.cjs");

it("uses workspace coordinates for links and images without escaping to another workspace", () => {
  const doc = "runs/change/one/docs/a.md";
  expect(resolveDocumentPath(doc, "../../../../literature/图%201.png")).toBe("literature/图 1.png");
  expect(resolveDocumentPath(doc, "../../../explore/two/note.md#top")).toBe("runs/explore/two/note.md");
  expect(resolveDocumentPath(doc, "file:///D:/Research/notes/a.md", "d:\\Research")).toBe("notes/a.md");
  expect(resolveDocumentPath(doc, "D:/Research2/a.md", "D:/Research")).toBeNull();
  expect(resolveDocumentPath(doc, "../../../../../secret")).toBeNull();
  expect(resolveDocumentPath(doc, "file:///D:/Research/%2E%2E/secret", "D:/Research")).toBeNull();
  expect(prepareMarkdown("![test](../../runs/explore/demo/path.png)", "literature/briefings/x.md").html).toContain("db-md-image-pending");
});

it("ties the actual desktop plugin module graph to kernel identity, including imported dependencies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dashbear-life-"));
  const service = createEmbeddedPlugins();
  try {
    const manifest = {
      schemaVersion: 1, id: "fixture", displayName: "fixture", standaloneName: "fixture",
      version: "0.1.0", description: "fixture", workspaceDir: "fixture", entry: "main.mjs", uiIcon: "book",
      layer1: { title: "fixture", coverage: "fixture", assetLocation: "fixture", bootstrapTool: "fixture", tools: ["fixture"] },
    };
    await writeFile(join(dir, "dashbear-plugin.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "main.mjs"), 'import { value } from "./value.mjs";export const createDashBearPlugin=()=>({manifest:{id:"fixture"},registerMcpTools(){},handleBridgeAction(){return value}});');
    const update = (n: number) => writeFile(join(dir, "value.mjs"), "export const value = " + n);
    const invoke = () => service.invokePluginAction("fixture", {}, "version", null, { pluginPaths: [dir] });
    await update(1);
    const observe = (pid: number) => service.observe({ state: "running", pid, startedAt: "now" });
    observe(10);
    expect(await invoke()).toBe(1);
    await update(2);
    observe(10);
    expect(await invoke()).toBe(1);
    observe(11);
    expect(await invoke()).toBe(2);
    service.observe({ state: "stopped" });
    await expect(invoke()).rejects.toThrow("暂停");
    await update(3);
    observe(11);
    expect(await invoke()).toBe(3);
  } finally {
    service.observe({ state: "stopped" });
    await rm(dir, { recursive: true, force: true });
  }
});
