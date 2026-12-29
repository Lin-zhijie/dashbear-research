// node scripts/page-chat-smoke.cjs [--guidance-only] [--evidence 课题内目录] [--plugin 已构建的绘图台、文献台或新闻台目录]
// 使用临时构建和隐藏窗口，管理台只提供两份虚构文档。真实 preload、聊天 IPC、worker 和 SQLite；
// 与 desktop-smoke 共用模型夹具，不启动内核、托盘、付费客户端或读取已登记课题。
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");

async function launch() {
  const tmp = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "dashbear-page-chat-"));
  try {
    const { build } = await import("vite");
    await build({
      configFile: path.join(root, "desktop/vite.config.ts"), envFile: false, logLevel: "error",
      cacheDir: path.join(tmp, "vite"), build: { outDir: path.join(tmp, "ui"), minify: false },
    });
    const user = path.join(tmp, "user");
    await fs.mkdir(user);
    const env = { HOME: tmp, USERPROFILE: tmp, APPDATA: tmp, LOCALAPPDATA: tmp,
      TMP: tmp, TEMP: tmp, TMPDIR: tmp, XDG_CONFIG_HOME: tmp, XDG_CACHE_HOME: tmp,
      DASHBEAR_USER_DATA_DIR: user, DASHBEAR_SMOKE_WORKSPACE: path.join(tmp, "workspace"),
      DASHBEAR_DESKTOP_SMOKE_SCREENSHOT: path.join(tmp, "unused.png"), DASHBEAR_CHAT_FIXTURE: "1",
      DASHBEAR_KERNEL_CONFIG: path.join(tmp, "test.json") };
    for (const name of ["SystemRoot", "WINDIR", "DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "PATH"])
      if (process.env[name]) env[name] = process.env[name];
    if (process.argv.includes("--guidance-only")) env.DASHBEAR_GUIDANCE_ONLY = "1";
    const evidence = process.argv.indexOf("--evidence");
    const plugin = process.argv.indexOf("--plugin");
    if (plugin !== -1) env.DASHBEAR_SMOKE_PLUGIN = path.resolve(root, process.argv[plugin + 1]);
    if (evidence !== -1) {
      const folder = path.resolve(root, process.argv[evidence + 1]);
      if (!folder.startsWith(root + path.sep)) throw Error("证据目录必须位于课题内");
      await fs.mkdir(folder, { recursive: true });
      env.DASHBEAR_PAGE_SMOKE_EVIDENCE = folder;
    }
    const child = spawn(require("electron"), [__filename, "--user-data-dir=" + user], {
      cwd: root, env, windowsHide: true, stdio: "inherit",
    });
    const timer = setTimeout(() => child.kill(), 60000);
    try {
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => code === 0 ? resolve() : reject(Error("页面冒烟退出 " + (signal || code))));
      });
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function fixture(ipcMain, plugins, counts) {
  const workspaceRoot = process.env.DASHBEAR_SMOKE_WORKSPACE;
  const id = "top_" + randomUUID();
  const topic = { id, workspaceRoot, title: "页面对话测试", status: "active", goal: "核对证据", version: 1 };
  const relativeDirectory = "runs/explore/fixture";
  const run = { id: "run_" + randomUUID(), topicId: id, title: "样本筛选", runType: "explore",
    relativeDirectory, directoryPath: path.join(workspaceRoot, relativeDirectory), goal: "筛选", createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(),
    version: 1, updatedAt: new Date().toISOString(), patchCount: 0, tags: [] };
  const file = { relativePath: "README.md", content: "# 课题文件\n\n本地复核", kind: "markdown", exists: true };
  const report = { ...file, content: "# 样本筛选\n\n合计 24 条记录" };
  await fs.mkdir(path.join(workspaceRoot, ".dashbear"), { recursive: true });
  await fs.mkdir(run.directoryPath, { recursive: true });
  await fs.writeFile(path.join(workspaceRoot, ".dashbear/topic-auth.json"), JSON.stringify({
    protocol: "dashbear-topic-auth/v1", managedBy: "dashbear-research-kernel",
    topicId: id, workspaceRoot, nonce: randomUUID(), status: "active", issuedAt: new Date().toISOString(),
  }));
  await fs.writeFile(path.join(workspaceRoot, file.relativePath), file.content);
  await fs.writeFile(path.join(run.directoryPath, report.relativePath), report.content);
  await fs.writeFile(process.env.DASHBEAR_KERNEL_CONFIG, "{}");
  for (const [op, data] of Object.entries({
    "get-state": { kernel: { state: "running", logs: [] }, agentStatus: { agents: [] }, configPath: "", pluginGeneration: 1 },
    "list-topic-reports": null,
    "list-guidance": { philosophy: "测试主干规范", categories: [], entryIndex: [] },
    "manage-guidance-instructions": { items: [] }, "manage-l4-rules": { rules: [] },
    "list-topics": { items: [topic] }, "list-plugins": plugins, "list-commits": { items: [] },
    "get-topic-readme": file, "get-topic-handoff": {}, "get-topic-agents": { userContent: "" },
    "list-topic-files": [{ name: file.relativePath, directory: false, link: false }], "read-topic-file": file,
    "list-runs": { items: [{ run }], total: 1, stats: { total: 1, recent: 1 } }, "get-run": { run, patches: [] },
    "list-run-files": [{ title: report.relativePath, relativePath: report.relativePath, directory: false }],
    "read-run-document": report, "set-titlebar-theme": true,
  })) ipcMain.handle("manager:" + op, () => {
    if (op === "list-run-files") counts.tree++;
    return data;
  });
  ipcMain.handle("manager:validate-link-file", async (_event,topicId,relative) => {
    if (topicId!==id || !(await fs.stat(path.join(workspaceRoot,relative))).isFile()) throw Error("文件不存在");
  });
  ipcMain.handle("manager:open-external-url",(_event,url)=>{
    if (url !== "https://example.org/test") throw Error("不应打开该地址");
    return {ok:true};
  });
  ipcMain.handle("desk:request", () => []);
  return topic;
}

// 在本次构建的测试窗口内运行。所有等待均基于可见控件或真实聊天回执。
async function exercise(step, topicId, pluginId) {
  const find = selector => [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
  async function wait(selector, accept = () => true) {
    for (let n = 0; n < 125; n++) {
      const el = find(selector);
      if (el && accept(el)) return el;
      await new Promise(r => setTimeout(r, 65));
    }
    throw Error(step + " 未就绪 " + selector + " " + document.body.innerText.slice(0,1000));
  }
  const click = async selector => (await wait(selector)).click();
  const sessions = async () => (await window.dashbear.chat.listBotSessions(topicId)).sessions;
  const check = (ok, reason) => { if (!ok) throw Error(step + " " + reason); };
  const nav = async page => {
    if (page.startsWith("plugin:")) return click('[data-nav-module="' + page + '"]:enabled');
    if (!find("[data-testid=session-pane-toggle]")) await click("[data-nav-module=sessions]:enabled");
    const toggle = await wait("[data-testid=session-pane-toggle]");
    if (toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    await click('[data-testid="srp-tab-' + (page === "overview" ? "board" : page) + '"]');
  };
  const open = async label => {
    await wait('[data-testid=right-sidebar-toggle]');
    if (!find(".db-right")) await click("[data-testid=right-sidebar-toggle]");
    await wait('.page-chat[aria-label="' + label + '"] textarea');
  };
  const send = async text => {
    const input = await wait(".pc-compose textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await click(".pc-send:enabled");
    await wait(".pc-log", el => el.innerText.includes("已记录") && el.innerText.includes(text));
  };
  const prose = async (selector, texts) => {
    const feed = await wait(selector, el => texts.every(text => el.innerText.includes(text)));
    const rows = [...feed.querySelectorAll(".bc-md")];
    for (const text of texts) {
      const row = rows.find(el => el.innerText.includes(text));
      check(row && !row.closest(".ct-work, details") && row.getClientRects().length, "正文被折叠或丢失 " + text);
    }
  };
  const expertWords = ["先查看当前资料", "本地读取失败", "已记录"];
  const mainWords = ["查看当前课题", "核对工作区", "没有找到 notes.md", "前一批记录已核对", "已记录"];
  const folded = async (selector, words) => {
    await prose(selector, ["已记录"]);
    const feed = find(selector);
    check(!find(selector + " .ct-activities") && words.slice(0, -1).every(text => !feed.innerText.includes(text)),
      "收起后仍有中间回复或工具");
  };
  if (step === "before-tree") {
    await click("[data-open-topic]");
    await nav("tasks");
    await wait('.db-right-bar button:nth-child(2)', el=>el.innerText==="文件与大纲");
    await wait(".pc-compose textarea");
    check(!document.querySelector('[data-testid="run-files-tree"]'), "对话首屏提前挂载文件栏");
    return;
  }
  if (step === "tasks") {
    await click('.db-right-bar button:nth-child(2)');
    await wait('[data-testid="run-files-tree"] [data-run-tree-file="README.md"]');
    await wait('[data-testid="run-doc-outline"] .db-toc-link');
    await click('.db-right-bar button:first-child');
    await open("问这项任务");
    check((await sessions()).length === 1, "浏览时不应创建接待会话");
    await send("核对任务 · 代号甲");
    const rows = await sessions();
    check(rows.length === 2 && rows.some(s => s.residentPage === "tasks"), "未复用任务助手");
    await wait('.bc-nav-head button[aria-label="新建子会话"]');
    check(!find(".db-topic-nav [data-nav-module=overview]"), "左栏不应保留概览入口");
    check(!find('.bc-row[data-role=subchat]'), "常驻会话泄漏到侧栏");
    const work = await wait(".pc-log .ct-work > button[aria-expanded=false]",
      el => el.title.includes("7 次调用") && el.title.includes("2 次失败"));
    await folded(".pc-log", expertWords);
    work.click();
    await prose(".pc-log", expertWords);
    const group = await wait(".pc-log .ct-group > summary",
      el => el.innerText.includes("3 次工具") && el.innerText.includes("2 次失败"));
    group.click();
    await click(".pc-log .ct-group .ct-call:nth-child(2) > summary");
    await wait(".pc-log .ct-call[open]", el => el.innerText.includes("退出码 1") &&
      el.innerText.includes("423 毫秒") && el.innerText.includes("未找到指定的文件或命令"));
    const log = find(".pc-log");
    check(log.scrollWidth <= log.clientWidth + 1, "工具详情超出窄栏");
  }
  if (step === "revisit") {
    // 隐藏窗口可能把动画帧降到每秒一帧。检查点击提交后的 DOM，不把合成器节流算进响应时间。
    const afterClick = () => new Promise(resolve => setTimeout(resolve, 0));
    const timings = [];
    for (let i = 0; i < 10; i++) {
      await click('.db-right-bar button:nth-child(2)');
      await afterClick();
      check(find('[data-testid=run-files-tree]') && !find(".pc-compose"), "文件与大纲未单独显示");
      const start = performance.now();
      await click('.db-right-bar button:first-child');
      await afterClick();
      const log = find(".pc-log");
      check(log?.innerText.includes("核对任务") && log.innerText.includes("已记录"), "点击后没有恢复任务对话");
      timings.push(Math.round(performance.now()-start));
    }
    return timings;
  }
  if (step === "models") {
    for (let i = 0; i < 4; i++) {
      await click(".bc-model");
      const list = await wait(".bc-model-list");
      if (!i) await wait(".bc-model-list", el => el.innerText.includes("Research 1"));
      check(list.innerText.includes("Research 1") && !list.innerText.includes("正在读取模型"), "模型菜单重复等待");
      await click('.bc-model-list [role=option][aria-selected=true]');
      await wait(".bc-model", () => !find(".bc-model-list"));
    }
    return true;
  }
  if (step === "main") {
    await click(".bc-home");
    const work = await wait(".bc-feed .ct-work > button[aria-expanded=false]",
      el => el.innerText === "用时 14 分钟 9 秒" && el.title.includes("34 次调用"));
    await folded(".bc-feed", mainWords);
    check(!find(".bc-feed").innerText.includes("用户本轮要求"), "主聊天泄漏了投递模板");
    work.click();
    await prose(".bc-feed", mainWords);
    check(!find(".bc-feed .ct-group[open]"), "展开时间条不应连带打开工具组");
    check(!find(".bc-feed").innerText.includes("无法读取该课题"), "展开整轮泄露了内部详情");
    const group = await wait(".bc-feed .ct-group > summary", el => el.innerText.includes("8 条命令"));
    check(group.innerText.includes("1 次失败"), "命令组没有记录失败");
    const order = ["查看当前课题", "查询 Run 列表", "核对工作区", "8 条命令", "没有找到 notes.md", "搜索了 20 次", "前一批记录已核对", "搜索了 5 次", "已记录"];
    const feed = find(".bc-feed").innerText;
    check(order.every((s,i) => feed.indexOf(s) > (i ? feed.indexOf(order[i-1]) : -1)), "工具合组跨越正文");
    return true;
  }
  if (step === "receipt") {
    await click(".bc-feed .ct-activities > .ct-call > summary");
    const detail = await wait(".bc-feed .ct-call[open]", el => el.innerText.includes("无法读取该课题的任务清单"));
    for (const value of ["research_list_runs", "17 毫秒", "topicId = topic_sample", "limit = 5", "sortBy = activity", "失败回执", "TOPIC_UNAVAILABLE"])
      check(detail.innerText.includes(value), "缺少调用详情 " + value);
    check(!detail.innerText.includes("fixture-private"), "内部凭据不应出现在调用详情");
    return true;
  }
  if (step === "commands") {
    await click(".bc-feed .ct-activities > .ct-call > summary");
    await click(".bc-feed .ct-group > summary");
    await wait(".bc-feed", el => el.innerText.includes("退出码 1") && el.innerText.includes("423 毫秒"));
    check(document.querySelectorAll(".bc-feed .ct-group[open] .ct-call").length === 8, "主聊天调用条数不符");
    return true;
  }
  if (step === "collapsed") {
    await click(".bc-feed .ct-work > button[aria-expanded=true]");
    await wait(".bc-feed .ct-work > button[aria-expanded=false]");
    await folded(".bc-feed", mainWords);
    return true;
  }
  const fileLink = '.bc-feed a[data-rel-href="README.md"]';
  const temporary = 'button[aria-label="关闭临时会话视图"]';
  const composer = '.bc textarea[aria-label="发送消息"]';
  const setDraft = async text=>{
    const el = await wait(composer,el=>!el.disabled);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", {bubbles:true}));
    await wait(composer,el=>el.value===text);
  };
  if (step==="sidebar-width") {
    await wait(".bc[data-sidebar] .bc-send");
    const panel=find(".db-right");
    const results=[];
    for(const width of [310,320,360,370,388,410]){
      panel.style.width=width+"px";
      const tools=find(".bc-tools"), send=find(".bc-send").getBoundingClientRect(), plus=find(".bc-tools .bc-plus").getBoundingClientRect();
      results.push({width,height:tools.offsetHeight,overflow:tools.scrollWidth-tools.clientWidth,sendInset:Math.round(panel.getBoundingClientRect().right-send.right)});
      check(Math.abs(plus.y-send.y)<5 && tools.scrollWidth<=tools.clientWidth+1 && panel.getBoundingClientRect().right-send.right<32,JSON.stringify(results));
    }
    panel.style.width="388px";
    return results;
  }
  if (step==="archive-pin"){
    const child = (await sessions()).find(s=>s.title==="方法复核");
    check(!!child,"子会话缺失");
    await window.dashbear.chat.archiveSession({topicId,sessionId:child.sessionId});
    localStorage.setItem("dashbear.rightSidebar.pinned."+topicId,child.sessionId);
    await nav("files");
    await wait(".db-right .bc-center[role=alert]", el=>el.innerText.includes("已归档"));
    check(!find(composer),"归档后不得显示输入框");
    await click(".db-right .bc-center button");
    await wait(".pc-compose textarea");
    check(!find(".db-right-tabs") && !localStorage.getItem("dashbear.rightSidebar.pinned."+topicId),"解除失效固定失败");
    return true;
  }
  if (step==="switches") {
    const start=performance.now();
    for (let n=0; n<10; n++) {
      await click(".db-right-tabs button:first-child");
      await wait(".pc-compose textarea");
      check(!find(composer),"切到本页后原会话仍可输入");
      await click(".db-right-tabs button:nth-child(2)");
      await wait(composer,el=>el.value==="原会话草稿");
      check(!find(".pc-compose textarea") && document.querySelectorAll(composer).length===1,"切换后输入目标不唯一");
    }
    return Math.round(performance.now()-start);
  }
  if (step === "session-ready") {
    await click(".bc-home");
    await wait(composer, el => el.value === "原会话草稿");
    await wait(".bc-feed", el => el.innerText.includes("核对文件"));
    await wait('.bc-row[data-role=subchat]', el => el.innerText.includes("方法复核"));
    return;
  }
  if (step === "sessions") {
    const timings = [];
    for (let i = 0; i < 10; i++) {
      const child = i % 2 === 0;
      const start = performance.now();
      await click(child ? ".bc-row[data-role=subchat]" : ".bc-home");
      await new Promise(resolve => setTimeout(resolve, 0));
      const feed = find(".bc-feed");
      check(feed?.innerText.includes(child ? "样本" : "核对文件") &&
        !feed.innerText.includes(child ? "核对文件" : "样本"), "快速切换时未恢复对应会话 " + i + " " + feed?.innerText.slice(0,120));
      check(feed.closest("[inert]") && !find(composer), "回包前出现可操作的历史或输入框");
      timings.push(Math.round(performance.now() - start));
    }
    await wait(composer, el => el.value === "原会话草稿");
    check(!find(".bc-feed").closest("[inert]") && find(".bc-feed").innerText.includes("核对文件"), "迟到的快照串入当前会话");
    return timings;
  }
  if (step === "temporary") {
    await nav("files");
    await wait(".pc-compose");
    check(!find(temporary),"单纯从会话切换模块，不应把来源带到文件页");
    await click(".bc-home");
    await wait(fileLink);
    await setDraft("原会话草稿");
    await click(fileLink);
    await wait(temporary);
    await wait('.bc[data-sidebar] .bc-feed .ct-work');
    await wait(composer,el=>el.value==="原会话草稿");
    check(document.querySelectorAll(composer).length===1,"出现重复投递入口");
    await click('.bc-feed a[data-external-href]');
    await wait(temporary);
    await click(".db-right-tabs button:first-child");
    await wait(".pc-compose");
    check(!find(".pc-compose textarea").value,"页面讨论不应继承原会话草稿");
    await click(".db-right-tabs button:nth-child(2)");
    await wait(composer,el=>el.value==="原会话草稿");
    return true;
  }
  if(step==="back") {
    await click('[data-testid="nav-history-back"]');
    await wait(".bc:not([data-sidebar]) .bc-feed");
    await wait(composer,el=>el.value==="原会话草稿");
    await click('[data-testid="nav-history-forward"]');
    await wait(".pc-compose");
    check(!find(temporary),"前进不应复活临时签");
    await click(".bc-home");
    await click(fileLink);
    await wait(temporary);
    await click(".db-right-caption button:last-child");
    await wait(".bc:not([data-sidebar]) .bc-feed");
    await wait(composer,el=>el.value==="原会话草稿");
    const run=(await window.dashbear.listRuns({topicId})).items[0].run;
    const sessionId=(await window.dashbear.chat.listBotSessions(topicId)).bot.homeChatId;
    const messageId=find(fileLink).closest("[data-history]").dataset.history;
    window.dispatchEvent(new CustomEvent("dashbear:open-link",{detail:{
      topicId,sessionId,messageId,href:"dashbear://run/"+run.id
    }}));
    await wait("[data-testid=run-file-reader]");
    await wait(temporary);
    await click(".db-right-bar button:nth-child(2)");
    await wait("[data-testid=run-doc-outline]");
    await click(".db-right-bar button:first-child");
    await wait(temporary);
    await click('[aria-label="固定此会话"]');
    await wait('[aria-label="取消固定"]');
    await nav("files");
    await wait('[aria-label="取消固定"]');
    check(!find(temporary),"固定后留下临时签");
    return true;
  }
  if (step==="pin") {
    const ready = await wait("[data-nav-module=sessions]:enabled, [data-open-topic]");
    if (ready.hasAttribute("data-open-topic")) ready.click();
    await nav("files");
    await wait('[aria-label="取消固定"]');
    await wait(composer,el=>el.value==="原会话草稿");
    const child = await window.dashbear.chat.createSession({topicId,title:"方法复核"});
    const href = ({diagram:"dashbear://plugin/diagram/diagram/fig1",news:"dashbear://plugin/news/task/science",
      literature:"literature/papers/演示组/sample/report-ai.md"})[pluginId] || "README.md";
    await window.dashbear.chat.sendMessage({topicId,sessionId:child.sessionId,clientOperationId:crypto.randomUUID(),
      text:"[样本]("+href+") 代号甲"});
    window.dispatchEvent(new CustomEvent("dashbear:open-link",{detail:{
      topicId,href:"dashbear://session/"+child.sessionId
    }}));
    await wait(".bc:not([data-sidebar]) .bc-feed");
    await click(".bc-feed a[data-rel-href]");
    await wait(temporary);
    await wait(".db-right-caption",el=>el.innerText.includes("方法复核"));
    await wait(".db-right-notice",el=>el.innerText.includes("已固定"));
    if(pluginId) await wait('[data-testid="plugin-iframe-'+pluginId+'"]');
    check(find(composer).value!=="原会话草稿","借用固定签时串入草稿");
    return true;
  }
  if(step==="unpin") {
    await click(temporary);
    await wait('[aria-label="取消固定"]');
    await wait(composer,el=>el.value==="原会话草稿");
    await click('[aria-label="取消固定"]');
    await wait(temporary);
    await nav("tasks");
    await open("问这项任务");
    check(!find(temporary) && !find(".db-right-tabs"),"解除固定后离页应自动退出");
    return true;
  }
  if (step === "locate") {
    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ctrlKey: true, key: "f" }));
    const input = await wait('input[placeholder="在会话中查找"]');
    const search = text => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    for (let i = 0; i < 2; i++) {
      search("查找归档 18");
      await wait(".bc-feed .ct-group[open] .ct-call[open]", el => el.innerText.includes("查找归档 18"));
      await click(".bc-feed .ct-work > button[aria-expanded=true]");
      await wait(".bc-feed .ct-work > button[aria-expanded=false]");
      search("前一批记录已核对");
      await wait(".bc-feed .bc-md", () => input.parentElement.innerText.includes("1 / 1") &&
        !input.parentElement.innerText.includes("查找中"));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await prose(".bc-feed", mainWords);
      check(find(".bc-feed .ct-interim"), "定位中间回复未展开本轮");
    }
    return true;
  }
  const system = '[data-profile-page=system]';
  const showPart = async id => {
    await click(system + ' [data-source="' + id + '"]');
    const part = await wait(system + ' [data-part="' + id + '"]');
    check(find(system).querySelectorAll("[data-part]").length === 1, "正文应只显示当前段 " + id);
    return part;
  };
  if (step === "guidance") {
    const start = await wait("[data-nav-module=sessions]:enabled, [data-open-topic]");
    if (start.hasAttribute("data-open-topic")) start.click();
    const left = await wait('[data-testid="sidebar-workspace-nav"]');
    check(!left.querySelector(".db-workspace-grid"), "左栏残留重复的工作区入口");
    for (const id of ["overview", "tasks", "reports", "files", "git"]) {
      check(!left.querySelector('[data-nav-module="' + id + '"]'), "左栏重复入口 " + id);
    }
    const pane = await wait("[data-testid=session-pane-toggle]");
    const wasOpen = pane.getAttribute("aria-expanded") === "true";
    if (!wasOpen) pane.click();
    for (const id of ["board", "tasks", "reports", "files", "git"]) {
      await wait('[data-testid="srp-tab-' + id + '"]');
    }
    if (!wasOpen) pane.click();
    const book = await wait(".db-sidebar-footer [data-testid=guidance-open]");
    check(document.querySelectorAll("[data-testid=guidance-open]").length === 1, "入口重复");
    check(book.getBoundingClientRect().right <= find("[data-testid=agent-usage-toggle]").getBoundingClientRect().left, "书本位置异常");
    const t = performance.now();
    book.click();
    await wait("[data-role-page=shared]:enabled");
    const elapsedMs = Math.round(performance.now() - t);
    await click("[data-role-page=common]");
    await wait("dialog .db-role-prose");
    check(!find("dialog textarea"), "共同引导必须只读");
    const close = () => click('dialog.db-profile [aria-label="关闭"]');
    await close();
    await click("[data-role-page=shared]:enabled");
    const area = await wait("dialog textarea");
    const marker = "先核对证据再作答";
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, marker);
    area.dispatchEvent(new Event("input", { bubbles: true }));
    await click("dialog footer .db-btn-primary:enabled");
    await wait("[data-role-page=shared]", el => el.innerText.includes(marker));
    for (const id of ["core", "general"]) {
      await click("[data-testid=guidance-root-" + id + "]");
      await wait("[data-role-page=topic]:enabled");
      check(!document.querySelector("[data-role-page=shared]"), "角色页不应重复提供共同偏好编辑入口");
      await wait("[data-role-page=global]:enabled");
      await click("[data-role-page=system]");
      await wait("[data-part=common]");
      check(!find("dialog").innerText.includes(marker), "偏好混入系统前缀");
      await close();
      await click(".db-guide-foot button");
      await wait(".db-merged-soul", el => el.innerText.includes(marker));
      await close();
    }
    await click("[data-testid=guidance-standards]");
    await wait("[data-testid=guidance-tab-overview]");
    check(!find("[data-testid=guidance-root-general]"), "工作规范中不应展示通用助手");
    await click("[data-testid=guidance-tab-usage]");
    await wait("[data-testid=guidance-usage-view]");
    await click("[data-testid=guidance-bots]");
    await wait("[data-role-page=global]:enabled");
    await click("[data-testid=guidance-root-core]");
    await click("[data-role-page=bot]");
    const name = await wait(".db-profile-form input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(name, "课题核查助手");
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await click(".db-profile-form button");
    await wait(".db-guide-saved");
    await click("[data-testid=guidance-return]");
    await wait("[data-nav-module=sessions]", el => el.innerText.includes("课题核查助手"));
    await click("[data-testid=guidance-open]");
    await click("[data-testid=guidance-root-shared]");
    await wait("[data-role-page=shared]", el => el.innerText.includes(marker));
    await click('[data-testid="toggle-sidebar-btn"]');
    const compact = await wait(".db-topbar-utils [data-testid=guidance-open]");
    check(document.querySelectorAll("[data-testid=guidance-open]").length === 1, "侧栏折叠后入口重复");
    compact.click();
    await wait(".db-topbar-utils [data-testid=guidance-open]", el => el.getAttribute("aria-pressed") === "false");
    await click('[data-testid="toggle-sidebar-btn"]');
    await click(".db-sidebar-footer [data-testid=guidance-open]");
    await click("[data-testid=guidance-root-core]");
    await wait("[data-role-page=global]:enabled");
    return { elapsedMs, shared: true, readOnly: true, standards: true, collapsed: true };
  }
  if (step === "settings" || step.startsWith("settings-")) {
    check(!find('[aria-label="查看本轮上下文"]'), "页面不应保留投递查询");
    check(!find('button[aria-label="页面助手设置"]'), "不应保留第二个入口");
    await click('[data-testid="guidance-open"]');
    await click('[data-testid="guidance-root-' + (step.slice(9) || "general") + '"]');
    const home = await wait('.db-bot-profile', el => el.querySelector("[data-role-page=topic]:enabled"));
    const rows = [...home.querySelectorAll("[data-role-page]")].map(b => b.dataset.rolePage);
    check(home.querySelector("[data-role-page=system]").innerText.includes("助手指令"), "缺少助手指令");
    check(rows.join() === "system,global,topic", "角色设置入口异常 " + rows.join());
    return true;
  }
  if (step === "system" || step.startsWith("system-")) {
    const id = step.slice(7), chat = window.dashbear.chat;
    if (!id) {
      await click("[data-role-page=system]");
      const manual = await showPart("manual");
      check(manual.innerText.includes("系统托管") && !manual.querySelector("textarea"), "通用助手手册应只读");
      return { general: true };
    }
    const resident = (await sessions()).find(s => s.residentPage === (id ? "plugin:" + id : "tasks"));
    const title = { diagram: "绘图台", literature: "文献台", news: "新闻台" }[id] || "任务页";
    const marker = "偏好测试仅用千瓦时";
    await click("[data-role-page=topic]:enabled");
    const soul = await wait('textarea[aria-label="SOUL.md"]:enabled');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(soul, marker);
    soul.dispatchEvent(new Event("input", { bubbles: true }));
    await click(".db-profile footer .db-btn-primary:enabled");
    await wait("[data-role-page=topic]", el => el.innerText.includes(marker));

    const view = { topicId, roleId: id || "general", provider: "codex", detailed: true, systemOnly: true };
    const [page, execution] = await Promise.all([
      chat.previewRole({ ...view, sessionId: resident.sessionId }), chat.previewRole(view),
    ]);
    check(!chat.listTurnContexts && !chat.listGuidance, "逐轮副本查询仍可用");
    check(page.sections.find(s => s.id === "delegation")?.text.includes(title) && !execution.sections.find(s => s.id === "delegation")?.text.includes("常驻值班负责人")
      && !execution.sections.some(s => s.id === "page") && execution.text.includes("独立执行者"),
      "常驻职责与独立会话不匹配");
    for (const result of [page, execution]) {
      check(result.text.startsWith("## 共同引导") && result.text === result.sections.map(s => s.text).join("\n\n"),
        "系统原文未按来源组合");
      check(!result.text.includes(marker) && !result.sections.some(s => /soul/i.test(s.id)), "系统指令混入偏好");
      check(!result.tools, "系统预览不应另附工具清单");
    }
    const start = performance.now();
    await click("[data-role-page=system]");
    const identity = system + ' select[aria-label="会话身份"]';
    const switchTo = async value => {
      const select = await wait(identity + ":enabled");
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const verify = async (value, result) => {
      const ids = result.sections.map(s => s.id).join();
      await wait(system, el => [...el.querySelectorAll("[data-source]")].map(b => b.dataset.source).join() === ids);
      check(find(identity).value === value, "会话身份异常 " + value);
      await showPart("delegation");
      await wait(system + " [data-part=delegation]", el => el.innerText.includes(
        value === "resident" ? "常驻值班负责人" : "独立执行者"));
    };
    await verify("resident", page);
    const elapsedMs = Math.round(performance.now() - start);
    for (const part of ["manual", "page"]) {
      const body = await showPart(part);
      check(body.innerText.includes("系统托管") && !body.querySelector("textarea"), part + " 必须只读");
    }
    await switchTo("execution");
    await verify("execution", execution);
    await switchTo("resident");
    await switchTo("execution");
    await switchTo("resident");
    await verify("resident", page);
    return { elapsedMs, roleChars: page.text.length, workerChars: execution.text.length };
  }
  if (step.startsWith("entry-")) {
    const entry = await showPart("delegation");
    check(entry.innerText.includes(step.slice(6) + "_get_guidance"), "缺少专业指导入口");
    return true;
  }
  if (step === "instructions-narrow") {
    const dialog = await wait(system, () => innerWidth <= 960);
    const part = await showPart("manual");
    const box = dialog.getBoundingClientRect();
    check(box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1
      && dialog.scrollWidth <= dialog.clientWidth + 1 && part.scrollWidth <= part.clientWidth + 1,
      "窄屏系统指令越界");
    return true;
  }
  if (step === "additions") {
    await click("[data-instruction-additions]");
    await click("[data-example=consult]");
    await wait("[data-example-text]", el => el.innerText.includes("本轮是一次咨询"));
    return true;
  }
  if (step === "close-settings") {
    await click('dialog.db-profile [aria-label="关闭"]');
    await click('[data-testid="guidance-return"]');
    return;
  }
  if (step === "files") {
    await nav("files");
    await click('[data-testid=view-files] [data-topic-file="README.md"]');
    await wait('[data-testid=topic-file-preview][data-document-path="README.md"]', el => el.innerText.includes("本地复核"));
    await open("问这份文件");
    const { bot } = await window.dashbear.chat.listBotSessions(topicId);
    await wait(".pc-compose", el => el.innerText.includes(bot.title));
    check(!find(".pc-log").innerText.includes("代号甲"), "文件页串入任务讨论");
    check((await sessions()).length === 2, "文件页不应新建常驻会话");
    await send("核对文件 · 代号甲");
  }
  if (step === "return") {
    await nav("tasks");
    await open("问这项任务");
    await wait(".pc-log", el => el.innerText.includes("核对任务") && el.innerText.includes("已记录"));
    check(!find(".pc-log").innerText.includes("核对文件"), "文件回复不应串到任务页");
    await click('[aria-label="收起右侧栏"]');
    await wait('[data-testid=right-sidebar-toggle][aria-expanded=false]');
    return;
  }
  if (step === "reload") {
    const ready = await wait("[data-nav-module=sessions]:enabled, [data-open-topic]");
    if (ready.hasAttribute("data-open-topic")) ready.click();
    await nav("tasks");
    await wait('[data-testid="run-file-reader"]');
    await open("问这项任务");
    if (find(".pc-last")) await click(".pc-last");
    await wait(".pc-log", el => el.innerText.includes("核对任务") && el.innerText.includes("已记录"));
    await wait(".pc-log .ct-work > button", el => el.title.includes("7 次调用"));
    check((await sessions()).length === 2 && !find(".bc-row[data-role=subchat]"), "重新进入后常驻身份重复出现");
    return;
  }
  if (step === "diagram-open") {
    await nav("plugin:diagram");
    await wait('[data-testid="plugin-iframe-diagram"]');
    await open("问绘图专家");
    return;
  }
  if (step === "diagram") {
    await wait(".pc-compose", el => el.innerText.includes("样本筛选流程"));
    await send("核对这张图 · 代号甲");
    const rows = await sessions();
    check(rows.length === 3 && rows.filter(s=>s.residentPage === "plugin:diagram").length===1,
      "绘图台未直接接待");
    check(!find('.bc-row[data-role=subchat]'), "绘图常驻身份泄漏到侧栏");
  }
  if (step === "literature") {
    // 从页面回复中的相对文件链接打开材料。没有可转移的普通会话时由文献台接待。
    window.dispatchEvent(new CustomEvent("dashbear:open-link",{detail:{
      topicId,href:"literature/papers/演示组/sample/report-ai.md",
    }}));
    await wait('[data-testid="plugin-iframe-literature"]');
    await open("问文献专家");
    await wait(".pc-compose", el => el.innerText.includes("样本筛选方法"));
    await send("核对这篇文献 · 代号甲");
    await folded(".pc-log", expertWords);
    await click(".pc-log .ct-work > button[aria-expanded=false]");
    await prose(".pc-log", expertWords);
    await click(".pc-log .ct-group > summary");
    await click(".pc-log .ct-group .ct-call:nth-child(2) > summary");
    await wait(".pc-log .ct-call[open]", el => el.innerText.includes("未找到指定的文件或命令"));
    const rows = await sessions();
    check(rows.length===3 && rows.some(s=>s.residentPage==="plugin:literature"), "文献台未直接接待");
  }
  if (step === "news") {
    await nav("plugin:news");
    await wait('[data-testid="plugin-iframe-news"]');
    await open("问新闻专家");
    await wait(".pc-compose", el => el.innerText.includes("科研晨报"));
    await send("核对这份晨报 · 代号甲");
    const rows = await sessions();
    check(rows.length===3 && rows.some(s=>s.residentPage==="plugin:news"), "新闻台未直接接待");
  }
  if (step === "group") {
    const input = await wait(".pc-compose textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "原接待人的未发草稿");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await click(".pc-actions button:nth-child(2)");
    await click(".pc-menu .pc-person:last-child button");
    await wait(".pc-members button:nth-child(2)[aria-pressed=false]");
    check(find(".pc-compose textarea").value==="原接待人的未发草稿","邀请不应切换接话人");
    await click(".pc-members button:nth-child(2)");
    await wait(".pc-members button:nth-child(2)[aria-pressed=true]");
    check(find(".pc-compose textarea").value === "", "切换接话人带出了旧草稿");
    await click(".pc-members button:first-child");
    await wait(".pc-compose textarea", el=>el.value==="原接待人的未发草稿");
    check(find(".pc-log").innerText.includes("核对任务"), "切回后原讨论丢失");
  }
  const panel = await wait(".db-right", el => step !== "narrow" || innerWidth <= 960 && el.clientWidth>500);
  const box = panel.getBoundingClientRect();
  const input = find(".pc-compose textarea").getBoundingClientRect();
  check(box.left >= -1 && box.top >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1,
    "面板越界 " + JSON.stringify(box));
  check(input.width > 150 && input.bottom <= box.bottom && input.top >= box.top, "输入框被遮挡");
  if (step === "narrow") check(!find(".pc-pin") && !find(".pc-launch") && box.width>500,"窄屏未切换为单区阅读");
  if (step === "tasks") check(getComputedStyle(panel).position === "relative", "宽屏未固定到右侧");
  return [innerWidth, innerHeight, Math.round(box.width), Math.round(box.height)];
}

async function desktop() {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const user = process.env.DASHBEAR_USER_DATA_DIR;
  app.setPath("userData", user);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const plugin = process.env.DASHBEAR_SMOKE_PLUGIN
    ? await require("./page-chat-plugins.cjs").prepare(process.env.DASHBEAR_SMOKE_PLUGIN) : null;
  const plugins = plugin ? [plugin.descriptor] : [];
  const counts = { tree: 0, models: 0, reused: 0, discussion: 0 };
  const topic = await fixture(ipcMain, plugins, counts);
  if (plugin) await plugin.start(topic);
  const win = new BrowserWindow({ show: false, width: 1440, height: 900, useContentSize: true, autoHideMenuBar: true,
    ...(process.platform === "win32" ? { titleBarStyle: "hidden",
      titleBarOverlay: { color: "#ffffff", symbolColor: "#18181b", height: 44 } } : {}),
    webPreferences: { preload: path.join(root, "desktop/preload.cjs"), backgroundThrottling: false } });
  let reads=0, slow=false, slowSession=false, delayed;
  const observed = {handle: (channel,handle)=>ipcMain.handle(channel,async (e,op,...args)=>{
    if (op==="getSnapshot") reads++;
    if (op==="getOptions") counts.models++;
    const delay = slow && op==="pageChat" && args[0]?.action==="read";
    if (delay) counts.discussion++;
    const result = await handle(e,op,...args);
    if (delay) await (delayed = new Promise(resolve => setTimeout(resolve, 700)));
    if (slowSession && op==="getSnapshot") await new Promise(resolve => setTimeout(resolve, 700));
    if (op==="getSnapshot" && result.historyUnchanged) counts.reused++;
    return result;
  })};
  const stop = require("../desktop/lib/chat/ipc.cjs").registerChat({ app, ipcMain:observed }, () => win.isDestroyed() ? null : win, async () => topic,
    { sources: async () => plugins });
  const run = async step => {
    const result = await win.webContents.executeJavaScript("(" + exercise.toString() + ")(" +
      JSON.stringify(step) + "," + JSON.stringify(topic.id) + "," + JSON.stringify(plugin?.descriptor.manifest.id) + ")").catch(async error=>{
        for (const frame of win.webContents.mainFrame.frames) if (frame.url.startsWith("dashbear-plugin-ui:"))
          console.error(await frame.executeJavaScript("document.body.innerText.slice(0,700)"));
        throw error;
      });
    const folder = process.env.DASHBEAR_PAGE_SMOKE_EVIDENCE;
    if (folder && result) {
      // 隐藏窗口初次捕获可能返回上帧。等合成器刷新两帧再保留证据。
      await win.webContents.capturePage();
      await win.webContents.executeJavaScript(
        "document.fonts.ready.then(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))",
      );
      const page = await win.webContents.capturePage();
      if (page.isEmpty()) throw Error("未取得测试窗口截图");
      await fs.writeFile(path.join(folder, "page-chat-" + step + ".png"), page.toPNG());
    }
    return result;
  };
  try {
    await win.loadFile(path.join(user, "../ui/index.html"));
    if (process.env.DASHBEAR_GUIDANCE_ONLY) {
      console.log(JSON.stringify(await run("guidance")));
      return;
    }
    await run("before-tree");
    if (counts.tree) throw Error("对话可见时提前扫描目录");
    const tasks = await run("tasks");
    if (counts.tree !== 1) throw Error("首次打开文件与大纲的目录读取次数异常 " + counts.tree);
    slow = true;
    const revisitMs = await run("revisit");
    await new Promise(resolve => setTimeout(resolve, 300));
    slow = false;
    if (counts.tree !== 1 || counts.discussion !== 1) throw Error("扫描目录或补读次数异常 " + JSON.stringify({ counts, revisitMs }));
    await delayed;
    win.setContentSize(960, 690);
    const narrow = await run("narrow");
    win.setContentSize(1440, 900);
    const files = await run("files");
    await run("return");
    await win.loadFile(path.join(user, "../ui/index.html"));
    await run("reload");
    await run("settings");
    const taskInstructions = await run("system");
    win.setContentSize(960, 690);
    await run("instructions-narrow");
    win.setContentSize(1440, 900);
    await run("additions");
    await run("close-settings");
    const group = await run("group");
    const pluginId = plugin?.descriptor.manifest.id;
    if (pluginId==="diagram") {
      await run("diagram-open");
      await plugin.edit(win);
      await run("diagram");
    } else if (pluginId==="literature" || pluginId==="news") await run(pluginId);
    let contexts;
    if (pluginId) {
      await run("settings-" + pluginId);
      contexts = await run("system-" + pluginId);
      await run("entry-" + pluginId);
      await run("close-settings");
    }
    const main = await run("main");
    const previous = counts.models;
    await run("models");
    if (counts.models - previous !== 1) throw Error("重复读取模型 " + (counts.models - previous));
    const receipt = await run("receipt");
    const commands = await run("commands");
    const collapsed = await run("collapsed");
    const locate = await run("locate");
    await run("temporary");
    const widths=await run("sidebar-width");
    const before=reads;
    const reused=counts.reused;
    const switchMs=await run("switches");
    const snapshots=reads-before;
    if (snapshots>10) throw Error("十次返回会话发生重复订阅 "+snapshots);
    const reusedOnSwitch = counts.reused - reused;
    if (reusedOnSwitch < 9) throw Error("空闲会话重复读取历史 " + reusedOnSwitch);
    await run("back");
    await win.loadFile(path.join(user, "../ui/index.html"));
    await run("pin");
    await run("unpin");
    await run("session-ready");
    slowSession = true;
    const sessionMs = await run("sessions");
    slowSession = false;
    await run("archive-pin");
    if (win.isVisible()) throw Error("测试窗口不应可见");
    const log = await fs.readFile(path.join(user, "fixture-sends.log"), "utf8");
    if (log.trim() !== "subchat\nhome"+(plugin?"\nsubchat":"")+"\nsubchat") throw Error("页面投递目标或调用次数异常");
    console.log(JSON.stringify({ tasks, narrow, files, group, main, widths, switches:20,switchMs,snapshots, reusedOnSwitch, counts, revisitMs, sessionMs, archivePin:true, receipt, commands, collapsed, locate, restored: true, resumedAfterReload: true,
      pluginId, taskInstructions, contexts, sends: plugin ? 4 : 3, temporary:true, back:true, pinnedAcrossReload:true, child:true, unpin:true }));
  } finally {
    // 先停止夹具窗口的轮询，再关闭 IPC，避免卸载期间迟到的已读请求。
    win.destroy();
    await stop();
  }
}

if (process.versions.electron) {
  const { app, protocol } = require("electron");
  app.on("window-all-closed", () => {});
  if (process.env.DASHBEAR_SMOKE_PLUGIN)
    protocol.registerSchemesAsPrivileged(["dashbear-plugin-ui","dashbear-plugin"].map(scheme=>({
      scheme, privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true},
    })));
  desktop().then(() => app.exit(0), e => { console.error(e); app.exit(1); });
} else {
  launch().catch(e => { console.error(e); process.exitCode = 1; });
}
