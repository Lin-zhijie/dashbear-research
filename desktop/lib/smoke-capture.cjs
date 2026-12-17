const { promises: fs } = require("node:fs");
const path = require("node:path");
const { net } = require("electron");

const MINI_PDF = (() => {
  const stream = "BT\n/F1 18 Tf\n72 700 Td\n(DashBear Desktop Smoke) Tj\nET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += (i+1) + " 0 obj\n" + body + "\nendobj\n";
    return String(offset).padStart(10,"0") + " 00000 n \n";
  });
  const xref = pdf.length;
  return Buffer.from(pdf + "xref\n0 6\n0000000000 65535 f \n" + offsets.join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n", "latin1");
})();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Isolated smoke profile only. No prompt from this test reaches a real session.
function mockLeader(topic, ipc) {
  if (!process.env.DASHBEAR_SMOKE_WORKSPACE) throw Error("Requires the isolated desktop smoke workspace");
  const sessions = ["codex","claude"].map(kind => ({ kind, id: "fixture-" + kind, label: "test-" + kind, status:"idle" }));
  const calls = [];
  let count = 0;
  ipc.handle("desk:request", (_event, op, d) => {
    if (op === "tools") return [{ id:"herdr", selected:"fixture" }];
    if (d.topic !== topic) throw Error("Unexpected topic");
    if (op === "list") return sessions.slice(0, ++count);
    if (op === "view") return { ...sessions.find(s => s.id === d.id), ready:true, choices:[],
      messages:[{role:"assistant",text:"可以边读边添加批注，最后一起讨论。"}] };
    if (op === "send") {
      calls.push(d);
      if (calls.length === 1) throw Error("模拟发送失败");
      return true;
    }
    throw Error("Unexpected operation " + op);
  });
  return calls;
}

async function checkLeader(action) {
  const sleep = () => new Promise(r => setTimeout(r, 40));
  const wait = async selector => {
    for (let n = 0; n < 90; n++) {
      const el = [...document.querySelectorAll(selector)].find(e => e.getClientRects().length);
      if (el) return el;
      await sleep();
    }
    throw Error("Leader smoke missing " + selector + " " + document.body.innerText.slice(-230));
  };
  if (action === "report" || action === "pdf") {
    const el = await wait(action === "report" ? ".db-prose h1" : "[data-testid=topic-file-preview] .textLayer span");
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    el.dispatchEvent(new PointerEvent("pointerup", {bubbles:true, button:0}));
    if (action === "report") return;
    (await wait(".ld-picker button:last-child:enabled")).click();
    (await wait(".ld-count")).click();
    await wait(".ld-note + .ld-note");
    return;
  }
  if (action === "save") {
    (await wait(".ld-picker button:enabled")).click();
    const input = await wait(".ld-editor textarea[aria-label=批注内容]");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input,"请比较两处论据。");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await sleep();
    (await wait(".ld-editor [type=submit]")).click();
    await wait(".ld-ball span");
    return;
  }
  if (action === "switch") {
    (await wait(".ld-header .db-btn")).click();
    await wait(".ld-flag[aria-pressed=true]");
    await wait(".wb-composer");
    if (document.querySelector(".ld-ball,.ld-panel") || document.querySelectorAll(".ld-flag").length !== 1) return false;
    (await wait("[data-nav-module=sessions]")).click();
    (await wait(".ld-flag[aria-pressed=false]:enabled")).click();
    await sleep();
    if (document.querySelectorAll(".ld-flag[aria-pressed=true]").length !== 1) return false;
    (await wait("[data-nav-module=files]")).click();
    (await wait(".ld-ball")).click();
    (await wait(".ld-count")).click();
    await wait(".ld-note + .ld-note");
    await wait(".wb-send:enabled");
    await sleep();
    return document.querySelectorAll(".wb-composer").length === 1 && !document.querySelector(".ld-panel .xterm");
  }
  if (action === "origin") {
    (await wait(".ld-note .ld-reference")).click();
    for (let n=0; n<100; n++) {
      if (getSelection()?.toString().includes("模块化科研内核领域简报") &&
          document.querySelector('[data-testid=topic-file-preview][data-document-path$="modular-kernels.md"]')) return true;
      await sleep();
    }
    return false;
  }
  (await wait(".ld-panel .wb-send:enabled")).click();
  await wait(".ld-panel [role=alert]");
  await wait(".ld-note + .ld-note");
  (await wait(".ld-panel .wb-send:enabled")).click();
  await sleep();
  const cleared = !document.querySelector(".ld-count");
  (await wait(".ld-header .db-icon-btn")).click();
  await wait(".ld-ball");
  return cleared;
}

async function capture(mainWindow, basePng, suffix = "") {
  const target = suffix ? basePng.replace(/\.png$/i, `${suffix}.png`) : basePng;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, (await mainWindow.webContents.capturePage()).toPNG());
}

async function captureAgentConnections(win, basePng) {
  const evaluate = code => win.webContents.executeJavaScript(code);
  const toggle = '[data-testid=agent-switch-cursor]';
  const match = value => toggle + '[aria-checked=' + value + ']:enabled';
  async function wait(selector) {
    for (let i = 0; i < 100; i++) {
      await sleep(80);
      if (await evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')')) return;
    }
    throw Error("Connection state not observed: " + selector);
  }
  await evaluate("document.querySelector('[data-nav-global=mcp]').click()");
  await wait(match(false));
  const scoped = await evaluate(`document.querySelector('[data-nav-global=mcp]').textContent.trim() === "AI 客户端接入" &&
    document.querySelector('[data-testid=settings-mcp] h1').textContent === "AI 客户端接入" &&
    document.querySelectorAll('[data-agent]').length === 6 &&
    !document.querySelector('[data-agent=codex], [data-agent=mcode] [role=switch]') &&
    !!document.querySelector('[data-agent=mcode] button')`);
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  await click(toggle);
  await wait(match(true));
  await click("[data-testid=detect-agents]");
  await wait(match(true));
  await capture(win, basePng, "-agents");
  await evaluate(`document.querySelector('${toggle}').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))`);
  await wait(match(false));
  for (const on of [true, false]) {
    const { x, y } = await evaluate(`(() => {
      const rect = document.querySelector('${toggle}').getBoundingClientRect();
      return {x: Math.round(rect.left + ${on ? 10 : 29}), y: Math.round(rect.top + 11)};
    })()`);
    const end = x + (on ? 18 : -18);
    win.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x, y });
    win.webContents.sendInputEvent({ type: "mouseMove", modifiers: ["leftButtonDown"], x: end, y });
    win.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: end, y });
    await wait(match(on));
  }
  const config = JSON.parse(await fs.readFile(path.join(process.env.DASHBEAR_SMOKE_AGENT_HOME, ".cursor/mcp.json"), "utf8"));
  return { ok: scoped && !config.mcpServers["dashbear-research"] };
}

async function checkSplitScroll(win, editorSelector, previewSelector) {
  return win.webContents.executeJavaScript(`(async () => {
    const left = document.querySelector(${JSON.stringify(editorSelector)});
    const right = document.querySelector(${JSON.stringify(previewSelector)});
    const range = el => el.scrollHeight - el.clientHeight;
    if (!left || !right || range(left) < 200 || range(right) < 200) return false;
    for (const [source, target, ratio] of [[left, right, 0.4], [right, left, 0.8], [left, right, 1], [right, left, 0]]) {
      source.scrollTop = range(source) * ratio;
      await new Promise(resolve => setTimeout(resolve, 100));
      if ([source, target].some(el => Math.abs(el.scrollTop / range(el) - ratio) > 0.015)) return false;
    }
    return true;
  })()`);
}

async function captureCatalog(win, basePng) {
  const evaluate = code => win.webContents.executeJavaScript(code);
  async function click(selector, ready) {
    await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
    for (let i = 0; i < 60; i++) {
      await sleep(80);
      if (await evaluate(`!!document.querySelector(${JSON.stringify(ready)})`)) return;
    }
    throw new Error("工具目录未就绪 " + ready);
  }
  const started = Date.now();
  await click('[data-nav-global=tools]', '.tc-total[data-count]');
  const firstMs = Date.now() - started;
  const total = await evaluate("Number(document.querySelector('.tc-total').dataset.count)");
  const coreRows = await evaluate("document.querySelectorAll('.tc-list [data-entry]').length");
  const noProfiles = await evaluate("!document.querySelector('[data-profile], [data-plugins]')");
  await capture(win, basePng, "-tools");
  await click('[data-catalog-tab=cli]', '[data-entry="dashbear run archive"]');
  const commands = await evaluate(`document.querySelectorAll('.tc-list [data-entry^="dashbear "]').length`);
  const cliRows = await evaluate("document.querySelectorAll('.tc-list [data-entry]').length - 1");
  const advertised = await evaluate("window.dashbear.listCli().then(r => r.commands.length)");
  const totalCommands = await evaluate("Number(document.querySelector('.tc-total').dataset.count)");
  await click('[data-entry="dashbear run archive"]', '.tc article table');
  const archive = await evaluate("document.querySelector('.tc article').textContent");
  await capture(win, basePng, "-cli");
  await click('.tc-title .tc-action', '.tc .db-prose h1');
  const reference = await evaluate("document.querySelector('.tc .db-prose').textContent.includes('dryRun')");
  await click('[data-catalog-tab=tools]', '[data-entry="research_get_topic"]');
  await click('[data-catalog-tab=cli]', '[data-entry="dashbear run archive"][aria-current=true]');
  const plugin = await evaluate(`window.dashbear.listCli().then(r =>
    r.commands.find(c => c.executable !== "dashbear" && c.flags.length && c.examples.length))`);
  let pluginExample = null;
  if (plugin) {
    const query = plugin.executable + " " + plugin.command;
    await evaluate(`(() => {
      const input = document.querySelector('.tc input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(180);
    await click('[data-entry=' + JSON.stringify(query) + ']', '.tc article table');
    const text = await evaluate("document.querySelector('.tc article').textContent");
    pluginExample = text.includes(plugin.examples[0]) && text.includes(plugin.flags[0].name);
    await evaluate(`(() => {
      const input = document.querySelector('.tc-panel input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, "");
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(120);
    const scoped = await evaluate(`[...document.querySelectorAll('.tc-list [data-entry]')].every(el =>
      el.dataset.entry.startsWith(${JSON.stringify(plugin.executable + " ")}))`);
    await capture(win, basePng, "-plugin-cli");
    await click('[data-source=dashbear]', '[data-entry="dashbear run archive"][aria-current=true]');
    await click('[data-source=' + JSON.stringify(plugin.executable) + ']',
      '[data-entry=' + JSON.stringify(query) + '][aria-current=true]');
    pluginExample = pluginExample && scoped;
  }
  await click('.tc-toolbar .tc-action', '.tc .db-prose h1');
  const guide = await evaluate("document.querySelector('.tc .db-prose').textContent.includes('dashbear doctor')");
  await capture(win, basePng, "-api");
  return { firstMs, reference, total, coreRows, noProfiles, commands, guide, cliRows, advertised, totalCommands, pluginExample,
    preview: archive.includes("--dry-run") && archive.includes("--run-id") };
}

/** 在主帧的子框架里找到插件 iframe（方案 A：dashbear-plugin-ui://<pluginId>/...）。 */
async function findPluginFrame(mainWindow, pluginId) {
  if (!pluginId) return null;
  const frames = mainWindow.webContents.mainFrame.frames ?? [];
  return (
    frames.find(frame =>
      (frame.url ?? "").startsWith("dashbear-plugin-ui://" + pluginId + "/"),
    ) ?? null
  );
}

/**
 * 验证插件 iframe 内的 UI：前端脚本加载、正文渲染、嵌套资产协议与主题同步。
 * 插件前端未构建或未挂载时如实返回 available=false，绝不伪造通过。
 */
async function capturePluginUi(mainWindow, pluginId) {
  if (!pluginId) return { available: false, reason: "未发现任何插件" };
  const frame = await findPluginFrame(mainWindow, pluginId);
  if (!frame) {
    return { available: false, reason: "插件 iframe 未挂载（前端未构建或模块未进入）" };
  }
  const ui = await frame.executeJavaScript(`(() => {
    const text = document.body?.innerText ?? "";
    const resizers = document.querySelectorAll("[data-col-resizer]").length;
    const nested = [...document.querySelectorAll("iframe,[data-pdf-src]")].map(f => f.dataset.pdfSrc || f.getAttribute("src") || "");
    return {
      textLength: text.length,
      resizers,
      hasScripts: document.querySelectorAll("script").length > 0,
      pdfFrameSrc: nested.find(src => src.startsWith("dashbear-plugin://")) ?? "",
      theme: document.documentElement.dataset.theme ?? "",
      accent: document.documentElement.dataset.accent ?? "",
    };
  })()`);
  if (!ui.hasScripts) {
    // 协议返回 404 文本（插件前端未构建）：如实标记为不可用，不伪造通过。
    return {
      available: false,
      reason: "插件前端未构建或 dist-ui 缺失（iframe 返回 404）",
      textLength: ui.textLength,
    };
  }
  const pdfFrameSrc = ui.pdfFrameSrc ?? "";
  let pdfFetch = { ok: false, contentType: null, error: null };
  if (pdfFrameSrc) {
    try {
      const res = await net.fetch(pdfFrameSrc);
      pdfFetch = {
        ok: res.ok,
        contentType: res.headers.get("content-type"),
        error: null,
      };
    } catch (error) {
      pdfFetch = { ok: false, contentType: null, error: String(error) };
    }
  }
  return { available: true, ...ui, pdfFrameSrc, pdfFetch };
}

/** 轮询等待内核到达期望状态（启动耗时随机器负载浮动，固定 sleep 会误报）。 */
async function waitForKernelState(mainWindow, expected, previousPid, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await mainWindow.webContents.executeJavaScript(`window.dashbear.getState()`);
    // A click can race with the old process still reporting running. Wait for
    // the actual UI action to settle before clicking the next control.
    if (last?.kernel?.state === expected && (!previousPid || (last.kernel.pid && last.kernel.pid !== previousPid))
      && await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="btn-restart-kernel"]')?.disabled === false`)) return last;
    await sleep(400);
  }
  throw new Error("内核状态等待超时 " + JSON.stringify({ expected, previousPid, state: last?.kernel?.state, pid: last?.kernel?.pid }));
}

/** 在插件 iframe 内部派发鼠标侧键事件（验证跨 iframe 的前进/后退上抛）。 */
async function dispatchIframeSideButton(mainWindow, pluginId, button) {
  const frame = await findPluginFrame(mainWindow, pluginId);
  if (!frame) return false;
  await frame.executeJavaScript(
    `window.dispatchEvent(new MouseEvent("mouseup", { button: ${button}, bubbles: true, cancelable: true }))`,
  );
  return true;
}

async function runDesktopSmoke({
  mainWindow,
  smokeScreenshot,
  configSummary,
  kernelProcess,
  getRuntimeCredentials,
  callTool,
  snapshot,
  showWindow,
  appIcon,
  quitApplication,
}) {
  const consoleErrors = [];
  const onConsole = (_event, level, message) => {
    if (level >= 2) consoleErrors.push(message);
  };
  mainWindow.webContents.on("console-message", onConsole);
  try {
    await fs.rm(`${smokeScreenshot}.error.txt`, { force: true }).catch(() => undefined);
    mainWindow.webContents.setBackgroundThrottling(false);
    await sleep(1200);

    const credentials = await getRuntimeCredentials();
    const rootA = process.env.DASHBEAR_SMOKE_WORKSPACE;
    if (!rootA) throw Error("缺少桌面测试工作区");
    const rootB = path.join(path.dirname(rootA), "workspace-topic-b");
    await fs.mkdir(rootB, { recursive: true });

    // 桌面端不再硬编码任何具体插件：全部从动态发现结果读取。
    const pluginList = await mainWindow.webContents.executeJavaScript(
      `window.dashbear.listPlugins()`,
    );
    const plugins = Array.isArray(pluginList) ? pluginList : [];
    const uiPlugin =
      plugins.find(p => p?.enabled && p?.manifest?.ui?.mode === "iframe") ??
      plugins.find(p => p?.enabled) ??
      plugins.find(p => p?.manifest?.ui?.mode === "iframe") ??
      plugins[0] ??
      null;
    const pluginId = uiPlugin?.manifest?.id ?? null;
    const pluginWorkspaceDir = uiPlugin?.manifest?.workspaceDir ?? "plugin-workspace";
    const pluginBootstrapToolName = String(
      uiPlugin?.manifest?.layer1?.bootstrapTool ?? "",
    ).split("(")[0];
    const pluginToolCount = plugins
      .filter(p => p?.enabled && !p?.loadError)
      .reduce((sum, p) => sum + (p?.manifest?.layer1?.tools?.length ?? 0), 0);
    const pluginNavSelector =
      pluginId === null ? null : '[data-nav-module="plugin:' + pluginId + '"]';
    const pluginToolNames = plugins
      .filter(p => p?.enabled)
      .flatMap(p => p?.manifest?.layer1?.tools ?? []);
    const pluginLabels = [
      uiPlugin?.manifest?.displayName,
      uiPlugin?.manifest?.standaloneName,
    ].filter(label => typeof label === "string" && label.length > 0);

    // 准备课题 A 的文献库与简报资产
    const litPaperDir = path.join(rootA, pluginWorkspaceDir, "papers", "systems", "arxiv-2601.10001");
    await fs.mkdir(litPaperDir, { recursive: true });
    await fs.mkdir(path.join(rootA, pluginWorkspaceDir, "briefings"), { recursive: true });
    await fs.writeFile(
      path.join(litPaperDir, "record.json"),
      JSON.stringify({
        title: "Modular Research Kernels in Practice",
        category: "frontier",
        summary: "探讨科研工作台主干与插件解耦架构及双模运行。",
        surveyRound: 1,
        discoveredVia: "keyword_search",
        year: 2026,
        venue: "SOSP",
        authors: ["Lin Zhijie", "Ada Research"],
      }, null, 2),
      "utf8",
    );
    await fs.writeFile(path.join(litPaperDir, "paper.pdf"), MINI_PDF);
    await fs.writeFile(
      path.join(litPaperDir, "report-ai.md"),
      "# AI 精读报告\n\n## 核心贡献\n\n提出对称四层插件隔离机制。\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(rootA, pluginWorkspaceDir, "briefings", "modular-kernels.md"),
      "# 模块化科研内核领域简报\n\n本简报汇总 2026 年模块化科研工作台的核心架构演进。\n",
      "utf8",
    );

    if (process.env.DASHBEAR_SMOKE_DOCUMENT_KIT) {
      const reports = path.join(rootA, pluginWorkspaceDir, "briefings");
      await fs.copyFile(path.join(rootA, "bear.png"), path.join(reports, "示意 图.png"));
      await fs.appendFile(path.join(reports, "modular-kernels.md"), "\n![文档图片](./示意%20图.png)\n\n图片后正文。\n");
    }

    // 创建课题 A 与课题 B
    const topicA = await callTool(credentials.endpoint, credentials.token, "research_create_topic", {
      title: "管理台验收课题 A",
      goal: "验证 MiniMax 风格侧栏、纯白画布、多课题保活与文献台集成",
      workspaceRoot: rootA,
      preferences: {},
      idempotencyKey: `smoke-topic-a-${Date.now()}`,
    });
    // 走真实的 preload → 主进程 → MCP，单测渲染层校验无法发现 IPC 仍要求目标必填。
    const registerB = key => mainWindow.webContents.executeJavaScript(
      `window.dashbear.createTopic(${JSON.stringify({
        title: "", goal: "", workspaceRoot: rootB, idempotencyKey: key,
      })})`,
    );
    const topicB = await registerB("smoke-topic-b-blank");
    const reopened = await registerB("smoke-topic-b-reopen");
    if (topicB.topic.title !== path.basename(rootB) || topicB.topic.goal !== "" || topicB.reused ||
        !reopened.reused || reopened.topic.id !== topicB.topic.id) {
      throw new Error("管理台空字段登记或重新打开已有课题失败");
    }

    const runA = await callTool(credentials.endpoint, credentials.token, "research_create_run", {
      topicId: topicA.topic.id,
      runType: "daily",
      title: "管理台任务查看验收",
      goal: "验证 Codex 风格任务文件树、独立大纲与全宽报告",
      workspaceMode: "none",
      idempotencyKey: `smoke-run-a-${Date.now()}`,
    });
    await fs.mkdir(path.join(runA.run.directoryPath, "docs"), { recursive: true });
    await fs.writeFile(
      path.join(runA.run.directoryPath, "docs", "design-notes.md"),
      "# 设计笔记\n\n## 隔离方案\n\n任务文件树与文档大纲清晰隔离。\n",
      "utf8",
    );
    await fs.appendFile(path.join(runA.run.directoryPath, "README.md"), "\n\n[设计笔记](docs/design-notes.md)\n\n" + "阅读位置测试段落。\n\n".repeat(100));
    await fs.appendFile(path.join(runA.run.directoryPath, "docs/design-notes.md"), "\n\n[预览 PDF](示例.pdf)\n\n" + "长报告正文。\n\n".repeat(100));
    await fs.writeFile(path.join(runA.run.directoryPath, "docs/示例.pdf"), MINI_PDF);
    await fs.writeFile(path.join(runA.run.directoryPath, "other.md"), "# 其他文件");
    if (process.env.DASHBEAR_SMOKE_DOCUMENT_KIT) {
      const docs = path.join(runA.run.directoryPath, "docs");
      await fs.copyFile(path.join(rootA, "bear.png"), path.join(docs, "plot.png"));
      const ref = "../../" + runA.run.relativeDirectory + "/docs/";
      await fs.appendFile(path.join(rootA, pluginWorkspaceDir, "briefings", "modular-kernels.md"),
        "\n![跨任务配图](" + ref + "plot.png)\n\n[打开跨任务文件](" + ref + "示例.pdf)\n");
      await fs.writeFile(path.join(docs, "cross.md"), "# 跨模块预览\n\n![课题内图片](../../../../bear.png)\n\n[跨目录文件](../../../../bear.png)\n");
    }
    await fs.mkdir(path.join(runA.run.directoryPath, "docs/专题"));
    await fs.writeFile(path.join(runA.run.directoryPath, "docs/专题/验收.md"), "# 验收记录");
    await callTool(credentials.endpoint, credentials.token, "research_update_run_progress", {
      runId: runA.run.id,
      expectedVersion: 1,
      summary: "任务已创建，正在检查新版桌面壳体",
      completed: ["创建双课题与文献测试夹具"],
      inProgress: ["检查桌面端 UI 与插件桥接"],
      nextSteps: ["完成烟雾截图验收"],
      decisions: ["采用纯白主画布与 250/250/250 侧栏"],
      evidence: [],
      artifacts: [],
    });
    await callTool(credentials.endpoint, credentials.token, "research_topic_handoff", {
      direction: "out",
      topicId: topicA.topic.id,
      summary: "管理台课题交接展示验收",
      targetRole: "next-agent",
      state: {
        currentState: "课题 A 已就绪",
        completed: ["创建测试课题与文献"],
        decisions: ["启用文献台插件"],
        openQuestions: ["验证多课题切换状态保留"],
        failedRoutes: [],
        evidence: [],
        artifacts: [],
        nextChecks: [],
        risks: [],
      },
    });

    // 刷新前端并从「全部课题」页面打开课题 A（页签化后顶部不再展开全部课题）
    await mainWindow.webContents.executeJavaScript(`(() => {
      const btn = [...document.querySelectorAll('.db-topbar button')].find(b => b.textContent?.includes('刷新'));
      btn?.click();
    })()`);
    await sleep(800);
    await mainWindow.webContents.executeJavaScript(`(async () => {
      const openBtn = document.querySelector('[data-open-topic="${topicA.topic.id}"]');
      if (openBtn) openBtn.click();
      else document.querySelector('[data-topic-tab="${topicA.topic.id}"] .db-tab-main')?.click();
      await new Promise(r => setTimeout(r, 600));
    })()`);

    const startsOnOverview = await mainWindow.webContents.executeJavaScript('Boolean(document.querySelector("[data-testid=view-overview]")) && !document.querySelector("[data-testid=view-tasks]")');
    await mainWindow.webContents.executeJavaScript('document.querySelector("[data-nav-module=tasks]").click()');
    await sleep(600);

    // 1. 浅色纯白画布 + 250/250/250 侧栏 + MiniMax 顶部全局导航审计 + 任务视图截图
    await capture(mainWindow, smokeScreenshot, "-tasks");

    const designAudit = await mainWindow.webContents.executeJavaScript(`(() => {
      const mainStyle = getComputedStyle(document.querySelector('.db-main'));
      const sideStyle = getComputedStyle(document.querySelector('[data-testid="sidebar"]'));
      const globalNavs = [...document.querySelectorAll('[data-nav-global]')].map(el => el.dataset.navGlobal);
      const navModules = [...document.querySelectorAll('[data-nav-module]')].map(el => el.dataset.navModule);
      const prose = document.querySelector('[data-testid="run-report-reader"] .db-prose');
      return {
        mainBgColor: mainStyle.backgroundColor,
        sidebarBgColor: sideStyle.backgroundColor,
        hasSideResizer: Boolean(document.querySelector('[data-testid="sidebar-resizer"]')),
        bearLoaded: document.querySelector('.db-brand-left img')?.naturalWidth === 256,
        noPluginShortcut: !document.querySelector('[data-testid^="sidebar-open-standalone-"]'),
        globalNavs,
        globalGroups: [...document.querySelectorAll('[data-testid="sidebar-global-nav"] .db-global-group')]
          .map(group => [...group.querySelectorAll('.db-nav-item-label')].map(el => el.textContent.trim())),
        navModules,
        hasTopicSwitcher: Boolean(document.querySelector('[data-testid="topic-switcher-trigger"]')),
        hasPluginNav: ${pluginNavSelector === null ? "false" : "Boolean(document.querySelector(" + JSON.stringify(pluginNavSelector) + "))"},
        proseWidth: prose ? Math.round(prose.getBoundingClientRect().width) : 0,
      };
    })()`);

    const { x: gripX, y: gripY } = await mainWindow.webContents.executeJavaScript(`(() => {
      const grip = document.querySelector('[data-testid=report-splitter]').getBoundingClientRect();
      return { x: Math.round(grip.left + grip.width / 2), y: Math.round(grip.top + grip.height / 2) };
    })()`);
    mainWindow.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: gripX, y: gripY });
    mainWindow.webContents.sendInputEvent({ type: "mouseMove", modifiers: ["leftButtonDown"], x: gripX, y: gripY - 100 });
    mainWindow.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: gripX, y: gripY - 100 });
    await sleep(120);
    await capture(mainWindow, smokeScreenshot, "-resized");

    // 先读长报告，验证独立滚动位置，再进入文件页并检查 PDF。
    const tasksUi = await mainWindow.webContents.executeJavaScript(`(async () => {
      const slot = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      const find = selector => slot.querySelector(selector);
      const wait = async selector => {
        for (let i = 0; i < 100 && !find(selector); i++) await new Promise(r => setTimeout(r, 25));
        if (!find(selector)) throw new Error("未找到 " + selector);
        return find(selector);
      };
      const paint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const isolated = !find('[data-testid=run-files-tree]') && !find('[data-task-detail-tab=annotations]');
      const initialPatchLabel = find('[data-task-detail-tab=patches]')?.textContent.trim();
      const reader = () => find('[data-testid=run-report-reader] .db-reader-main');
      reader().scrollTop = 420;
      await paint();
      const grip = () => find('[data-testid=report-splitter]');
      const ratio = () => Number(grip().getAttribute('aria-valuenow'));
      const dragged = ratio();
      const resized = dragged < 50 && dragged >= 20 && find('[data-testid=run-report-list]').clientHeight <
        find('[data-testid=run-doc-outline]').clientHeight;
      find('[data-testid=toggle-report-rail]').click();
      await paint();
      find('[data-testid=toggle-report-rail]').click();
      await paint();
      const remembered = ratio() === dragged;
      grip().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await paint();
      const keyboard = ratio() === dragged + 5;
      grip().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await paint();
      const reset = ratio() === 50;
      const rail = find('[data-testid=run-right-rail]');
      const list = find('[data-testid=run-report-list]');
      const outline = find('[data-testid=run-doc-outline]');
      const fixed = rail.getBoundingClientRect().left >= reader().getBoundingClientRect().right - 1 &&
        list.getBoundingClientRect().bottom <= outline.getBoundingClientRect().top &&
        Math.abs(list.clientHeight - outline.clientHeight) <= 2;
      // 缩短侧栏，让两个区域同时溢出，核对滚动互不干扰。
      rail.style.height = '280px';
      list.scrollTop = 20;
      outline.scrollTop = 45;
      await paint();
      // 非整数缩放下 scrollTop 以物理像素取整，容差为半个物理像素。
      const near = (top, expected) => Math.abs(top - expected) <= 0.5 / devicePixelRatio + 0.001;
      const positions = { scale: devicePixelRatio, list: list.scrollTop, outline: outline.scrollTop, report: reader().scrollTop };
      const separateScroll = near(positions.list, 20) && near(positions.outline, 45) && near(positions.report, 420);
      rail.style.removeProperty('height');
      const scoped = !find('[data-run-report="other.md"]') && !find('[data-run-report="contract.json"]');
      (await wait('[data-report-folder="docs/专题"]')).click();
      await wait('[data-run-report="docs/专题/验收.md"]');
      (await wait('[data-run-report="docs/design-notes.md"]')).click();
      await wait('[data-rel-href="示例.pdf"]');
      const subDocLoaded = reader().textContent.includes('任务文件树与文档大纲清晰隔离');
      const atTop = reader().scrollTop === 0;
      reader().scrollTop = 210;
      await paint();
      const outlineCount = slot.querySelectorAll('[data-testid=run-doc-outline] button').length;
      const switched = find('[data-testid=run-doc-outline]').textContent.includes('隔离方案') &&
        !!find('[data-run-report="docs/design-notes.md"][aria-current=page]');
      find('[data-testid=toggle-report-rail]').click();
      await paint();
      const folded = !find('[data-testid=run-right-rail]');
      find('[data-testid=toggle-report-rail]').click();
      (await wait('[data-run-report="README.md"]')).click();
      await wait('[data-rel-href="docs/design-notes.md"]');
      positions.restored = reader().scrollTop;
      const restored = near(positions.restored, 420);
      find('[data-task-detail-tab=files]').click();
      (await wait('[data-run-tree-file="contract.json"]')).click();
      await wait('[data-testid=run-file-reader] pre');
      const hasFilesTree = Boolean(find('[data-testid=run-files-tree]'));
      find('[data-task-detail-tab=report]').click();
      (await wait('[data-rel-href="docs/design-notes.md"]')).click();
      const link = await wait('[data-rel-href="示例.pdf"]');
      positions.subDoc = reader().scrollTop;
      const scrollIsolated = atTop && restored && near(positions.subDoc, 210);
      link.click();
      const pdf = await wait('.db-run-pdf[data-pdf-src]');
      const pdfRail = !!find('[data-run-report="README.md"]') && !find('[data-testid=run-doc-outline] button');
      return {
        rows: slot.querySelectorAll('[data-run-row]').length, initialPatchLabel,
        dragged, resized, remembered, keyboard, reset, separateScroll, positions,
        isolated, fixed, scoped, switched, pdfRail, folded, hasFilesTree, subDocLoaded, outlineCount, scrollIsolated,
        hasArchivedTab: Boolean(find('[data-queue-tab=archived]')), pdf: pdf.dataset.pdfSrc,
      };
    })()`);
    tasksUi.startsOnOverview = startsOnOverview;
    const pdf = await net.fetch(tasksUi.pdf);
    tasksUi.pdfLoaded = pdf.ok && pdf.headers.get("Content-Type") === "application/pdf"
      && Buffer.from(await pdf.arrayBuffer()).equals(MINI_PDF);
    await sleep(800);
    await capture(mainWindow, smokeScreenshot, "-run-pdf");

    // 课题级文件浏览不限于已登记的 Run。
    const samples = path.join(rootA, "课题资料");
    await fs.mkdir(samples);
    await fs.writeFile(path.join(samples, "说明.md"), "# 课题资料\n\n[设计草图](样例.pdf)\n\n课题目录内的 Markdown 和 PDF。" + "\n\n## 滚动验收\n\n正文段落。".repeat(80));
    await fs.writeFile(path.join(samples, "样例.pdf"), MINI_PDF);
    await fs.writeFile(path.join(samples, "数据 #1.csv"), "name,count\nsample,32");
    await fs.writeFile(path.join(samples, "示例.ppt"), Buffer.from([0, 1, 2, 0, 3]));
    await fs.writeFile(path.join(samples, "分析.ts"), "const samples: number[] = [3, 5, 8];\nexport const sum = samples.reduce((a, b) => a + b, 0);\n");
    await fs.mkdir(path.join(samples, "笔记"));
    await fs.writeFile(path.join(samples, "笔记", "记录.md"), "# 实验记录\n");
    for (let i = 0; i < 10; i++) await fs.writeFile(path.join(samples, "行高" + i + ".txt"), "sample");
    const filesUi = await mainWindow.webContents.executeJavaScript(`(async () => {
      const wait = async selector => {
        for (let i = 0; i < 100; i++) {
          const el = document.querySelector(selector);
          if (el) return el;
          await new Promise(r => setTimeout(r, 25));
        }
        throw new Error("文件页未显示 " + selector);
      };
      const start = performance.now();
      document.querySelector('[data-nav-module=files]').click();
      const folder = await wait('[data-topic-file="课题资料"]');
      const firstMs = performance.now() - start;
      const includesHidden = !!document.querySelector('[data-topic-file=".git"]');
      const width = document.querySelector('.db-files-list').clientWidth;
      folder.click();
      (await wait('[data-topic-file="课题资料/笔记"]')).click();
      await wait('[data-topic-file="课题资料/笔记/记录.md"]');
      const tree = folder.isConnected && !!document.querySelector('[data-topic-file="README.md"]');
      const list = await wait(".db-open-editors");
      const height = () => list.clientHeight;
      const heights = [height()];
      const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
      for (let i = 0; i < 10; i++) {
        const file = await wait('[data-topic-file="课题资料/行高' + i + '.txt"]');
        file.scrollIntoView({ block: 'center' });
        const pos = file.getBoundingClientRect();
        const point = { clientX: pos.left + 50, clientY: pos.top + 12, bubbles: true };
        file.dispatchEvent(new MouseEvent('click', { ...point, detail: 1 }));
        await tick();
        const target = document.elementFromPoint(point.clientX, point.clientY);
        for (const type of ['click', 'dblclick']) target.dispatchEvent(new MouseEvent(type, { ...point, detail: 2 }));
        await tick();
        if (list.children.length !== i + 1 || list.querySelector('.is-active:not(.is-preview)')?.dataset.editorPath !== file.dataset.topicFile)
          throw Error("双击未保留原文件 " + file.dataset.topicFile);
        heights.push(height());
      }
      const cap = Math.min(200, list.parentElement.clientHeight * 0.24);
      if (!heights.every((h, i) => Math.abs(h - Math.min(cap, i * 25)) <= 1) ||
          list.scrollHeight <= height() || list.scrollTop === 0) throw Error("编辑器列表高度或滚动异常 " + heights);
      while (list.children.length) {
        const count = list.children.length;
        list.querySelector('.db-editor-close').click();
        await tick();
        if (list.children.length !== count - 1 || Math.abs(height() - Math.min(cap, (count - 1) * 25)) > 1)
          throw Error("关闭文件后列表未收缩");
      }
      (await wait('[data-topic-file="课题资料/数据 #1.csv"]')).click();
      const csv = (await wait('[data-testid=topic-file-preview] .cm-content')).textContent.includes('sample,32');
      const code = await wait('[data-topic-file="课题资料/分析.ts"]');
      code.click();
      code.dispatchEvent(new MouseEvent("dblclick", { bubbles:true }));
      await wait('.db-editor-tabs [data-editor-path="课题资料/分析.ts"]:not(.is-preview)');
      const reused = document.querySelectorAll('.db-editor-tabs .db-editor-tab').length === 1;
      (await wait('[data-topic-file="课题资料/说明.md"]')).click();
      const link = await wait('[data-testid=topic-file-preview] [data-rel-href="样例.pdf"]');
      link.click();
      const frame = await wait('[data-testid=topic-file-preview] [data-pdf-src]');
      const stable = width === document.querySelector('.db-files-list').clientWidth;
      const pinned = document.querySelectorAll('.db-editor-tabs .db-editor-tab').length === 2;
      return { firstMs, heights, includesHidden, csv, tree, stable, reused, pinned, pdf: frame.dataset.pdfSrc };
    })()`);
    const topicPdf = await net.fetch(filesUi.pdf);
    filesUi.pdfLoaded = topicPdf.ok && Buffer.from(await topicPdf.arrayBuffer()).equals(MINI_PDF);
    await mainWindow.webContents.executeJavaScript('document.querySelector(\'[data-topic-file="课题资料/说明.md"]\').click()');
    await sleep(350);
    await mainWindow.webContents.executeJavaScript('document.querySelector("[data-file-mode=split]").click()');
    await sleep(350);
    await mainWindow.webContents.insertText("## 草稿测试\n\n");
    await sleep(250);
    const editorAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const pane = document.querySelector('[data-testid=topic-file-preview]');
      const split = pane.querySelector('.db-prose')?.textContent.includes('草稿测试') && !!pane.querySelector('.cm-editor');
      const autoPin = !!document.querySelector('.db-editor-tabs [data-dirty=true]:not(.is-preview)');
      window.dispatchEvent(new KeyboardEvent('keydown', {ctrlKey: true, key: 's'}));
      return { split, autoPin };
    })()`);
    await sleep(400);
    filesUi.saved = (await fs.readFile(path.join(samples, "说明.md"), "utf8")).includes("草稿测试");
    Object.assign(filesUi, editorAudit);
    filesUi.fileScroll = await checkSplitScroll(mainWindow, ".db-edit-pair .cm-scroller", ".db-edit-pair .db-reader-main");
    await capture(mainWindow, smokeScreenshot, "-topic-files");
    await mainWindow.webContents.executeJavaScript('document.querySelector(\'[data-topic-file="课题资料/示例.ppt"]\').click()');
    await sleep(350);
    await mainWindow.webContents.executeJavaScript(`(async () => {
      const pane = document.querySelector('[data-testid=external-file]');
      const arrow = pane?.querySelector('button[aria-label="打开方式"]');
      if (!pane?.querySelector('[data-file-open=default]') || !arrow ||
          typeof window.dashbear.openTopicFile !== 'function') throw Error("缺少外部应用打开入口");
      arrow.click();
      await new Promise(resolve => setTimeout(resolve, 60));
      if (!pane.querySelector('[data-file-open=choose]')) throw Error("未显示应用选择菜单");
      arrow.click();
      const topicId = "${topicA.topic.id}";
      for (const op of ['openTopicFile', 'revealTopicFile']) {
        const error = await window.dashbear[op]({ topicId, relativePath: '../outside', action: 'default' })
          .then(() => '', e => String(e));
        if (!error.includes('目录边界')) throw Error("文件系统操作未拒绝越界路径 " + error);
      }
    })()`);
    await capture(mainWindow, smokeScreenshot, "-binary");
    await mainWindow.webContents.executeJavaScript('document.querySelector("[data-force-text]").click()');
    await sleep(150);
    filesUi.binaryReadOnly = await mainWindow.webContents.executeJavaScript('!!document.querySelector(".db-files pre") && !document.querySelector("[data-file-save]")');
    await mainWindow.webContents.executeJavaScript('document.querySelector(\'[data-topic-file="课题资料/分析.ts"]\').click()');
    await sleep(350);
    await capture(mainWindow, smokeScreenshot, "-code");
    await mainWindow.webContents.insertText("// 保存代码测试\n");
    await sleep(150);
    filesUi.cancelClose = await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('.db-editor-tabs .is-active .db-editor-close').click();
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('.db-files .db-modal button:last-child')?.click();
      await new Promise(r => setTimeout(r, 100));
      const kept = document.querySelector('.db-file-code .cm-content')?.textContent.includes("保存代码测试");
      document.querySelector('[data-file-save]')?.click();
      return kept;
    })()`);
    await sleep(350);
    filesUi.codeSaved = (await fs.readFile(path.join(samples, "分析.ts"), "utf8")).includes("保存代码测试");

    // 2. 验证「课题概览」与课题交接弹窗（并截默认主图）
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-module="overview"]')?.click()`);
    await sleep(500);
    await capture(mainWindow, smokeScreenshot);
    const handoffUi = await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-testid="open-handoff-btn"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      const modal = document.querySelector('[data-testid="handoff-modal"]');
      const text = modal?.textContent ?? '';
      modal?.querySelector('button')?.click();
      return { open: Boolean(modal), hasSummary: text.includes('管理台课题交接展示验收') };
    })()`);

    // 3. 验证独立「Git」提交历史页（点击条目并加载变更文件与 Diff 详情）
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-module="git"]')?.click()`);
    await sleep(700);
    const gitViewUi = await mainWindow.webContents.executeJavaScript(`(() => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      const root = slotA?.querySelector('[data-testid="view-git"]');
      const filesCard = slotA?.querySelector('[data-testid="commit-files-card"]');
      const patchViewer = slotA?.querySelector('[data-testid="commit-patch-viewer"]');
      return {
        mounted: Boolean(root),
        hasInitialCommit: (root?.textContent ?? '').includes('initial smoke commit'),
        hasCommitFiles: Boolean(filesCard && (filesCard.textContent ?? '').includes('README.md')),
        hasPatch: Boolean(patchViewer && (patchViewer.textContent ?? '').includes('Smoke workspace')),
      };
    })()`);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-testid="feedback-open"]').click();
      const until = async (condition) => {
        for (let i=0;i<80;i++) {
          if(condition()) return;
          await new Promise(r=>setTimeout(r,40));
        }
        throw Error("反馈窗口或截图预览未就绪");
      };
      await until(()=>document.querySelector('.db-feedback[open] textarea'));
      const dialog = document.querySelector('.db-feedback');
      const submit = dialog.querySelector('.db-feedback-actions .db-btn-primary');
      if (!submit.disabled) throw Error("空反馈不应提交");
      const canvas = document.createElement('canvas');
      const blob = await new Promise(resolve=>canvas.toBlob(resolve));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([blob], "smoke.png", {type:"image/png"}));
      dialog.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', {clipboardData,bubbles:true}));
      await until(()=>dialog.querySelector("img")?.naturalWidth && !submit.disabled);
      dialog.querySelector('.db-feedback-photos div button').click();
      await until(()=>submit.disabled && !dialog.querySelector("img"));
      dialog.querySelector('[aria-label="关闭反馈"]').click();
      await until(()=>!document.querySelector('.db-feedback'));
    })()`);

    const workspaceAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const start = performance.now();
      document.querySelector('[data-nav-module="sessions"]').click();
      const wait = async selector => {
        for (let i=0; i<100; i++) {
          const node=document.querySelector(selector);
          if(node) return node;
          await new Promise(r=>setTimeout(r,40));
        }
        throw Error("工作台未加载 " + selector);
      };
      await wait('.wb-layout');
      const firstMs = Math.round(performance.now()-start);
      if (document.querySelector('.wb-page aside, .wb-page header') || !document.querySelector('.db-sidebar .wb-add')) throw Error("会话没有合并到主侧栏");
      document.querySelector('.wb-page [aria-label="AI 工具管理"],.wb-page .wb-get-runtime').click();
      (await wait('.wb-dialog[open] .wb-tabs button:last-child')).click();
      await wait('.wb-dialog .wb-config-head');
      const ok=document.querySelector('.wb-dialog').textContent.includes('添加供应商')
        && document.querySelector('.wb-dialog .wb-tabs button').textContent==='Agent 配置'
        && !document.querySelector('.wb-dialog .wb-model,.wb-dialog .wb-pick');
      return {firstMs,ok};
    })()`);
    await capture(mainWindow, smokeScreenshot, "-providers");
    await mainWindow.webContents.executeJavaScript(`document.querySelector('.wb-dialog h2 + button').click()`);
    await mainWindow.webContents.executeJavaScript(`(async()=>{
      document.querySelector('[data-nav-global="agents"]').click();
      for(let i=0;i<200&&!document.querySelector('.wb-manager .wb-item');i++) await new Promise(r=>setTimeout(r,50));
      if(!document.querySelector('.wb-manager .wb-item')) throw Error('未找到全局 AI 工具管理列表');
      const check=document.querySelector('.wb-manager .wb-check-all');
      if(!check)throw Error("缺少统一检查更新入口");
      if(!document.querySelector('.wb-manager .wb-runtime [data-tool="herdr"]')
        || document.querySelector('.wb-manager .wb-agents [data-tool="herdr"]')
        || !document.querySelector('.wb-manager .wb-agents [data-tool="codex"]')
        || !document.querySelector('.wb-manager .wb-agents [data-tool="claude"]')) throw Error("Herdr 与 Agent 没有分区");
      for(let i=0;i<400&&check.disabled;i++) await new Promise(r=>setTimeout(r,50));
      if(check.disabled||check.textContent!=="检查更新")throw Error("自动检查更新未结束");
      for(const b of document.querySelectorAll('.wb-manager .wb-update-button')){
        if(b.disabled?!["检查失败","已是最新版本"].includes(b.textContent):!b.textContent.startsWith("更新至 "))throw Error("版本状态和更新按钮不匹配");
      }
      const picks=document.querySelectorAll('.wb-manager .wb-pick');
      if(picks.length!==2) throw Error('未找到两个 CLI 的模型下拉框');
      picks[0].click();
      await new Promise(r=>setTimeout(r,60));
      const menu=document.querySelector('.wb-picker:popover-open');
      if(!menu?.textContent.includes('官方登录')||!menu.querySelector('input'))throw Error('模型搜索或官方登录入口缺失');
      menu.hidePopover();
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    })()`);
    await capture(mainWindow, smokeScreenshot, "-agent-manager");
    await mainWindow.webContents.executeJavaScript(`(async()=>{
      document.querySelector('.wb-manager .wb-tabs button:last-child').click();
      for(let i=0;i<60&&!document.querySelector('.wb-manager .wb-config-head button:not(:disabled)');i++) await new Promise(r=>setTimeout(r,50));
      const page=document.querySelector('.wb-manager');
      if(page.querySelector('.wb-tabs button').textContent!=='Agent 配置'||!page.querySelector('.wb-config-head'))throw Error("Agent 配置或供应商列表缺失");
      if(page.querySelector('.wb-pick,.wb-model,[aria-label="配置目标"],[aria-label="默认模型 ID"]')||page.textContent.includes('仅改模型'))throw Error("供应商管理页仍显示切换控件");
    })()`);
    await capture(mainWindow, smokeScreenshot, "-agent-models");
    await mainWindow.webContents.executeJavaScript(`(async()=>{
      document.querySelector('.wb-manager .wb-config-head button').click();
      await new Promise(r=>setTimeout(r,80));
      const target=document.querySelector('.wb-provider-edit[open] select');
      if(!target) throw Error('供应商选择框缺失');
      target.value='DeepSeek';target.dispatchEvent(new Event("change",{bubbles:true}));
      await new Promise(r=>setTimeout(r,80));
      const dialog=document.querySelector('.wb-provider-edit');
      if(!dialog.querySelector('input[type=password]')||!dialog.textContent.includes('自动获取')||!dialog.querySelector('[aria-label="手动添加模型"]'))throw Error('DeepSeek 模型编辑入口缺失');
    })()`);
    await capture(mainWindow, smokeScreenshot, "-provider-new");
    await mainWindow.webContents.executeJavaScript(`document.querySelector('.wb-provider-edit [aria-label="关闭"]').click()`);
    workspaceAudit.switchMs = await mainWindow.webContents.executeJavaScript(`(async () => {
      const samples = [];
      const wait = ms => new Promise(r=>setTimeout(r,ms));
      for (let i=0;i<5;i++) {
        document.querySelector('[data-nav-module="overview"]').click();
        await wait(60);
        const t = performance.now();
        document.querySelector('[data-nav-module="sessions"]').click();
        for(let n=0;n<100&&!document.querySelector('.wb-layout');n++) await wait(10);
        if(!document.querySelector('.wb-layout'))throw Error('会话切换后未显示');
        samples.push(Math.round(performance.now()-t));
      }
      for(let n=0;n<150&&document.querySelector('.wb-page[aria-busy="true"]');n++) await wait(40);
      return samples;
    })()`);
    await capture(mainWindow, smokeScreenshot, "-sessions");

    // 4b. 验证概览页「课题文档」：AGENTS.md 用户区块可编辑，受管区块只读
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-module="overview"]')?.click()`);
    await sleep(400);
    designAudit.commitsFirst = await mainWindow.webContents.executeJavaScript(`(() => {
      const commits = document.querySelector('[data-testid=recent-commits]');
      const docs = document.querySelector('[data-testid=topic-docs-card]');
      return !!commits && !!docs && commits.getBoundingClientRect().bottom <= docs.getBoundingClientRect().top;
    })()`);
    const docDefaultMode = await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-topic-doc-tab="agents"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      return {
        previewActive: Boolean(document.querySelector('[data-testid="topic-agents-mode-preview"]')?.classList.contains('is-active')),
        editorHidden: !document.querySelector('[data-testid="topic-agents-editor"]'),
      };
    })()`);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-topic-doc-tab="agents"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      // 文档默认以「预览」打开，编辑框只在编辑/双栏下出现。
      document.querySelector('[data-testid="topic-agents-mode-split"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      const editor = document.querySelector('[data-testid="topic-agents-editor"]');
      if (editor) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(editor, '# 课题 A 跨切换保活草稿\\n\\n验证切换课题后草稿绝不丢失。\\n' + '\\n## 滚动验收\\n\\n正文段落。\\n'.repeat(80));
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await sleep(250);
    filesUi.agentsScroll = await checkSplitScroll(mainWindow, "[data-testid=topic-agents-editor]", "[data-testid=topic-agents-preview]");
    await capture(mainWindow, smokeScreenshot, "-overview-docs");

    const agentsManagedCheck = await mainWindow.webContents.executeJavaScript(`(() => {
      const txt = document.querySelector('[data-testid="topic-agents-managed-preview"]')?.textContent ?? '';
      return {
        hasCoreMarker: txt.includes('DASHBEAR:AGENTS:BEGIN'),
        hasPluginBlock: ${pluginBootstrapToolName === "" ? "false" : "txt.includes(" + JSON.stringify(pluginBootstrapToolName) + ")"},
      };
    })()`);

    // 5. 验证嵌入式插件 UI（方案 A：iframe 承载插件自带 dist-ui/）
    if (pluginNavSelector !== null) {
      await mainWindow.webContents.executeJavaScript(
        "document.querySelector(" + JSON.stringify(pluginNavSelector) + ")?.click()",
      );
    }
    await sleep(1200);
    await capture(mainWindow, smokeScreenshot, "-plugin");
    const pluginUi = await capturePluginUi(mainWindow, pluginId);

    // 5b. 跨 iframe 的鼠标侧键后退：iframe 内部派发 button=3，宿主历史栈应退一步
    const readActiveNavState = () => mainWindow.webContents.executeJavaScript(`(() => ({
      activeModule: document.querySelector('[data-nav-module].is-active')?.dataset.navModule ?? null,
      activeGlobal: document.querySelector('[data-nav-global].is-active')?.dataset.navGlobal ?? null,
      backDisabled: document.querySelector('[data-testid="nav-history-back"]')?.disabled ?? true,
      forwardDisabled: document.querySelector('[data-testid="nav-history-forward"]')?.disabled ?? true,
    }))()`);
    const navBeforeSideButton = await readActiveNavState();
    const sideButtonDispatched = await dispatchIframeSideButton(mainWindow, pluginId, 3);
    await sleep(450);
    const navAfterSideButton = await readActiveNavState();

    if (process.env.DASHBEAR_SMOKE_DOCUMENT_KIT && pluginNavSelector) {
      await mainWindow.webContents.executeJavaScript(
        "document.querySelector(" + JSON.stringify(pluginNavSelector) + ")?.click()");
      await sleep(700);
      const frame = await findPluginFrame(mainWindow, pluginId);
      pluginUi.pdfText = await frame.executeJavaScript(`(async () => {
        document.querySelector('tbody tr')?.click();
        for (let i=0;i<75;i++) {
          const pdf = [...document.querySelectorAll("button")].find(b => b.textContent.trim()==="PDF 正文");
          if (pdf) { pdf.click(); break; }
          await new Promise(r => setTimeout(r,40));
        }
        for (let i=0;i<100;i++) {
          const layer = document.querySelector(".db-pdf .textLayer span");
          if (layer) return layer.textContent;
          await new Promise(r => setTimeout(r,40));
        }
        return document.body.innerText.slice(-160);
      })()`);
      pluginUi.document = await frame?.executeJavaScript(`(async () => {
        const tab = document.querySelector("[data-document-reports]");
        const label = tab?.textContent;
        tab?.click();
        for (let i = 0; i < 100; i++) {
          const image = document.querySelector(".db-prose img.db-md-image");
          const cross = document.querySelector('img[alt="跨任务配图"]');
          if (image?.naturalWidth && cross?.naturalWidth) return { label, width: image.naturalWidth, cross: cross.naturalWidth,
            protocol: new URL(image.src).protocol, tail: document.body.innerText.includes("图片后正文") };
          await new Promise(r => setTimeout(r, 40));
        }
        return { label, error: document.body.innerText.slice(-300) };
      })()`);
      await capture(mainWindow, smokeScreenshot, "-plugin-document");
      const runCheck = (action, target = mainWindow.webContents) =>
        target.executeJavaScript("(" + checkLeader.toString() + ")(" + JSON.stringify(action) + ")");
      const calls = mockLeader(topicA.topic.id, mainWindow.webContents.ipc);
      await runCheck("report", frame);
      await runCheck("save");
      await frame.executeJavaScript("document.querySelector('.db-prose a[data-rel-href]')?.click()");
      pluginUi.document.fileOpened = await mainWindow.webContents.executeJavaScript(`(async () => {
        for (let i = 0; i < 100; i++) {
          const pdf = document.querySelector('[data-testid=topic-file-preview] .db-run-pdf[data-pdf-src]');
          if (pdf && new URL(pdf.dataset.pdfSrc).searchParams.get('path')?.endsWith('/docs/示例.pdf')) return true;
          await new Promise(r => setTimeout(r, 35));
        }
        return false;
      })()`);
      await runCheck("pdf");
      pluginUi.oneChat = await runCheck("switch");
      await capture(mainWindow, smokeScreenshot, "-leader");
      pluginUi.source = await runCheck("origin");
      const cleared = await runCheck("submit");
      const sent = calls[1];
      mainWindow.webContents.ipc.removeHandler("desk:request");
      pluginUi.batch = cleared && calls.length === 2 && sent.text === calls[0].text && sent.label === "test-claude"
        && sent.text.includes("请比较两处论据。") && sent.text.includes("modular-kernels.md")
        && sent.text.includes("示例.pdf · 第 1 页") && sent.text.includes("DashBear Desktop Smoke");
      await mainWindow.webContents.executeJavaScript(
        "document.querySelector(" + JSON.stringify(pluginNavSelector) + ")?.click()");
    }

    // 6. 多课题切换（从「全部课题」页面打开课题 B 页签，再点页签切回 A）+ Keep-Alive 状态保留验证
    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-testid="all-topics-entry"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('[data-open-topic="${topicB.topic.id}"]')?.click();
      await new Promise(r => setTimeout(r, 450));
    })()`);
    const topicBActive = await mainWindow.webContents.executeJavaScript(`(() => ({
      slotsMounted: document.querySelectorAll('[data-topic-slot]').length,
      isolated: !document.querySelector(".ld-ball,.ld-panel,.ld-flag"),
      visibleTopic: document.querySelector('[data-topic-visible="true"]')?.dataset.topicSlot ?? null,
    }))()`);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-topic-tab="${topicA.topic.id}"] .db-tab-main')?.click();
      await new Promise(r => setTimeout(r, 350));
      document.querySelector('[data-nav-module="overview"]')?.click();
      await new Promise(r => setTimeout(r, 300));
    })()`);
    const keepAliveCheck = await mainWindow.webContents.executeJavaScript(`(() => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      const editor = slotA?.querySelector('[data-testid="topic-agents-editor"]');
      return {
        leaderRestored: document.querySelector(".ld-flag[aria-pressed=true]")?.ariaLabel.includes("会话 2"),
        preservedDraft: (editor?.value ?? '').includes('课题 A 跨切换保活草稿'),
        slotsMounted: document.querySelectorAll('[data-topic-slot]').length,
      };
    })()`);

    await mainWindow.webContents.executeJavaScript(`(() => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      slotA?.querySelector('[data-testid="topic-agents-save-btn"]')?.click();
    })()`);
    await sleep(600);
    if (process.env.DASHBEAR_SMOKE_DOCUMENT_KIT) pluginUi.isolated = !!topicBActive.isolated && !!keepAliveCheck.leaderRestored;
    const savedAgentsFile = await fs.readFile(path.join(rootA, "AGENTS.md"), "utf8").catch(() => "");

    // 4c. 概览页 README.md：编辑并保存后真实落盘（首读要走内核 MCP，先轮询到已加载再编辑）
    const readmeUi = await mainWindow.webContents.executeJavaScript(`(async () => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      slotA?.querySelector('[data-topic-doc-tab="readme"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      slotA?.querySelector('[data-testid="topic-readme-mode-split"]')?.click();
      let loaded = false;
      for (let i = 0; i < 40 && !loaded; i += 1) {
        await new Promise(r => setTimeout(r, 150));
        const candidate = slotA?.querySelector('[data-testid="topic-readme-editor"]');
        loaded = Boolean(candidate) && (candidate.value ?? '').includes('Smoke workspace');
      }
      const editor = slotA?.querySelector('[data-testid="topic-readme-editor"]');
      if (!editor || !loaded) return { loaded: false, saved: false };
      const preview = slotA.querySelector('[data-testid=topic-readme-preview]');
      preview.scrollIntoView({ block: "center" });
      let logo;
      for (let i = 0; i < 60; i++) {
        logo = preview.querySelector('img[alt="DashBear 白熊"]');
        if (logo?.naturalWidth) break;
        await new Promise(r => setTimeout(r, 50));
      }
      if (!logo?.naturalWidth || logo.width !== 88 || getComputedStyle(preview.querySelector('h1')).textAlign !== 'center'
          || preview.textContent.includes('<div') || !editor.value.includes('<div')
          || preview.querySelector('details > summary')?.textContent.trim() !== '仓库目录')
        throw Error("课题概览的 Markdown 布局、折叠说明或本地图片显示异常");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(editor, '# Smoke workspace\\n\\n概览页 README 编辑保存验收。\\n' + '\\n## 滚动验收\\n\\n正文段落。\\n'.repeat(80));
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      slotA?.querySelector('[data-testid="topic-readme-save-btn"]')?.click();
      return { loaded: true, saved: true };
    })()`);

    filesUi.readmeScroll = await checkSplitScroll(mainWindow, "[data-testid=topic-readme-editor]", "[data-testid=topic-readme-preview]");
    let savedReadmeFile = "";
    for (let i = 0; i < 25; i += 1) {
      savedReadmeFile = await fs.readFile(path.join(rootA, "README.md"), "utf8").catch(() => "");
      if (savedReadmeFile.includes("概览页 README 编辑保存验收")) break;
      await sleep(200);
    }

    // 7. 验证「科研经验库」层次化分类树与完整正文加载
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="guidance"]')?.click()`);
    await sleep(600);
    const coreGuidanceAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const tree = document.querySelector('[data-testid="core-guidance-tree"]');
      const entries = [...(tree?.querySelectorAll('.db-guide-entry-row') ?? [])];
      if (entries[1]) entries[1].click();
      await new Promise(r => setTimeout(r, 450));
      const prose = document.querySelector('[data-testid="core-guidance-prose"]')?.textContent ?? '';
      return {
        entryCount: entries.length,
        bodyLength: prose.length,
        hasNoPluginTools: ${JSON.stringify(pluginToolNames)}.every(name => !prose.includes(name)),
      };
    })()`);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-guidance-tab="plugins"]')?.click()`);
    await sleep(450);
    await capture(mainWindow, smokeScreenshot, "-guidance-plugins");
    const pluginGuidanceText = await mainWindow.webContents.executeJavaScript(
      `document.querySelector('[data-testid="plugin-guidance-prose"]')?.textContent ?? ''`,
    );

    const agentChecks = process.env.DASHBEAR_SMOKE_AGENT_HOME
      ? await captureAgentConnections(mainWindow, smokeScreenshot) : undefined;
    const catalog = await captureCatalog(mainWindow, smokeScreenshot);

    // 8. 验证左上角直达「插件管理」与插件热启停
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="plugins"]')?.click()`);
    await sleep(450);
    await capture(mainWindow, smokeScreenshot, "-settings-plugins");

    const toolsBeforeDisable = (await mainWindow.webContents.executeJavaScript(`window.dashbear.listTools()`)).length;
    const enabledPluginIds = plugins.filter(p => p?.enabled).map(p => p.manifest.id);
    await mainWindow.webContents.executeJavaScript(`window.dashbear.setEnabledPlugins([])`);
    await sleep(1400);
    catalog.disabledRows = await mainWindow.webContents.executeJavaScript("window.dashbear.listCli().then(r => r.commands.length)");
    const toolsAfterDisable = (await mainWindow.webContents.executeJavaScript(`window.dashbear.listTools()`)).length;
    const pluginNavWhenDisabled =
      pluginNavSelector === null
        ? false
        : await mainWindow.webContents.executeJavaScript(
            "Boolean(document.querySelector(" + JSON.stringify(pluginNavSelector) + "))",
          );
    await mainWindow.webContents.executeJavaScript(
      "window.dashbear.setEnabledPlugins(" + JSON.stringify(enabledPluginIds) + ")",
    );
    await sleep(1400);
    catalog.restoredRows = await mainWindow.webContents.executeJavaScript("window.dashbear.listCli().then(r => r.commands.length)");
    const toolsAfterReenable = (await mainWindow.webContents.executeJavaScript(`window.dashbear.listTools()`)).length;

    // 9. 验证「外观与通用」深浅切换
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="appearance"]')?.click()`);
    await sleep(450);
    await capture(mainWindow, smokeScreenshot, "-run-settings");
    designAudit.runSettings = await mainWindow.webContents.executeJavaScript(`(async () => {
      const updates = document.querySelector('[data-testid=app-updates]');
      if (!updates?.textContent.includes('DashBear Research v') ||
          !updates.querySelector('button')?.textContent.includes('检查更新')) throw Error('软件更新入口缺失');
      const form = document.querySelector('[data-testid=run-settings]');
      const { cleanupEnabled, retentionDays } = form.elements;
      const initial = await window.dashbear.getRunSettings();
      if (cleanupEnabled.checked || retentionDays.value !== '30' || !retentionDays.disabled) return false;
      const wait = () => new Promise(resolve => setTimeout(resolve, 40));
      try {
        cleanupEnabled.click();
        await wait();
        if (form.elements.retentionDays.disabled) return false;
        const input = form.elements.retentionDays;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '45');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await wait();
        form.querySelector('button[type=submit]').click();
        for (let i = 0; i < 40; i++) {
          await wait();
          const saved = await window.dashbear.getRunSettings();
          if (saved.cleanupEnabled && saved.retentionDays === 45) return true;
        }
        return false;
      } finally {
        await window.dashbear.saveRunSettings(initial);
      }
    })()`);

    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="topbar-theme-toggle"]')?.click()`);
    await sleep(250);
    await capture(mainWindow, smokeScreenshot, "-dark");
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="topbar-theme-toggle"]')?.click()`);
    await sleep(200);


    // 10. 验证鼠标侧键前进/后退 + app-command 双发去重 + 顶部前进/后退按钮
    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-topic-tab="${topicA.topic.id}"] .db-tab-main')?.click();
      await new Promise(r => setTimeout(r, 250));
      document.querySelector('[data-nav-module="overview"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('[data-nav-module="git"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('[data-nav-module="tasks"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      document.querySelector('[data-nav-global="plugins"]')?.click();
      await new Promise(r => setTimeout(r, 200));
    })()`);

    const readActiveNav = () => mainWindow.webContents.executeJavaScript(`(() => ({
      activeGlobal: document.querySelector('[data-nav-global].is-active')?.dataset.navGlobal ?? null,
      activeModule: document.querySelector('[data-nav-module].is-active')?.dataset.navModule ?? null,
      backDisabled: document.querySelector('[data-testid="nav-history-back"]')?.disabled ?? true,
      forwardDisabled: document.querySelector('[data-testid="nav-history-forward"]')?.disabled ?? true,
    }))()`);

    const navAtStart = await readActiveNav();

    // 10a. 模拟真实 Windows 鼠标侧键后退：同时触发 DOM mouseup(button=3) + Electron app-command("browser-backward")，验证去重只退一步（plugins -> tasks）
    await mainWindow.webContents.executeJavaScript(`window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }))`);
    mainWindow.emit("app-command", { preventDefault() {} }, "browser-backward");
    await sleep(250);
    const navAfterPairedBack = await readActiveNav();

    // 10b. 仅触发 Electron app-command("browser-backward")（模拟指针停留在 PDF iframe 上），应再退一步（tasks -> git）
    mainWindow.emit("app-command", { preventDefault() {} }, "browser-backward");
    await sleep(250);
    const navAfterIpcBack = await readActiveNav();

    // 10c. 触发鼠标侧键前进（mouseup button=4），应前进一步（git -> tasks）
    await mainWindow.webContents.executeJavaScript(`window.dispatchEvent(new MouseEvent('mouseup', { button: 4, bubbles: true, cancelable: true }))`);
    await sleep(250);
    const navAfterMouseForward = await readActiveNav();

    // 10d. 触发顶部前进按钮，应回到 plugins
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="nav-history-forward"]')?.click()`);
    await sleep(250);
    const navAfterBtnForward = await readActiveNav();

    const historyNavAudit = {
      navAtStart,
      navAfterPairedBack,
      navAfterIpcBack,
      navAfterMouseForward,
      navAfterBtnForward,
    };

    // 10e. 课题页签与「全部课题」页面：入口常驻、置顶排序、拖拽重排、关闭页签与本地持久化
    // 模拟另一个客户端登记课题，不通过渲染层的创建回调刷新。
    const rootC = path.join(path.dirname(rootA), "workspace-topic-c");
    await fs.mkdir(rootC, { recursive: true });
    const topicC = await callTool(credentials.endpoint, credentials.token, "research_create_topic", {
      title: "外部登记的课题 C", goal: "验证进入时刷新", workspaceRoot: rootC,
      preferences: {}, idempotencyKey: "smoke-topic-c",
    });
    const tabsAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const tabIds = () => [...document.querySelectorAll('[data-topic-tab]')].map(el => el.dataset.topicTab);
      const before = tabIds();
      const hasAllTopicsEntry = Boolean(document.querySelector('[data-testid="all-topics-entry"]'));

      document.querySelector('[data-testid="all-topics-entry"]')?.click();
      const started = performance.now();
      const externalTopic = () => document.querySelector('[data-topic-card="${topicC.topic.id}"]');
      while (!externalTopic() && performance.now() - started < 3000) await wait(25);
      const entryRefreshMs = externalTopic() ? Math.round(performance.now() - started) : null;
      const hasAllTopicsPage = Boolean(document.querySelector('[data-testid="all-topics-page"]'));
      document.querySelector('[data-pin-topic="${topicB.topic.id}"]')?.click();
      await wait(200);
      const cardOrder = [...document.querySelectorAll('[data-topic-card]')].map(el => el.dataset.topicCard);
      const pinnedFirst = cardOrder[0] === "${topicB.topic.id}";

      const tabs = [...document.querySelectorAll('[data-topic-tab]')];
      const from = tabs.find(el => el.dataset.topicTab === "${topicB.topic.id}");
      const to = tabs.find(el => el.dataset.topicTab === "${topicA.topic.id}");
      if (from && to) {
        const dt = new DataTransfer();
        from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        await wait(250);
      }
      const afterDrag = tabIds();

      document.querySelector('[data-testid="topic-tab-close-${topicB.topic.id}"]')?.click();
      await wait(250);
      const afterClose = tabIds();

      document.querySelector('[data-topic-tab="${topicA.topic.id}"] .db-tab-main')?.click();
      await wait(250);

      return {
        hasAllTopicsEntry,
        hasAllTopicsPage,
        entryRefreshMs,
        before,
        pinnedFirst,
        afterDrag,
        afterClose,
        stored: window.localStorage.getItem('dashbear.topicTabs'),
      };
    })()`);

    let priorFrame;
    if (process.env.DASHBEAR_SMOKE_DOCUMENT_KIT && pluginNavSelector) {
      pluginUi.fromRun = await mainWindow.webContents.executeJavaScript(`(async () => {
        const wait = async selector => {
          for (let i = 0; i < 120; i++) {
            const el = document.querySelector(selector);
            if (el) return el;
            await new Promise(r => setTimeout(r, 30));
          }
          return null;
        };
        document.querySelector('[data-nav-module=tasks]')?.click();
        (await wait('[data-task-detail-tab=report]'))?.click();
        if (!document.querySelector('[data-run-report="docs/cross.md"]')) {
          const folder = await wait('[data-report-folder="docs"]');
          if (folder?.getAttribute("aria-expanded") === "false") folder.click();
        }
        (await wait('[data-run-report="docs/cross.md"]'))?.click();
        const picture = await wait('[data-testid=run-report-reader] img[alt="课题内图片"]');
        if (!picture) return false;
        document.querySelector('[data-testid=run-report-reader] a[data-rel-href]')?.click();
        const image = await wait('[data-testid=topic-file-preview] img[alt="bear.png"]');
        return !!image && picture.naturalWidth > 0;
      })()`);
      await mainWindow.webContents.executeJavaScript("document.querySelector(" + JSON.stringify(pluginNavSelector) + ")?.click()");
      await sleep(600);
      const frame = await findPluginFrame(mainWindow, pluginId);
      priorFrame = frame.url;
      pluginUi.draft = await frame.executeJavaScript(`(async () => {
        document.querySelector("[data-document-reports]")?.click();
        const wait = () => new Promise(r => setTimeout(r, 40));
        for (let n=0; n<80; n++) {
          const edit = [...document.querySelectorAll("button")].find(b => b.textContent.trim()==="编辑" && !b.disabled);
          if (edit) { edit.click(); break; }
          await wait();
        }
        await wait();
        const input = document.querySelector(".db-document-editor textarea");
        if (!input) return false;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, input.value+"未保存重启测试");
        input.dispatchEvent(new Event("input", { bubbles:true }));
        await wait();
        return true;
      })()`);
    }
    // 11. 验证「内核服务」生命周期（含真实点击 UI 停止/启动/重启按钮后状态保持 running）
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="kernel"]')?.click()`);
    await sleep(350);
    const beforeLifecycle = await kernelProcess.refresh(configSummary);
    const reusedLifecycle = await kernelProcess.initialize(configSummary);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="btn-stop-kernel"]')?.click()`);
    const stoppedState = await waitForKernelState(mainWindow, "stopped");
    if (priorFrame) pluginUi.paused = !await findPluginFrame(mainWindow, pluginId);
    const uiPillWhenStopped = await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="kernel-status-pill"]')?.textContent ?? ''`);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="btn-start-kernel"]')?.click()`);
    const afterStart = await waitForKernelState(mainWindow, "running");
    const uiPillAfterStart = await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="kernel-status-pill"]')?.textContent ?? ''`);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="btn-restart-kernel"]')?.click()`);
    await waitForKernelState(mainWindow, "running", afterStart.kernel.pid);
    const uiPillAfterRestart = await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="kernel-status-pill"]')?.textContent ?? ''`);
    const startedLifecycle = await kernelProcess.refresh(configSummary);
    if (priorFrame) {
      await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-topic-tab="${topicA.topic.id}"] .db-tab-main')?.click()`);
      await sleep(300);
      await mainWindow.webContents.executeJavaScript("document.querySelector(" + JSON.stringify(pluginNavSelector) + ")?.click()");
      await sleep(550);
      const after = await findPluginFrame(mainWindow, pluginId);
      pluginUi.restarted = !!after && after.url !== priorFrame;
      pluginUi.restored = await after?.executeJavaScript(`(async () => {
        for(let n=0;n<80;n++) {
          if(document.querySelector(".db-document-editor textarea")?.value.includes("未保存重启测试")) return true;
          await new Promise(r => setTimeout(r, 40));
        }
        return false;
      })()`);
    }
    mainWindow.close();
    const hiddenLifecycle = { visible: mainWindow.isVisible(), ...(await kernelProcess.refresh(configSummary)) };
    showWindow();

    await fs.writeFile(
      `${smokeScreenshot}.json`,
      `${JSON.stringify({
        ...snapshot(),
        consoleErrors,
        desktopIconLoaded: !appIcon(32).isEmpty(),
        designAudit,
        workspaceAudit,
        tabsAudit,
        handoffUi,
        gitViewUi,
        agentsManagedCheck,
        savedAgentsContainsDraft: savedAgentsFile.includes("课题 A 跨切换保活草稿"),
        savedAgentsHasPluginBlock:
          pluginBootstrapToolName === ""
            ? false
            : savedAgentsFile.includes(pluginBootstrapToolName),
        savedReadmeContainsDraft: savedReadmeFile.includes("概览页 README 编辑保存验收"),
        readmeDocUi: readmeUi,
        docDefaultMode,
        pluginUi,
        agentChecks,
        catalog,
        pluginAudit: {
          pluginId,
          coreToolCount: 15,
          enabledToolCount: pluginToolCount,
          plugins: plugins.map(p => ({
            id: p?.manifest?.id ?? null,
            enabled: Boolean(p?.enabled),
            toolCount: p?.manifest?.layer1?.tools?.length ?? 0,
            hasUi: Boolean(p?.manifest?.ui),
            hasStandalone: Boolean(p?.manifest?.standalone),
            hasOverview: Boolean(p?.manifest?.overview),
            loadError: p?.loadError ?? null,
          })),
        },
        iframeSideButton: {
          dispatched: sideButtonDispatched,
          before: navBeforeSideButton,
          after: navAfterSideButton,
        },
        topicBActive,
        keepAliveCheck,
        tasksUi,
        filesUi,
        guidanceAudit: {
          ...coreGuidanceAudit,
          pluginHasGuidance:
            pluginLabels.length === 0
              ? false
              : pluginLabels.some(label => pluginGuidanceText.includes(label)),
        },
        pluginToggle: {
          toolsBeforeDisable,
          toolsAfterDisable,
          pluginNavWhenDisabled,
          toolsAfterReenable,
        },
        historyNavAudit,
        lifecycle: {
          before: beforeLifecycle.pid,
          reused: reusedLifecycle.pid,
          stoppedState: stoppedState.kernel.state,
          started: startedLifecycle.pid,
          uiPillWhenStopped,
          uiPillAfterStart,
          uiPillAfterRestart,
          hidden: {
            visible: hiddenLifecycle.visible,
            state: hiddenLifecycle.state,
            pid: hiddenLifecycle.pid,
          },
        },
      }, null, 2)}\n`,
      "utf8",
    );
  } catch (error) {
    await fs.writeFile(
      `${smokeScreenshot}.error.txt`,
      `${error instanceof Error ? error.stack : String(error)}\n`,
      "utf8",
    );
    throw error;
  } finally {
    mainWindow.webContents.off("console-message", onConsole);
    await quitApplication();
  }
}

module.exports = { runDesktopSmoke };
