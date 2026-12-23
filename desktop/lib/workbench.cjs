const path = require("node:path");
const { createHost } = require("./herdr.cjs");
const { makeTools } = require("./workbench-tools.cjs");
const { makeProviders, sessionRoute } = require("./workbench-providers.cjs");

function registerWorkbench({ app, ipcMain, safeStorage }, window, lookup) {
  const dir = path.join(app.getPath("userData"), "workbench");
  const tools = makeTools(dir),
    providers = makeProviders(dir, safeStorage);
  const catalogs = new Map();
  const hosts = new Map(),
    streams = new Map();
  function valid(event) {
    const wc = window()?.webContents;
    return wc && !wc.isDestroyed() && event.sender === wc && event.senderFrame === wc.mainFrame;
  }
  const release = (token) => {
    const stream = streams.get(token);
    streams.delete(token);
    stream?.stop?.();
  };
  const clear = () => {
    for (const token of streams.keys()) release(token);
  };
  app.on("before-quit", clear);
  ipcMain.on("desk:terminal", (event, token, data) => {
    if (valid(event)) streams.get(token)?.write?.(data);
  });
  ipcMain.handle("desk:request", async (event, op, d = {}) => {
    if (!valid(event)) throw Error("仅限桌面主窗口使用");
    if (op === "release") return release(d.token);
    if (op === "tools") {
      if (d.refresh) tools.refresh();
      return tools.list();
    }
    if (op === "checkUpdate") return tools.checkUpdate(d.id, d.selected, d.version);
    if (op === "manage") {
      if (process.env.DASHBEAR_DEV_PROFILE) throw Error("开发模式不修改系统工具的安装。");
      hosts.clear();
      return tools.change(d.id, d.action, d.value, (progress) => {
        if (valid(event)) event.sender.send("desk:install-progress", d.id, progress);
      });
    }
    if (op === "provider") return providers(d.action, d);
    const key = d.topic;
    let entry = hosts.get(key);
    if (!entry || op === "create" || op === "catalog" || op === "resume" || op === "list" || op === "rename" || op === "close") {
      const [topic, all] = await Promise.all([lookup(key), tools.list()]);
      entry = hosts.get(key);
      const bin = all.find((t) => t.id === "herdr")?.selected;
      if (!bin && op === "create") return { need: "herdr" };
      if (!bin) throw Error("内置会话需要 Herdr，请前往「AI 工具管理」的「会话运行环境」安装。");
      const codexVersion = all.find((t) => t.id === "codex")?.version;
      if (
        !entry ||
        entry.root !== topic.workspaceRoot ||
        entry.bin !== bin ||
        entry.codexVersion !== codexVersion
      ) {
        entry = {
          host: createHost({ binary: bin, topic, codexVersion }),
          root: topic.workspaceRoot,
          bin,
          codexVersion,
        };
        if (hosts.size >= 24) hosts.delete(hosts.keys().next().value);
        hosts.set(key, entry);
      }
      if (op === "rename") return entry.host.rename(d.id, d.label, d.title, all.find(t => t.id === "codex")?.selected);
      if (op === "catalog") {
        const tool = all.find(t=>t.id === "codex");
        if (!tool?.selected) return [];
        const signature = JSON.stringify([key, tool.selected, tool.version, topic.workspaceRoot]);
        const cached = catalogs.get(signature);
        if (cached && cached.until > Date.now()) return cached.models;
        const models = require("./session-title.cjs").codexModels(tool.selected,topic.workspaceRoot);
        if (catalogs.size >= 8) catalogs.delete(catalogs.keys().next().value);
        catalogs.set(signature,{ models, until:Date.now()+60000 });
        return models;
      }
      if (op === "resume") {
        const agent = all.find(t => t.id === d.kind)?.selected;
        if (!agent || d.kind === "herdr") throw Error("未检测到所选 CLI");
        if (d.consent !== true) throw Error("请确认恢复目标");
        let route = [];
        if (["codex", "claude"].includes(d.kind)) {
          const profiles = ["current", "official"].includes(d.provider) ? [] : (await providers("list", {})).items;
          route = await sessionRoute(dir, d.kind, profiles, d.provider, d.model);
        }
        return entry.host.resume(d, agent, route, () => valid(event) && hosts.get(key) === entry);
      }
      if (op === "create") {
        const agent = all.find((t) => t.id === d.kind)?.selected;
        if (!agent && d.kind !== "shell") return { need: d.kind };
        return entry.host.create(d.kind, agent, undefined, (session) => {
          try {
            if (typeof d.token === "string" && valid(event) && hosts.get(key) === entry)
              event.sender.send("desk:session-opened", d.token, session);
          } catch { /* A closed renderer must not interrupt an already created pane. */ }
        });
      }
    }
    const host = entry.host;
    if (op === "predecessors") return host.predecessors(d.ids);
    if (op === "recovery") return host.recovery(d.id, d.label);
    if (op === "list") return host.list();
    if (op === "view") return host.view(d.id);
    if (op === "history") return host.history(d.id, d.cursor);
    if (op === "modelMenu" || op === "send" || op === "decideTool" || op === "permission" || op === "restartCodex") {
      const canSubmit = () =>
        valid(event) &&
        hosts.get(key) === entry &&
        ![...streams.values()].some((stream) => stream.topic === key && stream.id === d.id);
      if (op === "modelMenu") return host.modelMenu(d.id, d.label, canSubmit);
      if (op === "permission") return host.permission(d.id, d.mode, d.expected, canSubmit);
      if (op === "restartCodex") {
        tools.refresh();
        return host.restartCodex(d.id, d.stamp, d.automatic === true, canSubmit);
      }
      if (op === "send") return host.send(d.id, d.text, d.stamp, d.index, canSubmit, d.label, d.confirmed === true);
      return host.decideTool(d.id, d.stamp, d.decision, canSubmit);
    }
    if (op === "close") return host.close(d.id, d.label);
    if (op === "attach") {
      const token = d.token;
      if (typeof token !== "string" || streams.has(token)) throw Error("无效连接");
      streams.set(token, { topic: key, id: d.id });
      try {
        const channel = await host.attach(d.id, d.cols, d.rows, (frame) => {
          if (streams.has(token) && !event.sender.isDestroyed())
            event.sender.send("desk:frame", token, frame);
        });
        if (!streams.has(token) || !valid(event)) {
          channel.stop();
          return;
        }
        streams.set(token, { ...channel, topic: key, id: d.id });
      } catch (e) {
        release(token);
        throw e;
      }
    } else throw Error("未知操作");
  });
  app.on("browser-window-created", (_, win) => {
    win.webContents.on("render-process-gone", clear);
    win.webContents.on("destroyed", clear);
    win.webContents.on("did-start-navigation", (_e, _url, inPlace, main) => {
      if (main && !inPlace) clear();
    });
  });
}
module.exports = { registerWorkbench };
