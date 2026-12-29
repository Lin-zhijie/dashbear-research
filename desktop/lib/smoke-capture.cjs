const { promises: fs } = require("node:fs");
const path = require("node:path");
const { net } = require("electron");

const MINI_PDF = (() => {
  const stream = "BT\n/F1 18 Tf\n72 700 Td\n(DashBear Desktop Smoke) Tj\nET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  objects.push(objects[2]);
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += (i+1) + " 0 obj\n" + body + "\nendobj\n";
    return String(offset).padStart(10,"0") + " 00000 n \n";
  });
  const xref = pdf.length;
  return Buffer.from(pdf + "xref\n0 7\n0000000000 65535 f \n" + offsets.join("") +
    "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n", "latin1");
})();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Isolated smoke profile only. No prompt from this test reaches a real session.
function mockTerminal(topic, ipc) {
  if (!process.env.DASHBEAR_SMOKE_WORKSPACE) throw Error("Requires the isolated desktop smoke workspace");
  const sessions = ["codex","claude"].map(kind => ({ kind, id: "fixture-" + kind, label: "test-" + kind, nativeTitle: kind === "codex" ? "梳理近期研究方向" : "核对报告与实验设置", status:"idle" }));
  const calls = [];
  let count = 0;
  ipc.handle("desk:request", (_event, op, d) => {
    if (op === "tools") return [{ id:"herdr", selected:"fixture" }];
    if (op === "release") return;
    if (op === "provider" && d.action === "list") return {
      items: [{id:"test-provider", name:"示例服务", urls:{codex:"https://example.org/v1"}, models:["alpha","beta"]},
        {id:"test-minimax",name:"MiniMax（国内）",urls:{codex:"https://api.minimaxi.com/v1",claude:"https://api.minimaxi.com/anthropic"},models:["MiniMax-M4"]}],
    };
    if (d.topic !== topic) throw Error("Unexpected topic");
    if (op === "catalog") return ["gpt-6.3-astra","gpt-6.2-astra","gpt-6.2-sol","gpt-6.1-terra","gpt-6.1-sol"];
    if (op === "permission" && !d.mode) return { current:"Ask for approval",modes:["Read Only","Ask for approval","Approve for me","Full Access"] };
    if (calls.claudeDetails && d.id === "fixture-claude" && (op === "view" || op === "history")) {
      const { decode } = require("./workbench-transcript.cjs");
      const { groupActivity } = require("./workbench-activity.cjs");
      const metadata = {};
      const tool = (name,input) => ({type:"assistant",message:{role:"assistant",model:"MiniMax-M4",
        content:[{type:"tool_use",name,input}]}});
      const rows = op === "view" ? [
        tool("ToolSearch",{query:"dashbear research_get_guidance bootstrap"}),
        tool("ToolSearch",{query:"research guidance",max_results:5}),
        tool("mcp__dashbear-research__research_get_guidance",{category:"bootstrap",private:"private-argument"}),
        {type:"assistant",message:{role:"assistant",model:"MiniMax-M4",content:"已读取科研指引，可以接着检查实验记录。"}},
        {type:"system",subtype:"turn_duration",durationMs:11237}
      ] : [
        {type:"user",message:{role:"user",content:"请读取科研指引。"}},
        tool("ToolSearch",{query:"select:mcp__dashbear-research__research_get_guidance"}),
      ];
      const messages = groupActivity(decode(rows.map(r=>JSON.stringify(r)).join("\n"),"claude",false,100,undefined,metadata),false);
      if (op === "history") return { messages };
      return {...sessions[1],ready:true,choices:[],more:true,cursor:"claude-history",model:metadata.model,messages};
    }
    if (calls.hookNotice && d.id === "recovered" && (op === "view" || op === "history")) {
      if (op === "history") (calls.historyReads ??= []).push(d.cursor);
      if (op === "history" && calls.historyReads.length === 1) {
        return sleep(400).then(() => ({messages:Array(6).fill({role:"assistant",text:"旧窗口延迟返回"})}));
      }
      const { chatMessages } = require("./workbench-transcript.cjs");
      const { groupActivity } = require("./workbench-activity.cjs");
      const warning = "• Hook failed\n  └ plugin contents changed; hook approval required";
      const pane = ["› 能接着聊吗？",warning,warning,"• 可以，上一轮的研究记录还在。"].join("\n");
      const native = [{role:"user",text:"能接着聊吗？"},{role:"assistant",text:"可以，上一轮的研究记录还在。",durationMs:7000}];
      const messages = groupActivity(chatMessages(native,pane,"codex"), false);
      if (op === "history") {
        const older = d.cursor === "first";
        const rows = Array.from({length:40}, (_,i)=>({
          role:i%2?"assistant":"user", text:"实验记录 " + (i + (older ? 0 : 40)),
        }));
        if (!older) rows.push({role:"user",text:"之前做了什么？"},{role:"assistant",text:"已核对分叉前的实验设置。"});
        return sleep(140).then(() => ({messages:rows, cursor:older ? undefined : "first"}));
      }
      return {...sessions.find(s=>s.id===d.id), ready:true, more:true, cursor:"recent", choices:[], messages};
    }
    if (calls.effort && op==="view") {
      const screen = require("./herdr.cjs").screenInfo({kind:"codex",status:"idle"}, [
        "Select Reasoning Level for GPT-6.3-Astra","","  1. Minimal","  2. Low",
        "› 3. Medium (default)","  4. High","  5. Extra High","enter default · s session · esc back"
      ].join("\n"));
      return {...sessions.find(s=>s.id===d.id), ...screen, messages:[]};
    }
    if (calls.hooks && op === "view") {
      const screen = require("./herdr.cjs").screenInfo({kind:"codex",status:"idle"}, [
        "Hooks need review","4 hooks are new or changed.","Hooks can run outside the sandbox after you trust them.",
        "","› 1. Review hooks","  2. Trust all and continue","  3. Continue without trusting (hooks won't run)","",
        "  enter confirm · esc skip"
      ].join("\n"));
      return {...sessions.find(s=>s.id===d.id), ...screen, messages:[]};
    }
    if (op === "recovery") return { native:"00000000-1111-2222-3333-444444444444", seq:7, ready:true, fork:true };
    if (op === "resume") {
      if (d.kind !== "codex" || d.provider !== "test-provider" || d.model !== "beta" ||
        !d.fork || !d.consent || d.seq !== 7 || d.label !== "test-codex") throw Error("Incorrect route");
      sessions.push({ ...sessions[0], id:"recovered", label:"new-codex", nativeTitle:"接续验证" });
      calls.echo = false;
      calls.limit = false;
      return {id:"recovered", ready:true, linked:true};
    }
    if (op === "create") {
      calls.creations = (calls.creations || 0) + 1;
      if (calls.creations > 1) throw Error("模拟创建失败");
      calls.beforeCreate = count;
      const session = {kind:d.kind,id:"created",label:"new-session",nativeTitle:"新会话测试",status:"idle"};
      return sleep(250).then(() => {
        sessions.push(session);
        _event.sender.send("desk:session-opened", d.token, session);
        return new Promise(resolve => { calls.finishCreate = () => resolve({id:session.id,session}); });
      });
    }
    if (op === "view" && d.id === "created") {
      calls.earlyRead ||= !!calls.finishCreate;
      return {...sessions.find(s => s.id === d.id), ready:true, choices:[], messages:[]};
    }
    if (op === "list") {
      if (calls.beforeCreate) calls.extraLists = count + 1 - calls.beforeCreate;
      const visible=sessions.slice();
      count++;
      return count>2 && count%2===0 ? visible.reverse() : visible;
    }
    if (calls.echo && op === "view") {
      const { paneMessages } = require("./workbench-transcript.cjs");
      const { intro } = require("./annotation-format.json");
      const rows = ["› " + intro, "", "  ## 批注 1", "", "  来源：报告.md", "",
        "  > 研究边界", "", "  ## 补充要求", "", "  请重新梳理研究方向。"];
      if (calls.echo === "failed") rows.push("", "■ Your access token could not be refreshed because you have since logged out or signed in to another account.");
      const messages = paneMessages(rows.join("\n"), "codex");
      return { ...sessions.find(s => s.id === d.id), ready:true, choices:[], messages,
        model:"gpt-6.3-astra",effort:"high",provider:"official", permission:"Ask for approval", more:messages.some(m => m.partial) };
    }
    if (calls.limit && (op === "view" || op === "attach")) {
      const session = sessions.find(s => s.id === d.id);
      const menu = [
        "  Worked for 2m 7s • 19:52", " ", " ",
        "  Approaching rate limits", "  Switch to gpt-6-luna for lower credit usage?", " ", " ",
        "› 1. Switch to gpt-6-luna                   Fast and affordable model for easier tasks.",
        "  2. Keep current model", "  3. Keep current model (never show again)  Hide future rate limit reminders about switching models",
        " ", "  enter select · esc back",
      ];
      if (op === "attach") {
        calls.limit = "attached";
        _event.sender.send("desk:frame", d.token, { bytes: Buffer.from("\r\n".repeat(Math.max(0, d.rows - menu.length)) + menu.join("\r\n")) });
        return;
      }
      if (calls.limit === "guided" && session.kind === "codex")
        return {...session, blocked:true, ready:false, choices:[], messages:[]};
      const screen = require("./herdr.cjs").screenInfo({kind:"codex",status:"idle"}, menu.join("\n"));
      return {...session, ...screen, messages:[{role:"assistant",text:"已核对实验设置。"}]};
    }
    if (op === "view") return { ...sessions.find(s => s.id === d.id), ready:true, choices:[],
      messages: calls.length < 2 ? [{role:"assistant",text:"可以边读边添加批注，最后一起讨论。"}] : [
        {role:"user",text:calls[1].text},
        {role:"progress",text:"",turnId:"smoke",finished:true,durationMs:142500,steps:[
          {role:"assistant",text:"我先核对报告中的实验设置和 PDF 原文。"},
          {role:"tool",text:"dashbear-research · research_get_guidance",summary:"bootstrap",detail:"分类  bootstrap\n用时 34 ms"},
          {role:"tool",text:"context-mode · ctx_execute",summary:"提取对照组的实验参数",detail:"目标  提取对照组的实验参数\n用时 1.4 s"},
          {role:"assistant",text:"两处引用对应同一个实验，接下来检查数据单位。"},
          {role:"tool",text:"运行命令",summary:"git diff --stat",detail:"git diff --stat\n退出码 0\n用时 21 ms"},
        ]},
        {role:"assistant",text:"两份材料采用了相同的观测窗口。建议在报告中补充样本量，方便读者核对。"},
      ] };
    if (op === "send") {
      calls.push(d);
      if (calls.length === 1) throw Error("模拟发送失败");
      return true;
    }
    throw Error("Unexpected operation " + op);
  });
  return calls;
}

// 在测试窗口内经会话右栏打开内置页面，左侧仅保留研究工具与会话。
function workspaceControls() {
  const visible = selector => [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
  const wait = async selector => {
    for (let n = 0; n < 100; n++) {
      const el = visible(selector);
      if (el) return el;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw Error("会话右栏未显示 " + selector);
  };
  async function selectWorkspaceTab(id) {
    const toggle = "[data-testid=session-pane-toggle]";
    if (!visible(toggle)) visible("[data-nav-module=sessions]")?.click();
    const button = await wait(toggle);
    if (button.getAttribute("aria-expanded") === "false") button.click();
    await wait("[data-testid=session-right-pane]");
    const selector = "[data-testid=srp-tab-" + id + "]";
    const tab = visible(selector);
    if (tab) {
      tab.click();
    } else {
      const card = "[data-testid=srp-open-" + id + "]";
      if (!visible("[data-testid=srp-launcher]")) (await wait("[data-testid=srp-new-tab]")).click();
      (await wait(card)).click();
    }
    await wait(selector + ".is-active");
  }
  return { visible, wait, selectWorkspaceTab };
}
const workspaceScript = "(" + workspaceControls.toString() + ")()";
const workspaceTabScript = id => workspaceScript + ".selectWorkspaceTab(" + JSON.stringify(id) + ")";

// 只在首次进入空白测试课题时运行，结束后恢复空白状态。
async function checkWorkspaceTabs({ visible, wait, selectWorkspaceTab }) {
  const collapsed = "[data-testid=session-pane-toggle][aria-expanded=false]";
  const expanded = "[data-testid=session-pane-toggle][aria-expanded=true]";
  const toggle = await wait(collapsed);
  if (visible("[data-testid=session-right-pane],[data-testid=view-overview],[data-testid=view-tasks]"))
    throw Error("新课题不应自动展开右栏");
  toggle.click();
  const launcher = await wait("[data-testid=srp-launcher]");
  const tools = ["board", "tasks", "reports", "files", "git", "terminal"];
  if (!tools.every(id => launcher.querySelector("[data-testid=srp-open-" + id + "]")) ||
      tools.some(id => visible("[data-testid=srp-tab-" + id + "]")))
    throw Error("首次展开应显示六个工具入口，不预开工具标签");
  // 保持后续文件树首次加载计时的冷启动条件。
  await selectWorkspaceTab("reports");
  await selectWorkspaceTab("git");
  (await wait("[data-testid=srp-manage-tabs]")).click();
  (await wait('.srp-tab-menu [aria-label="左移Git"]')).click();
  await wait(".srp-tab-unit:first-child [data-testid=srp-tab-git]");
  (await wait("[data-testid=srp-manage-tabs]")).click();
  (await wait("[data-testid=srp-new-tab]")).click();
  (await wait("[data-testid=srp-open-reports]")).click();
  await wait("[data-testid=srp-tab-reports].is-active");
  await selectWorkspaceTab("git");
  (await wait(expanded)).click();
  (await wait(collapsed)).click();
  await wait("[data-testid=srp-tab-git].is-active");
  await wait("[data-testid=srp-tab-reports]");
  for (const id of ["git", "reports"]) {
    const tab = await wait("[data-testid=srp-tab-" + id + "].is-active");
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
  }
  await wait(collapsed);
  return true;
}

// Isolate this path from the optional plugin and chat fixtures.
async function captureWorkspaceTabs(win, basePng, firstId, secondId, runId) {
  const run = code => win.webContents.executeJavaScript(code);
  const wait = selector => run(workspaceScript + ".wait(" + JSON.stringify(selector) + ").then(() => true)");
  const click = selector => run(workspaceScript + ".wait(" + JSON.stringify(selector) + ").then(el => el.click())");
  const closed = "[data-testid=session-pane-toggle][aria-expanded=false]";
  const expanded = "[data-testid=session-pane-toggle][aria-expanded=true]";
  const home = "[data-nav-module=sessions]";
  const child = ".bc-row[data-role=subchat]";
  const launcher = "[data-testid=srp-launcher]";
  const follow = href => run('window.dispatchEvent(new CustomEvent("dashbear:open-link", { detail: ' +
    JSON.stringify({ topicId: firstId, href }) + ' }))');
  const childAndBack = async () => {
    await click('[aria-label="新建子会话"]');
    await click("[data-testid=create-child-session]:enabled");
    await wait(child + "[aria-current=true]");
    await wait(expanded);
    await wait(launcher);
    await click("[data-testid=srp-open-terminal]");
    await wait("[data-testid=session-terminal-empty]");
    await click(home);
    await wait(home + "[aria-current=true]");
    await wait(expanded);
  };
  await run('localStorage.setItem("dashbear.sessionPane.open", "true")');
  const ipc = win.webContents.ipc;
  const calls = [];
  const monitored = ["manager:list-topic-files", "manager:list-topic-reports", "manager:list-commits",
    "manager:list-run-files", "manager:read-run-document", "manager:read-topic-file", "manager:get-run",
    "manager:plugin-invoke", "desk:request", "manager:list-runs"];
  const show = async suffix => {
    await sleep(180);
    await capture(win, basePng, suffix);
  };
  const timings = [];
  try {
    // The test window overrides the channels only during the empty, collapsed and picker states.
    for (const channel of monitored) ipc.handle(channel, () => {
      calls.push(channel);
      return {};
    });
    await openSmokeTopic(win, firstId);
    await wait(closed);
    await show("-closed");
    for (let i = 0; i < 3; i++) {
      timings.push(await run(`(async () => {
        const t = performance.now();
        document.querySelector("${closed}").click();
        await new Promise(requestAnimationFrame);
        const box = document.querySelector(".srp-search");
        if (!box || document.activeElement !== box || !box.getClientRects().length) throw Error("选择页未就绪");
        return Math.round(performance.now() - t);
      })()`));
      if (i === 0) await show("");
      await click("[data-testid=session-pane-toggle]");
      await wait(closed);
    }
    if (calls.length) throw Error("选择前读取了面板内容或计数 " + calls);
  } finally {
    for (const channel of monitored) ipc.removeHandler(channel);
  }
  const workspaceTabs = await run("(" + checkWorkspaceTabs.toString() + ")(" + workspaceScript + ")");
  await click(closed);
  await wait(launcher);
  const [width, height] = win.getSize();
  win.setSize(1130, 780);
  await sleep(180);
  await wait(".srp-search");
  await run(`(() => {
    const grid = document.querySelector(".srp-launch-grid");
    if (getComputedStyle(grid).gridTemplateColumns.split(" ").length !== 2) throw Error("窄栏入口未换行");
    const box = document.querySelector(".srp-search");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, "run");
    box.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
  await wait("[data-testid=srp-open-tasks]:only-child");
  await run('document.querySelector(".srp-search").dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",bubbles:true}))');
  await wait("[data-testid=srp-tab-tasks].is-active");
  win.setSize(width, height);
  await click("[data-testid=srp-maximize]");
  await wait("[data-testid=srp-maximize][aria-pressed=true]");
  await click("[data-testid=session-pane-toggle]");
  await wait(closed);
  await follow("README.md");
  await wait("[data-testid=srp-tab-files].is-active");
  await wait('[data-editor-path="README.md"]');
  await click("[data-testid=srp-split-toggle]");
  await wait("[data-testid=srp-pane-bottom] [data-pane-page=tasks]");
  await wait("[data-testid=srp-maximize][aria-pressed=false]");
  await wait("[data-file-mode=edit]");
  await show("-split");
  await click("[data-file-mode=edit]");
  await run(workspaceScript + '.wait(".db-files .cm-content").then(el => el.focus())');
  await win.webContents.insertText("本会话草稿");
  const dirty = '[data-editor-path="README.md"][data-dirty=true]';
  await wait(dirty);
  if (await run('!!document.querySelector(".srp-tabs .srp-tab-dot, .srp-tabs .srp-tab-badge")'))
    throw Error("工作区标签不应显示状态圆点或计数");
  await childAndBack();
  await wait(dirty);
  await wait("[data-testid=srp-pane-bottom] [data-pane-page=tasks]");
  // Existing chats share the switch, but each must display its own tabs.
  await click(child);
  await wait("[data-testid=srp-tab-terminal].is-active");
  await show("-child");
  await click(expanded);
  await click(home);
  await wait(home + "[aria-current=true]");
  await wait(closed);
  await click(child);
  await wait(child + "[aria-current=true]");
  await wait(closed);
  await click(closed);
  await wait("[data-testid=srp-tab-terminal].is-active");
  const { bot, sessions } = await run("window.dashbear.chat.listBotSessions(" + JSON.stringify(firstId) + ")");
  const sub = sessions.find(s => s.role === "subchat" && !s.archived);
  await follow("dashbear://session/" + encodeURIComponent(bot.homeChatId));
  await wait(home + "[aria-current=true]");
  await wait(dirty);
  await follow("dashbear://session/" + encodeURIComponent(sub.sessionId));
  await wait(child + "[aria-current=true]");
  await wait("[data-testid=srp-tab-terminal].is-active");
  await click("[data-testid=nav-history-back]:enabled");
  await wait(home + "[aria-current=true]");
  await wait(dirty);
  await click("[data-testid=nav-history-forward]:enabled");
  await wait(child + "[aria-current=true]");
  await wait("[data-testid=srp-tab-terminal].is-active");
  await click(home);
  await wait(dirty);
  await wait("[data-testid=srp-pane-bottom] [data-pane-page=tasks]");
  await show("-home");
  const topicButton = id => '[data-topic-tab="' + id + '"] .db-tab-main';
  const switchTopic = async id => {
    await click(topicButton(id));
    await wait(topicButton(id) + "[aria-current=page]");
  };
  await click("[data-testid=all-topics-entry]");
  await openSmokeTopic(win, secondId);
  await wait(topicButton(secondId) + "[aria-current=page]");
  await wait(closed);
  // A is open and B is closed. Switching via the top tabs must preserve both.
  await switchTopic(firstId);
  await wait(expanded);
  await wait("[data-testid=srp-pane-bottom] [data-pane-page=tasks]");
  await wait(dirty);
  await show("-topic-return");
  await switchTopic(secondId);
  await wait(closed);
  await click(closed);
  await wait(launcher);
  await childAndBack();
  await wait(launcher);
  if (await run('!!document.querySelector("[data-testid=srp-tab-files]")')) throw Error("另一课题继承了文件标签");
  await switchTopic(firstId);
  await wait(dirty);
  await click(expanded);
  await wait(closed);
  await switchTopic(secondId);
  await wait(launcher);
  await switchTopic(firstId);
  await wait(closed);
  // Closing a tab ends its lifetime. A newly opened B starts collapsed again.
  await click('[data-testid="topic-tab-close-' + secondId + '"]');
  await click("[data-testid=all-topics-entry]");
  await openSmokeTopic(win, secondId);
  await wait(topicButton(secondId) + "[aria-current=page]");
  await wait(closed);
  await switchTopic(firstId);
  await wait(closed);
  await click(closed);
  await wait("[data-testid=srp-pane-bottom] [data-pane-page=tasks]");
  await wait(dirty);
  await click('.srp-tab-x[aria-label="关闭文件"]');
  await click("[data-testid=srp-new-tab]");
  await wait("[data-testid=srp-open-files] small");
  await click("[data-testid=srp-open-files]");
  await wait(dirty);
  await click("[data-file-save]:enabled");
  await wait('[data-editor-path="README.md"][data-dirty=false]');
  await follow("dashbear://run/" + runId);
  await wait("[data-testid=session-run-detail]");
  await click(".srp-cockpit-tab:nth-child(3)");
  await click("[data-testid=srp-tab-files]");
  await click("[data-testid=srp-tab-board]");
  await wait(".srp-cockpit-tab:nth-child(3).is-active");
  await follow("dashbear://run/" + runId);
  await wait(".srp-cockpit-tab:nth-child(2).is-active");
  await follow("dashbear://report/reports/pane.md");
  await wait("[data-testid=view-reports-reader]");
  // Delay the acknowledgement until after the user has explicitly dismissed the pane.
  let release;
  ipc.handle("manager:validate-link-file", () => new Promise(resolve => { release = resolve; }));
  try {
    await follow("bear.png");
    for (let i = 0; !release && i < 60; i++) await sleep(30);
    if (!release) throw Error("文件定位未开始");
    await click("[data-testid=session-pane-toggle]");
    await wait(closed);
    release(true);
    await sleep(180);
    if (!await run('!!document.querySelector("' + closed + '")')) throw Error("迟到的文件定位重开了右栏");
    if (await run('!!document.querySelector("[data-testid=session-pane-toggle] .bc-pane-pin-dot")'))
      throw Error("有活跃任务时收起右栏不应显示提示圆点");
  } finally {
    ipc.removeHandler("manager:validate-link-file");
  }
  await click(closed);
  await wait("[data-testid=srp-tab-reports].is-active");
  const ready = new Promise(resolve => win.webContents.once("did-finish-load", resolve));
  win.webContents.reload();
  await ready;
  await wait(closed);
  await click(closed);
  await wait("[data-testid=srp-tab-reports].is-active");
  await wait("[data-testid=srp-tab-files]");
  // Exercise the same view URLs the model receives. A link may reveal a tab,
  // but must not implicitly create a comparison or displace the conversation.
  const sizes = [];
  const original = win.getSize();
  const split = "[data-testid=srp-split-toggle][aria-pressed=true]";
  if (await run(workspaceScript + ".visible(" + JSON.stringify(split) + ") != null")) await click(split);
  for (const width of [1920, 1366]) {
    win.setSize(width, original[1]);
    await sleep(180);
    for (const view of ["overview", "tasks", "git", "files", "terminal", "reports"]) {
      await follow("dashbear://view/" + view + "?topic=" + firstId);
      await wait("[data-testid=srp-tab-" + (view === "overview" ? "board" : view) + "].is-active");
      await sleep(160);
      const metrics = await run("(" + function measurePane() {
        const pane = [...document.querySelectorAll(".srp")].find(el => el.clientWidth);
        const host = pane.parentElement;
        const scroll = [...pane.querySelectorAll("*")].filter(el => el.clientWidth &&
          el.scrollWidth > el.clientWidth + 2 && ["auto", "scroll"].includes(getComputedStyle(el).overflowX));
        return { available: host.clientWidth, chat: host.querySelector(".bc-main").clientWidth,
          width: pane.clientWidth, overflow: pane.scrollWidth - pane.clientWidth,
          horizontal: scroll.map(el => el.className), lower: !!pane.querySelector("[data-testid=srp-pane-bottom]") };
      }.toString() + ")()");
      sizes.push({ view, ...metrics });
      if (metrics.lower || metrics.chat < 300 || metrics.overflow > 1)
        throw Error("右栏直达后尺寸或分栏异常 " + JSON.stringify(sizes.at(-1)));
    }
  }
  const floating = await checkFloatingSession({ run, wait, click, show, sizes });
  win.setSize(...original);
  for (const tab of ["terminal", "git"]) await click(".srp-tab-unit:has([data-testid=srp-tab-" + tab + "]) .srp-tab-x");
  return { workspaceTabs, sizes, floating, restore: true, chatSwitch: true, topicSwitch: true, calls, timings, lateLinkIgnored: true, draft: true, links: true, reload: true };
}

async function checkFloatingSession({ run, wait, click, show, sizes }) {
  const assert = require("node:assert/strict");
  for (const { available, width } of sizes) {
    assert.equal(width, Math.min(Math.round(available * 2 / 3), available - 325));
  }
  const width = () => run('document.querySelector(".srp").clientWidth');
  const divider = key => run('document.querySelector(".srp-resize").dispatchEvent(new KeyboardEvent("keydown", { key:' +
    JSON.stringify(key) + ', bubbles:true, cancelable:true }))');
  const normal = await width();
  await divider("ArrowRight");
  await sleep(80);
  const adjusted = await width();
  assert.equal(adjusted, normal - 32);
  await click("[data-testid=srp-new-tab]");
  await wait("[data-testid=srp-launcher]");
  assert.equal(await width(), adjusted);
  await click("[data-testid=srp-tab-files]");
  await wait("[data-testid=srp-tab-files].is-active");
  await click("[data-testid=srp-split-toggle]");
  await wait("[data-testid=srp-pane-bottom]");
  assert.equal(await width(), adjusted);
  await click("[data-testid=srp-split-toggle]");
  await click("[data-testid=srp-tab-reports]");
  await wait("[data-testid=srp-tab-reports].is-active");
  assert.equal(await width(), adjusted);
  const mode = name => wait('[data-floating-chat="' + name + '"]');
  const input = ".bc-main .bc-box > textarea";
  await wait(input);
  const noLocationRow = async () => assert(await run('!document.querySelector(".bc-main .bc-pane-location")'));
  await noLocationRow();
  await run('window.smokeField=document.querySelector(' + JSON.stringify(input) + '); true');
  await click("[data-testid=srp-maximize]");
  await mode("input");
  const hit = () => run('(' + function checkHit() {
    const rect = window.smokeField.getBoundingClientRect();
    const card = window.smokeField.closest(".bc-composer-area").getBoundingClientRect();
    const center = card.left + card.width / 2;
    const pane = document.querySelector(".srp").getBoundingClientRect();
    const target = document.elementFromPoint(center, card.top - 54);
    return { text: document.elementFromPoint(rect.left + 12, rect.top + 10) === window.smokeField,
      page: !!target?.closest(".srp"), centered: Math.abs(center - pane.left - pane.width / 2) < 1 };
  }.toString() + ')()');
  await noLocationRow();
  assert(await run('window.smokeField.getBoundingClientRect().right <= document.querySelector(".bc-float-controls").getBoundingClientRect().left'));
  await show("-input");
  assert.deepEqual(await hit(), { text:true, page:true, centered:true });
  await run('window.smokeField.dispatchEvent(new PointerEvent("pointerdown",{pointerType:"mouse",bubbles:true}));window.smokeField.focus()');
  await mode("history");
  const setText = value => run('Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(window.smokeField,' +
    JSON.stringify(value) + '); window.smokeField.dispatchEvent(new Event("input",{bubbles:true}))');
  // Only the isolated chat worker can answer this fixture.
  assert.equal(process.env.DASHBEAR_CHAT_FIXTURE, "1");
  await setText("请核对这份报告中的实验分组。");
  await click(".bc-main .bc-send:not(:disabled)");
  await wait(".bc-feed .bc-message[data-user=false], .bc-feed .bc-message:not([data-user=true])");
  for (let i = 0; i < 100 && !await run('document.querySelector(".bc-feed").innerText.includes("采集条件分成两批")'); i++) await sleep(40);
  assert(await run('document.querySelector(".bc-feed").innerText.includes("采集条件分成两批")'));
  await setText("这份材料里有哪些关键结论？");
  await noLocationRow();
  await show("-history");
  assert.deepEqual(await hit(), { text:true, page:false, centered:true });
  const moveToReading = type => run('document.querySelector(".srp").dispatchEvent(new PointerEvent(' +
    JSON.stringify(type) + ',{pointerType:"mouse"}))');
  await moveToReading("pointerenter");
  await moveToReading("pointerleave");
  await sleep(440);
  await mode("history");
  await moveToReading("pointerenter");
  await mode("input");
  await click("[data-testid=floating-history]");
  await mode("history");
  await click("[data-testid=floating-history]");
  await mode("input");
  await click("[data-testid=floating-minimize]");
  await mode("mini");
  await show("-mini");
  assert.equal(await run('getComputedStyle(window.smokeField).visibility'), "hidden");
  // The session lives in a portal under the sidebar. Peeking must not
  // remount it or change the width of the underlying maximized page.
  await click("[data-testid=toggle-sidebar-btn]");
  await wait("[data-testid=sidebar-hover-edge]");
  await sleep(220);
  const edgeWidth = await width();
  const edge = type => run('document.querySelector("[data-testid=sidebar]").dispatchEvent(new PointerEvent(' +
    JSON.stringify(type) + ',{pointerType:"mouse"}))');
  assert(await run('document.elementFromPoint(5, 200)?.matches("[data-testid=sidebar-hover-edge]")'));
  await edge("pointerenter");
  await edge("pointerleave");
  await sleep(300);
  assert(!await run('!!document.querySelector(".db-sidebar[data-floating]")'));
  await edge("pointerenter");
  await wait(".db-sidebar[data-floating] .bc-home");
  await show("-sidebar");
  assert.equal(await width(), edgeWidth);
  assert(await run('!!document.elementFromPoint(40, 180)?.closest(".db-sidebar[data-floating]")'));
  await edge("pointerleave");
  await wait("[data-testid=sidebar-hover-edge]");
  assert.equal(await width(), edgeWidth);
  await edge("pointerenter");
  await click("[data-testid=sidebar-pin]");
  await wait(".db-sidebar:not([data-floating]):not(.is-collapsed) .bc-home");
  await sleep(210);
  assert(await width() < edgeWidth);
  await mode("mini");
  await click("[data-testid=floating-restore]");
  await mode("history");
  assert(await run("document.activeElement === window.smokeField"));
  await click(".bc-main .bc-model");
  await wait(".bc-popup");
  await run('document.querySelector(".bc-main .bc-model").click()');
  await run('document.querySelector(".srp").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
  await mode("input");
  await click("[data-testid=floating-history]");
  await mode("history");
  await click("[data-testid=srp-maximize]");
  await wait("[data-testid=srp-maximize][aria-pressed=false]");
  assert.equal(await width(), adjusted);
  assert(await run('window.smokeField === document.querySelector(".bc-main .bc-box > textarea") && window.smokeField.value === "这份材料里有哪些关键结论？"'));
  await setText("");
  await run("delete window.smokeField");
  await divider("Home");
  await sleep(100);
  assert.equal(await width(), normal);
  return { normal, adjusted, restored: true, sameComposer: true, edgeWidth, pageReachable: true, sentWithLocation: true };
}

async function checkReading(action) {
  const sleep = () => new Promise(r => setTimeout(r, 40));
  const wait = async selector => {
    for (let n = 0; n < 90; n++) {
      const el = [...document.querySelectorAll(selector)].find(e => e.getClientRects().length);
      if (el) return el;
      await sleep();
    }
    throw Error("Reading smoke missing " + selector + " " + document.body.innerText.slice(-230));
  };
  if (action === "creating") {
    (await wait('.wb-chat[title="接续验证"]')).click();
    await wait('.wb-title strong[title="接续验证"]');
    await wait('.wb-more:enabled');
    (await wait(".wb-add")).click();
    const button = await wait('.wb-pop [data-create="claude"]');
    const start = performance.now();
    button.click();
    button.click();
    await new Promise(requestAnimationFrame);
    const prompt = document.querySelector(".wb-nav .wb-launch");
    if (!prompt?.textContent.includes("Claude Code") || !document.querySelector(".wb-add:disabled"))
      throw Error("Missing first frame feedback");
    const feedbackMs = Math.round(performance.now() - start);
    await wait(".wb-history .wb-launch");
    const input = await wait('.wb-composer textarea');
    const draftMs = Math.round(performance.now() - start);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "先核对一下实验设置");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await sleep();
    await wait(".wb-send:disabled");
    return {feedbackMs,draftMs};
  }
  if (action === "leaveCreating") {
    (await wait('.wb-chat[title="接续验证"]:enabled')).click();
    await wait('.wb-title strong[title="接续验证"]');
    return !!document.querySelector(".wb-add:disabled");
  }
  if (action === "created") {
    await wait(".wb-add:enabled");
    if (!document.querySelector('.wb-title strong[title="接续验证"]')) throw Error("Stole selection");
    (await wait('.wb-chat[title="新会话测试"]')).click();
    await wait(".wb-send:enabled");
    (await wait(".wb-add")).click();
    (await wait('.wb-pop [data-create="codex"]')).click();
    const notice = await wait('.wb-page .wb-layout > [role=status]');
    return notice.textContent.includes("模拟创建失败") && document.querySelector(".wb-add:enabled") !== null &&
      document.querySelector(".wb-composer textarea").value === "先核对一下实验设置";
  }
  if (action === "report" || action === "pdf") {
    const el = await wait(action === "report" ? ".db-prose h1" : "[data-testid=topic-file-preview] .textLayer span");
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    el.dispatchEvent(new PointerEvent("pointerup", {bubbles:true, button:0}));
    if (action === "report") return;
    (await wait(".ld-picker button:last-child:enabled")).click();
    await wait('[data-nav-module=sessions][aria-current=true][data-pending-annotations="2"]');
    (await wait('.ld-batch .ld-count[aria-expanded=false]')).click();
    await wait(".ld-batch .ld-note + .ld-note");
    return;
  }
  if (action === "save") {
    (await wait(".ld-picker button:enabled")).click();
    const input = await wait(".ld-editor textarea[aria-label=批注内容]");
    const newline = new KeyboardEvent("keydown",{key:"Enter",shiftKey:true,bubbles:true,cancelable:true});
    if (!input.dispatchEvent(newline)) throw Error("Shift+Enter blocked");
    await sleep();
    if (!input.isConnected) throw Error("Shift+Enter saved the note");
    return;
  }
  if (action === "enter") {
    const input = await wait(".ld-editor textarea[aria-label=批注内容]");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input,"请比较两处论据。");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await sleep();
    input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));
    await wait('[data-nav-module=sessions][data-pending-annotations="1"]');
    return;
  }
  const openTerminal = async () => {
    (await wait('[aria-label="更多会话操作"]')).click();
    (await wait(".bc-legacy")).click();
    await wait(".wb-composer");
    if (document.querySelector(".ld-batch,.ld-ball,.ld-panel,.ld-flag")) throw Error("Unexpected terminal annotation controls");
  };
  const quote = async (selector, total) => {
    const el = await wait(selector);
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    el.dispatchEvent(new PointerEvent("pointerup", {bubbles:true,button:0}));
    (await wait(".ld-picker button:enabled")).click();
    (await wait(".ld-editor [type=submit]")).click();
    await wait('[data-nav-module=sessions][data-pending-annotations="' + total + '"]');
  };
  const openFile = async name => {
    (await wait(".wb-file-button")).click();
    (await wait('.wb-files [data-topic-file="课题资料"]')).click();
    (await wait('.wb-files [data-topic-file="课题资料/' + name + '"]')).click();
  };
  const choose = async n => {
    const title = n === 1 ? "梳理近期研究方向" : "核对报告与实验设置";
    (await wait('.wb-page-row .wb-chat[title="' + title + '"]')).click();
    await wait('[data-reply-source^="' + title + '"] [data-annotation-reply]');
  };
  if (action === "side") {
    (await wait("[data-nav-module=sessions]")).click();
    await wait("[data-nav-module=sessions][aria-current=true]");
    await openTerminal();
    await choose(2);
    await quote(".wb-history [data-annotation-reply]", 3);
    await choose(1);
    await quote(".wb-history [data-annotation-reply]", 4);
    const start = performance.now();
    await openFile("说明.md");
    await wait(".wb-files .db-prose h1");
    const firstMs = performance.now() - start;
    await quote(".wb-files .db-prose h1", 5);
    if (document.querySelector(".wb-files [data-file-save],.ld-ball,.ld-panel")) throw Error("Unexpected editor or overlay");
    const reader = await wait(".wb-files .db-reader-main");
    reader.scrollTop = 144;
    await sleep();
    await choose(2);
    if (document.querySelector(".wb-files")) throw Error("Shared session files");
    await openFile("样例.pdf");
    (await wait('.wb-files button[title="下一页"]:enabled')).click();
    await wait('.wb-files .db-pdf-tools input[value="2"]');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await quote('.wb-files [data-pdf-page="2"] .textLayer span', 6);
    const switched = performance.now();
    await choose(1);
    const restored = await wait(".wb-files .db-reader-main");
    const switchMs = performance.now() - switched;
    const independent = restored.scrollTop > 100 && !!restored.querySelector(".db-prose");
    restored.scrollTop = 0;
    await sleep();
    return { firstMs, switchMs, independent };
  }
  if (action === "reviewFiles") {
    await choose(2);
    await wait('.wb-files [data-pdf-page="2"] .textLayer span');
    if (document.querySelector(".wb-files .db-pdf-tools input")?.value !== "2") throw Error("会话未恢复 PDF 页码");
    (await wait("[data-return-bot]")).click();
    (await wait('.ld-batch .ld-count[aria-expanded=false]')).click();
    await wait(".ld-batch .ld-note:nth-child(6)");
    const batch = document.querySelector(".ld-batch");
    const sources = [...batch.querySelectorAll(".ld-reference")].map(el => el.title);
    const quotes = ["梳理近期研究方向 · AI 回复", "核对报告与实验设置 · AI 回复",
      "课题资料/说明.md", "课题资料/样例.pdf · 第 2 页"].every(label => sources.some(s => s.includes(label)));
    const documents = batch.innerText.includes("请比较两处论据。") && sources.some(s => s.includes("modular-kernels.md"))
      && sources.some(s => s.includes("示例.pdf · 第 1 页")) && batch.innerText.includes("DashBear Desktop Smoke");
    return { quotes, documents, count: sources.length };
  }
  if (action === "origin") {
    (await wait(".ld-batch .ld-note .ld-reference")).click();
    for (let n=0; n<100; n++) {
      if (getSelection()?.toString().includes("模块化科研内核领域简报") &&
          document.querySelector('[data-testid=topic-file-preview][data-document-path$="modular-kernels.md"]')) return true;
      await sleep();
    }
    return false;
  }
  if (action === "activity") {
    (await wait(".wb-activity > button[aria-expanded=false]")).click();
    (await wait(".wb-action-toggle[aria-expanded=false]")).click();
    (await wait(".wb-actions .wb-action:nth-child(2) summary")).click();
    (await wait(".wb-steps > .wb-action summary")).click();
    await wait(".wb-action-detail pre");
    await new Promise(r => setTimeout(r,220));
    return document.querySelectorAll(".wb-action[open]").length === 2;
  }
  if (action === "workspace") {
    await wait(".wb-toolbar .wb-file-button");
    document.querySelector(".wb-file-button[aria-expanded=true]")?.click();
    await wait(".wb-activity > button[aria-expanded=false]");
    await new Promise(r => setTimeout(r,300));
    const icons = [...document.querySelectorAll(".wb-tool-label img")];
    const active = document.querySelector(".wb-page-row.is-selected");
    const menu = await wait(".wb-page-row.is-selected .wb-more");
    menu.click();
    (await wait(".wb-pop button")).click();
    const input = await wait('input[aria-label="会话名称"]');
    const alias = "临时阅读笔记与实验设置".repeat(5);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, alias);
    input.dispatchEvent(new Event("input", {bubbles:true}));
    await sleep();
    input.form.requestSubmit();
    await sleep();
    const title = active?.querySelector(".wb-chat span");
    const renamed = title?.textContent === alias && title.scrollWidth > title.clientWidth &&
      getComputedStyle(title).textOverflow === "ellipsis" && active.scrollWidth <= active.clientWidth;
    menu.click();
    await wait(".wb-pop button");
    const follow = [...document.querySelectorAll(".wb-pop button")].find(b => b.textContent === "跟随原会话名称");
    follow?.click();
    await sleep();
    return renamed && !!follow && !document.querySelector(".ld-panel,.ld-ball,.wb-files") &&
      icons.map(i=>i.dataset.kind).join() === "codex,claude" && icons.every(i=>i.naturalWidth > 0) &&
      active?.querySelector(".wb-chat")?.textContent.includes("核对报告与实验设置") &&
      !document.querySelector(".wb-chat img,.wb-chat svg") &&
      document.querySelector(".wb-history").scrollWidth <= document.querySelector(".wb-history").clientWidth;
  }
  if (action === "backToFiles") {
    await wait("[data-testid=srp-tab-files].is-active");
    return;
  }
  if (action === "limit") {
    await wait(".wb-rate-options button:nth-child(3)");
    await new Promise(r => setTimeout(r,200));
    return document.querySelector(".wb-rate-options").textContent.includes("gpt-6-luna");
  }
  if (action === "echo" || action === "failedEcho") {
    await wait(action === "echo" ? ".wb-history .ld-sent" : ".wb-agent-alert");
    const thread = document.querySelector(".wb-history");
    return thread.querySelectorAll(".wb-message").length === 1 &&
      thread.querySelector(".ld-sent summary")?.textContent.includes("1 条批注") &&
      thread.querySelector(".wb-message.user .wb-body")?.innerText === "请重新梳理研究方向。" &&
      !thread.querySelector(".wb-earlier, [data-annotation-reply]") &&
      !/以下是阅读批注|## 批注|来源：|补充要求/.test(thread.innerText);
  }
  if (action === "models") {
    (await wait(".wb-composer .wb-model-picker:enabled")).click();
    await wait(".wb-model-menu [data-model=beta]");
    await new Promise(r=>setTimeout(r,175));
    const menu = document.querySelector(".wb-model-menu");
    const r = menu.getBoundingClientRect();
    return menu.querySelector('[aria-checked=true]')?.textContent==="GPT-6.3 Astra" &&
      document.activeElement?.type==="search" && menu.textContent.includes("beta") && r.top>0 && r.bottom<=innerHeight;
  }
  if (action === "modelChoice") {
    const search=await wait(".wb-model-search input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(search,"BeTa");
    search.dispatchEvent(new Event("input",{bubbles:true}));
    await sleep();
    if (document.querySelectorAll(".wb-model-list button").length!==1) throw Error("Model filtering failed");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(search,"mini max");
    search.dispatchEvent(new Event("input",{bubbles:true}));
    await wait('[data-model="MiniMax-M4"]');
    return document.querySelectorAll(".wb-model-list button").length===1;
  }
  if (action === "selectMiniMax") {
    (await wait('[data-model="MiniMax-M4"]')).click();
    await wait(".wb-resume .primary:enabled");
    const select = document.querySelectorAll(".wb-resume select");
    const ok = select[0].value==="test-minimax" && select[1].value==="MiniMax-M4";
    document.querySelector('.wb-resume button[type="button"]').click();
    await sleep();
    return ok;
  }
  if (action === "selectBeta") {
    (await wait(".wb-composer .wb-model-picker:enabled")).click();
    (await wait('[data-model=beta]')).click();
    await wait(".wb-resume .primary:enabled");
    const select = document.querySelectorAll(".wb-resume select");
    const ok = select[0].value==="test-provider" && select[1].value==="beta";
    document.querySelector('.wb-resume button[type="button"]').click();
    await sleep();
    return ok;
  }
  if (action === "permissions") {
    (await wait(".wb-permission:enabled")).click();
    const selected=await wait(".wb-permission-menu [aria-checked=true]");
    await new Promise(r=>setTimeout(r,175));
    return selected.getBoundingClientRect().height<80 && selected.textContent.includes("按需审批") && document.querySelectorAll(".wb-permission-menu button").length===4;
  }
  if (action === "closePermissions") {
    (await wait(".wb-permission-menu [aria-checked=true]")).click();
    await sleep();
    return;
  }
  if (action === "effort") {
    const input=await wait(".wb-effort-track input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"3");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await new Promise(r=>setTimeout(r,175));
    const width = input.getBoundingClientRect().width - input.parentElement.getBoundingClientRect().width;
    return Math.abs(width-26)<1 && input.getAttribute("aria-valuetext")==="高" && document.querySelector(".wb-effort-title span").textContent==="GPT-6.3 Astra";
  }
  if (action === "hooks") {
    const title = await wait(".wb-choice-title");
    const buttons = document.querySelectorAll(".wb-choice");
    if (buttons.length!==3 || !title.textContent.includes("审查")) return false;
    buttons[1].click();
    await wait(".wb-hook-confirm");
    document.querySelector(".wb-hook-confirm button").click();
    await sleep();
    return !document.querySelector(".wb-hook-confirm") &&
      document.querySelector(".wb-choice-panel").innerText.includes("沙箱外");
  }
  if (action === "recover") {
    const input = await wait(".wb-composer textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "保留我的草稿");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    (await wait(".wb-agent-alert .primary")).click();
    const option = await wait('.wb-resume select:has(option[value="test-provider"])');
    option.value = "test-provider";
    option.dispatchEvent(new Event("change", { bubbles:true }));
    const model = await wait('.wb-resume select:has(option[value="beta"])');
    model.value = "beta";
    model.dispatchEvent(new Event("change", { bubbles:true }));
    await sleep();
    return document.querySelector(".wb-resume").textContent.includes("会话历史发给 示例服务");
  }
  if (action === "recovered") {
    (await wait(".wb-resume .primary:enabled")).click();
    await wait(".wb-title strong[title=接续验证]");
    return document.querySelector(".wb-composer textarea")?.value === "保留我的草稿" &&
      !document.querySelector(".wb-resume");
  }
  if (action === "archives") {
    const button = await wait(".wb-nav-head .wb-archive-button");
    button.click();
    await wait(".wb-archive-entry");
    await new Promise(r=>setTimeout(r,185));
    return !document.querySelector(".wb-nav .wb-archived,.wb-nav [data-archived=true]") &&
      document.querySelector(".wb-archive-entry button")?.textContent.includes("梳理近期研究方向");
  }
  if (action === "claudeDetails") {
    (await wait('.wb-chat[title="核对报告与实验设置"]')).click();
    await wait('.wb-model-picker[title="切换模型 · MiniMax-M4"]');
    await wait(".wb-message.user");
    (await wait('.wb-activity > button[aria-expanded=false]')).click();
    (await wait('.wb-action-toggle[aria-expanded=false]')).click();
    (await wait(".wb-action:nth-child(4) summary")).click();
    await new Promise(r=>setTimeout(r,200));
    const pane=document.querySelector(".wb-history");
    const labels=[...pane.querySelectorAll(".wb-action-name")].map(n=>n.innerText);
    return labels.join() === "查找工具,查找工具,查找工具,读取科研指引" &&
      pane.querySelectorAll(".wb-activity").length===1 && pane.innerText.includes("11 秒") &&
      pane.innerText.includes("分类") && pane.innerText.includes("bootstrap") &&
      !/private-argument|当前记录只提供/.test(pane.innerText) &&
      pane.scrollWidth<=pane.clientWidth && document.querySelector(".wb-model-picker span").innerText==="MiniMax-M4";
  }
  if (action === "hookNotice") {
    for (let n = 0; n < 90 && !document.querySelector(".wb-history")?.innerText.includes("Hooks 待复核"); n++)
      await sleep();
    const toggle = await wait('.wb-activity[data-live=false] > button[aria-expanded=false]');
    if (!toggle.innerText.includes("Hooks 待复核")) return false;
    await new Promise(r=>setTimeout(r,185));
    if (document.querySelector(".wb-earlier") || !document.querySelector(".wb-history").innerText.includes("上一轮的研究记录还在")) return false;
    (await wait('.wb-chat[title="梳理近期研究方向"]')).click();
    await wait('.wb-title strong[title="梳理近期研究方向"]');
    await new Promise(r => setTimeout(r,470));
    if (document.querySelector(".wb-history").innerText.includes("旧窗口延迟返回")) return false;
    (await wait('.wb-chat[title="接续验证"]')).click();
    await wait('.wb-title strong[title="接续验证"]');
    const pane = await wait(".wb-history");
    for (let n=0; n<50 && !pane.innerText.includes("已核对分叉前"); n++) await sleep();
    if (pane.scrollHeight - pane.scrollTop - pane.clientHeight > 3 || pane.querySelector(".wb-earlier")) return false;
    pane.scrollTop=120;
    const anchor = pane.querySelectorAll(".wb-message")[3];
    if (!anchor) return false;
    const y = anchor.getBoundingClientRect().top;
    for (let n=0;n<8;n++) pane.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-20}));
    for (let n=0; n<50 && !pane.innerText.includes("实验记录 0"); n++) await sleep();
    if (!anchor.isConnected || Math.abs(anchor.getBoundingClientRect().top-y)>2 ||
        pane.querySelectorAll(".wb-message").length!==84 || !pane.innerText.includes("实验记录 0")) return false;
    pane.scrollTop=0;
    await sleep();
    pane.scrollTop=pane.scrollHeight;
    await sleep();
    (await wait(".wb-activity > button")).click();
    (await wait(".wb-action summary")).click();
    await sleep();
    const thread = document.querySelector(".wb-history").innerText;
    return thread.includes("已核对分叉前的实验设置") && thread.includes("上一轮的研究记录还在") &&
      thread.includes("2 次未执行") && thread.includes("核对变更") && !thread.includes("Hook failed");
  }
  if (action === "restoreArchived") {
    const order=()=>[...document.querySelectorAll(".wb-nav .wb-tool-label img")].map(el=>el.dataset.kind).join();
    (await wait(".wb-archive-entry button:last-child")).click();
    (await wait(".wb-pop:not(.wb-archive-menu) > button[data-keep]")).click();
    (await wait(".wb-archive-entry button:first-child")).click();
    await wait('.wb-title strong[title="梳理近期研究方向"]');
    const first=()=>document.querySelector(".wb-nav .wb-chat span")?.textContent;
    await sleep();
    if (first()!=="梳理近期研究方向" || document.querySelector(".wb-archive-button") || order()!=="codex,claude") return false;
    (await wait('.wb-chat[title="接续验证"]')).click();
    await wait('.wb-title strong[title="接续验证"]');
    await sleep();
    return first()==="接续验证" && order()==="codex,claude" && !document.querySelector(".wb-archive-menu");
  }
  if (action === "guidedRate") {
    (await wait(".wb-tool-group .wb-chat")).click();
    (await wait(".wb-history .wb-muted button")).click();
    await wait(".wb-console .xterm");
    await wait(".wb-rate-options button:nth-child(3)");
    const thread = document.querySelector(".wb-history");
    return !document.querySelector(".wb-console") && thread.innerText.includes("已核对实验设置") &&
      thread.innerText.includes("继续使用当前模型，以后不再提醒");
  }
  if (action === "manualRate") {
    (await wait(".wb-toolbar .wb-tabs button:last-child")).click();
    await wait(".wb-rate-hint button");
    return !!document.querySelector(".wb-console .xterm");
  }
  if (action === "returnRate") {
    (await wait(".wb-rate-hint button")).click();
    await wait(".wb-rate-options button:nth-child(3)");
    return !document.querySelector(".wb-console");
  }
  if (action === "submit") {
    await openTerminal();
    (await wait('.wb-chat[title="核对报告与实验设置"]')).click();
    await wait('.wb-title strong[title="核对报告与实验设置"]');
    document.querySelector(".wb-file-button[aria-expanded=true]")?.click();
    const compose = await wait(".wb-composer textarea");
    const text = "核对报告中的实验设置。";
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(compose, text);
    compose.dispatchEvent(new Event("input",{bubbles:true}));
    (await wait(".wb-send:enabled")).click();
    await wait(".wb-layout [role=alert]");
    if (compose.value !== text) throw Error("发送失败后丢失终端草稿");
    (await wait(".wb-send:enabled")).click();
    await wait(".wb-activity");
    await wait('[data-nav-module=sessions][data-pending-annotations="6"]');
    return text;
  }
  throw Error("Unknown reading check: " + action);
}

async function capture(mainWindow, basePng, suffix = "") {
  const target = suffix ? basePng.replace(/\.png$/i, `${suffix}.png`) : basePng;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const page = await mainWindow.webContents.capturePage();
  await fs.writeFile(target, page.toPNG());
  const picker = ["-minimax","-archives","-models","-permissions","-effort"].includes(suffix);
  if (suffix==="-tool-order" || suffix==="-archives") {
    const rect=await mainWindow.webContents.executeJavaScript(`(() => {
      const a=document.querySelector(".wb-nav").getBoundingClientRect();
      const b=document.querySelector(".wb-archive-menu")?.getBoundingClientRect() ?? a;
      const x=Math.max(0,Math.floor(Math.min(a.x,b.x))-12), y=Math.max(0,Math.floor(Math.min(a.y,b.y))-15);
      return {x,y,width:Math.ceil(Math.max(a.right,b.right)-x)+16,height:Math.min(innerHeight-y, Math.ceil(Math.max(a.bottom,b.bottom)-y)+18)};
    })()`);
    await fs.writeFile(target.replace(".png","-sidebar.png"),page.crop(rect).toPNG());
  }
  if (picker || ["-inline-comment","-workspace-steps","-rate-menu"].includes(suffix)) {
    const selector = picker ? ".wb-session-picker" : suffix === "-inline-comment" ? ".ld-editor" : ".wb-history";
    const rect = await mainWindow.webContents.executeJavaScript(`(() => {
      const r = document.querySelector("${selector}").getBoundingClientRect();
      const x = Math.max(0, Math.floor(r.x)-14), y = Math.max(0, Math.floor(r.y)-14);
      return { x,y,width:Math.min(innerWidth-x,Math.ceil(r.width)+28),height:Math.min(innerHeight-y,
        Math.ceil(r.height)+ (${picker} || r.height < 200 ? 84 : 28)) };
    })()`);
    await fs.writeFile(target.replace(".png","-detail.png"), page.crop(rect).toPNG());
  }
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
  await click('[data-catalog-tab=cli]', '[data-entry="dashbear run reconcile"]');
  const commands = await evaluate(`document.querySelectorAll('.tc-list [data-entry^="dashbear "]').length`);
  const cliRows = await evaluate("document.querySelectorAll('.tc-list [data-entry]').length - 1");
  const advertised = await evaluate("window.dashbear.listCli().then(r => r.commands.length)");
  const totalCommands = await evaluate("Number(document.querySelector('.tc-total').dataset.count)");
  await click('[data-entry="dashbear run reconcile"]', '.tc article table');
  const reconcile = await evaluate("document.querySelector('.tc article').textContent");
  await capture(win, basePng, "-cli");
  await click('.tc-title .tc-action', '.tc .db-prose h1');
  const reference = await evaluate("document.querySelector('.tc .db-prose').textContent.includes('dryRun')");
  await click('[data-catalog-tab=tools]', '[data-entry="research_get_topic"]');
  await click('[data-catalog-tab=cli]', '[data-entry="dashbear run reconcile"][aria-current=true]');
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
    await click('[data-source=dashbear]', '[data-entry="dashbear run reconcile"][aria-current=true]');
    await click('[data-source=' + JSON.stringify(plugin.executable) + ']',
      '[data-entry=' + JSON.stringify(query) + '][aria-current=true]');
    pluginExample = pluginExample && scoped;
  }
  await click('.tc-toolbar .tc-action', '.tc .db-prose h1');
  const guide = await evaluate("document.querySelector('.tc .db-prose').textContent.includes('dashbear doctor')");
  await capture(win, basePng, "-api");
  return { firstMs, reference, total, coreRows, noProfiles, commands, guide, cliRows, advertised, totalCommands, pluginExample,
    preview: reconcile.includes("--topic-id") && reconcile.includes("--apply") };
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

async function openSmokeTopic(mainWindow, topicId) {
  await mainWindow.webContents.executeJavaScript(`(async () => {
    (document.querySelector('[data-testid=all-topics-entry][aria-current=page]') ??
      [...document.querySelectorAll('.db-topbar button')].find(b => b.textContent?.includes('刷新')))?.click();
    const id = ${JSON.stringify(topicId)};
    for (let i = 0; i < 120; i++) {
      const button = document.querySelector('[data-open-topic="' + id + '"], [data-topic-tab="' + id + '"] .db-tab-main');
      if (button) {
        button.click();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error("桌面测试课题未出现 " + id);
  })()`);
}

// 在渲染进程中逐帧检查，避免起止位置相同却在切换途中推移页签。
async function assertStableTopicBar() {
  const bar = document.querySelector('[data-testid="top-topic-bar"]');
  const home = bar.querySelector('[data-testid="all-topics-entry"]');
  const tabs = [...bar.querySelectorAll('[data-topic-tab] .db-tab-main')];
  if (tabs.length < 2 || home.getAttribute("aria-current") !== "page") {
    throw new Error("顶栏检查需要从全部课题进入两个已打开的课题");
  }
  const geometry = () => JSON.stringify([bar, ...bar.querySelectorAll(
    ".db-brand-left, .db-nav-history button, .db-tab-home, .db-tabstrip, [data-topic-tab], [data-testid=feedback-open], [title=刷新数据]"
  )].map(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height];
  }));
  const initial = geometry();
  for (const target of [tabs[0], tabs[1], home]) {
    target.click();
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      const current = geometry();
      if (current !== initial) throw new Error("课题切换时顶栏发生位移 " + initial + " → " + current);
    } while (performance.now() - start < 200);
    if (target.getAttribute("aria-current") !== "page") throw new Error("课题页签没有激活");
  }
}

async function runDesktopSmoke({
  trayMenu,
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
  // A hidden window needs compositor frames for scroll and resize events.
  let frameTimer;
  if (process.env.DASHBEAR_DESKTOP_SMOKE_HIDDEN === "1") {
    frameTimer = setInterval(()=>void mainWindow.webContents.capturePage({x:0,y:0,width:1,height:1})
      .catch(()=>{}), 40);
  }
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
    if (process.env.DASHBEAR_DESKTOP_SMOKE_RESTART === "1") {
      const { readJson, writeJson } = require("./kernel-runtime.cjs");
      if (configSummary.configPath !== path.resolve(rootA, "../config.json")) throw Error("需要隔离配置");
      const file = path.join(rootA, "before-restart.json");
      const before = await readJson(file);
      const labels = trayMenu.items.map(item => item.label);
      const restart = trayMenu.items.find(item => item.label === "重启 DashBear");
      if (!restart || labels.includes("重启内核")) throw Error("托盘重启入口不符合预期");
      const { pid, state, endpoint } = snapshot().kernel;
      if (!pid || state !== "running") throw Error("测试内核未就绪");
      const update = await mainWindow.webContents.executeJavaScript('window.dashbear.appUpdate("status")');
      const current = { desktop: process.pid, kernel: pid, endpoint, labels,
        packaged: !!update.packaged, version: update.current };
      if (!before) {
        await writeJson(file, current);
        // 调用实际菜单项。第二次点击不得再排入一个重启请求。
        restart.click();
        restart.click();
      } else {
        await writeJson(smokeScreenshot + ".json", { before, after: current });
      }
      return;
    }
    const chatOnly = process.env.DASHBEAR_DESKTOP_SMOKE_CHAT_ONLY === "1";
    const registerTopicA = () => callTool(credentials.endpoint, credentials.token, "research_create_topic", {
      title: chatOnly ? "会话验收课题" : "管理台验收课题 A",
      goal: chatOnly ? "验证主会话、子会话和传统终端导航" : "验证 MiniMax 风格侧栏、纯白画布、多课题保活与文献台集成",
      workspaceRoot: rootA,
      preferences: {},
      idempotencyKey: `smoke-topic-a-${Date.now()}`,
    });
    if (chatOnly) {
      const topicA = await registerTopicA();
      await openSmokeTopic(mainWindow, topicA.topic.id);
      const calls = mockTerminal(topicA.topic.id, mainWindow.webContents.ipc);
      const botAudit = await require("./chat-smoke.cjs").captureBot(mainWindow, smokeScreenshot);
      mainWindow.webContents.ipc.removeHandler("desk:request");
      if (calls.length) throw Error("跨页批注投递到了传统终端");
      await fs.writeFile(`${smokeScreenshot}.json`, JSON.stringify({ botAudit, consoleErrors }, null, 2) + "\n");
      return;
    }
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
    const sample = process.env.DASHBEAR_SMOKE_PDF_SAMPLE;
    await fs.writeFile(path.join(litPaperDir, "paper.pdf"), sample ? await fs.readFile(sample) : MINI_PDF);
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

    const topicA = await registerTopicA();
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
    if (process.env.DASHBEAR_DESKTOP_SMOKE_PANE_ONLY === "1") {
      await fs.mkdir(path.join(rootA, "reports"), { recursive: true });
      await fs.writeFile(path.join(rootA, "reports", "pane.md"), "# 右栏测试报告\n");
      const dataset = path.join(rootA, "data");
      await fs.mkdir(dataset, { recursive: true });
      for (let batch = 0; batch < 16; batch++) {
        await Promise.all(Array.from({ length: 64 }, (_, i) => fs.writeFile(path.join(dataset, batch + "-" + i + ".txt"), "sample")));
      }
      const runIds = new Set([runA.run.id]);
      for (let i = 0; i < 4; i++) {
        const sample = await callTool(credentials.endpoint, credentials.token, "research_create_run", {
          topicId: topicA.topic.id, runType: "explore", title: "对照任务 " + i, goal: "验证任务列表",
          slug: "pane-test-" + i,
          workspaceMode: "none", idempotencyKey: "smoke-pane-" + i,
        });
        runIds.add(sample.run.id);
      }
      if (runIds.size !== 5) throw Error("未创建五个独立的测试任务");
      const audit = await captureWorkspaceTabs(mainWindow, smokeScreenshot, topicA.topic.id, topicB.topic.id, runA.run.id);
      audit.browser = await require("./browser-smoke.cjs")(mainWindow, topicA.topic.id, topicB.topic.id,
        suffix => capture(mainWindow, smokeScreenshot, suffix));
      await fs.writeFile(smokeScreenshot + ".json", JSON.stringify({ ...audit, consoleErrors }, null, 2));
      return;
    }
    await fs.mkdir(path.join(runA.run.directoryPath, "docs"), { recursive: true });
    await fs.writeFile(
      path.join(runA.run.directoryPath, "docs", "design-notes.md"),
      "# 设计笔记\n\n## 隔离方案\n\n任务文件树与文档大纲清晰隔离。\n",
      "utf8",
    );
    await fs.appendFile(path.join(runA.run.directoryPath, "README.md"), "\n\n[设计笔记](docs/design-notes.md)\n\n" + Array.from({ length: 12 }, (_, i) => "## 阅读位置 " + (i + 1) + "\n\n" + "阅读位置测试段落。\n\n".repeat(10)).join(""));
    await fs.appendFile(path.join(runA.run.directoryPath, "docs/design-notes.md"), "\n\n[预览 PDF](示例.pdf)\n\n" + "长报告正文。\n\n".repeat(100));
    await fs.writeFile(path.join(runA.run.directoryPath, "docs/示例.pdf"), MINI_PDF);
    await fs.writeFile(path.join(runA.run.directoryPath, "other.md"), "# 其他文件");
    await fs.mkdir(path.join(runA.run.directoryPath, "evidence"), { recursive: true });
    await Promise.all(Array.from({ length: 120 }, (_, i) =>
      fs.writeFile(path.join(runA.run.directoryPath, "evidence", "result-" + i + ".txt"), String(i))));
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
    await openSmokeTopic(mainWindow, topicA.topic.id);
    await sleep(600);

    const workspaceTabs = await mainWindow.webContents.executeJavaScript(
      "(" + checkWorkspaceTabs.toString() + ")(" + workspaceScript + ")"
    );
    await mainWindow.webContents.executeJavaScript(workspaceTabScript("tasks"));
    await sleep(600);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      const wait = async selector => {
        for (let i=0; i<100; ++i) {
          const node = document.querySelector(selector);
          if (node) return node;
          await new Promise(resolve => setTimeout(resolve,25));
        }
        throw Error("未找到 " + selector);
      };
      const row = await wait('.db-task-parent [data-run-row="${runA.run.id}"]');
      if (document.querySelector('[data-testid=task-detail-pane]')) throw Error("列表上级页不应自动选择任务");
      row.click();
      await wait('[data-testid=report-splitter]');
      const toggle = document.querySelector('.db-task-rail-toggle');
      if (toggle?.offsetWidth) toggle.click();
    })()`);
    await sleep(120);

    // 1. 浅色纯白画布 + 250/250/250 侧栏 + MiniMax 顶部全局导航审计 + 任务视图截图
    await capture(mainWindow, smokeScreenshot, "-tasks");

    const designAudit = await mainWindow.webContents.executeJavaScript(`(() => {
      const mainStyle = getComputedStyle(document.querySelector('.db-main'));
      const sideStyle = getComputedStyle(document.querySelector('[data-testid="sidebar"]'));
      const globalNavs = [...document.querySelectorAll('[data-nav-global]')].map(el => el.dataset.navGlobal);
      const navModules = [...document.querySelectorAll('[data-nav-module]')].map(el => el.dataset.navModule);
      const prose = document.querySelector('[data-testid="run-file-reader"] .db-prose');
      return {
        mainBgColor: mainStyle.backgroundColor,
        sidebarBgColor: sideStyle.backgroundColor,
        cleanFooter: !document.querySelector('.db-sidebar-footer,[data-testid=kernel-status-pill]') &&
          !document.querySelector('.db-rail').innerText.includes('运行中'),
        rail: document.querySelector('.db-global-nav').getBoundingClientRect().right <=
          document.querySelector('.db-quick-search').getBoundingClientRect().left &&
          [...document.querySelectorAll('.db-global-nav button')].every(b => b.ariaLabel === b.textContent.trim()),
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

    // 在同一阅读页切换报告、普通文件和 PDF。故意延迟 other.md，验证旧响应不会覆盖 JSON。
    const { readRunDocument } = require("./run-documents.cjs");
    let slowRead = false;
    mainWindow.webContents.ipc.handle("manager:read-run-document", async (_, input) => {
      if (input.runId !== runA.run.id) throw Error("Unexpected task");
      if (input.relativePath === "other.md") {
        slowRead = true;
        await sleep(200);
      }
      return readRunDocument(runA.run.directoryPath, input.relativePath, false);
    });
    const tasksUi = await mainWindow.webContents.executeJavaScript(`(async () => {
      const slot = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      const find = selector => slot.querySelector(selector);
      const wait = async selector => {
        for (let i = 0; i < 100 && !find(selector); i++) await new Promise(r => setTimeout(r, 25));
        if (!find(selector)) throw new Error("未找到 " + selector);
        return find(selector);
      };
      const paint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const unified = !find('[data-task-detail-tab=report]') && find('[data-task-detail-tab=files].is-active')?.textContent.trim() === '文件'
        && slot.querySelectorAll('[data-task-detail-tab]').length === 2;
      const initialPatchLabel = find('[data-task-detail-tab=patches]')?.textContent.trim();
      const reader = () => find('[data-testid=run-file-reader] .db-reader-main');
      reader().scrollTop = 420;
      await paint();
      const grip = () => find('[data-testid=report-splitter]');
      const ratio = () => Number(grip().getAttribute('aria-valuenow'));
      const dragged = ratio();
      const resized = dragged < 50 && dragged >= 20 && find('[data-testid=run-files-tree]').clientHeight <
        find('[data-testid=run-doc-outline]').clientHeight;
      const tabs = slot.querySelectorAll('.db-task-tabs [role=tab]');
      const dualRail = tabs.length === 2 && tabs[0].getAttribute('aria-selected') === 'true' && !find('[data-queue-tab]');
      tabs[1].click();
      await paint();
      if (!find('.db-task-side [data-testid=tasks-list]').clientWidth) throw Error('任务列表未出现在右侧');
      tabs[0].click();
      await paint();
      const remembered = ratio() === dragged;
      grip().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await paint();
      const keyboard = ratio() === dragged + 5;
      grip().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await paint();
      const reset = ratio() === 50;
      const rail = find('[data-testid=run-right-rail]');
      const list = find('[data-testid=run-files-tree]');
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
      const allFiles = !!find('[data-run-tree-file="other.md"]') && !!find('[data-run-tree-file="contract.json"]');
      (await wait('[data-run-folder="docs/专题"]')).click();
      await wait('[data-run-tree-file="docs/专题/验收.md"]');
      (await wait('[data-run-tree-file="docs/design-notes.md"]')).click();
      await wait('[data-rel-href="示例.pdf"]');
      const subDocLoaded = reader().textContent.includes('任务文件树与文档大纲清晰隔离');
      const atTop = reader().scrollTop === 0;
      reader().scrollTop = 210;
      await paint();
      const outlineCount = slot.querySelectorAll('[data-testid=run-doc-outline] button').length;
      const switched = find('[data-testid=run-doc-outline]').textContent.includes('隔离方案') &&
        !!find('[data-run-tree-file="docs/design-notes.md"][aria-current=page]');
      find('.db-task-tabs [aria-label="收起右栏"]').click();
      await paint();
      const folded = !find('[data-testid=run-right-rail]')?.getClientRects().length;
      find('.db-task-rail-toggle').click();
      await paint();
      (await wait('[data-run-tree-file="README.md"]')).click();
      await wait('[data-rel-href="docs/design-notes.md"]');
      positions.restored = reader().scrollTop;
      const restored = near(positions.restored, 420);
      const filter = find('[aria-label="筛选文件"]');
      const search = value => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(filter, value);
        filter.dispatchEvent(new Event("input", { bubbles: true }));
      };
      search("专题/验收");
      await wait('[data-run-tree-file="docs/专题/验收.md"]');
      const filtered = !find('[data-run-tree-file="contract.json"]');
      search("");
      (await wait('[data-run-tree-file="other.md"]')).click();
      await paint();
      (await wait('[data-run-tree-file="contract.json"]')).click();
      await wait('[data-testid=run-file-reader] pre');
      await new Promise(r => setTimeout(r, 250));
      const hasFilesTree = !!find('[data-testid=run-right-rail] [data-run-tree-file="contract.json"][aria-current=page]')
        && !!find('[data-testid=run-file-reader] pre') && !find('[data-testid=run-doc-outline] button');
      find('[data-task-detail-tab=patches]').click();
      await wait('[data-testid=run-patches-pane]');
      find('[data-task-detail-tab=files]').click();
      await wait('[data-testid=run-file-reader] pre');
      (await wait('[data-run-tree-file="README.md"]')).click();
      (await wait('[data-rel-href="docs/design-notes.md"]')).click();
      const link = await wait('[data-rel-href="示例.pdf"]');
      positions.subDoc = reader().scrollTop;
      const scrollIsolated = atTop && restored && near(positions.subDoc, 210);
      link.click();
      const pdf = await wait('.db-run-pdf[data-pdf-src]');
      const pdfRail = !!find('[data-run-tree-file="README.md"]') && !find('[data-testid=run-doc-outline] button');
      return {
        rows: slot.querySelectorAll('[data-run-row]').length, initialPatchLabel,
        dragged, resized, remembered, keyboard, reset, separateScroll, positions,
        unified, fixed, allFiles, filtered, switched, pdfRail, folded, hasFilesTree, subDocLoaded, outlineCount, scrollIsolated,
        dualRail, pdf: pdf.dataset.pdfSrc,
      };
    })()`);
    mainWindow.webContents.ipc.removeHandler("manager:read-run-document");
    tasksUi.slowRead = slowRead;
    tasksUi.workspaceTabs = workspaceTabs;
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
      await ${workspaceTabScript("files")};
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
    await mainWindow.webContents.executeJavaScript('document.querySelector("[data-file-mode=edit]").click()');
    await sleep(350);
    await mainWindow.webContents.insertText("## 草稿测试\n\n");
    await sleep(250);
    const editorAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const pane = document.querySelector('[data-testid=topic-file-preview]');
      const editing = !!pane.querySelector('.cm-editor');
      const autoPin = !!document.querySelector('.db-editor-tabs [data-dirty=true]:not(.is-preview)');
      window.dispatchEvent(new KeyboardEvent('keydown', {ctrlKey: true, key: 's'}));
      return { editing, autoPin };
    })()`);
    await sleep(400);
    filesUi.saved = (await fs.readFile(path.join(samples, "说明.md"), "utf8")).includes("草稿测试");
    Object.assign(filesUi, editorAudit);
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
    await mainWindow.webContents.executeJavaScript(workspaceTabScript("board"));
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
    await mainWindow.webContents.executeJavaScript(workspaceTabScript("git"));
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

    const botAudit = await require("./chat-smoke.cjs").captureBot(mainWindow, smokeScreenshot);
    const workspaceAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const start = performance.now();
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
      await wait('.wb-dialog .mp-root');
      const ok=document.querySelector('.wb-dialog .wb-tabs button').textContent==='Agent 配置'
        && !document.querySelector('.wb-dialog .wb-model,.wb-dialog .wb-pick');
      return {firstMs,ok};
    })()`);
    await capture(mainWindow, smokeScreenshot, "-policy");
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
      // 冷启动时 WinGet 允许等待 60 秒，避免 L1 检查尚未开始就提前失败。
      for(let i=0;i<1400&&check.disabled;i++) await new Promise(r=>setTimeout(r,50));
      if(check.disabled||check.textContent!=="检查更新")throw Error("自动检查更新未结束");
      for(const b of document.querySelectorAll('.wb-manager .wb-update-button')){
        if(b.disabled ? b.textContent !== "已是最新版本" : !(b.textContent.startsWith("更新至 ") || (b.textContent === "重新检查" && b.title)))throw Error("版本状态和更新按钮不匹配");
      }
      if(document.querySelector('.wb-manager .wb-pick')) throw Error('Agent 配置页不应再显示模型下拉框');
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
      const find = async selector => {
        for(let n=0;n<100;n++) {
          const element = document.querySelector(selector);
          if(element) return element;
          await wait(10);
        }
        throw Error('会话切换后未找到 ' + selector);
      };
      for (let i=0;i<5;i++) {
        await ${workspaceTabScript("board")};
        await wait(60);
        const t = performance.now();
        (await find('[data-terminal-nav]')).click();
        await find('.wb-layout');
        samples.push(Math.round(performance.now()-t));
      }
      for(let n=0;n<150&&document.querySelector('.wb-page[aria-busy="true"]');n++) await wait(40);
      return samples;
    })()`);
    await capture(mainWindow, smokeScreenshot, "-sessions");

    // 4b. 验证概览页「课题文档」：AGENTS.md 用户区块可编辑，受管区块只读
    await mainWindow.webContents.executeJavaScript(workspaceTabScript("board"));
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
        previewActive: document.querySelector('[data-testid="topic-agents-mode-toggle"]')?.getAttribute('data-doc-mode') === 'preview',
        editorHidden: !document.querySelector('[data-testid="topic-agents-editor"]'),
      };
    })()`);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-topic-doc-tab="agents"]')?.click();
      await new Promise(r => setTimeout(r, 500));
      // 文档默认以「预览」打开，点击单按钮切到「编辑」后出现编辑框。
      document.querySelector('[data-testid="topic-agents-mode-toggle"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      const editor = document.querySelector('[data-testid="topic-agents-editor"]');
      if (editor) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(editor, '# 课题 A 跨切换保活草稿\\n\\n验证切换课题后草稿绝不丢失。\\n' + '\\n## 滚动验收\\n\\n正文段落。\\n'.repeat(80));
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await sleep(250);
    await capture(mainWindow, smokeScreenshot, "-overview-docs");

    const agentsManagedCheck = await mainWindow.webContents.executeJavaScript(`(async () => {
      const toggle = document.querySelector('[data-testid="topic-agents-managed-card"] .db-managed-toggle');
      const quietDisclosure = toggle?.getAttribute("aria-expanded") === "false";
      if (quietDisclosure) toggle.click();
      await new Promise(r => setTimeout(r, 100));
      document.querySelector('[data-testid="topic-agents-managed-card"] .db-seg button:last-child')?.click();
      await new Promise(r => setTimeout(r, 100));
      const txt = document.querySelector('[data-testid="topic-agents-managed-preview"]')?.textContent ?? '';
      toggle?.click();
      return {
        quietDisclosure,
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
      let frame = await findPluginFrame(mainWindow, pluginId);
      if (process.env.DASHBEAR_SMOKE_PDF_FAILURE) {
        const web = mainWindow.webContents.session.webRequest;
        let blocked = false;
        web.onBeforeRequest((details, done) => {
          const cancel = details.url.startsWith("dashbear-plugin-ui://") && /\/assets\/pdf-[^/]+\.js(?:\?|$)/.test(details.url);
          if (cancel) blocked = true;
          done({cancel});
        });
        try {
          pluginUi.recovery = await frame.executeJavaScript(`(async () => {
            document.querySelector('tbody tr')?.click();
            const wait = () => new Promise(r => setTimeout(r,60));
            for (let i=0;i<80;i++) {
              const pdf = [...document.querySelectorAll("button")].find(b => b.textContent.trim()==="PDF 正文");
              if (pdf) { pdf.click(); break; }
              await wait();
            }
            for (let i=0;i<60;i++) {
              if (document.querySelector(".db-pdf-recovery") || !document.querySelector(".literature-root")) break;
              await wait();
            }
            return { survived:!!document.querySelector(".literature-root"), fallback:!!document.querySelector(".db-pdf-recovery") };
          })()`);
          pluginUi.recovery.blocked = blocked;
          await sleep(1800);
          await capture(mainWindow, smokeScreenshot, "-pdf-failure");
          await fs.writeFile(smokeScreenshot+".recovery.json", JSON.stringify(pluginUi.recovery));
        } finally { web.onBeforeRequest(null); }
        await frame.executeJavaScript("document.querySelector('.db-pdf-recovery button')?.click()");
        await sleep(1300);
        frame = await findPluginFrame(mainWindow, pluginId);
      }
      const frameState = () => frame.executeJavaScript(`(() => {
        const page = document.querySelector('.db-pdf-pages');
        return { visibility: document.visibilityState, width:page?.clientWidth, height:page?.clientHeight,
          pages: page?.childElementCount, canvases: page?.querySelectorAll('canvas').length, layer: !!page?.querySelector('.textLayer span') };
      })()`);
      pluginUi.loaded = await frameState();
      // Electron may throttle a covered window until the compositor requests a frame.
      await capture(mainWindow, smokeScreenshot, "-paper-open");
      pluginUi.pdfText = await frame.executeJavaScript(`(async () => {
        if (${!process.env.DASHBEAR_SMOKE_PDF_FAILURE}) {
          document.querySelector('tbody tr')?.click();
          for (let i=0;i<75;i++) {
            const pdf = [...document.querySelectorAll("button")].find(b => b.textContent.trim()==="PDF 正文");
            if (pdf) { pdf.click(); break; }
            await new Promise(r => setTimeout(r,40));
          }
        }
        for (let i=0;i<100;i++) {
          const layer = document.querySelector('.db-pdf [data-pdf-page="1"] .textLayer span');
          if (layer) return layer.textContent;
          await new Promise(r => setTimeout(r,40));
        }
        return "";
      })()`);
      await sleep(700);
      pluginUi.paint = await frameState();
      await capture(mainWindow, smokeScreenshot, "-paper");
      pluginUi.paper = await frame.executeJavaScript(`(async () => {
        const visible = n => {
          const canvas = document.querySelector('[data-pdf-page="'+n+'"] canvas');
          if (!canvas || !canvas.width || !canvas.height) return false;
          const context = canvas.getContext("2d");
          const rgba = context.getImageData(0,0,canvas.width,canvas.height).data;
          for (let i=0;i<rgba.length;i+=64) if (rgba[i+3] && rgba[i]<190) return true;
          return false;
        };
        const first = visible(1);
        document.querySelector('.db-pdf-tools button[title="下一页"]')?.click();
        for (let i=0;i<80;i++) {
          await new Promise(r=>setTimeout(r,75));
          if (document.querySelector('.db-pdf-tools input')?.value === "2" && visible(2))
            return { first, second:true };
        }
        return { first, second:false };
      })()`);
      await capture(mainWindow, smokeScreenshot, "-paper-next");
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
      const runCheck = async (action, target = mainWindow.webContents) => {
        if (action === "backToFiles") await target.executeJavaScript(workspaceTabScript("files"));
        return target.executeJavaScript("(" + checkReading.toString() + ")(" + JSON.stringify(action) + ")");
      };
      const calls = mockTerminal(topicA.topic.id, mainWindow.webContents.ipc);
      await runCheck("report", frame);
      await runCheck("save");
      await capture(mainWindow, smokeScreenshot, "-inline-comment");
      await runCheck("enter");
      await sleep(250);
      await capture(mainWindow, smokeScreenshot, "-pending-annotation");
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
      await capture(mainWindow, smokeScreenshot, "-bot-sources");
      pluginUi.source = await runCheck("origin");
      pluginUi.side = await runCheck("side");
      await capture(mainWindow, smokeScreenshot, "-session-files");
      pluginUi.batch = await runCheck("reviewFiles");
      await capture(mainWindow, smokeScreenshot, "-bot-batch");
      const text = await runCheck("submit");
      pluginUi.terminalRetry = calls.length === 2 && calls.every(d => d.text === text && d.label === "test-claude");
      pluginUi.workspace = await runCheck("workspace");
      await capture(mainWindow, smokeScreenshot, "-workspace");
      pluginUi.activity = await runCheck("activity");
      await capture(mainWindow, smokeScreenshot, "-workspace-steps");
      const wc = mainWindow.webContents;
      const wasMaximized = mainWindow.isMaximized();
      const normal = mainWindow.getNormalBounds();
      const toggleTheme = () => wc.executeJavaScript('document.querySelector("[data-testid=topbar-theme-toggle]").click()');
      const sidebarWidth = await wc.executeJavaScript('document.querySelector(".db-sidebar").style.width');
      if (wasMaximized) { mainWindow.unmaximize(); await sleep(300); }
      mainWindow.setSize(1000, 750);
      await wc.executeJavaScript('document.querySelector(".db-sidebar").style.width = "200px"');
      await toggleTheme();
      await sleep(400);
      pluginUi.narrow = await wc.executeJavaScript(`(() => {
        const side = document.querySelector('.db-sidebar');
        const history = document.querySelector('.wb-history');
        const nav = side.querySelector('.db-topic-nav');
        const topicNav = !nav.querySelector('.db-workspace-grid, .db-nav-context')
          && [...nav.querySelectorAll('[data-nav-module]')].every(b =>
            b.dataset.navModule === 'sessions' || b.dataset.navModule.startsWith('plugin:'))
          && nav.querySelector('.bc-home[data-return-bot][data-pending-annotations="6"]')
          && nav.scrollWidth <= nav.clientWidth;
        const label = document.querySelector('.wb-page-row.is-selected .wb-chat');
        const button = document.querySelector('.wb-page-row.is-selected .wb-more');
        return { width:innerWidth, height:innerHeight, sidebar:side.offsetWidth,
          topicNav, fits: !!topicNav && history.scrollWidth <= history.clientWidth && label.getBoundingClientRect().right <=
            button.getBoundingClientRect().left && button.getBoundingClientRect().right <= side.getBoundingClientRect().right };
      })()`);
      await capture(mainWindow, smokeScreenshot, "-workspace-dark");
      await toggleTheme();
      await wc.executeJavaScript('document.querySelector(".db-sidebar").style.width = ' + JSON.stringify(sidebarWidth));
      mainWindow.setBounds(normal);
      if (wasMaximized) mainWindow.maximize();
      await sleep(400);
      calls.limit = true;
      pluginUi.rate = await runCheck("limit");
      await capture(mainWindow, smokeScreenshot, "-rate-menu");
      calls.limit = "guided";
      pluginUi.guidedRate = await runCheck("guidedRate");
      await capture(mainWindow, smokeScreenshot, "-guided-rate");
      pluginUi.manualRate = await runCheck("manualRate");
      await capture(mainWindow, smokeScreenshot, "-terminal-rate");
      pluginUi.returnRate = await runCheck("returnRate");
      calls.echo = "pending";
      pluginUi.echo = await runCheck("echo");
      calls.echo = "failed";
      pluginUi.failedEcho = await runCheck("failedEcho");
      await capture(mainWindow, smokeScreenshot, "-annotation-echo");
      pluginUi.permissionPicker = await runCheck("permissions");
      await capture(mainWindow, smokeScreenshot, "-permissions");
      await runCheck("closePermissions");
      pluginUi.modelPicker = await runCheck("models");
      await capture(mainWindow, smokeScreenshot, "-models");
      pluginUi.filterModels = await runCheck("modelChoice");
      await capture(mainWindow, smokeScreenshot, "-minimax");
      pluginUi.miniMax = await runCheck("selectMiniMax");
      pluginUi.modelChoice = await runCheck("selectBeta");
      pluginUi.recoveryConsent = await runCheck("recover");
      await capture(mainWindow, smokeScreenshot, "-recovery");
      pluginUi.sessionRecovered = await runCheck("recovered");
      calls.effort = true;
      pluginUi.effortPicker = await runCheck("effort");
      await capture(mainWindow, smokeScreenshot, "-effort");
      calls.effort = false;
      calls.hooks = true;
      pluginUi.hookDialog = await runCheck("hooks");
      await capture(mainWindow, smokeScreenshot, "-hooks");
      calls.hooks = false;
      pluginUi.archives = await runCheck("archives");
      await capture(mainWindow, smokeScreenshot, "-archives");
      pluginUi.restoreArchived = await runCheck("restoreArchived");
      await capture(mainWindow, smokeScreenshot, "-tool-order");
      calls.hookNotice = true;
      pluginUi.hookNotice = await runCheck("hookNotice");
      pluginUi.historyReads = calls.historyReads;
      await capture(mainWindow, smokeScreenshot, "-hook-notice");
      calls.hookNotice = false;
      calls.claudeDetails = true;
      pluginUi.claudeDetails = await runCheck("claudeDetails");
      await capture(mainWindow, smokeScreenshot, "-claude-details");
      calls.claudeDetails = false;
      pluginUi.creation = await runCheck("creating");
      await sleep(350); // Let the compositor paint the new pane before taking the screenshot.
      await capture(mainWindow, smokeScreenshot, "-creating");
      const left = await runCheck("leaveCreating");
      calls.finishCreate();
      calls.finishCreate = undefined;
      pluginUi.created = left && await runCheck("created") && calls.creations === 2 && !calls.earlyRead && !calls.extraLists;
      await runCheck("backToFiles");
      mainWindow.webContents.ipc.removeHandler("desk:request");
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
      isolated: !!document.querySelector("[data-nav-module=sessions]") && !document.querySelector("[data-pending-annotations],.ld-batch"),
      visibleTopic: document.querySelector('[data-topic-visible="true"]')?.dataset.topicSlot ?? null,
    }))()`);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      document.querySelector('[data-topic-tab="${topicA.topic.id}"] .db-tab-main')?.click();
      await new Promise(r => setTimeout(r, 350));
      await ${workspaceTabScript("board")};
      await new Promise(r => setTimeout(r, 300));
    })()`);
    const keepAliveCheck = await mainWindow.webContents.executeJavaScript(`(() => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      const editor = slotA?.querySelector('[data-testid="topic-agents-editor"]');
      return {
        batchRestored: !!document.querySelector('[data-nav-module=sessions][data-pending-annotations="6"]'),
        preservedDraft: (editor?.value ?? '').includes('课题 A 跨切换保活草稿'),
        slotsMounted: document.querySelectorAll('[data-topic-slot]').length,
      };
    })()`);

    await mainWindow.webContents.executeJavaScript(`(() => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      slotA?.querySelector('[data-testid="topic-agents-save-btn"]')?.click();
    })()`);
    await sleep(600);
    if (process.env.DASHBEAR_SMOKE_DOCUMENT_KIT) pluginUi.isolated = !!topicBActive.isolated && !!keepAliveCheck.batchRestored;
    const savedAgentsFile = await fs.readFile(path.join(rootA, "AGENTS.md"), "utf8").catch(() => "");

    // 4c. 概览页 README.md：编辑并保存后真实落盘（首读要走内核 MCP，先轮询到已加载再编辑）
    const readmeUi = await mainWindow.webContents.executeJavaScript(`(async () => {
      const slotA = document.querySelector('[data-topic-slot="${topicA.topic.id}"]');
      slotA?.querySelector('[data-topic-doc-tab="readme"]')?.click();
      await new Promise(r => setTimeout(r, 200));
      const preview = slotA.querySelector('[data-testid=topic-readme-preview]');
      preview?.scrollIntoView({ block: "center" });
      let logo;
      for (let i = 0; i < 60; i++) {
        logo = preview?.querySelector('img[alt="DashBear 白熊"]');
        if (logo?.naturalWidth) break;
        await new Promise(r => setTimeout(r, 50));
      }
      const previewOk = Boolean(
        logo?.naturalWidth && logo.width === 88 && getComputedStyle(preview.querySelector('h1')).textAlign === 'center'
        && !preview.textContent.includes('<div')
        && preview.querySelector('details > summary')?.textContent.trim() === '仓库目录'
      );
      slotA?.querySelector('[data-testid="topic-readme-mode-toggle"]')?.click();
      let loaded = false;
      for (let i = 0; i < 40 && !loaded; i += 1) {
        await new Promise(r => setTimeout(r, 150));
        const candidate = slotA?.querySelector('[data-testid="topic-readme-editor"]');
        loaded = Boolean(candidate) && (candidate.value ?? '').includes('Smoke workspace');
      }
      const editor = slotA?.querySelector('[data-testid="topic-readme-editor"]');
      if (!editor || !loaded) return { loaded: false, saved: false };
      if (!previewOk || !editor.value.includes('<div'))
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

    // 7. 验证「AI 指导中心」L1 精确原文、定位与规范正文加载
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="guidance-open"]')?.click()`);
    await sleep(200);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="guidance-standards"]')?.click()`);
    await sleep(600);
    // 只拦截本测试窗口的一次检查，验证错误进入抽屉而非被渲染为零课题。
    mainWindow.webContents.ipc.handleOnce("manager:l1-inspect", () => { throw Error("L1 测试读取失败"); });
    const l1Error = await mainWindow.webContents.executeJavaScript(`(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      document.querySelector('[data-testid="guidance-tab-overview"]')?.click();
      await wait(150);
      document.querySelector('[data-testid="guidance-overview-pane"] .db-v-source-card')?.click();
      for (let i = 0; i < 40 && !document.querySelector('.db-l1 [role=alert]'); i++) await wait(100);
      const error = document.querySelector('.db-l1 [role=alert]')?.textContent.includes("L1 测试读取失败");
      document.querySelector('[data-testid=l1-refresh]')?.click();
      for (let i = 0; i < 50 && !document.querySelector('[data-testid=l1-sync-tab]')?.textContent.includes("已最新"); i++) await wait(100);
      return error;
    })()`);
    // 使用真实页面的坐标和命中测试，单看 DOM 存在无法发现窗口标题栏遮挡和末行裁切。
    const l1Geometry = [];
    const restoreMaximized = mainWindow.isMaximized();
    const previousBounds = mainWindow.getNormalBounds();
    for (const compact of [false, true]) {
      if (compact) {
        if (restoreMaximized) { mainWindow.unmaximize(); await sleep(300); }
        mainWindow.setSize(960, 620);
      }
      await sleep(250);
      for (const wide of [false, true]) {
        const geometry = await mainWindow.webContents.executeJavaScript(`(async () => {
          const get = s => document.querySelector(s);
          const wait = ms => new Promise(r => setTimeout(r, ms));
          const rect = s => get(s).getBoundingClientRect();
          const hit = s => {
            const b = rect(s);
            return get(s).contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
          };
          if (${wide}) get('[data-testid=l1-wide]').click();
          await wait(150);
          const shell = rect('[data-testid=top-topic-bar]');
          const nav = rect('.db-g-topbar');
          const pane = rect('[data-testid=guidance-overview-pane]');
          const drawer = rect('.db-l1');
          const safe = drawer.top >= shell.bottom && drawer.top + 0.01 >= Math.max(nav.bottom, pane.top)
            && drawer.bottom <= Math.min(innerHeight, pane.bottom) + 1
            && drawer.right <= innerWidth && drawer.left >= pane.left
            && get('.db-l1').classList.contains('is-wide') === ${wide}
            && (!${wide} || rect('.db-l1-source nav').right <= rect('.db-l1-source pre').left);
          const buttons = ['l1-wide','l1-refresh','l1-close'].every(id => {
            const selector = '[data-testid=' + id + ']';
            return !get(selector).disabled && rect(selector).top >= drawer.top && hit(selector);
          });
          const pre = get('[data-testid=l1-expected]');
          const delta = () => rect('.db-l1-block.is-selected').top - pre.getBoundingClientRect().top;
          const initial = delta();
          pre.scrollTop = pre.scrollHeight;
          get('[data-segment=kernel]').click();
          await wait(650);
          const offset = delta();
          const css = getComputedStyle(get('.db-l1-block.is-selected'));
          // 非整数 DPI 下 Chromium 会将边框吸附到物理像素。
          const stripe = parseFloat(css.borderLeftWidth);
          const source = initial >= 0 && initial <= 18 && offset >= 0 && offset <= 18
            && css.display === 'block' && Math.abs(stripe - 3) < 1 / devicePixelRatio
            && pre.clientHeight > 80 && pre.scrollWidth <= pre.clientWidth && !get('.db-l1-list');
          const textHeight = pre.clientHeight;
          get('[data-testid=l1-sync-tab]').click();
          await wait(120);
          const list = get('.db-l1-list');
          list.scrollTop = list.scrollHeight;
          const end = rect('.db-l1-list [data-status]:last-child');
          const box = list.getBoundingClientRect();
          const complete = !get('.db-l1-source') && end.bottom <= box.bottom + 1 && end.top >= box.top - 1
            && box.bottom <= drawer.bottom && list.scrollWidth <= list.clientWidth
            && hit('.db-l1-list [data-status]:last-child button');
          get('[data-testid=l1-source-tab]').click();
          await wait(100);
          return { width:innerWidth, height:innerHeight, wide:${wide}, titleBottom:shell.bottom,
            navBottom:nav.bottom, top:drawer.top, bottom:drawer.bottom, drawerWidth:drawer.width,
            initial, offset, stripe, textHeight, lastBottom:end.bottom, listBottom:box.bottom, safe, buttons, source, complete };
        })()`);
        l1Geometry.push(geometry);
        await sleep(500);
        await capture(mainWindow, smokeScreenshot, "-l1-" + (compact ? "compact" : "regular") + (wide ? "-wide" : ""));
      }
      await mainWindow.webContents.executeJavaScript("document.querySelector('[data-testid=l1-wide]').click()");
    }
    mainWindow.setBounds(previousBounds);
    if (restoreMaximized) mainWindow.maximize();
    await sleep(200);
    const coreGuidanceAudit = await mainWindow.webContents.executeJavaScript(`(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const inspector = document.querySelector('[data-testid=l1-inspector]');
      const expected = inspector.querySelector('[data-testid=l1-expected]');
      const template = await window.dashbear.previewL1();
      const l1Matches = expected.textContent === template.document.renderedText &&
        expected.querySelector('.db-l1-block.is-selected')?.textContent === template.document.segments.find(s => s.id === "kernel")?.content;
      inspector.querySelector('[data-testid=l1-sync-tab]').click();
      await wait(100);
      inspector.querySelector('.db-l1-list button')?.click();
      for (let i = 0; i < 40 && !inspector.querySelector(".db-l1-block.is-selected")?.textContent.includes("topicId="); i++) await wait(100);
      const l1Topic = !!inspector.querySelector(".db-l1-block.is-selected")?.textContent.includes("topicId=");
      inspector.querySelector('[data-testid=l1-close]').click();
      await wait(100);
      const l1Closed = !document.querySelector(".db-l1");
      document.querySelector('[data-testid="guidance-tab-usage"]')?.click();
      await wait(200);
      const tree = document.querySelector('[data-testid="guidance-usage-view"]');
      const entries = [...(tree?.querySelectorAll('.db-g-card-item') ?? [])];
      if (entries[1]) entries[1].click();
      await new Promise(r => setTimeout(r, 450));
      const prose = document.querySelector('[data-testid="core-guidance-prose"]')?.textContent ?? '';
      return {
        l1Matches, l1Topic, l1Closed, entryCount: entries.length,
        bodyLength: prose.length,
        hasNoPluginTools: ${JSON.stringify(pluginToolNames)}.every(name => !prose.includes(name)),
      };
    })()`);
    if (pluginId) await mainWindow.webContents.executeJavaScript(`(async () => {
      const target = ${JSON.stringify("guidance-root-" + pluginId)};
      const root = Array.from(document.querySelectorAll('[data-plugin-root="true"]')).find(el => el.dataset.testid === target);
      if (!root) throw Error("未找到插件指导根节点");
      root.click();
      for (let i = 0; i < 60 && !document.querySelector('[data-testid="plugin-architecture-overview"]'); i++)
        await new Promise(r => setTimeout(r, 100));
      document.querySelector('[data-testid="guidance-tab-usage"]')?.click();
    })()`);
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
        for (let i=0; i<80 && form.querySelector('button[type=submit]').disabled; ++i) await wait();
        if (!form.querySelector('[data-testid=cleanup-preview]')) return false;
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
      await ${workspaceTabScript("board")};
      await new Promise(r => setTimeout(r, 200));
      await ${workspaceTabScript("git")};
      await new Promise(r => setTimeout(r, 200));
      await ${workspaceTabScript("tasks")};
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
      await (${assertStableTopicBar.toString()})();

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
        await ${workspaceTabScript("tasks")};
        (await wait('[data-task-detail-tab=files]'))?.click();
        if (!document.querySelector('[data-run-tree-file="docs/cross.md"]')) {
          const folder = await wait('[data-run-folder="docs"]');
          if (folder?.getAttribute("aria-expanded") === "false") folder.click();
        }
        (await wait('[data-run-tree-file="docs/cross.md"]'))?.click();
        const picture = await wait('[data-testid=run-file-reader] img[alt="课题内图片"]');
        if (!picture) return false;
        document.querySelector('[data-testid=run-file-reader] a[data-rel-href]')?.click();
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
    const uiKernelWhenStopped = await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="kernel"]')?.getAttribute('aria-description') ?? ''`);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="btn-start-kernel"]')?.click()`);
    const afterStart = await waitForKernelState(mainWindow, "running");
    const uiKernelAfterStart = await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="kernel"]')?.getAttribute('aria-description') ?? ''`);
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-testid="btn-restart-kernel"]')?.click()`);
    await waitForKernelState(mainWindow, "running", afterStart.kernel.pid);
    const uiKernelAfterRestart = await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-nav-global="kernel"]')?.getAttribute('aria-description') ?? ''`);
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
    if (process.env.DASHBEAR_DESKTOP_SMOKE_HIDDEN !== "1") showWindow();

    await fs.writeFile(
      `${smokeScreenshot}.json`,
      `${JSON.stringify({
        ...snapshot(),
        consoleErrors,
        desktopIconLoaded: !appIcon(32).isEmpty(),
        designAudit,
        botAudit,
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
          ...coreGuidanceAudit, l1Geometry, l1Error,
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
          uiKernelWhenStopped,
          uiKernelAfterStart,
          uiKernelAfterRestart,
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
      `${error instanceof Error ? error.stack : String(error)}\n${consoleErrors.slice(-4).join("\n")}\n${await mainWindow.webContents.executeJavaScript("document.body.innerText.slice(0,750)").catch(()=>"")}\n`,
      "utf8",
    );
    throw error;
  } finally {
    clearInterval(frameTimer);
    mainWindow.webContents.off("console-message", onConsole);
    await quitApplication();
  }
}

module.exports = { runDesktopSmoke };
