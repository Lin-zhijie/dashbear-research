const { promises: fs, constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { storeCodex } = require("./codex-cli.cjs");
const { mcodeUserDir } = require("./chat/mcode-home.cjs");
const { bridgeNode } = require("./node-runtime.cjs");
const { powershell } = require("./workbench-tools.cjs");

async function present(file, executable = false) {
  try {
    if (!(await fs.stat(file)).isFile()) return false;
    if (executable) await fs.access(file, constants.X_OK);
    return true;
  } catch { return false; }
}

// New Store builds migrate out of LocalCache and leave the old directory behind.
async function claudeDesktopConfig(win, local, app) {
  const file = "claude_desktop_config.json";
  const standard = path.join(app, "Claude", file);
  if (!win) return standard;
  const family = "claude_pzs8sxrjxfjjc";
  const migrated = path.join(local, "Claude-Data", family, file);
  const cache = path.join(local, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache/Roaming/Claude");
  if (await present(migrated) || await present(path.join(cache, ".user-data-left." + family))) return migrated;
  const old = path.join(cache, file);
  return await present(old) ? old : standard;
}

// Fixed, client-specific evidence. A shared parent, a skills folder or logs are not an installation.
async function discoverAgents({
  env = process.env, home = os.homedir(), platform = process.platform,
  // Isolated scans (e.g. desktop smoke tests) must not probe the host's packages.
  queryStore = env === process.env ? powershell : undefined,
} = {}) {
  const win = platform === "win32";
  const mac = platform === "darwin";
  const user = (...parts) => path.join(home, ...parts);
  const app = env.APPDATA || (mac ? user("Library/Application Support") : user(".config"));
  const local = env.LOCALAPPDATA || user("AppData/Local");
  const xdg = env.XDG_CONFIG_HOME || user(".config");
  const programRoots = [path.join(local, "Programs"), env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean);
  const bins = [...new Set([
    ...(env.PATH || env.Path || "").split(win ? ";" : ":").map(v => v.trim().replace(/^"|"$/g, "")),
    user(".local/bin"), user(".bun/bin"), user(".cargo/bin"), user(".opencode/bin"),
    ...(win ? [path.join(app, "npm"), path.join(local, "Microsoft/WindowsApps"), user("scoop/shims")]
      : ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"]),
  ].filter(dir => path.isAbsolute(dir) && !(win && dir.startsWith("\\\\"))))];
  const openDir = env.OPENCODE_CONFIG_DIR || path.join(xdg, "opencode");
  const openJsonc = path.join(openDir, "opencode.jsonc");
  const openJson = path.join(openDir, "opencode.json");
  const codexHome = env.CODEX_HOME || user(".codex");
  const dshHome = env.DASHBEAR_DSH_HOME || env.DSH_HOME || user(".dsh");
  const legacyCascade = user(".codeium/windsurf/mcp_config.json");
  const cascade = path.join(win ? app : xdg, "devin/mcp_config.json");
  const [claudeConfig, hasCascade, hasLegacy] = await Promise.all([
    claudeDesktopConfig(win, local, app), present(cascade), present(legacyCascade),
  ]);
  let mcodeConfig;
  const override = env.DASHBEAR_MCODE_MCP_CONFIG;
  if (override) {
    // Never resolve a credential-bearing file relative to the project being launched.
    if (path.isAbsolute(override)) mcodeConfig = override;
  } else {
    try { mcodeConfig = path.join(mcodeUserDir(home, env), "mcp.json"); }
    catch { /* An invalid profile must not redirect writes to the default profile. */ }
  }
  const client = (id, name, commands, program, config, options = {}) =>
    ({ id, name, commands, program, config, ...options });
  const agents = [
    client("codex", "Codex", ["codex"], "Codex/Codex.exe", path.join(codexHome, "config.toml"), {
      override: env.DASHBEAR_CODEX_EXE, markers: [path.join(codexHome, "version.json")],
    }),
    client("claude", "Claude Code", ["claude"], null, env.CLAUDE_CONFIG_DIR
      ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json") : user(".claude.json"), { markers: [user(".claude/settings.json")], format: "http" }),
    client("cursor", "Cursor", ["cursor"], "Cursor/Cursor.exe", user(".cursor/mcp.json"), {
      format: "cursor", markers: [path.join(app, "Cursor/User/settings.json")],
    }),
    client("vscode", "VS Code", ["code"], "Microsoft VS Code/Code.exe", path.join(app, "Code/User/mcp.json"), {
      format: "vscode", markers: [path.join(app, "Code/User/settings.json")], bundle: "Visual Studio Code",
    }),
    client("opencode", "OpenCode", ["opencode"], "@opencode-aidesktop/OpenCode.exe",
      env.OPENCODE_CONFIG || (await present(openJsonc) ? openJsonc : openJson), { format: "opencode" }),
    client("gemini", "Gemini CLI", ["gemini"], null, user(".gemini/settings.json"), { format: "httpUrl" }),
    client("qwen", "Qwen Code", ["qwen"], null, user(".qwen/settings.json"), { format: "httpUrl" }),
    client("copilot", "GitHub Copilot CLI", ["copilot"], null, user(".copilot/mcp-config.json"), {
      format: "copilot", markers: [user(".copilot/config.json")],
    }),
    client("antigravity", "Antigravity", ["antigravity", "agy"], "Antigravity/Antigravity.exe",
      env.DASHBEAR_ANTIGRAVITY_MCP_CONFIG || user(".gemini/config/mcp_config.json"),
      { markers: [path.join(app, "Antigravity/User/settings.json")] }),
    client("dsh", "DeepSeek Harness", ["dsh"], "DeepSeek Harness/DeepSeek Harness.exe",
      path.join(dshHome, "cordis.patch.yml"), { markers: [path.join(dshHome, "cordis.yml")] }),
    client("mcode", "MiniMax Code", ["mcode"], "MiniMax Code/MiniMax Code.exe",
      mcodeConfig, { format: "mcode" }),
    client("alma", "Alma", ["alma"], "Alma/Alma.exe", user(".config/alma/mcp.json"), { format: "stdio" }),
    client("claude-desktop", "Claude Desktop", ["claude-desktop"], "Claude/Claude.exe", claudeConfig, {
      bundle: "Claude", format: "stdio",
    }),
    client("windsurf", "Windsurf", ["windsurf"], "Windsurf/Windsurf.exe",
      hasLegacy && !hasCascade ? legacyCascade : cascade, { format: "windsurf" }),
  ];
  let node;
  const found = await Promise.all(agents.map(async agent => {
    const { program, commands, config, override, markers = [] } = agent;
    const candidates = override ? [override] : bins.flatMap(dir => commands.flatMap(cmd =>
      (win ? [".exe", ".cmd", ".bat", ".com"] : [""]).map(ext => path.join(dir, cmd + ext))));
    const desktop = win && program ? programRoots.map(dir => path.join(dir, program))
      : mac && (program || agent.bundle) ? ["/Applications", user("Applications")].map(dir =>
        path.join(dir, (agent.bundle || agent.name) + ".app/Contents/Info.plist")) : [];
    const evidence = [
      ...candidates.map(file => ({ file, source: "命令行" })),
      ...desktop.map(file => ({ file, source: "桌面应用" })),
      ...[config, ...markers].filter(Boolean).map(file => ({ file, source: "本机配置" })),
    ];
    const hits = await Promise.all(evidence.map(({ file, source }) => present(file, !win && source === "命令行")));
    let first = evidence[hits.indexOf(true)];
    if (win && agent.id === "codex" && !override && first?.source !== "命令行" && queryStore) {
      const file = await storeCodex(queryStore);
      if (file) first = { file, source: "命令行" };
    }
    if (!first) return;
    return { id: agent.id, name: agent.name, config, source: first.source, evidence: first.file,
      format: agent.format, command: agent.format === "stdio" ? (node ??= bridgeNode()) : undefined,
      cli: first.source === "命令行" ? first.file : undefined };
  }));
  return found.filter(Boolean);
}
module.exports = { discoverAgents };
