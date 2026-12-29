import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const installed = process.argv.find(arg => arg.startsWith("--installed="))?.slice("--installed=".length);
const projectRoot = installed ? path.resolve(installed, "resources/app") : path.resolve(import.meta.dirname, "..");
const electronPath = installed ? path.resolve(installed, "DashBear.exe") : require("electron");
const expectedVersion = require(path.join(projectRoot, "package.json")).version;
const chatOnly = process.argv.includes("--chat-only");
const paneOnly = process.argv.includes("--pane-only");
const restartOnly = process.argv.includes("--restart-only");
const reservation = createServer();
await new Promise((resolve, reject) => reservation.once("error", reject).listen(0, "127.0.0.1", resolve));
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-desktop-smoke-"));
const agentHome = path.join(tempRoot, "agent-home");
await fs.mkdir(path.join(agentHome, ".local/bin"), { recursive: true });
for (const name of ["cursor", "code", "alma", "dsh"]) {
  await fs.writeFile(path.join(agentHome, ".local/bin", name + ".exe"), "");
}
await fs.mkdir(path.join(agentHome, ".config/opencode"), { recursive: true });
await fs.writeFile(path.join(agentHome, ".config/opencode/opencode.jsonc"), '{\n  // preserve\n  "theme": "auto",\n}\n');
await fs.writeFile(path.join(tempRoot, "mcode-mcp.json"), "{}");
const workspace = path.join(tempRoot, "workspace");
const configPath = path.join(tempRoot, "config.json");
const evidenceName = paneOnly ? "desktop-pane" : restartOnly ? "desktop-restart" : chatOnly ? "desktop-chat" : "desktop-manager";
const screenshotPath = process.env.DASHBEAR_DESKTOP_SMOKE_SCREENSHOT
  ? path.resolve(process.env.DASHBEAR_DESKTOP_SMOKE_SCREENSHOT)
  : path.join(os.tmpdir(), "dashbear-desktop-smoke-evidence", evidenceName + ".png");

await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
await fs.rm(`${screenshotPath}.json`, { force: true });
await fs.mkdir(workspace, { recursive: true });
await fs.copyFile(path.join(projectRoot, "desktop/assets/dashbear.png"), path.join(workspace, "bear.png"));
await fs.writeFile(path.join(workspace, "README.md"), [
  '<div align="center">', '', '<img src="bear.png" width="88" alt="DashBear 白熊">', '',
  '# Smoke workspace', '', '</div>', '', '<details>', '<summary>仓库目录</summary>', '测试内容', '</details>',
].join("\n"), "utf8");

execFileSync("git", ["init", "-b", "main", workspace], { windowsHide: true });
for (const args of [
  ["config", "user.name", "Smoke"],
  ["config", "user.email", "smoke@localhost"],
  ["add", "README.md"],
  ["commit", "-m", "initial smoke commit"],
]) {
  execFileSync("git", args, { cwd: workspace, windowsHide: true });
}

await fs.writeFile(
  configPath,
  `${JSON.stringify({
    host: "127.0.0.1",
    port,
    databasePath: path.join(tempRoot, "kernel.sqlite3"),
    traceLogPath: path.join(tempRoot, "logs", "trace.ndjson"),
    // Optional external plugin fixture. Never copy the user's configuration or caller credentials.
    ...(process.env.DASHBEAR_DESKTOP_SMOKE_PLUGIN_PATH
      ? { plugins: { paths: [path.resolve(process.env.DASHBEAR_DESKTOP_SMOKE_PLUGIN_PATH)] } }
      : {}),
    callers: [{
      token: "desktop-smoke-token-0123456789-abcdef",
      callerId: "desktop-smoke",
      kind: "external-agent",
    }],
  }, null, 2)}\n`,
  { encoding: "utf8", mode: 0o600 },
);

const child = spawn(electronPath, installed ? [] : [projectRoot], {
  cwd: projectRoot,
  env: {
    ...process.env,
    DASHBEAR_KERNEL_CONFIG: configPath,
    DASHBEAR_HOME: path.join(tempRoot, ".dashbear"),
    DASHBEAR_NODE_EXE: installed ? path.join(projectRoot, "runtime/node.exe") : process.execPath,
    ...(installed || paneOnly || process.env.DASHBEAR_DESKTOP_SMOKE_HIDDEN === "1"
      ? { DASHBEAR_DESKTOP_SMOKE_HIDDEN: "1", LOCALAPPDATA: tempRoot, APPDATA: tempRoot, USERPROFILE: agentHome, HOME: agentHome } : {}),
    DASHBEAR_AUTO_REGISTER_CODEX: "0",
    DASHBEAR_SMOKE_AGENT_HOME: agentHome,
    DASHBEAR_SMOKE_WORKSPACE: workspace,
    DASHBEAR_CHAT_FIXTURE: "1",
    DASHBEAR_DESKTOP_SMOKE_PANE_ONLY: paneOnly ? "1" : "0",
    DASHBEAR_DESKTOP_SMOKE_CHAT_ONLY: chatOnly ? "1" : "0",
    DASHBEAR_DESKTOP_SMOKE_RESTART: restartOnly ? "1" : "0",
    DASHBEAR_KERNEL_TOKEN: "desktop-smoke-token-0123456789-abcdef",
    DASHBEAR_USER_DATA_DIR: path.join(tempRoot, "electron-user-data"),
    DASHBEAR_DSH_HOME: path.join(tempRoot, "dsh-home"),
    DASHBEAR_MCODE_MCP_CONFIG: path.join(tempRoot, "mcode-mcp.json"),
    DASHBEAR_ANTIGRAVITY_MCP_CONFIG: path.join(tempRoot, "antigravity-mcp-config.json"),
    DASHBEAR_DESKTOP_SMOKE_SCREENSHOT: screenshotPath,
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

let output = "";
child.stdout.on("data", chunk => { output += chunk.toString("utf8"); });
child.stderr.on("data", chunk => { output += chunk.toString("utf8"); });

const exit = await new Promise(resolve => {
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    resolve({ code: -1, signal: "timeout" });
  }, 160_000);
  child.once("exit", (code, signal) => {
    clearTimeout(timer);
    resolve({ code: code ?? -1, signal });
  });
});

const screenshotExists = await fs.stat(screenshotPath).then(() => true, () => false);
const extraScreenshots = ["-bot-models", "-bot-model-effort", "-bot-wide", "-bot-standard", "-bot-slash", "-dark", "-overview-docs", "-plugin", "-tasks", "-guidance-plugins", "-settings-plugins", "-agents", "-tools", "-cli", "-api"]
  .map(suffix => screenshotPath.replace(/\.png$/i, `${suffix}.png`));
const statePath = `${screenshotPath}.json`;
const errorPath = `${screenshotPath}.error.txt`;
const { inspectEndpoint, delay, readJson, processAlive } = require("../desktop/lib/kernel-runtime.cjs");
// Electron 的 relaunch 会产生独立进程，第一程退出时第二程尚未启动。
if (restartOnly && exit.code === 0) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const result = await readJson(statePath);
    if (result?.after && !processAlive(result.after.desktop)) break;
    if (await fs.stat(errorPath).catch(() => null)) break;
    await delay(150);
  }
}
const errorLog = await fs.readFile(errorPath, "utf8").catch(() => "");
const state = await fs.readFile(statePath, "utf8").then(JSON.parse).catch(() => undefined);

const { KernelProcess } = require("../desktop/lib/kernel-process.cjs");
const testSummary = {
  configPath,
  host: "127.0.0.1",
  port,
  endpoint: `http://127.0.0.1:${port}/mcp`,
  runtime: { mode: "background" },
};
// 内核在管理台退出后继续独立存活：给启动留出稳定窗口再判定。
let aliveAfterManagerExit = false;
for (let attempt = 0; attempt < 20 && !aliveAfterManagerExit; attempt += 1) {
  aliveAfterManagerExit = (await inspectEndpoint(testSummary)).healthy;
  if (!aliveAfterManagerExit) await new Promise(resolve => setTimeout(resolve, 500));
}
await new KernelProcess(projectRoot).stop(testSummary);

const persistedConfig = JSON.parse(await fs.readFile(configPath, "utf8"));
const persistedUiCaller = persistedConfig.callers.find(caller => caller.kind === "user-ui");

// 插件相关断言全部按运行时实际发现的插件动态生成（不硬编码任何插件 ID 或工具数）。
const pluginAudit = state?.pluginAudit ?? {
  pluginId: null,
  coreToolCount: 15,
  enabledToolCount: 0,
  plugins: [],
};
const expectedPluginModule = pluginAudit.pluginId ? "plugin:" + pluginAudit.pluginId : null;
// The default topic policy stays portable across machines. Only legacy templates opt into a plugin list.
const policy = await fs.readFile(path.join(projectRoot, "config/agent-policy.md"), "utf8");
const expectPluginBlock = expectedPluginModule !== null && policy.includes("<!-- DASHBEAR:PLUGINS -->");
const coreToolCount = pluginAudit.coreToolCount ?? 15;
const expectedToolTotal = coreToolCount + (pluginAudit.enabledToolCount ?? 0);
if (!chatOnly && !restartOnly && !paneOnly && state?.pluginUi?.available !== true) {
  console.warn(
    `[skip] 插件 iframe UI 未验证：${state?.pluginUi?.reason ?? "插件前端未构建或未进入模块"}`,
  );
}

const chatAssertions = [
  ["悬停、复制、引用、分支与回退",state?.botAudit?.messageActions],
  ["课题 Bot 双尺寸布局与 81 项模型过滤", state?.botAudit?.modelSearch && state.botAudit.sizes.standard[0] === 1100 && state.botAudit.sizes.wide[0] === 1440],
  ["统一选择助手、模型和推理强度，支持键盘与助手预览", state?.botAudit?.modelPicker && state.botAudit.sizes["model-effort"]?.[0] === 1440],
  ["主会话和可折叠子会话共享工作台侧栏", state?.botAudit?.singleSidebar],
  ["子 Agent 结果可回看且不混入子会话", state?.botAudit?.delegation],
  ["图片草稿、预览、移除与归档恢复", state?.botAudit?.attachments && state.botAudit.restored],
  ["跨聊天审批和失效草稿", state?.botAudit?.requestRoundTrip && state.botAudit.expiredDraft],
  ["斜杠导航与双向切换传统终端", state?.botAudit?.legacy],
  ["文件选文送到课题 Bot，取消保留草稿，确认后只发主聊天一次，子会话和传统终端隔离",
    state?.botAudit?.annotationReview && state.botAudit.sizes.review?.[0] === 1440],
  ["Electron 正常退出", exit.code === 0],
];
const assertions = paneOnly ? [
  ["独立工作台启动并退出", exit.code === 0 && !errorLog && aliveAfterManagerExit],
  ["首次收起、选择、复用和关闭", state?.workspaceTabs],
  ["多网页、划词提问、摘录、课题隔离和登录清除", state?.browser],
  ["文件直达、上下分栏与跨课题恢复", state?.restore],
  ["切换会话、点击会话链接和前进后退时保留右栏开合与各自标签", state?.chatSwitch],
  ["顶部课题标签分别保留右栏开合，关闭课题标签后重新打开默认收起", state?.topicSwitch],
  ["选择前不读取面板或计数", state?.calls?.length === 0 && state?.timings?.length === 3],
  ["收起后忽略迟到的定位", state?.lateLinkIgnored],
  ["主聊天与子会话隔离、关闭工具后保留草稿", state?.draft],
  ["任务和报告直达", state?.links],
  ["重新加载时收起、手动打开后恢复", state?.reload],
  ["无渲染错误", state?.consoleErrors?.length === 0],
  ["选择页截图", screenshotExists],
] : restartOnly ? [
  ["启动入口及重启后的更新渠道正确", [state?.before, state?.after].every(
    s => s?.packaged === Boolean(installed) && s?.version === expectedVersion)],
  ["托盘入口已替换", state?.before?.labels.includes("重启 DashBear") && !state.before.labels.includes("重启内核")],
  ["管理台进程已更换", state?.before?.desktop === child.pid && state?.after?.desktop && state.after.desktop !== child.pid],
  ["内核进程已更换", state?.after?.kernel && state.before.kernel !== state.after.kernel && !processAlive(state.before.kernel)],
  ["沿用同一 MCP 地址", state?.before?.endpoint === testSummary.endpoint && state.after.endpoint === testSummary.endpoint],
  ["普通退出后仍能握手", aliveAfterManagerExit],
  ["两次管理台均已退出", exit.code === 0 && state?.after?.desktop && !processAlive(state.after.desktop)],
] : chatOnly ? [
  ...chatAssertions,
  ["同一子会话关联、切换、移除和重选任务", state?.botAudit?.workspaces],
  ["双层 SOUL.md 保存、合并预览及角色隔离", state?.botAudit?.souls],
] : [
  ...chatAssertions,
  ["自动发现、开关回读、手动例外及只读复查", state?.agentChecks?.ok === true],
  ["课题会话、终端和供应商入口", state?.workspaceAudit?.ok === true],
  ["文件、README 和 AGENTS 双栏双向同步滚动", state?.filesUi?.fileScroll && state.filesUi.agentsScroll && state.filesUi.readmeScroll],
  ["集中工具目录显示全部主干 MCP", state?.catalog?.total === expectedToolTotal && state.catalog.coreRows === 15 && state.catalog.noProfiles],
  ["集中 CLI 目录、对账示例与说明", state?.catalog?.preview && state.catalog.guide && state.catalog.reference && state.catalog.commands === 12
    && state.catalog.cliRows === 12 && state.catalog.totalCommands === state.catalog.advertised],
  ["插件 CLI 示例、选项与启停", state?.catalog?.pluginExample !== false && state?.catalog?.disabledRows === 12
    && state.catalog.restoredRows === state.catalog.advertised],
  ["退出 Electron 后独立后台内核仍可用", aliveAfterManagerExit],
  ["桌面图标与全套页面截图正常生成", screenshotExists && state?.desktopIconLoaded === true
    && (await Promise.all(extraScreenshots.map(p => fs.stat(p).then(() => true, () => false)))).every(Boolean)],
  [
    "纯白主画布 rgb(255,255,255) + rgb(245,245,245) 侧边栏 + 可拖拽调宽 + 全局导航名称、分组与顺序",
    state?.designAudit?.mainBgColor === "rgb(255, 255, 255)"
    && state?.designAudit?.sidebarBgColor === "rgb(245, 245, 245)" && state.designAudit.rail && state.designAudit.cleanFooter
    && state?.designAudit?.hasSideResizer === true
    && state.designAudit.bearLoaded && state.designAudit.noPluginShortcut && state.designAudit.commitsFirst
    && state.designAudit.runSettings
    && state.designAudit.globalNavs.join(",") === "kernel,mcp,agents,plugins,guidance,tools,diagnostics,appearance"
    && JSON.stringify(state.designAudit.globalGroups) === JSON.stringify([
      ["内核服务"], ["AI 客户端接入", "AI 工具管理", "插件管理"], ["AI 指导中心", "命令与接口"], ["诊断与日志"],
    ])
    && state?.designAudit?.navModules?.includes("sessions")
    && state.designAudit.navModules.every(m => m === "sessions" || m.startsWith("plugin:"))
    && (expectedPluginModule === null
      ? !state?.designAudit?.navModules?.some(m => String(m).startsWith("plugin:"))
      : state?.designAudit?.navModules?.includes(expectedPluginModule))
    && !state?.designAudit?.navModules?.includes("archive"),
  ],
  [
    "右栏默认收起、新标签页、加页、恢复与关页、课题文件、Patch 首屏计数、文件统一阅读与筛选、双区侧栏拖动与恢复、滚动恢复、PDF 和任务导航双页签",
    state?.tasksUi?.rows >= 1
    && state?.tasksUi?.hasFilesTree === true
    && state?.tasksUi?.subDocLoaded === true
    && state?.tasksUi?.outlineCount >= 2
    && state?.tasksUi?.dualRail === true
    && state?.tasksUi?.workspaceTabs === true
    && state?.tasksUi?.unified && state.tasksUi.filtered && state.tasksUi.slowRead
    && state.tasksUi.initialPatchLabel === "Patch 0"
    && state?.tasksUi?.folded === true
    && state.tasksUi.resized && state.tasksUi.remembered && state.tasksUi.keyboard && state.tasksUi.reset && state.tasksUi.separateScroll
    && state.tasksUi.fixed && state.tasksUi.allFiles && state.tasksUi.switched && state.tasksUi.pdfRail
    && state?.tasksUi?.scrollIsolated === true
    && state?.tasksUi?.pdfLoaded === true
    && state?.filesUi?.includesHidden && state.filesUi.csv && state.filesUi.pdfLoaded
    && state.filesUi.stable && state.filesUi.tree && state.filesUi.reused && state.filesUi.pinned
    && state.filesUi.codeSaved && state.filesUi.cancelClose && state.filesUi.saved && state.filesUi.autoPin && state.filesUi.split && state.filesUi.binaryReadOnly
    && state?.designAudit?.proseWidth >= 600,
  ],
  ["课题交接弹窗正常展示", state?.handoffUi?.open === true && state?.handoffUi?.hasSummary === true],
  [
    "独立 Git 提交历史页正常加载并展示变更文件与 Diff 详情",
    state?.gitViewUi?.mounted === true
    && state?.gitViewUi?.hasInitialCommit === true
    && state?.gitViewUi?.hasCommitFiles === true
    && state?.gitViewUi?.hasPatch === true,
  ],
  [
    "概览页课题 AGENTS.md：受管区块含内核标记，草稿落盘，预览与文件均遵守模板的插件插槽",
    state?.agentsManagedCheck?.hasCoreMarker === true && state.agentsManagedCheck.quietDisclosure
    && state?.savedAgentsContainsDraft === true
    && state?.agentsManagedCheck?.hasPluginBlock === expectPluginBlock
    && state?.savedAgentsHasPluginBlock === expectPluginBlock,
  ],
  [
    "概览页课题 README.md：编辑保存后真实落盘",
    state?.savedReadmeContainsDraft === true,
  ],
  [
    "课题文档默认以「预览」打开（编辑框切到编辑/双栏后才出现）",
    state?.docDefaultMode?.previewActive === true
    && state?.docDefaultMode?.editorHidden === true,
  ],
  ...(process.env.DASHBEAR_SMOKE_DOCUMENT_KIT ? [[
    "嵌入式报告按文档位置读取中文图片、保留后续正文",
    pluginAudit.pluginId && state?.pluginUi?.document?.protocol === "dashbear-plugin:"
      && state.pluginUi.document.width > 0 && state.pluginUi.document.tail,
  ], [
    "文献台跨目录显示任务配图，文件链接打开课题文件台",
    state?.pluginUi?.fromRun && state?.pluginUi?.document?.cross > 0 && state?.pluginUi?.document?.fileOpened,
  ], [
    "文献台嵌入 PDF 渲染文字层",
    (process.env.DASHBEAR_SMOKE_PDF_SAMPLE ? !!state?.pluginUi?.pdfText : state?.pluginUi?.pdfText === "DashBear Desktop Smoke")
      && state?.pluginUi?.paper?.first && state.pluginUi.paper.second
      && (!process.env.DASHBEAR_SMOKE_PDF_FAILURE || (state.pluginUi.recovery?.blocked && state.pluginUi.recovery.survived && state.pluginUi.recovery.fallback)),
  ], [
    "课题 Bot 待发批注按课题隔离，切回后恢复数量",
    state?.pluginUi?.isolated,
  ], [
    "额度提示显示三项选择并保留模型名",
    state?.pluginUi?.rate && state.pluginUi.guidedRate && state.pluginUi.manualRate && state.pluginUi.returnRate,
  ], [
    "传统终端只发送普通消息，失败后保留原文重试，不带走主聊天批注",
    state?.pluginUi?.terminalRetry,
  ], [
    "传统终端工作过程分组、逐项详情和窄屏布局",
    state?.pluginUi?.activity && state?.pluginUi?.workspace && state.pluginUi.narrow?.fits && state.pluginUi.narrow.sidebar === 200,
  ], [
    "会话侧栏分别保留 Markdown 阅读位置和 PDF 页码",
    state?.pluginUi?.side?.independent && state?.pluginUi?.batch?.count === 6,
  ], [
    "两条会话的回复、侧栏 Markdown 和 PDF 选文均带来源进入主聊天",
    state?.pluginUi?.batch?.quotes,
  ], [
    "从批注跳转到课题文件并选中来源文字",
    state?.pluginUi?.source,
  ], [
    "主聊天批注保留嵌入报告和 PDF 页码，传统终端可回看历史批注",
    state?.pluginUi?.batch?.documents && state.pluginUi.echo && state.pluginUi.failedEcho,
  ], [
    "输入区模型菜单包含原生目录和供应商，并预选目标",
    state?.pluginUi?.modelPicker && state.pluginUi.modelChoice && state.pluginUi.permissionPicker && state.pluginUi.effortPicker,
  ], [
    "Codex 搜索 MiniMax 并正确预选供应商和模型",
    state?.pluginUi?.filterModels && state.pluginUi.miniMax,
  ], [
    "归档独立入口、跨组固定顺序与组内最近访问",
    state?.pluginUi?.archives && state.pluginUi.restoreArchived,
  ], [
    "Hooks 三项选择、信任二次确认与取消",
    state?.pluginUi?.hookDialog,
  ], [
    "分支加载更早对话，重复 Hook 提示收进执行步骤",
    state?.pluginUi?.hookNotice,
  ], [
    "自动加载历史、慢响应切换、顶部连续滚动去重及阅读位置保持",
    state?.pluginUi?.historyReads?.join() === "recent,recent,first",
  ], [
    "Claude 会话页合并跨页步骤，显示工具详情、用时和当前模型",
    state?.pluginUi?.claudeDetails,
  ], [
    "新建会话首帧反馈、提前起草、防重复、不抢焦点、失败保留草稿",
    state?.pluginUi?.creation && state.pluginUi.created,
  ], [
    "认证失败后切换会话供应商，接续并保留未发送草稿",
    state?.pluginUi?.recoveryConsent && state.pluginUi.sessionRecovered,
  ], [
    "嵌入插件随内核暂停和重启，恢复草稿",
    state?.pluginUi?.draft && state.pluginUi.paused && state.pluginUi.restarted && state.pluginUi.restored,
  ]] : []),
  ...(state?.pluginUi?.available === true
    ? [[
        "插件 iframe（方案 A）已挂载并加载插件自带前端脚本",
        state?.pluginUi?.hasScripts === true
          && typeof state?.pluginUi?.textLength === "number"
          && state?.pluginUi?.textLength > 0,
      ]]
    : []),
  ...(state?.iframeSideButton?.dispatched === true
    ? [[
        "插件 iframe 内鼠标侧键上抛后宿主历史栈后退（跨 iframe 前进/后退）",
        state?.iframeSideButton?.before?.activeModule !== state?.iframeSideButton?.after?.activeModule
          || state?.iframeSideButton?.after?.forwardDisabled === false,
      ]]
    : []),
  [
    "多课题切换与 LRU Keep-Alive 状态池生效（跨课题往返完整保留未保存草稿）",
    state?.topicBActive?.slotsMounted === 2
    && state?.keepAliveCheck?.slotsMounted === 2
    && state?.keepAliveCheck?.preservedDraft === true,
  ],
  [
    "课题页签与全部课题页面：进入即显示外部登记的课题、置顶排序、拖拽重排、关闭页签与本地持久化生效",
    state?.tabsAudit?.hasAllTopicsEntry === true
    && state?.tabsAudit?.hasAllTopicsPage === true
    && typeof state?.tabsAudit?.entryRefreshMs === "number"
    && state?.tabsAudit?.before?.length === 2
    && state?.tabsAudit?.pinnedFirst === true
    && state?.tabsAudit?.afterDrag?.[0] === state?.tabsAudit?.before?.[1]
    && state?.tabsAudit?.afterClose?.length === 1
    && state?.tabsAudit?.afterClose?.[0] === state?.tabsAudit?.before?.[0]
    && typeof state?.tabsAudit?.stored === "string",
  ],
  ["L1 常规与最小窗口抽屉、宽屏均避开标题栏，按钮命中、段首及末行完整可见",
    state?.guidanceAudit?.l1Closed && state.guidanceAudit.l1Geometry?.length === 4
    // Windows 125% 缩放下，960×620 的最小窗边界取整后为 962×622。
    && state.guidanceAudit.l1Geometry.slice(2).every(g => Math.abs(g.width - 960) <= 2 && Math.abs(g.height - 620) <= 2)
    && state.guidanceAudit.l1Geometry.every(g => g.safe && g.buttons && g.source && g.complete)],
  ["主干 L1 分段高亮与内核预览逐字一致，切换课题注入真实 ID", state?.guidanceAudit?.l1Matches && state?.guidanceAudit?.l1Topic && state?.guidanceAudit?.l1Error],
  [
    "AI 指导中心层次化目录与完整正文加载正常（主干零插件工具 + 插件含自身 bootstrap）",
    state?.guidanceAudit?.entryCount >= 1
    && state?.guidanceAudit?.bodyLength >= 80
    && state?.guidanceAudit?.hasNoPluginTools === true
    && (expectedPluginModule === null
      ? state?.guidanceAudit?.pluginHasGuidance === false
      : state?.guidanceAudit?.pluginHasGuidance === true),
  ],
  [
    "插件启停热联动内核（核心工具数 + 插件工具数，侧栏动态移除/恢复插件模块）",
    state?.pluginToggle?.toolsBeforeDisable === expectedToolTotal
    && state?.pluginToggle?.toolsAfterDisable === coreToolCount
    && state?.pluginToggle?.pluginNavWhenDisabled === false
    && state?.pluginToggle?.toolsAfterReenable === expectedToolTotal,
  ],
  [
    "鼠标侧键前进/后退、app-command 双发去重与顶部导航按钮生效",
    state?.historyNavAudit?.navAtStart?.activeGlobal === "plugins"
    && state?.historyNavAudit?.navAtStart?.backDisabled === false
    && state?.historyNavAudit?.navAtStart?.forwardDisabled === true
    && state?.historyNavAudit?.navAfterPairedBack?.activeGlobal === null
    && state?.historyNavAudit?.navAfterPairedBack?.activeModule === "tasks"
    && state?.historyNavAudit?.navAfterPairedBack?.forwardDisabled === false
    && state?.historyNavAudit?.navAfterIpcBack?.activeModule === "git"
    && state?.historyNavAudit?.navAfterMouseForward?.activeModule === "tasks"
    && state?.historyNavAudit?.navAfterBtnForward?.activeGlobal === "plugins"
    && state?.historyNavAudit?.navAfterBtnForward?.forwardDisabled === true,
  ],
  [
    "内核生命周期（复用 PID / 停止 / 启动 / 重启按钮保持运行中状态 / 关闭窗口隐藏托盘保活）",
    Boolean(state?.lifecycle?.before)
    && state?.lifecycle?.before === state?.lifecycle?.reused
    && state?.lifecycle?.stoppedState === "stopped"
    && state?.lifecycle?.started !== state?.lifecycle?.before
    && state?.lifecycle?.uiKernelWhenStopped?.includes("已停止")
    && state?.lifecycle?.uiKernelAfterStart?.includes("运行中")
    && state?.lifecycle?.uiKernelAfterRestart?.includes("运行中")
    && state?.lifecycle?.hidden?.visible === false
    && state?.lifecycle?.hidden?.state === "running"
    && state?.lifecycle?.hidden?.pid === state?.lifecycle?.started,
  ],
  [
    "自动补齐 user-ui caller 并保留原 Agent",
    persistedConfig.callers[0].callerId === "desktop-smoke"
    && persistedUiCaller?.kind === "user-ui",
  ],
];

const failed = assertions.filter(([, ok]) => !ok);
await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);

if (failed.length > 0) {
  console.error("Desktop smoke failed assertions:");
  for (const [label] of failed) console.error(`  - ${label}`);
  if (errorLog) console.error("\nSmoke error trace:\n" + errorLog);
  if (output) console.error("\nElectron output:\n" + output);
  console.error("\nCaptured state:\n" + JSON.stringify(state, null, 2));
  process.exit(1);
}

if (restartOnly) console.log("Desktop", installed ? "installed" : "source", expectedVersion, "started and restarted with separate kernel on the same endpoint.");
if (!chatOnly && !restartOnly && !paneOnly) console.log("All topics entry refresh (ms)", state.tabsAudit.entryRefreshMs);
console.log(`Desktop smoke passed (${assertions.length}/${assertions.length} assertions). Evidence at: ${path.dirname(screenshotPath)}`);
