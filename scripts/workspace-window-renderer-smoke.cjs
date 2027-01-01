// node scripts/workspace-window-renderer-smoke.cjs [renderer-dist]
// Hidden Electron windows, isolated profile, in-process topic fixtures. No live agents or kernel.
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const load = require("node:module").createRequire(path.join(root, "package.json"));
if (!process.versions.electron) {
  const renderer = path.resolve(process.argv[2] || path.join(root, "desktop/renderer-dist"));
  assert(fs.existsSync(path.join(renderer, "index.html")), "Build the desktop renderer first");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "dashbear-window-test-"));
  const env = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: dir,
    APPDATA: dir,
    TEMP: dir,
    TMP: dir,
    DASHBEAR_HOME: path.join(dir, ".dashbear"),
    DASHBEAR_USER_DATA_DIR: path.join(dir, "profile"),
    DASHBEAR_CHAT_FIXTURE: "1",
  };
  delete env.DASHBEAR_KERNEL_TOKEN;
  delete env.DASHBEAR_KERNEL_URL;
  delete env.DASHBEAR_KERNEL_CONFIG;
  try {
    const result = require("node:child_process").spawnSync(
      load("electron"),
      [
        "--user-data-dir=" + env.DASHBEAR_USER_DATA_DIR,
        "--disable-gpu",
        "--disable-background-networking",
        __filename,
        renderer,
        dir,
      ],
      { env, encoding: "utf8", timeout: 45000, windowsHide: true },
    );
    process.stdout.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
} else {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const { bindWorkspaceWindows } = load("./desktop/lib/workspace-windows.cjs");
  const { Host } = load("./desktop/lib/chat/host.cjs");
  const { fixture, providers } = load("./desktop/lib/chat-smoke.cjs");
  const dir = process.argv.at(-1),
    profile = path.join(dir, "profile"),
    wait = require("node:timers/promises").setTimeout;
  const stream = { sends: 0 };
  let main,
    host,
    childWindows = [],
    errors = [],
    didShow = false;
  app.on("browser-window-created", (_, w) => {
    w.on("show", () => {
      didShow = true;
      w.hide();
    });
  });
  app.on("window-all-closed", () => {});
  const js = (w, s) => w.webContents.executeJavaScript(s, true);
  const visible = (sel) =>
    "[...document.querySelectorAll(" + JSON.stringify(sel) + ")].find(n=>n.getClientRects().length)";
  async function until(w, s) {
    for (let i = 0; i < 100; i++) {
      if (await js(w, "Boolean(" + s + ")")) return;
      await wait(45);
    }
    throw Error("timeout: " + s + " / " + (await js(w, "document.body.innerText.slice(0,700)")));
  }
  async function click(w, sel) {
    await until(w, visible(sel));
    // Input handlers can destroy the source frame. Return to the driver before dispatch.
    await js(w, "setTimeout(()=>" + visible(sel) + ".click(),0);true");
  }
  const box = ".bc-box textarea",
    pane = "[data-testid=session-right-pane]";
  async function type(w, value) {
    await until(w, visible(box));
    await js(
      w,
      "(()=>{const n=" +
        visible(box) +
        ';n.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n),"value").set.call(n,' +
        JSON.stringify(value) +
        ');n.dispatchEvent(new Event("input",{bubbles:true}));return true})()',
    );
    await wait(120);
  }
  async function verify(w, value) {
    await until(w, visible(box) + "?.value===" + JSON.stringify(value));
    assert.equal(
      await js(
        w,
        '[...document.querySelectorAll(".bc-box textarea")].filter(n=>n.getClientRects().length).length',
      ),
      1,
    );
  }
  async function check() {
    assert.equal(path.resolve(app.getPath("userData")), profile);
    main = new BrowserWindow({
      show: false,
      width: 1480,
      height: 920,
      webPreferences: {
        preload: path.join(root, "desktop/preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: true,
        backgroundThrottling: false,
      },
    });
    const owner = main.webContents;
    owner.on("console-message", (obj) => {
      if (obj.level === "error") {
        errors.push(obj.message);
        console.log("renderer:", obj.message);
      }
    });
    owner.on("did-create-window", (child) => {
      childWindows.push(child);
      assert(!child.isVisible());
    });
    bindWorkspaceWindows(main, { hidden: true, showMain: () => {} });
    const items = ["课题甲", "课题乙"].map((title, i) => ({
      title,
      id: "top_00000000-0000-0000-0000-00000000000" + i,
      workspaceRoot: path.join(dir, "workspace" + i),
      version: 1,
      status: "active",
      goal: "窗口验收",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
    for (const it of items) fs.mkdirSync(it.workspaceRoot);
    const chats = path.join(dir, "chat");
    fs.mkdirSync(chats);
    // Keep the real Host and SQLite. The test controls only the response timing and provider.
    host = new Host(
      chats,
      (frame) => owner.send("chat:frame", frame),
      (session, dir, emit, ask) => ({
        ...fixture(session, dir, emit, ask),
        async send(text) {
          assert(text.includes("流式实验"));
          stream.sends++;
          emit({ type: "native", id: "fixture-" + session.sessionId });
          emit({ type: "text", delta: "第一段回复" });
          await new Promise((resolve) => (stream.more = resolve));
          emit({ type: "text", delta: "第二段回复" });
          await new Promise((resolve) => (stream.finish = resolve));
          emit({ type: "text", delta: "第三段回复" });
        },
      }),
    );
    const { listTopicFiles, readTopicFile } = load("./desktop/lib/run-documents.cjs");
    const folder = (id) => items.find((x) => x.id === id).workspaceRoot;
    fs.writeFileSync(path.join(items[0].workspaceRoot, "note.txt"), "original");
    ipcMain.handle("manager:list-topic-files", (_, req) => listTopicFiles(folder(req.topicId), req.relativePath));
    ipcMain.handle("manager:read-topic-file", (_, req) =>
      readTopicFile(folder(req.topicId), req.relativePath, req),
    );
    load("./desktop/lib/topic-directory-watch.cjs").registerTopicDirectoryWatch(
      ipcMain,
      () => main,
      async (id) => folder(id),
    );
    host.listProvidersCached = async () => providers;
    for (const topic of items) {
      const { sessions } = await host.call("listBotSessions", topic.id, topic.workspaceRoot);
      const other = await host.call(
        "createSession",
        {
          topicId: topic.id,
          parentSessionId: sessions[0].sessionId,
          title: "分析" + topic.title + " · 多窗口展示下的长标题截断与材料归属核验",
          provider: "codex",
        },
        topic.workspaceRoot,
      );
      await host.call("selectSession", other);
    }
    ipcMain.handle("chat:request", async (_, op, input) => {
      const id = typeof input === "string" ? input : input?.topicId;
      const topic = items.find((x) => x.id === id);
      if (["queueMessage", "steerMessage"].includes(op)) throw Error("unexpected send");
      return host.call(op, input, topic?.workspaceRoot, topic?.title);
    });
    for (const [channel, value] of Object.entries({
      "manager:get-state": {
        kernel: { state: "running", logs: [] },
        agentStatus: { agents: [] },
        configPath: dir,
      },
      "manager:list-topics": { items },
      "manager:list-plugins": [],
      "manager:set-titlebar-theme": true,
      "speech:state": { status: "missing" },
      "manager:list-topic-reports": { items: [], summary: { months: [], total: 0 } },
      "manager:get-agent-usage": null,
      "manager:list-runs": { items: [] },
      "manager:app-update": { status: "idle" },
    }))
      ipcMain.handle(channel, () => value);
    await main.loadFile(path.join(process.argv.at(-2), "index.html"));
    await click(main, '[data-open-topic="' + items[0].id + '"]');
    await click(main, ".bc-row[data-role=subchat]");
    await until(main, visible(".bc-row[data-role=subchat][aria-current=true]"));
    await type(main, "未发送草稿 · 初稿");
    await verify(main, "未发送草稿 · 初稿");
    await click(main, "[data-testid=session-pane-toggle]");
    await click(main, "[data-testid=srp-open-reports]");
    await until(main, visible("[data-testid=srp-tab-reports].is-active"));
    console.log(
      "ready: real renderer, preload, chat Host, SQLite, subchat draft and reports; Electron",
      process.versions.electron,
    );
    await exercises(items);
    assert.equal(didShow, false);
    assert.deepEqual(errors, []);
    await host.close();
    main.destroy();
    console.log("PASS: all windows remained hidden.");
    app.exit(0);
  }
  // Runs inside the child. Use its own native control rectangle, not the main window's CSS reserve.
  function titlebarGeometry() {
    const bars = document.querySelectorAll(".db-topbar");
    const bar = document.querySelector(".db-topbar.db-window-bar");
    const area = navigator.windowControlsOverlay?.getTitlebarAreaRect();
    if (!bar || !area?.width) return null;
    const region = (el) => getComputedStyle(el).getPropertyValue("-webkit-app-region");
    const rect = (el) => el.getBoundingClientRect();
    const title = bar.querySelector("strong");
    const space = bar.querySelector(".db-window-space");
    const buttons = [...bar.querySelectorAll("button")];
    const bounds = rect(bar);
    return {
      bars: bars.length,
      viewport: innerWidth,
      top: bounds.top,
      height: bounds.height,
      safeRight: area.x + area.width,
      reserved: innerWidth - area.x - area.width,
      titleRegion: region(title),
      titleWidth: rect(title).width,
      titleCursor: getComputedStyle(title).cursor,
      truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === "ellipsis",
      spaceRegion: region(space),
      spaceWidth: rect(space).width,
      actions: buttons.map((el) => {
        const { x, y, right, width, height } = rect(el);
        return {
          x,
          right,
          width,
          region: region(el),
          reachable: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        };
      }),
    };
  }
  async function verifyTitlebar(child, phase, narrow = false) {
    if (process.platform !== "win32") return;
    const measure = "(" + titlebarGeometry.toString() + ")()";
    await until(child, measure);
    await until(child, 'document.querySelector(".db-window-bar .db-brand-left img")?.naturalWidth > 0');
    assert.equal(await js(child, 'document.querySelectorAll(".db-window-bar .db-topbar-right button svg").length'), 2);
    const info = await js(child, measure);
    assert.equal(info.bars, 1);
    assert.equal(info.top, 0);
    assert(info.height > 0 && info.reserved > 0, JSON.stringify(info));
    assert.equal(info.titleRegion, "no-drag");
    assert.equal(info.titleCursor, "grab");
    assert.equal(info.spaceRegion, "drag");
    assert(info.titleWidth > 0 && info.spaceWidth > 0, JSON.stringify(info));
    if (narrow) assert(info.truncated && info.viewport <= 420, JSON.stringify(info));
    assert(info.actions.length >= 3);
    let right = 0;
    for (const action of info.actions) {
      assert(action.width > 0 && action.x >= right - 0.5 && action.reachable, JSON.stringify(info));
      assert.equal(action.region, "no-drag");
      right = action.right;
    }
    assert(right <= info.safeRight + 0.5, JSON.stringify(info));
    console.log(
      "PASS: native overlay",
      phase,
      "viewport",
      info.viewport,
      "last button",
      Math.round(right),
      "system controls start",
      info.safeRight,
    );
  }
  async function checkTitlebarChanges(child) {
    if (process.platform !== "win32") return;
    const [width, height] = child.getSize();
    const zoom = child.webContents.getZoomFactor();
    const preview = process.env.DASHBEAR_DESKTOP_SMOKE_TITLEBAR_PNG;
    if (preview) {
      const image = await child.webContents.capturePage(
        { x: 0, y: 0, width: child.getContentSize()[0], height: 84 },
        { stayHidden: true },
      );
      assert(!image.isEmpty(), "The hidden pane titlebar preview was empty");
      fs.writeFileSync(preview, image.toPNG());
    }
    child.setSize(420, height);
    await until(child, "innerWidth <= 420");
    await wait(100);
    await verifyTitlebar(child, "narrow", true);
    child.setSize(width, height);
    await until(child, "innerWidth > 420");
    for (const factor of [1.25, 0.8, zoom]) {
      child.webContents.setZoomFactor(factor);
      await wait(120);
      await verifyTitlebar(child, "zoom " + factor);
    }
  }
  async function exercises(items) {
    const report = "[data-testid=srp-tab-reports].is-active";
    const topicTab = '[data-topic-tab="' + items[0].id + '"]';
    const menu = '.db-window-button[aria-label="窗口"]';
    const grip = (kind) => '.db-window-grip[aria-label="在新窗口中打开' + kind + '"]';
    const active = () => childWindows.filter((x) => !x.isDestroyed());
    const count = async (n) => {
      for (let i = 0; i < 75; i++) {
        if (active().length === n) return;
        await wait(35);
      }
      throw Error("expected " + n + " detached, saw " + active().length);
    };
    async function pop(w, kind) {
      const n = active().length;
      await click(
        w,
        kind === "课题" ? topicTab + " " + grip(kind) : kind === "会话" ? ".bc-head " + grip(kind) : grip(kind),
      );
      await count(n + 1);
      const child = active().at(-1);
      assert.equal(child.isVisible(), false);
      await until(child, visible(".db-window-bar " + menu));
      await until(child, visible('.db-window-bar .db-window-grip[aria-label="收回' + kind + '"]'));
      console.log("Opened", await js(child, "document.title"));
      return child;
    }
    const tag = async (w, sel, name) => js(w, visible(sel) + '.dataset.preserved="' + name + '"');
    const retained = async (w, sel, name) => until(w, visible(sel) + '?.dataset.preserved==="' + name + '"');
    const oneDraft = async (w, text) => {
      await verify(w, text);
      await retained(w, box, "original-chat");
      let matches = 0;
      for (const doc of [main, ...active()])
        matches += await js(doc, 'document.querySelectorAll("[data-preserved=original-chat]").length');
      assert.equal(matches, 1);
    };
    await tag(main, box, "original-chat");
    await tag(main, report, "original-reports");
    assert.equal(await js(main, "!!document.querySelector(" + JSON.stringify(menu) + ")"), false);
    const draft = "未发送草稿 · 初稿",
      revised = "未发送草稿 · 独立会话修订",
      third = "合并前 · 第三稿";
    const topic = await pop(main, "课题");
    await verifyTitlebar(topic, "topic");
    await oneDraft(topic, draft);
    await retained(topic, report, "original-reports");
    const session = await pop(topic, "会话");
    await verifyTitlebar(session, "session");
    await oneDraft(session, draft);
    await retained(session, report, "original-reports");
    await type(session, revised);
    await oneDraft(session, revised);
    const material = await pop(session, "右栏");
    await retained(material, report, "original-reports");
    await oneDraft(session, revised);
    await verifyTitlebar(material, "pane");
    await checkTitlebarChanges(material);
    await click(material, menu);
    await until(material, 'document.querySelectorAll(".db-window-row").length===3');
    assert.equal(await js(material, 'document.querySelectorAll(".db-window-row [aria-current=true]").length'), 1);
    await js(material, 'window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await until(material, '!document.querySelector(".db-window-menu")');
    console.log(
      "PASS: three nested detachments retain the original composer, edited draft, and active reports tab; child menu and Escape.",
    );
    session.close();
    await count(2);
    await retained(material, report, "original-reports");
    if (!(await js(topic, '!!document.querySelector("[data-preserved=original-chat]")?.getClientRects().length')))
      await click(topic, ".bc-row[data-role=subchat]");
    await oneDraft(topic, revised);
    await click(material, ".db-window-bar .db-window-grip");
    await count(1);
    await retained(topic, report, "original-reports");
    console.log("PASS: closing the session first leaves the pane detached, then the pane docks into the topic.");
    await click(topic, ".db-window-bar .db-window-grip");
    await count(0);
    await until(main, visible(topicTab + ".is-active"));
    await oneDraft(main, revised);
    await retained(main, report, "original-reports");
    console.log(
      "PASS: topic, session and pane are back in main with the same textarea, draft and original active reports tab.",
    );
    const topic2 = await pop(main, "课题");
    const session2 = await pop(topic2, "会话");
    await type(session2, third);
    await oneDraft(session2, third);
    const material2 = await pop(session2, "右栏");
    await click(material2, menu);
    await click(material2, ".db-window-menu header button");
    await count(1);
    assert.equal(active()[0], topic2);
    if (!(await js(topic2, '!!document.querySelector("[data-preserved=original-chat]")?.getClientRects().length')))
      await click(topic2, ".bc-row[data-role=subchat]");
    await oneDraft(topic2, third);
    await retained(topic2, report, "original-reports");
    console.log("PASS: gather leaves the topic open and returns its session and material.");
    const session3 = await pop(topic2, "会话");
    await pop(session3, "右栏");
    await click(main, menu);
    await click(main, ".db-window-gather");
    await count(0);
    await until(main, visible(topicTab + ".is-active"));
    if (!(await js(main, '!!document.querySelector("[data-preserved=original-chat]")?.getClientRects().length')))
      await click(main, ".bc-row[data-role=subchat]");
    await oneDraft(main, third);
    await retained(main, report, "original-reports");
    assert.equal(await js(main, "!!document.querySelector(" + JSON.stringify(menu) + ")"), false);
    console.log("PASS: merge all restores the entire hierarchy, menu disappears, no duplicate composer.");
    const layout = async (w, selector, phase) => {
      await until(w, visible(selector));
      await wait(100);
      const [x, y, width, height, ww, wh] = await js(
        w,
        "(()=>{const r=" +
          visible(selector) +
          ".getBoundingClientRect();return [r.x,r.y,r.width,r.height,innerWidth,innerHeight]})()",
      );
      console.log(phase, selector, [x, y, width, height].map(Math.round).join(","), "viewport", ww, wh);
      assert(
        width > 100 && height > 12 && x >= -1 && y >= -1 && x + width <= ww + 1 && y + height <= wh + 1,
        phase + " is clipped",
      );
      return width;
    };
    const before = await layout(main, pane, "expanded");
    await layout(main, box, "expanded");
    const side = await pop(main, "右栏");
    await layout(side, pane, "detached");
    await layout(main, box, "detached");
    side.close();
    await count(0);
    const after = await layout(main, pane, "returned");
    await layout(main, box, "returned");
    assert(Math.abs(after - before) < 2, "pane width not preserved");
    const editor = ".db-files .cm-content";
    const dirty = '[data-editor-path="note.txt"][data-dirty=true]';
    await click(main, "[data-testid=srp-new-tab]");
    await click(main, "[data-testid=srp-open-files]");
    await click(main, '[data-topic-file="note.txt"]');
    await until(main, visible(editor));
    await tag(main, editor, "editor");
    await js(main, visible(editor) + ".focus()");
    await main.webContents.insertText("保留未保存修改");
    await until(main, visible(dirty));
    async function checkUnsaved(w) {
      await retained(w, editor, "editor");
      await until(w, visible(dirty));
      assert(await js(w, visible(editor) + '.textContent.includes("保留未保存修改")'));
      assert.equal(fs.readFileSync(path.join(items[0].workspaceRoot, "note.txt"), "utf8"), "original");
    }
    const filePane = await pop(main, "右栏");
    await checkUnsaved(filePane);
    await js(filePane, visible(editor) + ".focus()");
    await filePane.webContents.insertText("独立窗输入");
    await until(filePane, visible(editor) + '.textContent.includes("独立窗输入")');
    await click(filePane, ".db-window-bar .db-window-grip");
    await count(0);
    await checkUnsaved(main);
    assert(await js(main, visible(editor) + '.textContent.includes("独立窗输入")'));
    await js(main, visible(editor) + ".focus()");
    await main.webContents.insertText("合并后续写");
    await until(main, visible(editor) + '.textContent.includes("合并后续写")');
    await checkUnsaved(main);
    console.log("PASS: dirty CodeMirror document remains editable before, during and after transfer, source file untouched.");
    const feed = (text) => visible(".bc-feed") + "?.innerText.includes(" + JSON.stringify(text) + ")";
    await type(main, "流式实验");
    await click(main, ".bc-send:enabled");
    await until(main, feed("第一段回复"));
    await type(main, "子会话草稿");
    const live = await pop(main, "会话");
    await oneDraft(live, "子会话草稿");
    await checkUnsaved(live);
    await click(main, ".bc-home");
    await until(main, visible(".bc-home[aria-current=true]"));
    await type(main, "主会话草稿");
    await verify(main, "主会话草稿");
    await oneDraft(live, "子会话草稿");
    stream.more();
    await until(live, feed("第二段回复"));
    assert(!(await js(main, feed("第二段回复"))));
    live.close();
    await count(0);
    assert(
      await js(main, "!!" + visible(".bc-home[aria-current=true]")),
      "A background return must not switch the active conversation",
    );
    await verify(main, "主会话草稿");
    await click(main, ".bc-row[data-role=subchat]");
    await until(main, visible(".bc-row[data-role=subchat][aria-current=true]"));
    await verify(main, "子会话草稿");
    stream.finish();
    await until(main, feed("第三段回复"));
    await until(main, "!(" + visible(".bc-running") + ")");
    for (const text of ["第一段回复", "第二段回复", "第三段回复"]) assert(await js(main, feed(text)));
    await checkUnsaved(main);
    await click(main, ".bc-home");
    await until(main, visible(".bc-home[aria-current=true]"));
    await verify(main, "主会话草稿");
    await click(main, ".bc-row[data-role=subchat]");
    await verify(main, "子会话草稿");
    assert.equal(stream.sends, 1);
    console.log(
      "PASS: single Host send with three streamed chunks before, during and after detachment; two independent drafts remain distinct.",
    );
  }

  app
    .whenReady()
    .then(check)
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
}
