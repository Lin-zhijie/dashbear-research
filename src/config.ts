import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { callerKindSchema, type CallerWithTokenHash } from "./domain/types.js";

const callerConfigSchema = z.object({
  token: z.string().min(24, "token must contain at least 24 characters"),
  callerId: z.string().min(1).max(80),
  kind: callerKindSchema,
});

const pluginsConfigSchema = z.object({
  enabled: z.array(z.string().min(1).max(80)).optional(),
  /** 插件发现路径：路径自身含 dashbear-plugin.json 则视为一个插件，否则扫描其一级子目录。 */
  paths: z.array(z.string().min(1)).optional(),
}).optional();

const kernelConfigFileSchema = z.object({
  host: z.literal("127.0.0.1").default("127.0.0.1"),
  port: z.number().int().min(1).max(65535).default(37621),
  databasePath: z.string().default(""),
  traceLogPath: z.string().default(""),
  callers: z.array(callerConfigSchema).min(1),
  plugins: pluginsConfigSchema,
});

export type KernelConfigFile = z.infer<typeof kernelConfigFileSchema>;

export interface KernelConfig {
  host: "127.0.0.1";
  port: number;
  databasePath: string;
  traceLogPath: string;
  wireLogPath: string;
  dataDirectory: string;
  callers: readonly CallerWithTokenHash[];
  /** undefined = 未显式配置，启用全部已发现插件；数组（含空数组）= 严格按交集启用 */
  enabledPlugins: readonly string[] | undefined;
  /** 插件发现路径（相对路径按配置文件所在目录解析为绝对路径）；undefined = 未配置任何路径 */
  pluginPaths: readonly string[] | undefined;
}

export function defaultConfigPath(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share");
  return path.join(base, "DashBear", "research-kernel", "config.json");
}

/** 内核配置文件路径：环境变量优先，其次本机默认目录（与桌面端同一优先级）。 */
export function resolveKernelConfigPath(): string {
  return process.env.DASHBEAR_KERNEL_CONFIG ?? defaultConfigPath();
}

/**
 * 只解析配置里的 plugins 段，得到插件发现路径（相对路径按配置文件所在目录解析为绝对路径）。
 * plugins 段缺失时返回 undefined（零插件）；配置非法时抛出，由调用方决定保留旧值。
 */
export function resolvePluginPathsFromConfig(
  plugins: unknown,
  baseDirectory: string,
): readonly string[] | undefined {
  const parsed = pluginsConfigSchema.parse(plugins);
  if (parsed?.paths === undefined) return undefined;
  return [...new Set(parsed.paths.map(item => path.resolve(baseDirectory, item)))];
}

export async function resolveKernelConfig(
  raw: unknown,
  baseDirectory: string,
): Promise<KernelConfig> {
  const parsed = kernelConfigFileSchema.parse(raw);
  const dataDirectory = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share"),
    "DashBear",
    "research-kernel",
  );
  const databasePath = path.resolve(
    baseDirectory,
    parsed.databasePath || path.join(dataDirectory, "kernel.sqlite3"),
  );
  const traceLogPath = path.resolve(
    baseDirectory,
    parsed.traceLogPath || path.join(dataDirectory, "logs", "mcp-trace.ndjson"),
  );
  const wireLogPath = path.join(path.dirname(traceLogPath), "mcp-wire.ndjson");

  const seenTokens = new Set<string>();
  const seenCallers = new Set<string>();
  const callers: CallerWithTokenHash[] = [];

  for (const caller of parsed.callers) {
    const tokenHash = createHash("sha256").update(caller.token).digest();
    const tokenKey = tokenHash.toString("hex");
    if (seenTokens.has(tokenKey)) throw new Error(`duplicate caller token for ${caller.callerId}`);
    seenTokens.add(tokenKey);

    const callerKey = `${caller.kind}:${caller.callerId}`;
    if (seenCallers.has(callerKey)) throw new Error(`duplicate caller identity: ${callerKey}`);
    seenCallers.add(callerKey);

    callers.push({
      id: caller.callerId,
      kind: caller.kind,
      tokenHash,
    });
  }

  return {
    host: parsed.host,
    port: parsed.port,
    databasePath,
    traceLogPath,
    wireLogPath,
    dataDirectory,
    callers,
    enabledPlugins: parsed.plugins?.enabled,
    pluginPaths: resolvePluginPathsFromConfig(parsed.plugins, baseDirectory),
  };
}

export async function loadKernelConfig(configPath = resolveKernelConfigPath()): Promise<KernelConfig> {
  let text: string;
  try {
    text = await fs.readFile(configPath, "utf8");
  } catch (error) {
    throw new Error(
      `Cannot read kernel config at ${configPath}. Copy config/kernel.example.json, set a real token, and set DASHBEAR_KERNEL_CONFIG.`,
      { cause: error },
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in kernel config: ${configPath}`, { cause: error });
  }
  if (process.env.DASHBEAR_DEV_PROFILE) {
    const { validateDevelopmentConfig } = createRequire(import.meta.url)("../shared/development.cjs");
    validateDevelopmentConfig(process.env.DASHBEAR_DEV_PROFILE, configPath, raw);
  }
  return resolveKernelConfig(raw, path.dirname(configPath));
}
