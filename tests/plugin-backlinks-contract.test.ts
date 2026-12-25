import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  isPluginBridgeMethod,
  PLUGIN_BRIDGE_METHODS,
} from "../desktop/renderer-src/plugin-bridge-protocol.js";

const require = createRequire(import.meta.url);
const { validateManifest } = require("../shared/plugin-discovery.cjs");

describe("通用跨插件资产反链契约（referencesAction & host.listPluginBacklinks）", () => {
  const baseManifest = {
    schemaVersion: 1,
    id: "sample-writer",
    displayName: "示例写作",
    standaloneName: "示例写作",
    version: "0.1.1",
    description: "测试清单",
    workspaceDir: "sample-writing",
    entry: "./dist/plugin.js",
    uiIcon: "file-text",
    layer1: {
      title: "示例",
      coverage: "测试",
      assetLocation: "<课题>/sample-writing/",
      bootstrapTool: "sample_bootstrap",
      tools: ["sample_bootstrap"],
    },
    artifactWorkspace: {
      action: "object.workspace",
      listAction: "object.workspaces",
      assetAction: "object.asset",
    },
  };

  it("接受合法 artifactWorkspace.referencesAction，拒绝空串或非字符串", () => {
    expect(
      validateManifest({
        ...baseManifest,
        artifactWorkspace: {
          ...baseManifest.artifactWorkspace,
          referencesAction: "object.references",
        },
      }),
    ).toEqual({ ok: true, errors: [] });

    const invalidEmpty = validateManifest({
      ...baseManifest,
      artifactWorkspace: {
        ...baseManifest.artifactWorkspace,
        referencesAction: "   ",
      },
    });
    expect(invalidEmpty.ok).toBe(false);
  });

  it("桥接 RPC 方法表包含 host.listPluginBacklinks", () => {
    expect(PLUGIN_BRIDGE_METHODS).toContain("host.listPluginBacklinks");
    expect(isPluginBridgeMethod("host.listPluginBacklinks")).toBe(true);
  });
});
