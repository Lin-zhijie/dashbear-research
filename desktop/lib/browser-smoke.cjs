// Only runs with the desktop smoke suite's isolated userData and synthetic chat.
const { createServer } = require("node:http");
const { app, webContents } = require("electron");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

module.exports = async function browserSmoke(win, topic, other, capture) {
  if (!process.env.DASHBEAR_SMOKE_WORKSPACE || !process.env.DASHBEAR_USER_DATA_DIR ||
      process.env.DASHBEAR_DESKTOP_SMOKE_PANE_ONLY !== "1") throw Error("Requires a disposable desktop profile");
  let visits = 0;
  const server = createServer((req,res) => {
    // A delayed favicon request must not recreate a cleared session.
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits++;
    res.setHeader("Cache-Control", "no-store");
    const second = req.url.startsWith("/second");
    const third = req.url.startsWith("/third");
    res.setHeader("Content-Type","text/html; charset=utf-8");
    res.setHeader("Set-Cookie","test=1; Path=/; Max-Age=3600; HttpOnly");
    res.end('<!doctype html><title>' + (third ? '观测站' : second ? '数据说明' : '城市夜间温差') +
      '</title><style>body{color:#263634;font:16px/1.8 system-ui;margin:10%}h1{font-size:24px}a{color:#257365}</style>' +
      '<h1>' + (second ? '数据说明' : '城市夜间温差') + '</h1><p>观测结果仅适用于晴朗、微风的夜晚。</p><a href="/second">查看数据说明</a>');
  });
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  const origin = "http://127.0.0.1:" + server.address().port;
  const js = source => win.webContents.executeJavaScript(source);
  const api = "window.dashbear.browser";
  const topicArg = JSON.stringify(topic);
  const active = '.db-web-pane:not([hidden])';
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const wait = async (source, label) => {
    for (let i=0;i<100;i++) {
      const value = await js(source);
      if (value) return value;
      await delay(55);
    }
    throw Error(label + ": " + await js('document.querySelector(".srp")?.innerText.slice(-320)'));
  };
  const click = async selector => {
    await wait(el(selector)+'?.getClientRects().length',selector);
    await js(el(selector)+'.click()');
  };
  const enter = async (selector, value) => {
    await wait(el(selector)+'?.getClientRects().length', selector);
    await js('(()=>{const box='+el(selector)+';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(box,'+
      JSON.stringify(value)+');box.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await delay(40);
    await js(el(selector)+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
  };
  const library = () => js(api+'.library('+topicArg+')');
  const head = ".srp-head";
  const trigger = ' button[aria-label="浏览器菜单"]';
  const menu = async (label, scope = active) => {
    await click(scope + trigger);
    const items = JSON.stringify(scope+' [role=menuitem]');
    await js('Array.from(document.querySelectorAll('+items+')).find(e=>e.innerText.trim()==='+JSON.stringify(label)+').click()');
    await wait(el(scope+' .db-browser-popover[aria-label="'+label+'"]')+'?.getClientRects().length',label);
  };
  const press = key => js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:'+JSON.stringify(key)+',bubbles:true,cancelable:true}))');
  const dismiss = () => click(active+' .db-browser-heading [aria-label="关闭"]');
  const guestId = el(active+" webview")+'?.getWebContentsId()';
  const inspect = () => js('Array.from(document.querySelectorAll("webview")).map(e=>e.getWebContentsId())');
  async function workingSetKiB() {
    const pids = new Set((await inspect()).map(id => webContents.fromId(id).getOSProcessId()));
    return app.getAppMetrics().filter(m => pids.has(m.pid)).map(m => m.memory.workingSetSize);
  }
  try {
    if (await js('!!document.querySelector("[data-testid=srp-split-toggle][aria-pressed=true]")'))
      await click("[data-testid=srp-split-toggle]");
    await click("[data-testid=srp-new-tab]");
    // Keep only the picker so the quick split chooses the other article, not the first tool.
    for (const label of ["任务","文件","概览","报告"]) await click('.srp-tab-x[aria-label="关闭'+label+'"]');
    const labels = ["书签","历史记录","原文摘录","密码","登录状态"];
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".srp-launcher button")).map(b=>b.innerText.trim())'),
      ["概览","任务","报告","文件","Git","终端"]);
    await click(head + trigger);
    await wait('document.activeElement.dataset.section==="bookmarks"', "菜单焦点");
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".srp-head [role=menuitem]")).map(b=>b.innerText.trim())'),labels);
    await delay(150);
    await capture("-menu");
    await press("ArrowDown");
    await press("ArrowRight");
    await wait(el('.srp-head [aria-label="搜索历史记录"]')+'===document.activeElement',"键盘进入历史记录");
    await click('.srp-head [aria-label="返回"]');
    await wait('document.activeElement.dataset.section==="history"', "回到原菜单项");
    await press("Escape");
    await wait(el(head+trigger)+'===document.activeElement && !document.querySelector(".srp-head .db-browser-popover")',"Esc 收起菜单");
    const size = win.getSize();
    win.setSize(1130, 780);
    // The browser now starts wide. Narrow it deliberately, like a user dragging the divider.
    await js('document.querySelector(".srp-resize").focus()');
    for (let i = 0; i < 12; i++) await press("ArrowRight");
    await wait(el(".srp")+'.clientWidth < 500', "窄栏尺寸");
    for (const label of labels) {
      await menu(label, head);
      assert(await js(`(() => {
        const pane = document.querySelector(".srp").getBoundingClientRect();
        const panel = document.querySelector(".srp-head .db-browser-popover").getBoundingClientRect();
        return panel.left >= pane.left && panel.right <= pane.right && panel.bottom <= pane.bottom;
      })()`), "窄栏浮层超出边界 " + label);
      await click('.srp-head .db-browser-heading [aria-label="关闭"]');
    }
    await js('document.querySelector(".srp-resize").focus()');
    await press("Home");
    win.setSize(...size);
    await click(head + trigger);
    await wait('document.activeElement.dataset.section==="sites"', "再次展开菜单");
    await js('document.querySelector(".srp-search").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
    await js('document.querySelector(".srp-search").focus()');
    await wait('!document.querySelector(".srp-head .db-browser-popover")',"回到检索框时收起菜单");
    assert.equal(await js('document.querySelectorAll(".srp-tab").length'),1);
    assert.equal((await inspect()).length,0);
    const start = Date.now();
    await enter(".srp-search",origin + "/first?id=7&token=fixture-private");
    await wait(el('.srp-tab.is-active')+'?.innerText.includes("城市夜间温差")', "原文未加载");
    const id = await js(guestId);
    const firstPageMs = Date.now() - start;
    const g = webContents.fromId(id);
    assert.equal(g.getType(),"webview");
    assert.equal(await g.executeJavaScript('typeof require+" "+typeof window.dashbear'),"undefined undefined");
    assert.equal(g.getLastWebPreferences().sandbox,true);
    assert.equal(g.session.isPersistent(),true);
    assert.equal(await js('JSON.stringify(localStorage).includes("fixture-private")'),false);
    await click(active+' [aria-label="添加书签"]:enabled');
    await wait(el(active+' [aria-label="移除书签"]')+'!==null',"书签未保存");
    const select = async () => {
      await g.executeJavaScript('getSelection().selectAllChildren(document.querySelector("p"))');
      g.sendInputEvent({type:"mouseUp",x:10,y:12,button:"left",clickCount:1});
      await wait(el(".db-web-selection")+'?.getClientRects().length',"未收到网页选文");
    };
    await select();
    const onePage = await workingSetKiB();
    await capture("-web");
    await click(".db-web-selection button:nth-child(2)");
    await wait(api+'.library('+topicArg+').then(x=>x.excerpts.length===1)',"摘录未保存");
    const first = await library();
    assert.equal(first.excerpts[0].text,"观测结果仅适用于晴朗、微风的夜晚。");
    assert.equal(first.excerpts[0].url,origin+"/first?id=7");
    assert.equal(first.bookmarks.length,1);
    assert.equal(first.history[0].url,first.excerpts[0].url);
    assert.equal((await js(api+'.library('+JSON.stringify(other)+')')).excerpts.length,0);
    for (const label of ["书签", "历史记录", "原文摘录"]) {
      await menu(label);
      await wait(el(active+" .db-browser-record")+'?.innerText.includes("城市夜间温差")',label);
      if (label === "原文摘录") {
        await delay(150);
        await capture("-web-library");
      }
      await dismiss();
    }
    await menu("密码");
    await wait(el(active+" .db-browser-hint")+'?.innerText.includes("加密")',"密码存储说明");
    await dismiss();
    await g.executeJavaScript('document.querySelector("a").click()', true);
    await wait(el(".srp-tab.is-active")+'?.innerText.includes("数据说明")',"网页导航");
    await delay(250);
    if (!g.navigationHistory.canGoBack()) throw Error("原生历史 "+JSON.stringify(g.navigationHistory.getAllEntries().map(e=>e.title)));
    await click(active+' [aria-label="后退"]:enabled');
    await wait(el(".srp-tab.is-active")+'?.innerText.includes("城市夜间温差")',"后退");
    await js('window.dispatchEvent(new CustomEvent("dashbear:open-link",{detail:'+JSON.stringify({topicId:topic,href:origin+'/second'})+'}))');
    await wait(el(".srp-tab.is-active")+'?.innerText.includes("数据说明")',"聊天打开网页");
    assert.equal((await inspect()).length,2);
    await click("[data-testid=srp-split-toggle]");
    await wait('document.querySelectorAll(".db-web-pane:not([hidden]) webview").length===2',"上下分栏");
    assert((await inspect()).includes(id));
    await capture("-web-split");
    const twoPages = await workingSetKiB();
    await click("[data-testid=srp-split-toggle]");
    const before = visits;
    const switching = Date.now();
    for (const label of ["城市夜间温差", "数据说明", "城市夜间温差"]) await selectActiveTab(label);
    const switchMs = Date.now() - switching;
    assert.equal(await js(guestId),id);
    const requestsOnThreeSwitches = visits - before;
    assert.equal(requestsOnThreeSwitches,0);
    await click("[data-testid=srp-maximize]");
    await click("[data-testid=floating-minimize]");
    await wait('!!document.querySelector("[data-floating-chat=mini]")', "网页上最小化会话");
    await select();
    await click(".db-web-selection button:first-child");
    await wait('!!document.querySelector(".srp.is-maximized") && !!document.querySelector("[data-floating-chat=history]")', "选文在原地展开会话");
    await click('.ld-count[aria-expanded="false"]');
    await wait('document.querySelector(".ld-note blockquote")?.innerText.includes("观测结果仅适用于")',"问课题 Bot");
    assert((await js('document.querySelector(".ld-note .ld-reference").title')).includes(origin+"/first?id=7"));
    await delay(150);
    await capture("-web-ask");
    await click("[data-testid=srp-maximize]");
    await wait('!document.querySelector(".srp.is-maximized")', "网页恢复并排");
    await g.executeJavaScript('void window.open("/third","_blank")', true);
    await wait(el(".srp-tab.is-active")+'?.innerText.includes("观测站")',"窗口链接转为新标签");
    assert.equal((await inspect()).length,2);
    assert((await inspect()).includes(id));
    await click('.srp-tab-x[aria-label="关闭观测站"]');
    await selectActiveTab("城市夜间温差");
    assert.equal((await js(api+'.sites('+topicArg+')')).length>0,true);
    assert.equal((await js(api+'.sites('+JSON.stringify(other)+')')).length,0);
    await menu("登录状态");
    await click(active+" .db-browser-row button");
    await click(active+" .db-browser-form button[type=submit]");
    await wait(api+'.sites('+topicArg+').then(x=>x.length===0)',"按站清除");
    const loaded = visits;
    const ready = new Promise(resolve => win.webContents.once("did-finish-load",resolve));
    win.webContents.reload();
    await ready;
    await click("[data-testid=session-pane-toggle][aria-expanded=false]");
    await wait(el(".db-web-empty")+'?.innerText.includes("恢复网页")',"恢复检查点");
    assert.equal((await inspect()).length,0);
    assert.equal(visits, loaded);
    await click(".db-web-empty button");
    await wait(el(active+" webview")+'?.getAttribute("name")', "恢复网页实例");
    await wait(api+'.sites('+topicArg+').then(x=>x.length===1)',"恢复页面");
    assert(visits>loaded);
    assert.equal((await library()).bookmarks.length,1);
    await click("[data-testid=srp-new-tab]");
    await enter(".srp-search","书签");
    await menu("书签", head);
    await wait(el(head+" .db-browser-record")+'?.innerText.includes("城市夜间温差")',"新标签页打开书签");
    assert.equal(await js('document.querySelector(".srp-search").value'),"书签");
    await click(head+" .db-browser-record .db-browser-summary");
    await wait(el(active+" webview")+'?.getAttribute("name") && '+el(".srp-tab.is-active")+'?.innerText.includes("城市夜间温差")',"从菜单打开书签页面");
    return { firstPageMs, switchMs, requestsOnThreeSwitches, requestsBeforeRestore: loaded, menus: 5,
      launcherMenu: { sections: labels.length, keyboard: true, narrow: true, extraTabs: 0 },
      guestWorkingSetKiB: { onePage, twoPages }, thirdTabEvictsOldest: true };
  } finally {
    server.close();
    server.closeAllConnections();
  }
  async function selectActiveTab(title) {
    await js('Array.from(document.querySelectorAll(".srp-tab")).find(e=>e.innerText.includes('+JSON.stringify(title)+')).click()');
    await wait(el(".srp-tab.is-active")+'?.innerText.includes('+JSON.stringify(title)+')',"网页切换");
  }
};
