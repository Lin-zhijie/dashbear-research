// 主窗口按课题请求会话，路径只能来自科研内核。独立进程通过高级序列化接收二进制附件。
const path = require("node:path"),
  fs = require("node:fs/promises");
const { fork } = require("node:child_process");
const { workbenchDir } = require("../../../shared/dashbear-home.cjs");
const { isCreatorTopicId } = require("./topic-creator.cjs");
const { createTaskbarBadge } = require("../taskbar-badge.cjs");
function loadNativeImage() {
  try {
    return require("electron")?.nativeImage;
  } catch {
    return undefined;
  }
}
const operations = new Set(
    "listRoles capabilityCatalog saveRole readSouls saveSoul previewRole readBackgroundAgent configureBackgroundAgent readTopicMemory editTopicMemory readSuggestions dismissSuggestions configureExperience paneReceipt openOutput prepareRun setSessionRuns refreshSessionRuns listProviders listModelCatalog getModelPolicy saveModelPolicy openTopicCreator updateTopicCreatorContext discardTopicCreator listTopicActivity listBotSessions pageChat searchSessions configureBot createSession selectSession renameSession archiveSession restoreSession resumeInterruptedWorkers getSnapshot readHistory listTurnOutline listChildTasks readChildHistory findMessages getBranchOffer branchSession markRead getReceipt dismissDelivery saveDraft queueMessage steerMessage sendMessage stopTurn respond getOptions stopAgent serviceStatus setOption getContextUsage uploadAttachment readAttachment removeAttachment".split(
    " ",
  ),
);
async function chatScope(lookup, id) {
  if (typeof id !== "string" || !id.trim()) throw Error("请核对课题登记");
  const topic = await lookup(id);
  const root = topic.workspaceRoot;
  const mark = JSON.parse(await fs.readFile(path.join(root, ".dashbear", "topic-auth.json"), "utf8"));
  if (
    topic.id !== id ||
    topic.status !== "active" ||
    mark.protocol !== "dashbear-topic-auth/v1" ||
    mark.topicId !== id ||
    mark.workspaceRoot !== root ||
    mark.status !== "active" ||
    mark.managedBy !== "dashbear-research-kernel" ||
    !mark.nonce ||
    typeof mark.nonce !== "string" ||
    typeof mark.issuedAt !== "string"
  )
    throw Error("课题登记已变化，请重新核对");
  return { cwd: root, topicTitle: topic.title };
}
async function scopeRoot(lookup, id) {
  return (await chatScope(lookup, id)).cwd;
}
function registerChat({ app, ipcMain, shell }, window, lookup, {
  sources = async () => [], runTool, createTopic, lookupArtifact, protectRuns, onBackgroundChange, onMemoryFailure, onChatFrame,
} = {}) {
  const { track, reset, close } = require("./run-protection.cjs").protectSessionRuns(protectRuns);
  let child,
    next = 0,
    closing = false;
  const pending = new Map();
  const taskbarBadge = createTaskbarBadge({ app, nativeImage: loadNativeImage(), getWindow: window });
  const initialWindow = window?.();
  if (initialWindow) taskbarBadge.attachWindow(initialWindow);
  app?.on?.("browser-window-created", (_event, createdWindow) => {
    // browser-window-created 在 new BrowserWindow() 返回前同步触发，微任务后再比对主窗口引用。
    queueMicrotask(() => {
      if (createdWindow && createdWindow === window?.()) taskbarBadge.attachWindow(createdWindow);
    });
  });
  // 只合并同时到达的只读请求。切换路径、身份变化、失败重试和真正的写入都重新核对登记。
  const readingScopes = new Map();
  function readScope(topicId) {
    const current = readingScopes.get(topicId);
    if (current) return current;
    const task = chatScope(lookup, topicId).finally(() => readingScopes.delete(topicId));
    readingScopes.set(topicId, task);
    return task;
  }
  // 旁路通知不改变聊天操作的结果，历史记录不可用时也不重复派发。
  async function notify(callback, payload) {
    try { await callback?.(payload); } catch {}
  }
  function start() {
    const worker = fork(path.join(__dirname, "worker.cjs"), [workbenchDir(app.getPath("userData"))], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      serialization: "advanced",
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    function gone() {
      if (child !== worker) return;
      child = null;
      reset();
      for (const { reject } of pending.values()) reject(Error("聊天宿主退出，操作结果未知，请刷新后核对"));
      pending.clear();
      const wc = window()?.webContents;
      if (wc && !wc.isDestroyed()) wc.send("chat:offline");
      try {
        taskbarBadge.handleEvent({ type: "offline" });
      } catch { /* 任务栏角标更新失败不得影响聊天宿主。 */ }
    }
    worker.once("exit", gone);
    worker.once("error", gone);
    worker.on("message", async ({ id, value, error, backgroundReported, frame, lookupRun, memoryTopic, suggestion, openPane, memoryFailure, lookupArtifact: artifactReq, createTopic: createReq }) => {
      if (worker !== child) return;
      if (openPane) {
        const wc = window()?.webContents;
        if (!closing && wc && !wc.isDestroyed()) wc.send("chat:open-pane", openPane);
        else if (worker.connected) worker.send({ op: "paneReceipt", input: { id: openPane.id, status: "hidden" } }, () => {});
        return;
      }
      if (suggestion) {
        const wc = window()?.webContents;
        if (wc && !wc.isDestroyed()) wc.send("chat:suggestion", suggestion);
        return;
      }
      if (memoryFailure) return notify(onMemoryFailure, memoryFailure);
      if (artifactReq) {
        let record;
        if (typeof lookupArtifact === "function") {
          try {
            record = await lookupArtifact(artifactReq.topicId, artifactReq.ref);
          } catch {
            record = undefined;
          }
        }
        if (child === worker && worker.connected) worker.send({ artifactLookupId: id, artifactRecord: record }, () => {});
        return;
      }
      if (createReq) {
        if (typeof createTopic !== "function") {
          if (child === worker && worker.connected)
            worker.send({ createTopicId: id, topicError: "当前宿主未启用 AI 建课题能力" }, () => {});
          return;
        }
        try {
          const topicResult = await createTopic(createReq);
          if (child === worker && worker.connected) worker.send({ createTopicId: id, topicResult }, () => {});
        } catch (err) {
          if (child === worker && worker.connected)
            worker.send({ createTopicId: id, topicError: err?.message || String(err) }, () => {});
        }
        return;
      }
      if (memoryTopic) {
        const record = await scopeRoot(lookup, memoryTopic).catch(() => undefined);
        if (child === worker && worker.connected) worker.send({ lookupId: id, record }, () => {});
        return;
      }
      if (lookupRun) {
        // 内核凭据留在主进程。目录只从当前课题内的登记记录取得。
        const { topicId, runId } = lookupRun;
        let record;
        try {
          const { run } = await runTool("research_get_run", { runId });
          if (run?.id === runId && run.topicId === topicId)
            record = { id: run.id, title: run.title, topicId, directoryPath: run.directoryPath };
        } catch {
          // 读取失败的已有关联保留，交由会话标明当前不可用。
        }
        if (child === worker && worker.connected) worker.send({ lookupId: id, record }, () => {});
        return;
      }
      if (frame) {
        void notify(onChatFrame, frame);
        if (frame.type === "updated" && frame.session) {
          track(frame.session);
          try {
            taskbarBadge.handleEvent({ type: "update", session: frame.session });
          } catch { /* 任务栏角标更新失败不得阻塞事件推送。 */ }
        }
        const wc = window()?.webContents;
        if (wc && !wc.isDestroyed()) wc.send("chat:frame", frame);
        return;
      }
      const task = pending.get(id);
      pending.delete(id);
      if (task) error ? task.reject(Object.assign(Error(error), { backgroundReported })) : task.resolve(value);
    });
    return worker;
  }
  async function request(op, input, scope, registry) {
    if (closing) throw Error("聊天宿主正在退出");
    child ??= start();
    return new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      child.send({ id, op, input, ...scope, registry }, (error) => {
        if (error) {
          pending.delete(id);
          reject(error);
        }
      });
    });
  }
  // 插件重载会撤掉旧活连接。序号确保跨 IPC 的慢扫描不能复活已停用的角色。
  let revision = 0;
  async function sync(force = false) {
    const token = revision;
    const list = await sources();
    if (token !== revision) return sync();
    return { sources: list, revision, force };
  }
  ipcMain.handle("chat:request", async (event, op, input) => {
    const valid = () =>
      !closing &&
      event.sender === window()?.webContents &&
      !event.sender.isDestroyed() &&
      event.senderFrame === event.sender.mainFrame;
    if (!valid() || !operations.has(op)) throw Error("无效聊天入口");
    if (op === "paneReceipt") return child ? request(op, input) : false;
    const roleConfig = ["readSouls", "saveSoul", "previewRole"].includes(op);
    const needsTopic = roleConfig ? input?.topicId !== undefined : [
      "readTopicMemory", "editTopicMemory", "readSuggestions", "dismissSuggestions",
      "prepareRun",
      "setSessionRuns",
      "refreshSessionRuns",
      "openOutput",
      "createSession",
      "listBotSessions",
      "pageChat",
      "listChildTasks",
      "readChildHistory",
      "sendMessage",
      "queueMessage",
      "steerMessage",
      "branchSession",
      "getOptions",
      "stopAgent",
      "serviceStatus",
      "setOption",
    ].includes(op);
    const topicId = typeof input === "string" ? input : input?.topicId;
    const creatorOp = ["openTopicCreator", "updateTopicCreatorContext", "discardTopicCreator"].includes(op);
    const isCreator = creatorOp || isCreatorTopicId(topicId);
    const reading = op === "readSuggestions" || op === "listBotSessions" || op === "getOptions" || (op === "pageChat" && input?.action === "read");
    let scope;
    if (isCreator) {
      if (op === "openTopicCreator" || op === "updateTopicCreatorContext") {
        const candidate = typeof input?.creatorContext?.folderPath === "string" ? input.creatorContext.folderPath.trim() : "";
        if (candidate && path.isAbsolute(candidate)) {
          try {
            const stat = await fs.stat(candidate);
            if (stat.isDirectory()) scope = { cwd: await fs.realpath(candidate) };
          } catch {}
        }
      }
    } else if (needsTopic) {
      scope = await (reading ? readScope(topicId) : chatScope(lookup, topicId));
    }
    if (op === "prepareRun") {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title || title.length > 160 || !/^[\w:-]{1,160}$/.test(input.requestId || ""))
        throw Error("请核对新任务标题与请求标识");
      if (!valid()) throw Error("窗口已切换");
      const result = await runTool("research_create_run", {
        topicId: input.topicId,
        runType: "explore",
        title,
        goal: title,
        workspaceMode: "none",
        idempotencyKey: "workbench-" + input.requestId,
      });
      if (!result?.run?.id) throw Error("未能确认任务创建结果，请在任务页核对");
      return { id: result.run.id, title: result.run.title };
    }
    // capabilityCatalog uses the snapshot from listRoles and refreshRoles. Do not rescan on every switch.
    const registry = roleConfig || (op === "pageChat" && (input?.action !== "read" || !input.discussionId)) || [
      "listRoles",
      "saveRole",
      "createSession",
      "sendMessage",
      "queueMessage",
      "steerMessage",
      "resumeInterruptedWorkers",
      "branchSession",
      "openOutput",
    ].includes(op)
      ? await sync()
      : undefined;
    if (!valid()) throw Error("窗口已切换");
    const result = await request(op, input, scope, registry);
    if (op === "configureBackgroundAgent" && result.version !== input.version)
      void notify(onBackgroundChange, result);
    if (op === "listTopicActivity" && Array.isArray(result)) {
      try {
        result.forEach(track);
        taskbarBadge.handleEvent({ type: "snapshot", rows: result });
      } catch { /* 任务栏角标更新失败不得影响列表返回。 */ }
    } else if (op === "getSnapshot" && result?.session) {
      try {
        track(result.session);
        taskbarBadge.handleEvent({ type: "update", session: result.session });
      } catch { /* 任务栏角标更新失败不得影响快照返回。 */ }
    }
    if (op !== "openOutput") return result;
    if (!valid()) throw Error("窗口已切换");
    const error = await shell.openPath(result);
    if (error) throw Error(error);
  });
  const stopDictation = new AbortController();
  const dictationTasks = new Set();
  // 等编辑器同意退出后再终止连接，取消关闭窗口不会中断聊天。
  const shutdown = () => {
    closing = true;
    stopDictation.abort();
    close();
    const stopping = Promise.allSettled(dictationTasks);
    if (!child) return dictationTasks.size ? stopping : null;
    const worker = child;
    const stopped = new Promise((resolve) => {
      const timer = setTimeout(() => worker.kill(), 7500);
      worker.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      if (worker.connected) worker.send({ op: "shutdown" }, () => {});
    });
    return Promise.all([stopping, stopped]);
  };
  shutdown.readBackgroundAgent = () => request("readBackgroundAgent");
  // 仅主进程的语音入口可用。聊天子进程只收到原会话标识，不接收词库或听写稿。
  shutdown.polishDictation = input => require("./dictation.cjs").polishDictation(input, {
    dir: workbenchDir(app.getPath("userData")),
    closing: stopDictation.signal,
    run(...args) {
      // 界面超时可以先回填原稿，桌面退出则等临时 CLI 与目录回收完毕。
      const task = require("./memory-cli.cjs").isolatedProposal(...args).finally(() => dictationTasks.delete(task));
      dictationTasks.add(task);
      return task;
    },
    readDefault: shutdown.readBackgroundAgent,
    readContext: async ({ topicId, sessionId }) => {
      const scope = isCreatorTopicId(topicId) ? undefined : await readScope(topicId);
      return request("dictationContext", { topicId, sessionId }, scope);
    },
  });
  shutdown.assertIdle = async () => {
    if (!child) return;
    if (pending.size) throw Error("聊天请求尚未完成，请稍后重试。");
    const id = ++next;
    let timer;
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error("暂时无法确认聊天状态，请稍后重试。")), 4000);
        pending.set(id, { resolve, reject });
        child.send({ id, op: "updateIdle" }, error => { if (error) reject(error); });
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
  shutdown.refreshRoles = async () => {
    revision++;
    if (!child?.connected) return;
    const registry = await sync(true);
    if (child?.connected) child.send({ op: "refreshRoles", registry });
  };
  return shutdown;
}
module.exports = { registerChat, scopeRoot };
