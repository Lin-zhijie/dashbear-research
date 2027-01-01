const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain: rawIpc, dialog, shell, protocol, net } = require("electron");
const { mkdirSync, promises: fs } = require("node:fs");
const path = require("node:path");
const { assertHomeReady, desktopDir, workbenchDir } = require("../shared/dashbear-home.cjs");
const windowsInstall = app.isPackaged && process.platform === "win32";
const development = process.env.DASHBEAR_DEV_PROFILE;
const { productName: appName } = require("../package.json");
const trayName = development ? appName + " 开发版" : appName;
const appId = "com.dashbear.research-kernel.manager" + (development ? ".dev." + path.basename(development) : "");
if (windowsInstall) {
  process.env.DASHBEAR_NODE_EXE = path.resolve(__dirname, "../runtime/node.exe");
}
const { pathToFileURL } = require("node:url");
const {
  configPath,
  ensureLocalConfig,
  ensureUserUiCaller,
  getConfigSummary,
  getRuntimeCredentials,
  getUserUiRuntimeCredentials,
  updateEnabledPlugins,
  updatePluginPaths,
} = require("./lib/config.cjs");
const { createAgentConnections } = require("./lib/agent-connections.cjs");
const { discoverAgents } = require("./lib/agent-discovery.cjs");
const { installSelectedPlugins } = require("./lib/plugin-install.cjs");
const { KernelProcess } = require("./lib/kernel-process.cjs");
const { listTools, resetClients } = require("./lib/mcp-client.cjs");
const { createBackground, digest } = require("./lib/background.cjs");
const { listActiveTopics } = require("./lib/topic-list.cjs");
const { createAgentUsageService } = require("./lib/agent-usage.cjs");
const { readInteractionHistory } = require("./lib/interactions.cjs");
const {
  readTopicReadme,
  writeTopicReadme,
} = require("./lib/topic-readme.cjs");
const { registerAiWorkspace } = require("./lib/ai-topic-workspace.cjs");
const {
  listTopicReports,
  ensureReportsDir,
} = require("./lib/topic-reports.cjs");
const {
  listTopicFiles,
  saveTopicFile,
  readTopicFile,
  resolveWorkspacePath,
  listRunFiles,
  readRunDocument,
  resolveRunFilePath,
} = require("./lib/run-documents.cjs");
const {
  ensurePluginStandaloneRunning,
  listCliCommands,
  resolvePluginUiAssetPath,
  resolvePluginWorkspacePath,
  resolvePluginAsset,
} = require("./lib/plugins.cjs");
const embeddedPlugins = require("./lib/embedded-plugins.cjs").createEmbeddedPlugins();
const { getPluginGuidanceSnapshots, listPlugins, reloadPlugins } = embeddedPlugins;
let refreshChatRoles, closeChatHost, background;
const { ipc: ipcMain, run: monitorTool, frame: onChatFrame } =
  require("./lib/tool-monitor.cjs").monitorTools(rawIpc, () => background);
async function requestTool(endpoint, token, name, input) {
  const { invokeDesktopOperation } = await import("../dist/protocol/operation-client.js");
  return invokeDesktopOperation(endpoint, token, name, input);
}
function callTool(endpoint, token, name, input) {
  return monitorTool("工作台", name, input, () => requestTool(endpoint, token, name, input));
}
let lastEmbeddedGeneration = 0;
async function invokePluginAction(pluginId, scope, action, payload, options) {
  if (action.trim().startsWith("background.")) throw Error("后台维护只能由工作台调度");
  const generation = embeddedPlugins.generation;
  const current = () => generation && generation === embeddedPlugins.generation;
  const result = await monitorTool(pluginId, action, undefined,
    () => embeddedPlugins.invokePluginAction(pluginId, scope, action, payload, options),
    { current, scope: scope.scopeId === "__global__" ? undefined : scope });
  if (!current() || !background) return result;
  return scope.scopeId === "__global__" ? result : background.catalog(scope, pluginId, result);
}
async function chatSources() {
  const options = await pluginOptions();
  return embeddedPlugins.expertSources(configSummary?.plugins?.enabled,options);
}
async function chatRunTool(name,input) {
  const {endpoint,token} = await getUserUiRuntimeCredentials();
  return callTool(endpoint,token,name,input);
}

async function resolveDevTopicsBase() {
  if (!development) return null;
  const dir = path.join(development, "topics");
  try {
    return await fs.realpath(dir);
  } catch {
    return path.resolve(dir);
  }
}

function isInsideOrEqual(base, target) {
  const rel = path.relative(base, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

async function inspectCandidateDirectory(rawPath, mode) {
  const devBase = await resolveDevTopicsBase();
  const input = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!input || input.length > 2048 || /[\0\r\n]/.test(input) || !path.isAbsolute(input)) {
    return {
      exists: false,
      isDirectory: false,
      isEmpty: true,
      fileCount: 0,
      dirCount: 0,
      hasGit: false,
      hasTopicAuth: false,
      looksLikeTopicsParent: false,
      sampleEntries: [],
      ...(devBase ? { devModeBase: devBase } : {}),
    };
  }
  const resolved = path.resolve(input);
  let canonicalPath = resolved;
  let exists = false;
  let isDirectory = false;
  try {
    const stat = await fs.stat(resolved);
    exists = true;
    isDirectory = stat.isDirectory();
    if (isDirectory) canonicalPath = await fs.realpath(resolved);
  } catch {}
  const outsideDevBase = Boolean(devBase && !isInsideOrEqual(devBase, canonicalPath));
  // 从零新建只核对存放位置，不枚举同级项目或读取其课题信息。
  if (!exists || !isDirectory || outsideDevBase || mode === "child") {
    return {
      exists,
      isDirectory,
      canonicalPath,
      isEmpty: true,
      fileCount: 0,
      dirCount: 0,
      hasGit: false,
      hasTopicAuth: false,
      looksLikeTopicsParent: false,
      sampleEntries: [],
      ...(devBase ? { devModeBase: devBase, outsideDevBase } : {}),
    };
  }
  const noise = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
  let fileCount = 0;
  let dirCount = 0;
  let hasGit = false;
  let hasTopicAuth = false;
  let looksLikeTopicsParent = Boolean(devBase && path.relative(devBase, canonicalPath) === "");
  const sampleEntries = [];
  const childDirs = [];
  try {
    const entries = await fs.readdir(canonicalPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git") {
        hasGit = true;
        continue;
      }
      if (entry.name === ".dashbear") {
        try {
          await fs.access(path.join(canonicalPath, ".dashbear", "topic-auth.json"));
          hasTopicAuth = true;
        } catch {}
        continue;
      }
      if (noise.has(entry.name)) continue;
      if (entry.isDirectory()) {
        dirCount++;
        if (childDirs.length < 12 && !entry.name.startsWith(".")) childDirs.push(entry.name);
      } else {
        fileCount++;
      }
      if (!entry.name.startsWith(".") && sampleEntries.length < 24) {
        sampleEntries.push({ name: entry.name, directory: entry.isDirectory() });
      }
    }
  } catch {}
  sampleEntries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  if (!looksLikeTopicsParent && !hasTopicAuth && childDirs.length > 0) {
    for (const dirName of childDirs) {
      try {
        await fs.access(path.join(canonicalPath, dirName, ".dashbear", "topic-auth.json"));
        looksLikeTopicsParent = true;
        break;
      } catch {}
    }
  }
  let existingTopic;
  try {
    const credentials = await getUserUiRuntimeCredentials();
    const { items } = await listActiveTopics(input => requestTool(credentials.endpoint, credentials.token, "research_list_topics", input));
    const key = canonicalPath.toLowerCase();
    const matched = (items || []).find((t) => {
      if (!t?.workspaceRoot) return false;
      return path.resolve(t.workspaceRoot).toLowerCase() === key;
    });
    if (matched) existingTopic = { id: matched.id, title: matched.title };
  } catch {}
  return {
    exists: true,
    isDirectory: true,
    canonicalPath,
    isEmpty: fileCount === 0 && dirCount === 0 && !hasGit,
    fileCount,
    dirCount,
    hasGit,
    hasTopicAuth,
    ...(existingTopic ? { existingTopic } : {}),
    looksLikeTopicsParent,
    sampleEntries: sampleEntries.slice(0, 8),
    ...(devBase ? { devModeBase: devBase, outsideDevBase } : {}),
  };
}

async function createTopicForAi(request) {
  const input = plainObject(request, "创建课题参数无效");
  const title = optionalText(input.title, "课题名称", 120);
  const goal = optionalText(input.goal, "研究目标", 4000);
  const rawWorkspace = requiredText(input.workspaceRoot, "工作区目录", 2048);
  const idempotencyKey = requiredText(input.idempotencyKey, "创建幂等键", 200);
  if (!path.isAbsolute(rawWorkspace)) throw new Error("工作区目录必须是绝对路径");
  const devBase = await resolveDevTopicsBase();
  const credentials = await getUserUiRuntimeCredentials();
  return registerAiWorkspace({ ...input, workspaceRoot: rawWorkspace, title, goal }, devBase, (workspaceRoot) =>
    callTool(credentials.endpoint, credentials.token, "research_create_topic", {
      title,
      goal,
      reuseExisting: input.createDirectory !== true,
      workspaceRoot,
      preferences: {},
      idempotencyKey,
    }),
  );
}

protocol.registerSchemesAsPrivileged([
  { scheme: "dashbear-run-pdf", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  {
    scheme: "dashbear-plugin",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    // 方案 A：宿主用通用 iframe 承载插件自带的 dist-ui/，大核前端零插件源码依赖。
    scheme: "dashbear-plugin-ui",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const projectRoot = path.resolve(__dirname, "..");
const { versionStore, electron: electronPath } = require("./lib/version-store.cjs");
const docsRoot = path.join(projectRoot, "docs", "MCP接口");
const desktopIconPath = path.join(__dirname, "assets", "dashbear.png");
const smokeScreenshot = process.env.DASHBEAR_DESKTOP_SMOKE_SCREENSHOT;
if (smokeScreenshot && process.env.DASHBEAR_DESKTOP_SMOKE_HIDDEN === "1") app.disableHardwareAcceleration();

if (development) {
  require("../shared/development.cjs").validateDevelopmentEnvironment(process.env);
  app.setPath("home", process.env.USERPROFILE);
  app.setPath("appData", process.env.APPDATA);
  app.setAppLogsPath(path.join(development, "logs"));
}
try {
  assertHomeReady(process.env, { desktop: true });
  const profile = desktopDir();
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  if (!development) app.setAppLogsPath(path.join(profile, "logs"));
  const crashDumps = path.join(profile, "Crashpad");
  mkdirSync(crashDumps, { recursive: true, mode: 0o700 });
  app.setPath("crashDumps", crashDumps);
} catch (error) {
  dialog.showErrorBox(appName, error.message);
  app.exit(1);
  return;
}

// Windows uses the application identity, not the BrowserWindow title, for
// taskbar grouping and pinned shortcuts. Set it before any window exists.
app.setName(appName);
if (process.platform === "win32") {
  app.setAppUserModelId(appId);
}

let mainWindow;
let tray;
let kernelProcess;
let configSummary;
let browserGuests;

/**
 * 插件读取的唯一入口：插件 IPC、自定义协议与桥接都从这里取 plugins.paths。
 * 插件发现只认配置路径，任何漏传路径的调用都会扫到空列表，
 * 表现为「插件页已连上、插件 iframe 却报未找到插件」。
 */
async function pluginOptions(extra = {}) {
  if (!configSummary) configSummary = await getConfigSummary();
  return { ...extra, pluginPaths: configSummary?.plugins?.paths };
}
const connections = createAgentConnections(projectRoot, smokeScreenshot && process.env.DASHBEAR_SMOKE_AGENT_HOME
  ? { discover: () => discoverAgents({ home: process.env.DASHBEAR_SMOKE_AGENT_HOME, platform: "win32", env: {
      DASHBEAR_MCODE_MCP_CONFIG: process.env.DASHBEAR_MCODE_MCP_CONFIG,
      DASHBEAR_DSH_HOME: process.env.DASHBEAR_DSH_HOME,
      // A background CLI version check can create ~/.gemini/config during the test.
      DASHBEAR_ANTIGRAVITY_MCP_CONFIG: process.env.DASHBEAR_ANTIGRAVITY_MCP_CONFIG,
    } }) } : {});
let agentStatus = { agents: [] };
let agentQueue = Promise.resolve();
let isQuitting = false;
let relaunchOnQuit;
let relaunching = false;
function publishUpdate(state) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("manager:update-state", state);
}
const updater = development
  ? { snapshot: () => ({ current: app.getVersion(), available: false, development: true }) }
  : windowsInstall
  ? require("./lib/windows-update.cjs").createWindowsUpdater(projectRoot, {
      directory: app.getPath("userData"), publish: publishUpdate, kernel: () => kernelProcess,
      notify: version => tray?.displayBalloon?.({ title: "DashBear 有更新", content: version + " 已就绪，请到设置中更新。" }),
      idle: async () => {
        await closeChatHost?.assertIdle();
        if (isQuitting || embeddedPlugins.busy || background?.busy) throw Error("工作台仍有操作进行中，请稍后重试。");
      },
      quit: quitApplication, relaunch: () => app.relaunch(),
    })
  : require("./lib/app-update.cjs").createUpdater(projectRoot, publishUpdate);
let closeHintShown = false;
let smokeRunning = false;

async function managerTopic(topicId) {
  return lookupRegisteredTopic(topicId, callTool);
}
async function lookupRegisteredTopic(topicId, request) {
  if (typeof topicId !== "string" || !/^top_[0-9a-f-]{36}$/i.test(topicId)) {
    throw new Error("非法课题 ID");
  }
  const credentials = await getUserUiRuntimeCredentials();
  const result = await request(
    credentials.endpoint,
    credentials.token,
    "research_get_topic",
    { topicId },
  );
  const topic = result?.topic;
  if (topic === undefined || typeof topic.workspaceRoot !== "string") {
    throw new Error("课题工作区不可用");
  }
  return topic;
}

// Resolve the current registration independently. A background check must not report
// its own lookup failures as new incidents, or revive a detached tool.
async function backgroundPlugin(job) {
  const generation = embeddedPlugins.generation;
  if (!generation) return;
  const topic = await lookupRegisteredTopic(job.topicId, requestTool);
  if (topic.id !== job.topicId || topic.status !== "active" || digest(topic.workspaceRoot) !== job.root) return;
  // 与记忆任务共用本机登记核对。路径未变也可能已经换了课题。
  await require("./lib/chat/ipc.cjs").scopeRoot(async () => topic, job.topicId);
  const opts = await pluginOptions();
  const plugins = await listPlugins(configSummary?.plugins?.enabled, { ...opts, metadataOnly: true });
  if (!plugins.some(p => p.enabled && p.manifest.id === job.pluginId)) return;
  const scope = { scopeId: topic.id, workspaceRoot: topic.workspaceRoot, displayName: topic.title };
  return (action, payload) => {
    if (generation !== embeddedPlugins.generation) throw Error("内核已切换");
    return embeddedPlugins.invokePluginAction(job.pluginId, scope, action, payload, opts);
  };
}

function topicDocSummary(topic, state) {
  return {
    ...state,
    topic: {
      id: topic.id,
      title: topic.title,
      workspaceRoot: topic.workspaceRoot,
    },
  };
}

function appIcon(size = 256) {
  const fileIcon = nativeImage.createFromPath(desktopIconPath);
  if (!fileIcon.isEmpty()) return fileIcon.resize({ width: size, height: size });
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">',
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">',
    '<stop stop-color="#0f172a"/><stop offset="1" stop-color="#164e63"/></linearGradient></defs>',
    '<rect width="256" height="256" rx="54" fill="url(#g)"/>',
    '<path d="M58 77h80c44 0 68 23 68 51 0 18-10 33-27 42l22 25h-43l-15-17h-37v17H58V77zm48 37v29h31c11 0 19-6 19-15 0-9-8-14-19-14h-31z" fill="#67e8f9"/>',
    '<circle cx="74" cy="62" r="12" fill="#f59e0b"/>',
    "</svg>",
  ].join("");
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  ).resize({ width: size, height: size });
}

function snapshot() {
  return {
    pluginGeneration: embeddedPlugins.generation,
    kernel: kernelProcess?.snapshot(configSummary) ?? {
      state: "stopped",
      error: undefined,
      logs: [],
    },
    agentStatus,
    config: configSummary,
    configPath: configPath(),
  };
}

// Supervisor replacements can occur without a click in this window. Observe the
// local runtime file only. Probe the endpoint on change and while recovering.
function watchKernelInstance() {
  const { watchFile, unwatchFile } = require("node:fs");
  const { runtimePaths } = require("./lib/kernel-runtime.cjs");
  const file = runtimePaths(configPath()).state;
  let timer;
  let closed = false;
  async function refresh() {
    if (closed || !configSummary || kernelProcess.busy) return;
    const next = await kernelProcess.refresh(configSummary).catch(() => null);
    if (closed || !next) return;
    if (next.state === "starting") schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (!closed) timer = setTimeout(refresh, 750);
  }
  watchFile(file, { persistent: false, interval: 1000 }, schedule);
  app.once("will-quit", () => { closed = true; clearTimeout(timer); unwatchFile(file, schedule); });
}

function publishState() {
  if (kernelProcess) {
    embeddedPlugins.observe(kernelProcess.snapshot(configSummary));
    const gen = embeddedPlugins.generation;
    background?.observe(gen);
    if (gen > lastEmbeddedGeneration) {
      lastEmbeddedGeneration = gen;
      void refreshChatRoles?.().catch(() => {});
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("manager:state", snapshot());
  }
  if (tray) {
    const state = snapshot().kernel.state;
    tray.setToolTip(`${trayName} 内核：${state}`);
  }
}

// 标题栏（Window Controls Overlay）：与顶栏同高；默认取浅色主题配色，渲染层首帧会按实际主题覆盖。
const SUPPORTS_TITLE_BAR_OVERLAY = process.platform === "win32";
const TITLE_BAR_OVERLAY_HEIGHT = 44;
const DEFAULT_TITLE_BAR_OVERLAY = { color: "#ffffff", symbolColor: "#18181b" };

function normalizeOverlayColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim())
    ? value.trim().toLowerCase()
    : null;
}

/** 把渲染层解析好的主题配色应用到窗口标题栏；不支持或参数非法时如实返回未应用。 */
function applyTitleBarTheme(request) {
  if (!SUPPORTS_TITLE_BAR_OVERLAY || !mainWindow || mainWindow.isDestroyed()) {
    return { applied: false, reason: "unsupported" };
  }
  if (typeof mainWindow.setTitleBarOverlay !== "function") {
    return { applied: false, reason: "unsupported" };
  }
  const color = normalizeOverlayColor(request?.color);
  const symbolColor = normalizeOverlayColor(request?.symbolColor);
  if (!color || !symbolColor) return { applied: false, reason: "invalid-color" };
  mainWindow.setTitleBarOverlay({ color, symbolColor, height: TITLE_BAR_OVERLAY_HEIGHT });
  return { applied: true };
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: appName,
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: "#1a1a1e",
    icon: appIcon(256),
    autoHideMenuBar: true,
    // Windows：隐藏系统原生标题栏（否则窗口顶部是一条不随应用主题变化的灰边），
    // 只保留系统绘制的最小化 / 最大化 / 关闭按钮，颜色由渲染层按主题下发。
    ...(SUPPORTS_TITLE_BAR_OVERLAY
      ? {
          titleBarStyle: "hidden",
          titleBarOverlay: { ...DEFAULT_TITLE_BAR_OVERLAY, height: TITLE_BAR_OVERLAY_HEIGHT },
        }
      : {}),
    webPreferences: {
      backgroundThrottling: !(smokeScreenshot && process.env.DASHBEAR_DESKTOP_SMOKE_HIDDEN === "1"),
      preload: path.join(__dirname, "preload.cjs"),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      plugins: true,
    },
  });
  if (process.platform === "win32") {
    // Keep the project argument when Windows rebuilds a shortcut from the running window.
    mainWindow.setAppDetails({
      appId,
      appIconPath: path.join(__dirname, "assets", "dashbear.ico"),
      appIconIndex: 0,
      relaunchCommand: development
        ? '"' + process.env.DASHBEAR_NODE_EXE + '" "' + path.join(projectRoot, "scripts/development.cjs") + '" desktop'
        : '"' + process.execPath + '" "' + projectRoot + '"',
      relaunchDisplayName: appName,
    });
  }
  browserGuests.bind(mainWindow);
  mainWindow.loadFile(path.join(__dirname, "renderer-dist", "index.html"));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", event => event.preventDefault());
  // Windows/Linux 鼠标侧键（XBUTTON1/XBUTTON2）与多媒体前进后退键会触发 app-command，
  // 即使指针停留在 PDF iframe 上也能捕获，统一转发给渲染层历史栈处理。
  mainWindow.on("app-command", (event, cmd) => {
    if (cmd === "browser-backward") {
      event.preventDefault();
      mainWindow.webContents.send("manager:history-navigate", {
        direction: "back",
        source: "ipc-app-command",
      });
    } else if (cmd === "browser-forward") {
      event.preventDefault();
      mainWindow.webContents.send("manager:history-navigate", {
        direction: "forward",
        source: "ipc-app-command",
      });
    }
  });
  // macOS 三指滑动后退/前进手势
  mainWindow.on("swipe", (_event, direction) => {
    if (direction === "left") {
      mainWindow.webContents.send("manager:history-navigate", {
        direction: "back",
        source: "ipc-swipe",
      });
    } else if (direction === "right") {
      mainWindow.webContents.send("manager:history-navigate", {
        direction: "forward",
        source: "ipc-swipe",
      });
    }
  });
  // 浏览器标准前进/后退快捷键（Windows/Linux: Alt+←/→，macOS: Cmd+[/]，以及硬件 BrowserBack/BrowserForward 键）
  // 使用 before-input-event 确保焦点位于内嵌 PDF iframe 时也能响应。
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    const isMac = process.platform === "darwin";
    const isBack =
      input.key === "BrowserBack" ||
      (!isMac && input.alt && !input.control && !input.meta && !input.shift && input.key === "ArrowLeft") ||
      (isMac && input.meta && !input.control && !input.alt && !input.shift && input.key === "[");
    const isForward =
      input.key === "BrowserForward" ||
      (!isMac && input.alt && !input.control && !input.meta && !input.shift && input.key === "ArrowRight") ||
      (isMac && input.meta && !input.control && !input.alt && !input.shift && input.key === "]");
    if (isBack || isForward) {
      event.preventDefault();
      mainWindow.webContents.send("manager:history-navigate", {
        direction: isBack ? "back" : "forward",
        source: "ipc-keyboard",
      });
    }
  });
  // 原生编辑右键菜单：为所有输入框与选中文本补齐 剪切/复制/粘贴/全选（自定义右键菜单已 preventDefault 时不会触发）。
  mainWindow.webContents.on("context-menu", (_event, params) => {
    const hasSelection = Boolean(params.selectionText && params.selectionText.trim());
    if (!params.isEditable && !hasSelection) return;
    const template = params.isEditable
      ? [
          { label: "撤销", role: "undo", enabled: params.editFlags.canUndo },
          { label: "重做", role: "redo", enabled: params.editFlags.canRedo },
          { type: "separator" },
          { label: "剪切", role: "cut", enabled: params.editFlags.canCut },
          { label: "复制", role: "copy", enabled: params.editFlags.canCopy },
          { label: "粘贴", role: "paste", enabled: params.editFlags.canPaste },
          { type: "separator" },
          { label: "全选", role: "selectAll", enabled: params.editFlags.canSelectAll },
        ]
      : [
          { label: "复制", role: "copy", enabled: params.editFlags.canCopy },
        ];
    Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });
  mainWindow.once("ready-to-show", () => {
    if (smokeScreenshot && process.env.DASHBEAR_DESKTOP_SMOKE_HIDDEN === "1") {
      mainWindow.setContentSize(1920, 1030);
      return;
    }
    if (smokeScreenshot && (process.env.DASHBEAR_DESKTOP_SMOKE_CHAT_ONLY === "1" ||
        process.env.DASHBEAR_DESKTOP_SMOKE_RESTART === "1")) return;
    mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.webContents.on("will-prevent-unload", event => {
    const discard = dialog.showMessageBoxSync(mainWindow, {
      type: "warning", buttons: ["继续编辑", "丢弃更改"], defaultId: 0, cancelId: 0,
      message: "课题文件还有未保存的更改，离开页面将丢弃这些更改。",
    });
    if (discard === 1) event.preventDefault();
    else {
      isQuitting = false;
      if (relaunchOnQuit === "windows-install") updater.cancel();
      relaunchOnQuit = undefined;
      showWindow();
    }
  });
  mainWindow.on("close", event => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
    if (!closeHintShown && tray) {
      closeHintShown = true;
      tray.displayBalloon?.({
        title: trayName + " 已隐藏",
        content: "右键托盘可退出管理台，内核运行状态不受影响。",
        iconType: "info",
      });
    }
  });
  mainWindow.on("closed", () => { mainWindow = undefined; });
}

function createTray() {
  tray = new Tray(appIcon(32));
  tray.setToolTip(trayName + " 内核：启动中");
  const menu = Menu.buildFromTemplate([
    { label: "显示 " + trayName, click: showWindow },
    { label: "启动内核", click: () => void startKernel().catch(showControlError) },
    { label: "停止内核", click: () => void stopKernel().catch(showControlError) },
    { label: "重启 " + appName, click: () => void quitApplication("restart") },
    { type: "separator" },
    {
      label: "退出管理台（内核继续运行）",
      click: () => {
        void quitApplication();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("double-click", showWindow);
  return menu;
}

// Serialize detection and writes so a slower scan cannot undo a switch in the UI.
function inspectAgentLinks(change) {
  const task = agentQueue.then(async () => {
    if (development) {
      if (change) throw Error("开发模式不修改日常客户端的 MCP 登记。");
      agentStatus = { agents: [] };
      publishState();
      return { state: snapshot() };
    }
    let message;
    let failure;
    if (change) {
      try { message = await connections.setEnabled(change.id, change.enabled); }
      catch (error) { failure = error; }
    }
    try {
      agentStatus = await connections.scan();
    } catch {
      agentStatus = { agents: [], error: "未能读取本机内核连接配置，请检查配置后重试。" };
    }
    publishState();
    if (failure) throw failure;
    if (change) {
      const row = agentStatus.agents.find(a => a.id === change.id);
      if (row?.kind !== "switch" || row.registered !== change.enabled || row.needsHeader) {
        throw Error("未能核实客户端登记，请重新检测。");
      }
    }
    return { state: snapshot(), message };
  });
  agentQueue = task.catch(() => {});
  return task;
}

function showControlError(error) {
  void dialog.showMessageBox(mainWindow, { type: "error", title: "内核操作未完成", message: error.message });
}

async function startKernel({ automatic = false } = {}) {
  await ensureLocalConfig(projectRoot);
  await ensureUserUiCaller();
  configSummary = await getConfigSummary();
  const result = automatic
    ? await kernelProcess.initialize(configSummary)
    : await kernelProcess.start(configSummary);
  publishState();
  await inspectAgentLinks();
  return result;
}

async function stopKernel() {
  configSummary = await getConfigSummary();
  const result = await kernelProcess.stop(configSummary);
  // 注册配置仍然存在；运行端点已停止，不能沿用先前的“可连通”。
  agentStatus = { ...agentStatus, connectivity: { ready: false, stage: "stopped" } };
  publishState();
  return result;
}

async function restartKernel() {
  configSummary = await getConfigSummary();
  const result = await kernelProcess.restart(configSummary);
  configSummary = await getConfigSummary();
  publishState();
  await inspectAgentLinks();
  return result;
}

async function quitApplication(relaunchAction) {
  if (isQuitting) return;
  isQuitting = true;
  // 只记录第一次退出请求。编辑器可取消退出，确认关闭前不触碰内核。
  relaunchOnQuit = relaunchAction;
  app.quit();
}

const { runDesktopSmoke } = require("./lib/smoke-capture.cjs");

async function runSmokeCapture(trayMenu) {
  if (!smokeScreenshot || smokeRunning) return;
  smokeRunning = true;
  await runDesktopSmoke({
    trayMenu,
    mainWindow,
    smokeScreenshot,
    configSummary,
    kernelProcess,
    getRuntimeCredentials: getUserUiRuntimeCredentials,
    callTool,
    snapshot,
    showWindow,
    appIcon,
    quitApplication,
  });
}

const RUN_TYPES = new Set(["explore", "change", "daily"]);

function optionalTopicId(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^top_[0-9a-f-]{36}$/i.test(value)) {
    throw new Error("非法课题 ID");
  }
  return value;
}

function runId(value) {
  if (typeof value !== "string" || !/^run_[0-9a-f-]{36}$/i.test(value)) {
    throw new Error("非法 Run ID");
  }
  return value;
}

function runListInput(request) {
  const input = typeof request === "string" ? { topicId: request } : request;
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Run 列表参数无效");
  }
  const topicId = optionalTopicId(input.topicId);
  if (["queue", "status", "includeArchived"].some(key => key in input)) throw Error("任务列表筛选参数已停用，请更新客户端");
  const { sortBy = "activity", direction = "desc" } = input;
  if (!["activity", "created"].includes(sortBy) || !["asc", "desc"].includes(direction)) throw Error("任务排序参数无效");
  const runType = input.runType === undefined || input.runType === "" ? undefined : input.runType;
  if (runType !== undefined && !RUN_TYPES.has(runType)) throw new Error("非法 Run 类型");
  const limit = Math.min(Math.max(Number(input.limit) || 30, 1), 100);
  const search = typeof input.search === "string" ? input.search.trim().slice(0, 200) : "";
  const cursor = typeof input.cursor === "string" && input.cursor ? input.cursor : undefined;
  const favorite = typeof input.favorite === "boolean" ? input.favorite : undefined;
  return {
    limit,
    view: input.view === "counts" ? "counts" : "navigation",
    sortBy, direction,
    ...(favorite === undefined ? {} : { favorite }),
    ...(topicId === undefined ? {} : { topicId }),
    ...(runType === undefined ? {} : { runType }),
    ...(search ? { search } : {}),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

function plainObject(value, message) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(message);
  }
  return value;
}

/** 管理台入口只接受非空文本：长度上限与内核输入 schema 保持一致。 */
function requiredText(value, label, maxLength) {
  if (typeof value !== "string") throw new Error(`${label}必须是非空字符串`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error(`${label}不能为空`);
  if (trimmed.length > maxLength) throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  return trimmed;
}

/** 允许留空的文本：缺省、null 或纯空白都归一为空串，长度上限与内核输入 schema 一致。 */
function optionalText(value, label, maxLength) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error(`${label}必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  return trimmed;
}

function runRequest(action, body) {
  return monitorTool("任务管理", action, body, () => requestRun(action, body));
}

async function requestRun(action, body) {
  const {endpoint, token} = await getUserUiRuntimeCredentials();
  const response = await fetch(new URL("/desktop/runs/" + action, endpoint), {
    method: "POST", redirect: "error",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const reply = await response.json();
  if (!response.ok || !reply.ok) throw Error(reply?.error?.message || "内核无法完成任务请求");
  return reply.data;
}

function registerIpc() {
  browserGuests = require("./lib/browser-ipc.cjs").registerBrowser({
    electron: { app, ipcMain, safeStorage: require("electron").safeStorage }, getWindow: () => mainWindow,
    getKernelUrl: () => configSummary?.endpoint ?? "http://127.0.0.1:37621/mcp",
  });
  let installing = false;
  const managed = require("./lib/managed-plugins.cjs");
  async function sourcePlugin(state, install) {
    const plan = await managed.plan(undefined, state.current);
    if (!install || !plan) return { ...state, plugin: plan?.view };
    if (installing) throw Error("已有插件正在安装。");
    installing = true;
    try {
      const change = await managed.stage(plan);
      await managed.switchRegistration(change);
      const cli = await managed.installCommand(change);
      configSummary = await getConfigSummary();
      await reloadPlugins(await pluginOptions());
      await refreshChatRoles?.();
      publishState();
      const result = await managed.plan(undefined, state.current);
      return { ...state, plugin: { ...result.view, cli }, message: "已安装。请保存工作并重启内核和插件。" };
    } finally { installing = false; }
  }
  ipcMain.handle("manager:app-update", async (event, action) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame) throw Error("请从工作台操作。");
    const state = updater.snapshot();
    if (state.progress || isQuitting) return state;
    if (windowsInstall) return updater.perform(action);
    if (action === "status" || action === "install-plugin") return sourcePlugin(state, action === "install-plugin");
    if (development) throw Error("开发版始终运行当前源码，请在源码目录更新并构建。");
    if (action === "check") return updater.perform(action);
    if (!["prepare", "activate", "rollback"].includes(action)) throw Error("未知更新操作。");
    if ((await getConfigSummary()).runtime.mode === "windows-task") {
      throw Error("当前内核由系统任务管理，需由管理员更新部署镜像。");
    }
    if (isQuitting) return state;
    const prepare = action === "prepare";
    const version = prepare ? state.available && state.latest : action === "rollback" ? state.previous : state.ready;
    if (!version) throw Error("没有可用版本，请重新检查。");
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "question", buttons: ["取消", prepare ? "下载并构建" : "重启并切换"], defaultId: 0, cancelId: 0,
      message: (prepare ? "准备 DashBear v" : "切换到 DashBear v") + version + "？",
      detail: prepare
        ? "将获取 GitHub 官方仓库 Lin-zhijie/dashbear-research 的对应标签，安装依赖并在独立目录构建。准备期间可以继续工作。"
        : "请先保存工作。工作台将重启，运行中的内核会短暂断开，命令行工具也会切换。版本切换不会回退数据库。",
    });
    if (choice !== 1) return state;
    if (prepare) return updater.perform(action);
    void quitApplication(action);
    return state;
  });
  ipcMain.handle("manager:set-titlebar-theme", async (_event, request) => applyTitleBarTheme(request));
  ipcMain.handle("manager:feedback", (event, data) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame) throw Error("请从工作台提交反馈。");
    return require("./lib/feedback.cjs").sendFeedback(data);
  });
  ipcMain.handle("manager:get-state", async () => {
    if (configSummary) await kernelProcess.refresh(configSummary);
    return snapshot();
  });
  ipcMain.handle("manager:start-kernel", async () => {
    await startKernel();
    return snapshot();
  });
  ipcMain.handle("manager:stop-kernel", async () => {
    await stopKernel();
    await resetClients();
    return snapshot();
  });
  ipcMain.handle("manager:restart-kernel", async () => {
    await resetClients();
    await restartKernel();
    return snapshot();
  });
  ipcMain.handle("manager:detect-agents", async () => (await inspectAgentLinks()).state);
  ipcMain.handle("manager:set-agent-mcp", (event, id, enabled) => {
    if (event.senderFrame !== mainWindow.webContents.mainFrame) throw Error("请从管理台操作。");
    return inspectAgentLinks({ id, enabled });
  });
  ipcMain.handle("manager:list-tools", async () => {
    const { endpoint, token } = await getRuntimeCredentials({ agentOnly: true });
    return listTools(endpoint, token);
  });
  ipcMain.handle("manager:list-cli", async () => {
    const summary = await getConfigSummary();
    return listCliCommands(projectRoot, summary.plugins?.enabled, { pluginPaths: summary.plugins?.paths });
  });
  const docPath = async name => {
    if (["CLI.md", "插件CLI.md"].includes(name)) return path.join(projectRoot, "docs", name);
    if (/^research_\w+\.md$/.test(name)) {
      const api = path.join(docsRoot, name);
      try { await fs.access(api); } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return path.join(projectRoot, "docs", "操作参考", name);
      }
      return api;
    }
    return path.join(docsRoot, name);
  };
  ipcMain.handle("manager:list-docs", async () => {
    const references = path.join(projectRoot, "docs", "操作参考");
    const [mcp, cli] = await Promise.all([fs.readdir(docsRoot), fs.readdir(references)]);
    const names = ["CLI.md", "插件CLI.md", ...mcp.filter(n => n.endsWith(".md")).sort(),
      ...cli.filter(n => /^research_\w+\.md$/.test(n)).sort()];
    // 目录只取标题，正文在选中后读取。
    return Promise.all(names.map(async name => {
      const file = await fs.open(await docPath(name), "r");
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(512), 0, 512, 0);
        const title = buffer.toString("utf8", 0, bytesRead).match(/^#\s+(.+)$/m)?.[1] ?? name;
        return { name, title };
      } finally {
        await file.close();
      }
    }));
  });
  ipcMain.handle("manager:read-doc", async (_event, name) => {
    if (typeof name !== "string" || path.basename(name) !== name || !name.endsWith(".md")) {
      throw new Error("非法帮助文档名称");
    }
    const target = await docPath(name);
    return { name, content: await fs.readFile(target, "utf8") };
  });
  ipcMain.handle("manager:list-topics", async () => {
    const credentials = await getUserUiRuntimeCredentials();
    return listActiveTopics(input => callTool(credentials.endpoint, credentials.token, "research_list_topics", { ...input, includeActivity: true }));
  });
  // 管理端不传路径、模板或插件清单，内核以运行态快照核对课题身份。
  async function l1(request) {
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "desktop_l1", request);
  }
  ipcMain.handle("manager:get-topic-agents", (_event, topicId) => l1({ action: "read", topicId }));
  ipcMain.handle("manager:save-topic-agents", (_event, request) => l1({ ...request, action: "save" }));
  ipcMain.handle("manager:l1-preview", (_event, topicId) => l1({ action: "preview", topicId }));
  ipcMain.handle("manager:l1-inspect", () => l1({ action: "inspect" }));
  ipcMain.handle("manager:l1-sync", (_event, request) => l1({ ...request, action: "sync" }));
  ipcMain.handle("manager:get-topic-readme", async (_event, topicId) => {
    const topic = await managerTopic(topicId);
    return topicDocSummary(topic, await readTopicReadme(topic.workspaceRoot));
  });
  ipcMain.handle("manager:save-topic-readme", async (_event, request) => {
    if (request === null || typeof request !== "object" || Array.isArray(request)) {
      throw new Error("README 保存参数无效");
    }
    const topic = await managerTopic(request.topicId);
    const saved = await writeTopicReadme(topic.workspaceRoot, {
      content: request.content,
      expectedHash: request.expectedHash ?? null,
    });
    return topicDocSummary(topic, saved);
  });
  ipcMain.handle("manager:create-topic", async (_event, request) => {
    const input = plainObject(request, "创建课题参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_create_topic", {
      title: optionalText(input.title, "课题名称", 120),
      goal: optionalText(input.goal, "研究目标", 4000),
      reuseExisting: true,
      workspaceRoot: requiredText(input.workspaceRoot, "工作区目录", 2048),
      preferences: {},
      idempotencyKey: requiredText(input.idempotencyKey, "创建幂等键", 200),
    });
  });
  ipcMain.handle("manager:rename-topic", async (_event, request) => {
    const input = plainObject(request, "重命名课题参数无效");
    const topicId = optionalTopicId(input.topicId);
    if (!topicId) throw new Error("缺少课题 ID");
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error("课题版本无效");
    const title = requiredText(input.title, "课题名称", 120);
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_update_topic", {
      topicId, expectedVersion: input.expectedVersion, patch: { title },
    });
  });
  ipcMain.handle("manager:delete-topic", async (_event, topic) => {
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_delete_topic", {
      topicId: topic.topicId,
      expectedVersion: topic.version,
      confirmTopicId: topic.topicId,
      reason: topic.reason,
    });
  });
  ipcMain.handle("manager:list-topic-runs", async (_event, topicId) => {
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_list_runs",
      runListInput({ topicId, limit: 100 }),
    );
  });
  ipcMain.handle("manager:list-runs", async (_event, request) => {
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_list_runs",
      runListInput(request),
    );
  });
  ipcMain.handle("manager:get-run", async (_event, value) => {
    const credentials = await getUserUiRuntimeCredentials();
    const id = runId(value);
    try {
      return await callTool(credentials.endpoint, credentials.token, "research_get_run", {runId: id});
    } catch (error) {
      const history = await runRequest("cleanup/history", {}).catch(() => null);
      const record = history?.items?.find(row => row.runId === id && row.action !== "tmp");
      if (record && (record.action === "removed" || record.action === "purged")) {
        const when = new Date(record.at).toLocaleString();
        const recovery = record.recoverUntil
          ? "可在 " + new Date(record.recoverUntil).toLocaleString() + " 前从设置的清理记录中恢复。"
          : "恢复期限已过。";
        throw Error("此任务已于 " + when + " 清理。" + recovery);
      }
      throw error;
    }
  });
  ipcMain.handle("manager:delete-run", async (_event, run) => {
    const input = plainObject(run, "Run 删除参数无效");
    if (input.deleteFiles) throw Error("取消登记仅保留文件，不支持同步删除");
    const credentials = await getUserUiRuntimeCredentials();
    const deleted = await callTool(credentials.endpoint, credentials.token, "research_delete_run", {
      runId: runId(input.runId),
      expectedVersion: Number(input.expectedVersion),
      confirmRunId: runId(input.confirmRunId ?? input.runId),
      reason: input.reason,
    });
    return deleted;
  });
  ipcMain.handle("manager:get-run-settings", async () => {
    const { readRunSettings } = await import("../dist/application/run-settings.js");
    return readRunSettings(configPath());
  });
  ipcMain.handle("manager:save-run-settings", async (_event, input) => {
    const { saveRunSettings } = await import("../dist/application/run-settings.js");
    return saveRunSettings(configPath(), input);
  });
  for (const action of ["preview", "history", "restore", "protect"]) {
    ipcMain.handle("manager:run-cleanup-" + action, (_event, input) => runRequest("cleanup/" + action, input ?? {}));
  }
  ipcMain.handle("manager:set-run-favorite", async (_event, request) => {
    const input = plainObject(request, "Run 收藏参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_set_run_favorite", {
      runId: runId(input.runId),
      favorite: input.favorite === true,
    });
  });
  ipcMain.handle("manager:release-run-workspace", async (_event, request) => {
    const input = plainObject(request, "工作区释放参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_release_run_workspace", {
      runId: runId(input.runId),
      expectedVersion: Number(input.expectedVersion),
      reason: input.reason,
    });
  });
  ipcMain.handle("manager:validate-patch", async (_event, request) => {
    const input = plainObject(request, "Patch 校验参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_validate_patch", {
      runId: runId(input.runId),
      patchId: String(input.patchId || ""),
    });
  });
  ipcMain.handle("manager:apply-patch", async (_event, request) => {
    const input = plainObject(request, "Patch 应用参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_apply_patch", {
      runId: runId(input.runId),
      patchId: String(input.patchId || ""),
    });
  });
  ipcMain.handle("manager:reverse-patch", async (_event, request) => {
    const input = plainObject(request, "Patch 撤销参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_reverse_patch", {
      runId: runId(input.runId),
      patchId: String(input.patchId || ""),
      ...(typeof input.reason === "string" && input.reason.trim() ? { reason: input.reason.trim() } : {}),
    });
  });
  ipcMain.handle("manager:reconcile-runs", async (_event, request) => {
    const input = plainObject(request, "Run 对账参数无效");
    const topicId = optionalTopicId(input.topicId);
    if (topicId === undefined) throw new Error("Run 对账必须选择课题");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_reconcile_runs", {
      topicId,
      dryRun: input.dryRun !== false,
      repairIndexes: input.repairIndexes === true,
      quarantineUnregistered: input.quarantineUnregistered === true,
      syncFromDisk: input.syncFromDisk === true,
      includeTombstoned: input.includeTombstoned === true,
      reason: input.reason,
    });
  });
  ipcMain.handle("manager:get-topic-handoff", async (_event, topicId) => {
    if (typeof topicId !== "string" || !/^top_[0-9a-f-]{36}$/i.test(topicId)) {
      throw new Error("非法课题 ID");
    }
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_topic_handoff", {
      direction: "in",
      topicId,
      claim: false,
    });
  });
  async function runDirectory(input) {
    const targetRunId = runId(input.runId);
    if (typeof input.directoryPath === "string" && input.directoryPath) return input.directoryPath;
    const credentials = await getUserUiRuntimeCredentials();
    const detail = await callTool(credentials.endpoint, credentials.token, "research_get_run", { runId: targetRunId });
    if (!detail?.run?.directoryPath) throw new Error("无法获取 Run 目录路径");
    return detail.run.directoryPath;
  }
  ipcMain.handle("manager:read-run-document", async (_event, request) => {
    const input = plainObject(request, "Run 文档读取参数无效");
    return readRunDocument(await runDirectory(input), input.relativePath, false);
  });
  ipcMain.handle("manager:list-run-files", async (_event, request) => {
    const input = plainObject(request, "Run 文件列表参数无效");
    return listRunFiles(await runDirectory(input), input.folder, input.recursive === true);
  });

  // 只接受课题 ID 和相对路径。合并同一课题并发读取时的目录查询。
  const pendingRoots = new Map();
  function topicRoot(id) {
    if (!pendingRoots.has(id)) {
      pendingRoots.set(id, managerTopic(id).then(topic => topic.workspaceRoot)
        .finally(() => pendingRoots.delete(id)));
    }
    return pendingRoots.get(id);
  }
  ipcMain.handle("manager:validate-link-file", async (_event, topicId, relativePath) => {
    const file = await resolveWorkspacePath(await topicRoot(topicId), relativePath);
    if (!file.exists || !file.isFile) throw Error("目标文件不存在或不是普通文件。");
  });
  require("./lib/mcode-login.cjs").registerMcodeLogin({
    app, ipcMain, getWindow: () => mainWindow, dir: workbenchDir(app.getPath("userData")), guests: browserGuests,
  });
  const agentUsage = createAgentUsageService(workbenchDir(app.getPath("userData")));
  ipcMain.handle("manager:get-agent-usage", (_event, options) =>
    agentUsage.getUsage({ force: Boolean(options?.force) }));
  ipcMain.handle("manager:list-topic-files", async (_event, { topicId, relativePath }) =>
    listTopicFiles(await topicRoot(topicId), relativePath));
  require("./lib/topic-directory-watch.cjs").registerTopicDirectoryWatch(ipcMain, () => mainWindow, topicRoot);
  ipcMain.handle("manager:list-topic-reports", async (_event, topicId) =>
    listTopicReports(await topicRoot(topicId)));
  ipcMain.handle("manager:ensure-reports-dir", async (_event, topicId) =>
    ensureReportsDir(await topicRoot(topicId)));
  ipcMain.handle("manager:read-topic-file", async (_event, request) =>
    readTopicFile(await topicRoot(request.topicId), request.relativePath, request));
  const MAX_DOCX_BYTES = 64 * 1024 * 1024;
  ipcMain.handle("manager:read-topic-docx", async (event, request) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame) throw Error("请从文件台操作。");
    const input = plainObject(request, "Word 文档参数无效");
    const relativePath = typeof input.relativePath === "string" ? input.relativePath : "";
    const file = input.topicId
      ? await resolveWorkspacePath(await topicRoot(input.topicId), relativePath)
      : await resolveRunFilePath(await runDirectory({ runId: input.runId }), relativePath);
    if (!file.isFile || path.extname(file.relativePath).toLowerCase() !== ".docx") {
      throw Error("Word 文档不存在或格式不支持");
    }
    if (file.size > MAX_DOCX_BYTES) {
      throw Error("Word 文档超过 64 MB，请点击右上角「外部打开」使用本地 Word 查看。");
    }
    return fs.readFile(file.absolutePath);
  });
  ipcMain.handle("manager:save-topic-file", async (_event, request) => {
    const saved = await saveTopicFile(await topicRoot(request.topicId), request);
    if (saved.hash !== request.expectedHash && /^runs[\\/]/i.test(request.relativePath)) {
      try {
        await runRequest("activity", {topicId:request.topicId, relativePath:request.relativePath});
      } catch (error) {
        // The atomic rename succeeded. Keep the editor hash current even if the kernel disconnects.
        console.warn("已保存文件，未能同步任务活动时间", error);
      }
    }
    return saved;
  });
  const { topicFileAction } = require("./lib/topic-file-actions.cjs");
  async function actOnTopicFile(event, request, action) {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame) throw Error("请从文件台操作。");
    const { topicId, relativePath } = plainObject(request, "文件参数无效");
    return topicFileAction(await topicRoot(topicId), relativePath, action, { shell, dialog, window: mainWindow });
  }
  ipcMain.handle("manager:reveal-topic-file", (event, request) => actOnTopicFile(event, request, "reveal"));
  ipcMain.handle("manager:open-topic-file", (event, request) => actOnTopicFile(event, request, request?.action));

  // PDF 由 Chromium 直接读取，不把二进制内容经 IPC 复制进文档缓存。
  protocol.handle("dashbear-run-pdf", async request => {
    try {
      const url = new URL(request.url);
      const relativePath = url.searchParams.get("path");
      if (url.hostname !== "document" || !relativePath || !/\.pdf$/i.test(relativePath)) {
        return new Response("Not Found", { status: 404 });
      }
      const topicId = url.searchParams.get("topic");
      const file = topicId
        ? await resolveWorkspacePath(await topicRoot(topicId), relativePath)
        : await resolveRunFilePath(await runDirectory({ runId: url.searchParams.get("run") }), relativePath);
      if (!file.isFile || path.extname(file.relativePath).toLowerCase() !== ".pdf") {
        return new Response("Not Found", { status: 404 });
      }
      const upstream = await net.fetch(pathToFileURL(file.absolutePath).href);
      const headers = new Headers(upstream.headers);
      headers.set("Content-Type", "application/pdf");
      headers.set("Access-Control-Allow-Origin", "null");
      headers.set("Content-Disposition", "inline");
      headers.set("Cache-Control", "no-store");
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch {
      return new Response("无法读取此 PDF", { status: 404 });
    }
  });
  ipcMain.handle("manager:open-run-path", async (_event, request) => {
    const input = plainObject(request, "Run 路径打开参数无效");
    const targetRunId = runId(input.runId);
    const credentials = await getUserUiRuntimeCredentials();
    const detail = await callTool(credentials.endpoint, credentials.token, "research_get_run", {
      runId: targetRunId,
    });
    if (!detail?.run?.directoryPath) {
      throw new Error("无法获取 Run 目录路径");
    }
    const resolved = await resolveRunFilePath(detail.run.directoryPath, input.relativePath ?? ".");
    if (!resolved.exists) {
      throw new Error(`文件或目录不存在：${resolved.relativePath}`);
    }
    if (input.mode === "open") {
      const openError = await shell.openPath(resolved.absolutePath);
      if (openError) throw new Error(openError);
    } else {
      shell.showItemInFolder(resolved.absolutePath);
    }
    return { ok: true, relativePath: resolved.relativePath };
  });
  async function resolveTopicArtifactWorkspace(topic, ref) {
    if (!topic?.workspaceRoot || !ref?.pluginId || !ref?.key) return undefined;
    if (!configSummary) configSummary = await getConfigSummary();
    const opts = await pluginOptions();
    const entries = await listPlugins(configSummary?.plugins?.enabled, { ...opts, metadataOnly: true });
    const entry = entries.find((item) => item.enabled && item.manifest?.id === ref.pluginId);
    const aw = entry?.manifest?.artifactWorkspace;
    if (!entry || !aw?.action) return undefined;
    const scope = {
      scopeId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      displayName: topic.title,
    };
    const raw = await invokePluginAction(
      ref.pluginId,
      scope,
      aw.action,
      {
        kind: ref.kind || "",
        key: ref.key,
        ...(ref.path ? { path: ref.path } : {}),
      },
      opts,
    );
    if (!raw || typeof raw !== "object") return undefined;
    const candidateDir =
      typeof raw.absoluteDir === "string" && raw.absoluteDir
        ? raw.absoluteDir
        : typeof raw.relativeDir === "string" && raw.relativeDir
          ? path.resolve(topic.workspaceRoot, raw.relativeDir)
          : "";
    if (!candidateDir) return undefined;
    const pluginRoot = path.resolve(topic.workspaceRoot, entry.manifest.workspaceDir);
    const safeDir = require("../shared/plugin-discovery.cjs").assertInside(pluginRoot, candidateDir);
    const relativeDir = path.relative(topic.workspaceRoot, safeDir).replaceAll("\\", "/");
    return {
      ...raw,
      pluginId: entry.manifest.id,
      pluginName: entry.manifest.displayName || entry.manifest.id,
      kind: String(raw.kind || ref.kind || "item"),
      key: String(raw.key || ref.key),
      title: String(raw.title || raw.key || ref.key),
      relativeDir,
      absoluteDir: safeDir,
      readmePath: typeof raw.readmePath === "string" && raw.readmePath ? raw.readmePath : `${relativeDir}/README.md`,
      readmeExists: Boolean(raw.readmeExists),
    };
  }

  async function listTopicArtifactWorkspaces(topic, { pluginId, query, limit } = {}) {
    if (!topic?.workspaceRoot) return [];
    if (!configSummary) configSummary = await getConfigSummary();
    const opts = await pluginOptions();
    const entries = await listPlugins(configSummary?.plugins?.enabled, { ...opts, metadataOnly: true });
    const targets = entries.filter(
      (item) =>
        item.enabled &&
        item.manifest?.artifactWorkspace?.listAction &&
        (!pluginId || item.manifest.id === pluginId),
    );
    const scope = {
      scopeId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      displayName: topic.title,
    };
    const batches = await Promise.all(
      targets.map(async (entry) => {
        try {
          const res = await invokePluginAction(
            entry.manifest.id,
            scope,
            entry.manifest.artifactWorkspace.listAction,
            { query: query || "", limit: limit || 40 },
            opts,
          );
          const list = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : [];
          return list
            .filter((item) => item && typeof item.key === "string" && item.key)
            .map((item) => ({
              id: `${entry.manifest.id}:${item.kind || "item"}:${item.key}`,
              pluginId: entry.manifest.id,
              pluginName: entry.manifest.displayName || entry.manifest.id,
              kind: String(item.kind || "item"),
              key: String(item.key),
              title: String(item.title || item.key),
              relativeDir: String(item.relativeDir || ""),
              readmePath: String(item.readmePath || (item.relativeDir ? `${item.relativeDir}/README.md` : "")),
              readmeExists: Boolean(item.readmeExists),
              updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : undefined,
              recentSummary: typeof item.recentSummary === "string" ? item.recentSummary : undefined,
            }));
        } catch (error) {
          // The launcher queries each source separately so it can distinguish
          // failures from empty results. Keep aggregate callers best-effort.
          if (pluginId) throw error;
          return [];
        }
      }),
    );
    const merged = batches.flat();
    merged.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return limit ? merged.slice(0, limit) : merged;
  }

  // 模块化插件通用桥接：桌面外壳不硬编码任何具体领域插件逻辑
  ipcMain.handle("manager:list-plugins", async () => {
    if (!configSummary) configSummary = await getConfigSummary();
    return listPlugins(configSummary?.plugins?.enabled, await pluginOptions());
  });
  // 重新扫描不执行安装脚本。
  ipcMain.handle("manager:reload-plugins", async () => {
    if (!configSummary) configSummary = await getConfigSummary();
    await reloadPlugins(await pluginOptions());
    await refreshChatRoles?.();
    return listPlugins(configSummary?.plugins?.enabled, await pluginOptions());
  });
  // 路径变化在下一次内核请求生效。
  ipcMain.handle("manager:set-plugin-paths", async (_event, paths) => {
    configSummary = await updatePluginPaths(paths);
    await reloadPlugins(await pluginOptions());
    await refreshChatRoles?.();
    publishState();
    return {
      state: snapshot(),
      plugins: await listPlugins(configSummary?.plugins?.enabled, await pluginOptions()),
    };
  });
  ipcMain.handle("manager:set-enabled-plugins", async (_event, enabledIds) => {
    configSummary = await updateEnabledPlugins(enabledIds);
    await refreshChatRoles?.();
    await resetClients();
    await kernelProcess.restart(configSummary);
    await inspectAgentLinks();
    publishState();
    return {
      state: snapshot(),
      plugins: await listPlugins(configSummary?.plugins?.enabled, await pluginOptions()),
    };
  });
  ipcMain.handle("manager:list-plugin-guidance", async (_event, pluginId) => {
    if (!configSummary) configSummary = await getConfigSummary();
    return getPluginGuidanceSnapshots(configSummary?.plugins?.enabled, await pluginOptions({pluginId}));
  });
  ipcMain.handle("manager:save-plugin-guidance-entry", async (_event, request) => {
    const input = plainObject(request, "插件指导保存参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    if (!pluginId) throw new Error("缺少 pluginId");
    if (!configSummary) configSummary = await getConfigSummary();
    const scope = {
      scopeId: "__global__",
      workspaceRoot: configSummary?.configPath ? path.dirname(configSummary.configPath) : process.cwd(),
      displayName: "全局指导配置",
    };
    const payload = input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
      ? input.payload
      : input;
    const result = await invokePluginAction(pluginId, scope, "guidance.saveEntry", payload, await pluginOptions({expert:true}));
    let snapshots = null;
    try {
      snapshots = await getPluginGuidanceSnapshots(configSummary?.plugins?.enabled, await pluginOptions({pluginId}));
    } catch {
      snapshots = null;
    }
    return { result, snapshots };
  });
  ipcMain.handle("manager:reset-plugin-guidance-entry", async (_event, request) => {
    const input = plainObject(request, "插件指导恢复参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    if (!pluginId) throw new Error("缺少 pluginId");
    if (!configSummary) configSummary = await getConfigSummary();
    const scope = {
      scopeId: "__global__",
      workspaceRoot: configSummary?.configPath ? path.dirname(configSummary.configPath) : process.cwd(),
      displayName: "全局指导配置",
    };
    const payload = input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
      ? input.payload
      : input;
    const result = await invokePluginAction(pluginId, scope, "guidance.resetEntry", payload, await pluginOptions({expert:true}));
    let snapshots = null;
    try {
      snapshots = await getPluginGuidanceSnapshots(configSummary?.plugins?.enabled, await pluginOptions({pluginId}));
    } catch {
      snapshots = null;
    }
    return { result, snapshots };
  });
  ipcMain.handle("manager:background-history", event => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw Error("无法从此窗口读取后台记录");
    return background.history();
  });
  ipcMain.handle("manager:plugin-invoke", async (_event, request) => {
    const input = plainObject(request, "插件调用参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (!pluginId || !action) throw new Error("缺少 pluginId 或 action");
    if (action.startsWith("background.")) throw Error("后台维护只能由工作台调度");
    const topic = await managerTopic(input.topicId);
    const scope = {
      scopeId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      displayName: topic.title,
    };
    return invokePluginAction(pluginId, scope, action, input.payload, await pluginOptions());
  });
  ipcMain.handle("manager:list-topic-artifacts", async (_event, request) => {
    const input = plainObject(request, "产物工作区列表参数无效");
    const topic = await managerTopic(input.topicId);
    return listTopicArtifactWorkspaces(topic, {
      pluginId: typeof input.pluginId === "string" ? input.pluginId.trim() : undefined,
      query: typeof input.query === "string" ? input.query.trim() : undefined,
      limit: typeof input.limit === "number" ? input.limit : undefined,
    });
  });
  ipcMain.handle("manager:resolve-artifact-workspace", async (_event, request) => {
    const input = plainObject(request, "产物工作区查询参数无效");
    const topic = await managerTopic(input.topicId);
    return resolveTopicArtifactWorkspace(topic, {
      pluginId: typeof input.pluginId === "string" ? input.pluginId.trim() : "",
      kind: typeof input.kind === "string" ? input.kind.trim() : "",
      key: typeof input.key === "string" ? input.key.trim() : "",
      path: typeof input.path === "string" ? input.path.trim() : undefined,
    });
  });
  ipcMain.handle("manager:resolve-plugin-asset", async (_event, request) => {
    const input = plainObject(request, "跨插件资产查询参数无效");
    const topic = await managerTopic(input.topicId);
    const uri = typeof input.uri === "string" ? input.uri.trim() : "";
    if (!uri.startsWith("dashbear://plugin/")) throw new Error("资产 URI 必须以 dashbear://plugin/ 开头");
    const parsed = new URL(uri);
    const segs = parsed.pathname.replace(/^\/+/, "").split("/").map(s => decodeURIComponent(s));
    const [pluginId, kind, ...rest] = segs;
    const key = rest.join("/");
    const relPath = parsed.searchParams.get("path") || undefined;
    if (!pluginId || !kind || !key) throw new Error("无效的资产 URI");
    if (!configSummary) configSummary = await getConfigSummary();
    const opts = await pluginOptions();
    const entries = await listPlugins(configSummary?.plugins?.enabled, { ...opts, metadataOnly: true });
    const entry = entries.find(item => item.enabled && item.manifest?.id === pluginId);
    if (!entry) return null;
    const action = entry.manifest?.artifactWorkspace?.assetAction || "object.asset";
    const scope = {
      scopeId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      displayName: topic.title,
    };
    const raw = await invokePluginAction(pluginId, scope, action, { kind, key, ...(relPath ? { path: relPath } : {}) }, opts);
    if (!raw || typeof raw !== "object") return null;
    const pluginRoot = path.resolve(topic.workspaceRoot, entry.manifest.workspaceDir);
    const { assertInside } = require("../shared/plugin-discovery.cjs");
    const result = {
      ...raw,
      uri: typeof raw.uri === "string" && raw.uri ? raw.uri : uri,
      pluginId: entry.manifest.id,
      pluginName: entry.manifest.displayName || entry.manifest.id,
      kind: String(raw.kind || kind),
      key: String(raw.key || key),
      title: String(raw.title || key),
    };
    if (result.workspaceDir && typeof result.workspaceDir === "string") {
      const safeWs = assertInside(pluginRoot, path.resolve(topic.workspaceRoot, result.workspaceDir));
      result.workspaceDir = path.relative(topic.workspaceRoot, safeWs).replaceAll("\\", "/");
    }
    if (result.embed && typeof result.embed === "object" && typeof result.embed.relativePath === "string") {
      const safeEmbed = assertInside(pluginRoot, path.resolve(topic.workspaceRoot, result.embed.relativePath));
      const rel = path.relative(topic.workspaceRoot, safeEmbed).replaceAll("\\", "/");
      const embed = { ...result.embed, relativePath: rel };
      if (input.includeEmbedBytes) {
        try {
          const st = await fs.lstat(safeEmbed);
          if (st.isFile() && !st.isSymbolicLink() && st.size <= 16 * 1024 * 1024) {
            const buf = await fs.readFile(safeEmbed);
            embed.bytesBase64 = buf.toString("base64");
            embed.bytesSha256 = require("node:crypto").createHash("sha256").update(buf).digest("hex");
          }
        } catch {}
      }
      result.embed = embed;
    }
    return result;
  });
  ipcMain.handle("manager:list-plugin-backlinks", async (_event, request) => {
    const input = plainObject(request, "跨插件反链查询参数无效");
    const topic = await managerTopic(input.topicId);
    const targetPluginId = typeof input.targetPluginId === "string" ? input.targetPluginId.trim() : "";
    const targetKind = typeof input.targetKind === "string" ? input.targetKind.trim() : "";
    const targetKey = typeof input.targetKey === "string" ? input.targetKey.trim() : "";
    if (!targetPluginId) throw new Error("缺少 targetPluginId");
    if (!configSummary) configSummary = await getConfigSummary();
    const opts = await pluginOptions();
    const entries = await listPlugins(configSummary?.plugins?.enabled, { ...opts, metadataOnly: true });
    const scope = {
      scopeId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      displayName: topic.title,
    };
    const collected = [];
    const seen = new Set();
    for (const entry of entries) {
      if (!entry.enabled || !entry.manifest?.id) continue;
      const refAction = entry.manifest.artifactWorkspace?.referencesAction;
      if (typeof refAction !== "string" || !refAction.trim()) continue;
      try {
        const raw = await invokePluginAction(
          entry.manifest.id,
          scope,
          refAction.trim(),
          {
            targetPluginId,
            ...(targetKind ? { targetKind } : {}),
            ...(targetKey ? { targetKey } : {}),
          },
          opts,
        );
        const list = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const tPlugin = typeof item.targetPluginId === "string" ? item.targetPluginId.trim() : "";
          const tKey = typeof item.targetKey === "string" ? item.targetKey.trim() : "";
          const tKind = typeof item.targetKind === "string" ? item.targetKind.trim() : "";
          const sKey = typeof item.sourceKey === "string" ? item.sourceKey.trim() : "";
          if (!tPlugin || !tKey || !sKey) continue;
          if (tPlugin !== targetPluginId) continue;
          if (targetKind && tKind && tKind !== targetKind) continue;
          if (targetKey && tKey !== targetKey) continue;
          const sPlugin = entry.manifest.id;
          const sKind = typeof item.sourceKind === "string" && item.sourceKind.trim() ? item.sourceKind.trim() : "object";
          const dedupKey = `${sPlugin}:${sKind}:${sKey}->${tPlugin}:${tKind}:${tKey}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          collected.push({
            sourcePluginId: sPlugin,
            sourcePluginName: entry.manifest.displayName || sPlugin,
            sourceKind: sKind,
            sourceKey: sKey,
            sourceTitle: typeof item.sourceTitle === "string" && item.sourceTitle.trim() ? item.sourceTitle.trim() : sKey,
            sourceUri:
              typeof item.sourceUri === "string" && item.sourceUri.startsWith("dashbear://plugin/")
                ? item.sourceUri
                : `dashbear://plugin/${encodeURIComponent(sPlugin)}/${encodeURIComponent(sKind)}/${encodeURIComponent(sKey)}`,
            ...(typeof item.sourceIsLatest === "boolean" ? { sourceIsLatest: item.sourceIsLatest } : {}),
            ...(typeof item.sourceArchived === "boolean" ? { sourceArchived: item.sourceArchived } : {}),
            ...(typeof item.sourceLineageRoot === "string" && item.sourceLineageRoot.trim()
              ? { sourceLineageRoot: item.sourceLineageRoot.trim() }
              : {}),
            ...(typeof item.sourceVersionIndex === "number" && Number.isFinite(item.sourceVersionIndex)
              ? { sourceVersionIndex: item.sourceVersionIndex }
              : {}),
            ...(typeof item.sourceVersionTotal === "number" && Number.isFinite(item.sourceVersionTotal)
              ? { sourceVersionTotal: item.sourceVersionTotal }
              : {}),
            targetPluginId: tPlugin,
            targetKind: tKind || "object",
            targetKey: tKey,
            targetUri:
              typeof item.targetUri === "string" && item.targetUri.startsWith("dashbear://plugin/")
                ? item.targetUri
                : `dashbear://plugin/${encodeURIComponent(tPlugin)}/${encodeURIComponent(tKind || "object")}/${encodeURIComponent(tKey)}`,
            ...(typeof item.role === "string" && item.role ? { role: item.role } : {}),
            ...(typeof item.label === "string" && item.label ? { label: item.label } : {}),
            ...(typeof item.updatedAt === "string" && item.updatedAt ? { updatedAt: item.updatedAt } : {}),
          });
        }
      } catch {
        // 单个插件读取反链异常不阻塞其他插件结果
      }
    }
    collected.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return { items: collected };
  });
  ipcMain.handle("manager:plugin-fs-read", async (_event, request) => {
    const input = plainObject(request, "插件文件读取参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    if (!pluginId) throw new Error("缺少 pluginId");
    const topic = await managerTopic(input.topicId);
    const target = await resolvePluginWorkspacePath(
      pluginId,
      topic.workspaceRoot,
      input.relativePath,
      await pluginOptions(),
    );
    try {
      const content = await fs.readFile(target, "utf8");
      return { exists: true, content };
    } catch (error) {
      if (error && error.code === "ENOENT") return { exists: false, content: "" };
      throw error;
    }
  });
  ipcMain.handle("manager:plugin-fs-write", async (_event, request) => {
    const input = plainObject(request, "插件文件写入参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    if (!pluginId) throw new Error("缺少 pluginId");
    if (typeof input.content !== "string" || input.content.length > 2_000_000) {
      throw new Error("文件内容无效或超过 2MB 上限");
    }
    const topic = await managerTopic(input.topicId);
    const target = await resolvePluginWorkspacePath(
      pluginId,
      topic.workspaceRoot,
      input.relativePath,
      await pluginOptions(),
    );
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, input.content, "utf8");
    return { saved: true, bytes: Buffer.byteLength(input.content, "utf8") };
  });
  ipcMain.handle("manager:plugin-fs-open", async (_event, request) => {
    const input = plainObject(request, "插件路径打开参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    if (!pluginId) throw new Error("缺少 pluginId");
    const topic = await managerTopic(input.topicId);
    const target = await resolvePluginWorkspacePath(
      pluginId,
      topic.workspaceRoot,
      input.relativePath ?? "",
      await pluginOptions(),
    );
    const openError = await shell.openPath(target);
    if (openError) throw new Error(openError);
    return { ok: true };
  });
  ipcMain.handle("manager:open-plugin-standalone", async (_event, request) => {
    if (development) throw Error("开发模式只运行嵌入式插件，避免切换日常独立服务的工作区。");
    const input = plainObject(request, "独立小核启动参数无效");
    const pluginId = typeof input.pluginId === "string" ? input.pluginId.trim() : "";
    if (!pluginId) throw new Error("缺少 pluginId");
    const result = await ensurePluginStandaloneRunning(
      pluginId,
      await pluginOptions({
        workspaceRoot: typeof input.workspaceRoot === "string" ? input.workspaceRoot : undefined,
      }),
    );
    await shell.openExternal(result.uiUrl);
    return result;
  });
  ipcMain.handle("manager:open-external-url", async (_event, rawUrl) => {
    const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
    const parsed = URL.parse(url);
    if (!/^https?:\/\/[^/\\\s][^\\\s]*$/i.test(url) || !parsed?.hostname || parsed.username || parsed.password ||
        /[\u0000-\u001f\u007f]/.test(url)) {
      throw new Error("仅允许打开 http:// 或 https:// 外部链接");
    }
    await shell.openExternal(url);
    return { ok: true };
  });
  // 提交由用户/Agent 用原生 git 完成；管理台只提供只读历史查询，不执行提交、不管理提交策略。
  // 管理台只转发已校验的课题 ID、提交哈希和分页上限。
  ipcMain.handle("manager:list-commits", async (_event, request) => {
    const topicId = typeof request?.topicId === "string" && request.topicId ? request.topicId : undefined;
    if (topicId !== undefined && !/^top_[0-9a-f-]{36}$/i.test(topicId)) throw new Error("非法课题 ID");
    const limit = Math.min(Math.max(Number(request?.limit) || 50, 1), 200);
    const search = typeof request?.search === "string" ? request.search.trim().slice(0, 200) : "";
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_list_commits", {
      limit,
      ...(topicId === undefined ? {} : { topicId }),
      ...(search ? { search } : {}),
    });
  });
  ipcMain.handle("manager:get-commit", async (_event, request) => {
    const topicId = request?.topicId;
    const commit = request?.commit;
    if (typeof topicId !== "string" || !/^top_[0-9a-f-]{36}$/i.test(topicId)) throw new Error("非法课题 ID");
    if (typeof commit !== "string" || !/^[0-9a-f]{4,40}$/i.test(commit)) throw new Error("非法提交哈希");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(credentials.endpoint, credentials.token, "research_get_commit", { topicId, commit });
  });
  ipcMain.handle("manager:list-guidance", async () => {
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_get_guidance",
      { category: "admin", entryIds: [] },
    );
  });
  ipcMain.handle("manager:get-guidance-raw", async (_event, input) => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("经验读取输入必须是 JSON 对象");
    }
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_get_guidance",
      input,
    );
  });
  ipcMain.handle("manager:save-guidance-category", async (_event, category) => {
    const input = plainObject(category, "经验分类参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_upsert_guidance_category",
      {
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        slug: input.slug,
        title: input.title,
        description: input.description,
        useWhen: input.useWhen,
        ...(input.taskTypes !== undefined ? { taskTypes: input.taskTypes } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
      },
    );
  });
  ipcMain.handle("manager:save-guidance-entry", async (_event, entry) => {
    const input = plainObject(entry, "经验条目参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_upsert_guidance_entry",
      {
        ...(input.entryId !== undefined ? { entryId: input.entryId } : {}),
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        categoryId: input.categoryId,
        slug: input.slug,
        title: input.title,
        summary: input.summary,
        content: input.content,
        ...(input.taskTypes !== undefined ? { taskTypes: input.taskTypes } : {}),
        ...(input.stages !== undefined ? { stages: input.stages } : {}),
        ...(input.artifactTypes !== undefined ? { artifactTypes: input.artifactTypes } : {}),
        ...(input.triggers !== undefined ? { triggers: input.triggers } : {}),
        ...(input.prerequisites !== undefined ? { prerequisites: input.prerequisites } : {}),
        ...(input.acceptanceChecks !== undefined ? { acceptanceChecks: input.acceptanceChecks } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.source !== undefined ? { source: input.source } : {}),
      },
    );
  });
  ipcMain.handle("manager:reset-guidance-entry", async (_event, entryId) => {
    const id = typeof entryId === "string"
      ? entryId.trim()
      : typeof entryId?.entryId === "string"
        ? entryId.entryId.trim()
        : "";
    if (!id) throw new Error("缺少经验条目 ID");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_reset_guidance_entry",
      { entryId: id },
    );
  });
  ipcMain.handle("manager:get-guidance-flow", async (_event, options) => {
    const raw = options === undefined || options === null
      ? {}
      : plainObject(options, "AI 学习轨迹查询参数无效");
    const input = {
      ...(raw.limit !== undefined ? { limit: raw.limit } : {}),
      ...(raw.sinceHours !== undefined ? { sinceHours: raw.sinceHours } : {}),
      ...(raw.sinceIso !== undefined ? { sinceIso: raw.sinceIso } : {}),
      ...(raw.callerId !== undefined ? { callerId: raw.callerId } : {}),
      ...(raw.topicId !== undefined ? { topicId: raw.topicId } : {}),
    };
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_get_guidance_flow",
      input,
    );
  });
  ipcMain.handle("manager:manage-guidance-instructions", async (_event, request) => {
    const input = plainObject(request, "行为红线参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_manage_guidance_instructions",
      {
        action: input.action,
        ...(input.items !== undefined ? { items: input.items } : {}),
      },
    );
  });
  ipcMain.handle("manager:manage-l4-rules", async (_event, request) => {
    const input = plainObject(request, "动作即时提示规则参数无效");
    const credentials = await getUserUiRuntimeCredentials();
    return callTool(
      credentials.endpoint,
      credentials.token,
      "research_manage_l4_rules",
      {
        action: input.action,
        ...(input.rule !== undefined ? { rule: input.rule } : {}),
        ...(input.ruleId !== undefined ? { ruleId: input.ruleId } : {}),
      },
    );
  });
  ipcMain.handle("manager:import-guidance-markdown", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择要导入的 Markdown 指导文档",
      properties: ["openFile"],
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
    });
    if (result.canceled || !result.filePaths?.[0]) {
      return { canceled: true };
    }
    const targetPath = result.filePaths[0];
    const stat = await fs.stat(targetPath);
    if (stat.size > 500_000) {
      throw new Error("导入的 Markdown 文件超过 500KB 上限");
    }
    const content = await fs.readFile(targetPath, "utf8");
    return {
      canceled: false,
      fileName: path.basename(targetPath),
      content,
    };
  });
  ipcMain.handle("manager:list-interactions", async (_event, limit) => {
    if (!configSummary) configSummary = await getConfigSummary();
    return readInteractionHistory(configSummary, limit);
  });
  ipcMain.handle("manager:choose-root", async (_event, title) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: typeof title === "string" && title.trim() ? title.trim() : "选择目录",
      ...(development ? { defaultPath: path.join(development, "topics") } : {}),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("manager:inspect-directory", async (_event, dirPath, mode) => {
    return inspectCandidateDirectory(dirPath, mode);
  });
  ipcMain.handle("manager:add-plugin", async event => {
    if (event.senderFrame !== mainWindow.webContents.mainFrame || installing) throw Error("无法开始安装");
    installing = true;
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: development ? "选择开发目录内的插件副本" : "选择可信插件目录或插件集合",
        ...(development ? { defaultPath: path.join(development, "DashBear/plugins") } : {}),
        buttonLabel: "安装并添加",
        properties: ["openDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return;
      const { pluginPaths } = await pluginOptions();
      const { root, installed } = await installSelectedPlugins(result.filePaths[0], pluginPaths);
      configSummary = await updatePluginPaths([...(configSummary.plugins?.paths ?? []), root]);
      await reloadPlugins(await pluginOptions());
      await refreshChatRoles?.();
      publishState();
      return {
        state: snapshot(), installed,
        plugins: await listPlugins(configSummary.plugins?.enabled, await pluginOptions()),
      };
    } finally {
      installing = false;
    }
  });
  ipcMain.handle("manager:open-config", async () => {
    shell.showItemInFolder(configPath());
  });
}

const PLUGIN_MIME_TYPES = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

// 插件自带 dist-ui/ 的静态资源类型（方案 A iframe 宿主）。
const PLUGIN_UI_MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function registerPluginProtocol() {
  protocol.handle("dashbear-plugin", async request => {
    try {
      const parsed = new URL(request.url);
      const pluginId = decodeURIComponent(parsed.hostname);
      const segments = parsed.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
      const topicId = decodeURIComponent(segments[0] ?? "");
      const relPath = segments.slice(1).map(s => decodeURIComponent(s)).join("/");
      if (!pluginId || !topicId || !relPath) {
        return new Response("Not Found", { status: 404 });
      }
      const topic = await managerTopic(topicId);
      const workspaceImage = parsed.searchParams.get("workspace-image") === "1";
      let target;
      if (workspaceImage) {
        const file = await resolveWorkspacePath(topic.workspaceRoot, relPath);
        if (!file.isFile) return new Response("Not Found", { status: 404 });
        target = file.absolutePath;
        if (!PLUGIN_MIME_TYPES[path.extname(target).toLowerCase()]?.startsWith("image/")) {
          return new Response("Unsupported image", { status: 415 });
        }
      } else {
        target = await resolvePluginAsset(pluginId, topic.workspaceRoot, relPath, await pluginOptions());
      }
      const stat = await fs.stat(target).catch(() => undefined);
      if (!stat || !stat.isFile()) {
        return new Response("Not Found", { status: 404 });
      }
      const ext = path.extname(target).toLowerCase();
      const upstream = await net.fetch(pathToFileURL(target).href);
      const headers = new Headers(upstream.headers);
      if (workspaceImage) {
        headers.set("Cache-Control", "no-store");
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
      }
      if (ext === ".pdf") headers.set("Access-Control-Allow-Origin", "dashbear-plugin-ui://" + parsed.hostname);
      headers.set("Content-Type", PLUGIN_MIME_TYPES[ext] ?? "application/octet-stream");
      headers.set("Content-Disposition", "inline");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), { status: 400 });
    }
  });
}

/**
 * 方案 A：dashbear-plugin-ui://<pluginId>/<assetPath> 托管插件自带的 dist-ui/。
 * 关键约束：
 * - 严格 assertInside(uiDistDir, target)，越界与未命中一律 404/403；
 * - 不设置 X-Frame-Options: DENY —— 插件 iframe 内部还要再嵌 dashbear-plugin:// 的 PDF iframe；
 * - MIME 映射补齐 HTML/JS/MJS/CSS/SVG/字体/图片等。
 */
function registerPluginUiProtocol() {
  protocol.handle("dashbear-plugin-ui", async request => {
    try {
      const parsed = new URL(request.url);
      const pluginId = decodeURIComponent(parsed.hostname);
      const segments = parsed.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
      const relPath = segments.map(segment => decodeURIComponent(segment)).join("/");
      if (!pluginId) {
        return new Response("Not Found", { status: 404 });
      }
      // 文献台这类插件的整个 dist-ui/ 都走这个协议；漏传 plugins.paths 会让每个资源都 404，
      // iframe 里于是显示协议返回的「未找到插件：<id>」。
      const target = await resolvePluginUiAssetPath(pluginId, relPath, await pluginOptions());
      const stat = await fs.stat(target).catch(() => undefined);
      if (!stat || !stat.isFile()) {
        return new Response("Not Found", { status: 404 });
      }
      const upstream = await net.fetch(pathToFileURL(target).href);
      const headers = new Headers(upstream.headers);
      const ext = path.extname(target).toLowerCase();
      headers.set("Cache-Control", "no-store");
      headers.set("Content-Type", PLUGIN_UI_MIME_TYPES[ext] ?? "application/octet-stream");
      // 内嵌是方案 A 的核心能力：不得阻断 iframe 承载与内层 PDF iframe。
      headers.delete("X-Frame-Options");
      headers.delete("Content-Security-Policy");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const status = code === "PLUGIN_UI_PATH_ESCAPE" ? 403 : 404;
      return new Response(message, { status });
    }
  });
}

// Existing shortcuts and run.cmd keep pointing at the original installation.
const selectedRoot = windowsInstall || development || smokeScreenshot ? projectRoot : versionStore(projectRoot).selected();
if (selectedRoot !== projectRoot) {
  app.relaunch({ execPath: path.join(selectedRoot, electronPath), args: [selectedRoot] });
  app.quit();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(async () => {
    kernelProcess = new KernelProcess(projectRoot);
    kernelProcess.on("state", publishState);
    kernelProcess.on("log", publishState);
    registerPluginProtocol();
    registerPluginUiProtocol();
    registerIpc();
    require("./lib/workbench.cjs").registerWorkbench({ app, ipcMain }, () => mainWindow, managerTopic);
    const lookupTopicArtifact = async (topicId, ref) => {
      const topic = await managerTopic(topicId);
      return resolveTopicArtifactWorkspace(topic, ref);
    };
    closeChatHost = require("./lib/chat/ipc.cjs").registerChat({app, ipcMain, shell}, () => mainWindow,
      managerTopic, {
        sources: chatSources,
        onBackgroundChange: settings => background.configure(settings),
        onMemoryFailure: event => background.memory(event),
        onChatFrame,
        protectRuns: runIds => runRequest("cleanup/protect", {runIds}),
        runTool: chatRunTool,
        createTopic: createTopicForAi,
        lookupArtifact: lookupTopicArtifact,
      });
    refreshChatRoles = closeChatHost.refreshRoles;
    require("./lib/speech/ipc.cjs").registerSpeech({
      app, ipcMain, net, dialog, powerMonitor: require("electron").powerMonitor, session: require("electron").session,
    }, () => mainWindow, workbenchDir(app.getPath("userData")), input => closeChatHost.polishDictation(input));
    background = createBackground({
      dir: workbenchDir(app.getPath("userData")),
      readConfig: () => closeChatHost.readBackgroundAgent(),
      resolve: backgroundPlugin,
      refresh: ({ topicId, pluginId }) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send("manager:background-refresh", { topicId, pluginId });
      },
    });
    void background.start();
    app.once("will-quit", require("./lib/tool-monitor.cjs").watchKernelFaults(configPath(), background));
    if (windowsInstall && !smokeScreenshot) {
      await ensureLocalConfig(projectRoot).catch(showControlError);
      await updater.resume();
      require("electron").powerMonitor.on("resume", updater.wake);
      app.on("browser-window-focus", updater.wake);
    }
    createWindow();
    const trayMenu = createTray();
    if (windowsInstall && !smokeScreenshot) await updater.start();
    try {
      await startKernel({ automatic: true });
    } catch (error) {
      agentStatus = { agents: [], error: "内核初始化失败，请在「内核服务」查看详情。" };
      publishState();
    }
    watchKernelInstance();
    if (smokeScreenshot) void runSmokeCapture(trayMenu);
  });
  app.on("window-all-closed", () => {
    // The process remains alive in the system tray.
  });
  // 编辑器可以取消退出，等窗口确认关闭后再清理托盘。
  let closingChat = false;
  app.on("will-quit", event => {
    if (closingChat) { event.preventDefault(); return; }
    const stopping = closeChatHost && Promise.allSettled([background?.close(), closeChatHost()]);
    closeChatHost = undefined;
    if (stopping) {
      event.preventDefault();
      closingChat = true;
      void stopping.finally(() => { closingChat = false; app.quit(); });
      return;
    }
    if (relaunching) {
      event.preventDefault();
      return;
    }
    if (relaunchOnQuit) {
      // Electron has accepted all beforeunload handlers. A cancelled close never reaches this point.
      event.preventDefault();
      relaunching = true;
      const action = relaunchOnQuit;
      relaunchOnQuit = undefined;
      tray?.destroy();
      tray = undefined;
      void (async () => {
        let root = projectRoot;
        try {
          const config = await getConfigSummary();
          if (action === "windows-install") {
            await updater.activate();
            relaunching = false;
            app.quit();
            return;
          }
          if (action === "restart") {
            // 托盘重启当前安装。复用内核控制队列，等待握手后再交给新管理台。
            await kernelProcess.restart(config);
          } else {
            root = await updater.activate(action, config, kernelProcess);
          }
        } catch (error) {
          // 即使内核启动失败，也重开管理台，保留查看日志和重试的入口。
          dialog.showErrorBox(action === "restart" ? "DashBear 内核重启未完成" : "DashBear 更新未完成", error.message);
        }
        if (windowsInstall || development) app.relaunch();
        else app.relaunch({ execPath: path.join(root, electronPath), args: [root] });
        relaunching = false;
        app.quit();
      })();
      return;
    }
    kernelProcess?.removeAllListeners();
    tray?.destroy();
    tray = undefined;
  });
  app.on("before-quit", event => {
    if (!isQuitting) {
      event.preventDefault();
      void quitApplication();
    }
  });
}
