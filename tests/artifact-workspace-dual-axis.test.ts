import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { validateManifest } = require("../shared/plugin-discovery.cjs");
const assignment = require("../desktop/lib/chat/assignment.cjs");
const botContext = require("../desktop/lib/chat/bot-context.cjs");
const transport = require("../desktop/lib/chat/transport.cjs");

describe("双轴工作区（通用 Run × 产物工作区）核心契约", () => {
  it("validateManifest 正确校验 artifactWorkspace 字段", () => {
    const base = {
      schemaVersion: 1,
      id: "diagram",
      displayName: "绘图台",
      standaloneName: "绘图台",
      version: "0.1.1",
      description: "test",
      workspaceDir: "diagrams",
      entry: "./dist/plugin.js",
      uiIcon: "workflow",
      layer1: {
        title: "绘图台",
        coverage: "test",
        assetLocation: "<root>/diagrams/",
        bootstrapTool: 'diagram_get_guidance(category="bootstrap")',
        tools: ["diagram_get_guidance"],
      },
    };
    expect(validateManifest({ ...base, artifactWorkspace: { action: "object.workspace", listAction: "object.workspaces" } }).ok).toBe(true);
    expect(validateManifest({ ...base, artifactWorkspace: { action: "" } }).ok).toBe(false);
    expect(validateManifest({ ...base, artifactWorkspace: { action: "object.workspace", listAction: "" } }).ok).toBe(false);
  });

  it("parseArtifactRef 同时支持 dashbear://plugin/ 链接与 plugin:kind:key 简写", () => {
    const fromUrl = assignment.parseArtifactRef("dashbear://plugin/diagram/diagram/fig1?path=diagrams%2Fitems%2Ffig1%2Fdiagram.drawio");
    expect(fromUrl).toEqual({
      id: "diagram:diagram:fig1",
      pluginId: "diagram",
      kind: "diagram",
      key: "fig1",
      path: "diagrams/items/fig1/diagram.drawio",
    });

    const fromKey = assignment.parseArtifactRef("literature:paper:groupA/vaswani2017");
    expect(fromKey).toEqual({
      id: "literature:paper:groupA/vaswani2017",
      pluginId: "literature",
      kind: "paper",
      key: "groupA/vaswani2017",
    });

    expect(() => assignment.parseArtifactRef("diagram:diagram:../escape")).toThrow();
  });

  it("assignment + botContext + transport 完整支持单产物工作区绑定与双轴并挂", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-dual-axis-"));
    try {
      const topicRoot = path.join(tmp, "topic");
      const artDir = path.join(topicRoot, "diagrams", "items", "fig1");
      await fs.mkdir(artDir, { recursive: true });
      await fs.writeFile(path.join(artDir, "README.md"), "# Fig 1\n", "utf8");

      const host = {
        closed: false,
        live: new Map(),
        j: { update: () => {} },
        lookupArtifact: async (_topicId: string, ref: { pluginId: string; kind: string; key: string }) => ({
          pluginId: ref.pluginId,
          pluginName: "绘图台",
          kind: ref.kind,
          key: ref.key,
          title: "系统架构图",
          relativeDir: "diagrams/items/fig1",
          absoluteDir: artDir,
          readmePath: "diagrams/items/fig1/README.md",
          readmeExists: true,
          subdirs: [
            { name: "sources", purpose: "数据与脚本", exists: false },
            { name: "reviews", purpose: "体检与评审", exists: false },
          ],
        }),
      };
      const home = { topicId: "top_test", cwd: topicRoot, role: "home" };
      const initial = await assignment.initial(host, home, {
        artifactRef: "dashbear://plugin/diagram/diagram/fig1",
      });
      expect(initial.linkedRuns).toEqual([]);
      expect(initial.linkedArtifacts).toHaveLength(1);
      expect(initial.currentArtifactKey).toBe("diagram:diagram:fig1");

      const session: any = {
        topicId: "top_test",
        sessionId: "sess_1",
        role: "subchat",
        cwd: topicRoot,
        ...initial,
        guidance: { id: "diagram", topicRoot },
      };
      assignment.syncGuidance(session, session.guidance);
      const manifest = botContext.manifestInfo(session);
      expect(manifest.currentRunId).toBeNull();
      expect(manifest.currentArtifact).toBe("diagram:diagram:fig1");
      expect(manifest.artifactWorkspaces[0].readmePath).toBe("diagrams/items/fig1/README.md");

      const extraDirs = transport.additionalDirectories({
        cwd: path.join(tmp, "assignments", "sess_1"),
        guidance: session.guidance,
      });
      expect(extraDirs).toContain(await fs.realpath(artDir));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
