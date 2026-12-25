import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface DiscoveredPluginCli {
  id: string;
  displayName: string;
  version: string;
  executable: string;
  pluginDir: string;
  binPath: string;
  enabled: boolean;
}

function defaultConfigPath(): string {
  if (process.env.DASHBEAR_KERNEL_CONFIG) {
    return path.resolve(process.env.DASHBEAR_KERNEL_CONFIG);
  }
  const base = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share"),
    "DashBear",
    "research-kernel",
  );
  return path.join(base, "config.json");
}

function readLocalPluginConfig(): { pluginPaths: string[]; enabled?: string[] } {
  const cfgPath = defaultConfigPath();
  const candidates: string[] = [];
  let enabled: string[] | undefined;
  if (fs.existsSync(cfgPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, ""));
      const baseDir = path.dirname(cfgPath);
      if (Array.isArray(raw?.plugins?.paths)) {
        for (const p of raw.plugins.paths) {
          if (typeof p === "string" && p.trim()) candidates.push(path.resolve(baseDir, p.trim()));
        }
      }
      if (Array.isArray(raw?.plugins?.enabled)) {
        enabled = raw.plugins.enabled.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0);
      }
    } catch {}
  }
  if (process.env.DASHBEAR_PLUGIN_PATHS) {
    for (const p of process.env.DASHBEAR_PLUGIN_PATHS.split(path.delimiter)) {
      if (p.trim()) candidates.push(path.resolve(p.trim()));
    }
  }
  return {
    pluginPaths: [...new Set(candidates)],
    ...(enabled !== undefined ? { enabled } : {}),
  };
}

function assertInside(root: string, target: string): string {
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`插件路径越界：${target}`);
  }
  return target;
}

function inspectPluginDir(dir: string, enabledSet?: Set<string>): DiscoveredPluginCli | null {
  const manifestPath = path.join(dir, "dashbear-plugin.json");
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(manifestPath) || !fs.existsSync(pkgPath)) return null;
  try {
    const root = fs.realpathSync(dir);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, ""));
    const id = typeof manifest?.id === "string" ? manifest.id.trim() : "";
    const executable = typeof manifest?.cli?.executable === "string" ? manifest.cli.executable.trim() : "";
    if (!id || !executable) return null;
    const binRel = typeof pkg?.bin === "string" ? pkg.bin : pkg?.bin?.[executable];
    if (typeof binRel !== "string" || !binRel.trim()) return null;
    const resolvedBin = assertInside(root, fs.realpathSync(assertInside(root, path.resolve(root, binRel))));
    return {
      id,
      displayName: String(manifest.displayName || id),
      version: String(manifest.version || pkg.version || "0.0.0"),
      executable,
      pluginDir: root,
      binPath: resolvedBin,
      enabled: enabledSet ? enabledSet.has(id) : true,
    };
  } catch {
    return null;
  }
}

export function discoverPluginClis(overridePaths?: string[], overrideEnabled?: string[]): DiscoveredPluginCli[] {
  const cfg = overridePaths ? { pluginPaths: overridePaths, enabled: overrideEnabled } : readLocalPluginConfig();
  const enabledSet = cfg.enabled ? new Set(cfg.enabled) : undefined;
  const found = new Map<string, DiscoveredPluginCli>();
  for (const rawPath of cfg.pluginPaths) {
    if (!fs.existsSync(rawPath)) continue;
    const direct = inspectPluginDir(rawPath, enabledSet);
    if (direct) {
      if (!found.has(direct.id)) found.set(direct.id, direct);
      continue;
    }
    try {
      for (const entry of fs.readdirSync(rawPath, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const item = inspectPluginDir(path.join(rawPath, entry.name), enabledSet);
        if (item && !found.has(item.id)) found.set(item.id, item);
      }
    } catch {}
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function toKebabFlag(key: string): string {
  return "--" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

/**
 * 展开 `--params-file <jsonPath>` 与 `--stdin-json`，规避 Windows PowerShell 5.1 引号剥离与中文参数截断问题。
 */
export function expandPluginArgs(args: string[], stdinText?: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--params-file" || arg === "--stdin-json") {
      let raw = "";
      if (arg === "--params-file") {
        const file = args[++i];
        if (!file) throw new Error("缺少 --params-file 路径参数");
        raw = fs.readFileSync(file, "utf8");
      } else {
        raw = stdinText !== undefined ? stdinText : fs.readFileSync(0, "utf8");
      }
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`${arg} 必须包含 JSON 对象`);
      }
      for (const [k, v] of Object.entries(parsed)) {
        if (v === undefined || v === null) continue;
        const flag = k.startsWith("--") ? k : toKebabFlag(k);
        if (typeof v === "boolean") {
          if (v) out.push(flag);
        } else if (Array.isArray(v)) {
          for (const item of v) {
            out.push(flag, typeof item === "string" ? item : JSON.stringify(item));
          }
        } else if (typeof v === "object") {
          out.push(flag, JSON.stringify(v));
        } else {
          out.push(flag, String(v));
        }
      }
      continue;
    }
    out.push(arg);
  }
  return out;
}

export function runPluginSubcommand(rawArgs: string[], print: (val: unknown) => void): number {
  const json = rawArgs.includes("--json");
  const args = rawArgs.filter((a) => a !== "--json");
  if (!args.length || args[0] === "--help" || args[0] === "-h") {
    const msg = [
      "dashbear plugin list [--json]",
      "dashbear plugin <pluginId> <subcommand...> [--params-file path.json] [--stdin-json] [--json]",
      "说明：统一分发调用本机已发现插件的 CLI（无需提前将各插件加入系统 PATH），并原生支持 --params-file / --stdin-json 避免 Windows PowerShell 引号转义问题。",
    ].join("\n");
    print(json ? { usage: msg } : msg);
    return 0;
  }
  const plugins = discoverPluginClis();
  if (args[0] === "list") {
    if (json) {
      print({ ok: true, count: plugins.length, plugins });
    } else if (!plugins.length) {
      print("未发现带 CLI 的本机插件。请检查内核 config.json 中的 plugins.paths。");
    } else {
      print(
        plugins
          .map((p) => `  ${p.id.padEnd(14)} ${p.executable.padEnd(20)} v${p.version} ${p.enabled ? "[enabled]" : "[disabled]"}`)
          .join("\n"),
      );
    }
    return 0;
  }
  const pluginId = args[0]!.trim();
  const target = plugins.find((p) => p.id === pluginId || p.executable === pluginId);
  if (!target) {
    print({
      ok: false,
      error: `未找到插件 CLI：${pluginId}`,
      available: plugins.map((p) => p.id),
    });
    return 2;
  }
  const forwarded = expandPluginArgs(rawArgs.slice(1));
  const res = spawnSync(process.execPath, [target.binPath, ...forwarded], {
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: "inherit",
    windowsHide: true,
  });
  if (res.error) {
    print({ ok: false, error: res.error.message });
    return 1;
  }
  return res.status ?? 1;
}
