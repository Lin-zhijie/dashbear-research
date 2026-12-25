import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { sessionRoute, sanitizeSessionEnv } = require("../desktop/lib/workbench-providers.cjs");
const { RpcAdapter } = require("../desktop/lib/chat/rpc-adapter.cjs");
const modelPolicy = require("../desktop/lib/chat/model-policy.cjs");

let root: string;
const profileId = randomUUID();
const profiles = [
  {
    id: profileId,
    agent: "codex",
    name: "MiniMax（国内）",
    models: ["MiniMax-M4", "DeepSeek-Flash", "volcengine/deepseek-v4-1-flash-261214[1m]"],
    urls: {
      codex: "https://api.minimaxi.com/v1",
      claude: "https://api.minimaxi.com/anthropic",
    },
  },
];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "db-provider-routing-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  vi.stubEnv("CODEX_HOME", root);
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_CODE_|OPENAI_BASE_URL)/i.test(key)) vi.stubEnv(key, undefined);
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

describe("per-session custom provider routing robustness", () => {
  it("isolates Claude user settings with auth tokens and model aliases instead of throwing", async () => {
    const userSettingsPath = path.join(root, "settings.json");
    const userSettings = JSON.stringify({
      model: "volcengine/deepseek-v4.1-flash-economy[1m]",
      apiKeyHelper: "previous-helper",
      env: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:3425",
        ANTHROPIC_AUTH_TOKEN: "local-proxy-token",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "volcengine/deepseek-v4.1-flash-economy[1m]",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "volcengine/deepseek-v4.1-flash-economy[1m]",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "volcengine/deepseek-v4.1-flash-economy[1m]",
        ANTHROPIC_SMALL_FAST_MODEL: "volcengine/deepseek-v4.1-flash-economy[1m]",
      },
    });
    await fs.writeFile(userSettingsPath, userSettings, "utf8");

    const args = await sessionRoute(root, "claude", profiles, profileId, "MiniMax-M4");
    expect(args[0]).toBe("--settings");
    expect(args).toContain("--setting-sources");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(args.slice(-2)).toEqual(["--model", "MiniMax-M4"]);

    const overlay = JSON.parse(await fs.readFile(args[1], "utf8"));
    expect(overlay.model).toBe("MiniMax-M4");
    expect(overlay.env).toEqual({ ANTHROPIC_BASE_URL: "https://api.minimaxi.com/anthropic" });
    expect(overlay.apiKeyHelper).toBeTruthy();
    expect(await fs.readFile(userSettingsPath, "utf8")).toBe(userSettings);

    // Official route also isolates conflicting user settings cleanly.
    const officialArgs = await sessionRoute(root, "claude", profiles, "official", "");
    expect(officialArgs).toEqual(["--setting-sources", "project,local"]);
  });

  it("isolates malformed Claude user settings instead of blocking custom provider startup", async () => {
    await fs.writeFile(path.join(root, "settings.json"), "{ broken json", "utf8");
    const args = await sessionRoute(root, "claude", profiles, profileId, "MiniMax-M4");
    expect(args[0]).toBe("--settings");
    expect(args).toContain("--setting-sources");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
  });

  it("allows isolatedEnv mode to bypass parent process.env overrides and strips them via sanitizeSessionEnv", async () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "global-shell-token");
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:3425");
    vi.stubEnv("ANTHROPIC_DEFAULT_HAIKU_MODEL", "custom-haiku");

    // Non-isolated mode (e.g. interactive terminal) still rejects inherited process.env overrides.
    await expect(sessionRoute(root, "claude", profiles, profileId, "MiniMax-M4")).rejects.toThrow();

    // Isolated mode (DashBear Chat child process) succeeds.
    const args = await sessionRoute(root, "claude", profiles, profileId, "MiniMax-M4", undefined, {
      isolatedEnv: true,
    });
    expect(args[0]).toBe("--settings");

    const childEnv: Record<string, string> = {
      PATH: "C:\\Windows",
      KEEP: "yes",
      ANTHROPIC_AUTH_TOKEN: "global-shell-token",
      anthropic_api_key: "lower-case-key",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:3425",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "custom-haiku",
      CLAUDE_CODE_USE_BEDROCK: "1",
    };
    sanitizeSessionEnv("claude", childEnv, profileId);
    expect(childEnv).toEqual({ PATH: "C:\\Windows", KEEP: "yes" });

    // Native/current mode leaves env untouched.
    const nativeEnv: Record<string, string> = { ANTHROPIC_AUTH_TOKEN: "keep-me" };
    sanitizeSessionEnv("claude", nativeEnv, "current");
    expect(nativeEnv).toEqual({ ANTHROPIC_AUTH_TOKEN: "keep-me" });
  });

  it("accepts [1m] context suffix and @version in model IDs while rejecting shell metacharacters", async () => {
    const args = await sessionRoute(
      root,
      "claude",
      profiles,
      profileId,
      "volcengine/deepseek-v4-1-flash-261214[1m]",
      undefined,
      { isolatedEnv: true },
    );
    expect(args.slice(-2)).toEqual(["--model", "volcengine/deepseek-v4-1-flash-261214[1m]"]);
    const officialAt = await sessionRoute(root, "claude", profiles, "official", "claude-sonnet-4@20250514");
    expect(officialAt.slice(-2)).toEqual(["--model", "claude-sonnet-4@20250514"]);
    await expect(sessionRoute(root, "claude", profiles, "official", "bad;whoami")).rejects.toThrow("模型 ID 格式不支持");
  });

  it("uses -c config overrides instead of --profile for Codex app-server and wires cleanly through RpcAdapter", async () => {
    const codexId = "dashbear_" + profileId.replaceAll("-", "");
    const args = await sessionRoute(root, "codex", profiles, profileId, "MiniMax-M4", undefined, {
      isolatedEnv: true,
      codexMode: "app-server",
    });
    expect(args).not.toContain("--profile");
    expect(args).toContain(`model_provider="${codexId}"`);
    expect(args).toContain(`model_providers.${codexId}.base_url="https://api.minimaxi.com/v1"`);
    expect(args).toContain(`model_providers.${codexId}.wire_api="responses"`);
    expect(args.some((a: string) => a.startsWith(`model_providers.${codexId}.auth.command=`))).toBe(true);
    expect(args.some((a: string) => a.startsWith(`model_providers.${codexId}.auth.args=`))).toBe(true);
    expect(args.slice(-2)).toEqual(["--model", "MiniMax-M4"]);

    // Verify sanitizeSessionEnv strips OPENAI_BASE_URL for custom Codex profiles only.
    const codexEnv: Record<string, string> = { OPENAI_BASE_URL: "http://127.0.0.1:9999", OPENAI_API_KEY: "keep" };
    sanitizeSessionEnv("codex", codexEnv, profileId);
    expect(codexEnv).toEqual({ OPENAI_API_KEY: "keep" });

    // Verify RpcAdapter passes -c provider flags before `app-server` and strips `--model`.
    let launchedSpec: any;
    const fakeOpen = (spec: any) => {
      launchedSpec = spec;
      return {
        call: async (method: string) => (method === "initialize" ? { userAgent: "codex/0.179.0" } : {}),
        notify: () => {},
        close: async () => {},
      };
    };
    const fakeResolve = async () => ({ file: "codex.exe", env: {}, prefix: [], args });
    const adapter = new RpcAdapter(
      { provider: "codex", profileId, model: "MiniMax-M4", cwd: root },
      root,
      () => {},
      async () => ({}),
      fakeOpen,
      fakeResolve,
    );
    await adapter.init();
    expect(launchedSpec.args).not.toContain("--profile");
    expect(launchedSpec.args).not.toContain("--model");
    expect(launchedSpec.args.slice(-3)).toEqual(["app-server", "--listen", "stdio://"]);
    expect(launchedSpec.args).toContain(`model_provider="${codexId}"`);
  });

  it("normalizes model casing and gracefully falls back in resolveDispatchSelection", () => {
    const policy = modelPolicy.DEFAULT_POLICY;
    const topicBot = { provider: "agy", model: "gemini-4-neon", effort: "high" };

    // Case-insensitive model match normalizes to registered casing.
    const ci = modelPolicy.resolveDispatchSelection(policy, {
      roleId: "general",
      topicBot,
      requested: { provider: "claude", profileId, model: "minimax-m4", effort: "high" },
      profiles,
    });
    expect(ci.route).toMatchObject({ provider: "claude", profileId, model: "MiniMax-M4", effort: "high" });
    expect(ci.fallbackReason).toBeUndefined();

    // Unregistered model falls back to profile's default model instead of crashing worker startup.
    const fb = modelPolicy.resolveDispatchSelection(policy, {
      roleId: "general",
      topicBot,
      requested: { provider: "claude", profileId, model: "nonexistent-model" },
      profiles,
    });
    expect(fb.route).toMatchObject({ provider: "claude", profileId, model: "MiniMax-M4" });
    expect(fb.fallbackReason).toContain("未登记模型");

    // When provider is omitted and codex is unavailable, prefers available claude URL.
    const autoProv = modelPolicy.resolveDispatchSelection(policy, {
      roleId: "general",
      topicBot,
      requested: { profileId, model: "DeepSeek-Flash" },
      profiles,
      availableProviders: new Set(["claude"]),
    });
    expect(autoProv.route).toMatchObject({ provider: "claude", profileId, model: "DeepSeek-Flash" });
  });
});
