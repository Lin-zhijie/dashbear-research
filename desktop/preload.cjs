const { contextBridge, ipcRenderer } = require("electron");

// 先接收帧再读水位。快照覆盖的旧帧去重，切页时调用返回的清理函数。
const chat = Object.fromEntries("listRoles capabilityCatalog saveRole readSouls saveSoul previewRole readBackgroundAgent configureBackgroundAgent readTopicMemory editTopicMemory readSuggestions dismissSuggestions configureExperience openOutput setSessionRuns refreshSessionRuns prepareRun listProviders listModelCatalog getModelPolicy saveModelPolicy openTopicCreator updateTopicCreatorContext discardTopicCreator listTopicActivity listBotSessions pageChat searchSessions configureBot createSession selectSession renameSession archiveSession restoreSession resumeInterruptedWorkers getSnapshot readHistory listTurnOutline listChildTasks readChildHistory findMessages getBranchOffer branchSession markRead getReceipt dismissDelivery saveDraft queueMessage steerMessage sendMessage stopTurn respond getOptions stopAgent serviceStatus setOption getContextUsage uploadAttachment readAttachment removeAttachment"
  .split(" ").map(op => [op, input => ipcRenderer.invoke("chat:request", op, input)]));
chat.readBackgroundHistory = () => ipcRenderer.invoke("manager:background-history");
// 只有主窗口的受信任渲染器能确认本次定位。向聊天进程只回传状态码。
chat.onOpenPane = receive => {
  let closed = false;
  const listener = async (_, { id, topicId, sessionId, messageId, href }) => {
    const reply = status => ipcRenderer.invoke("chat:request", "paneReceipt", { id, status });
    let status = "missing";
    try {
      status = await receive({ topicId, sessionId, messageId, href }, async () =>
        !closed && await reply("claim") && !closed);
    } catch {}
    await reply(status).catch(() => {});
  };
  ipcRenderer.on("chat:open-pane", listener);
  return () => { closed = true; ipcRenderer.removeListener("chat:open-pane", listener); };
};
// 建议不进聊天日志。切回会话时仅可取回本次宿主进程仍有效的候选。
chat.onSuggestion = receive => {
  const listener = (_, { sessionId, turnId, suggestions }) => receive({
    sessionId, turnId, suggestions: suggestions.slice(0, 3).map(({ kind, text }) => ({ kind, text })),
  });
  const offline = () => receive({ sessionId: "", turnId: "", suggestions: [] });
  ipcRenderer.on("chat:suggestion", listener);
  ipcRenderer.on("chat:offline", offline);
  return () => {
    ipcRenderer.removeListener("chat:suggestion", listener);
    ipcRenderer.removeListener("chat:offline", offline);
  };
};
chat.subscribe = (scope, receive, onError) => {
  let active = true, queue = [], seq = -1, currentTopicId = scope.topicId;
  const offline = () => { if (active) onError?.("聊天宿主已退出，请重新加载会话"); };
  function accept(frame) {
    if (!active) return;
    if (frame.type === "topicCreated") {
      if (frame.promoted && frame.previousTopicId === currentTopicId) currentTopicId = frame.topicId;
      return;
    }
    if (frame.seq <= seq) return;
    seq = frame.seq;
    receive(frame);
  }
  const listener = (_, frame) => {
    if (frame.sessionId !== scope.sessionId) return;
    const matchesTopic =
      frame.topicId === currentTopicId ||
      (frame.type === "topicCreated" && frame.previousTopicId === currentTopicId);
    if (!matchesTopic) return;
    if (queue) queue.push(frame);
    else accept(frame);
  };
  ipcRenderer.on("chat:frame", listener);
  ipcRenderer.on("chat:offline", offline);
  chat.getSnapshot(scope).then(snapshot => {
    if (!active) return;
    accept({ ...scope, ...snapshot, seq: snapshot.session.seq, type: "snapshot" });
    const pending = queue;
    queue = null;
    pending.forEach(accept);
  }).catch(error => {
    if (active) {
      queue = null;
      active = false;
      onError?.(error?.message || String(error || "读取会话失败"));
    }
  });
  return () => {
    active = false;
    ipcRenderer.removeListener("chat:frame", listener);
    ipcRenderer.removeListener("chat:offline", offline);
  };
};
chat.onPageActivity = callback => {
  const listener = (_, frame) => {
    if (frame.type === "appended" || frame.type === "replacement")
      callback({ topicId: frame.topicId, sessionId: frame.sessionId });
  };
  ipcRenderer.on("chat:frame", listener);
  return () => ipcRenderer.removeListener("chat:frame", listener);
};
chat.onSessionChanged = (callback, onOffline) => {
  const listener = (_, frame) => { if (frame.type === "updated") callback(frame.session); };
  const offline = () => onOffline();
  ipcRenderer.on("chat:frame", listener);
  if (onOffline) ipcRenderer.on("chat:offline", offline);
  return () => {
    ipcRenderer.removeListener("chat:frame", listener);
    if (onOffline) ipcRenderer.removeListener("chat:offline", offline);
  };
};
chat.onTopicCreated = callback => {
  const listener = (_, frame) => { if (frame.type === "topicCreated") callback(frame); };
  ipcRenderer.on("chat:frame", listener);
  return () => ipcRenderer.removeListener("chat:frame", listener);
};
// 所有展开的目录共用一个 IPC 监听器，不向页面传递 Electron 事件。
let nextDirectoryId = 0;
const directories = new Map();
ipcRenderer.on("manager:topic-directory", (_event, id, failed) => {
  const subscription = directories.get(id);
  if (!subscription) return;
  if (failed) {
    directories.delete(id);
    subscription.onError();
  } else subscription.onChange();
});

function subscribeRenderer(channel, handler) {
  const listener = (_event, ...args) => handler(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("dashbear", {
  workspaceFrames: {
    reserve: () => ipcRenderer.sendSync("workspace-frame:reserve"),
    place: (id, key, bounds) => ipcRenderer.send("workspace-frame:place", id, key, bounds),
    release: id => ipcRenderer.send("workspace-frame:release", id),
  },
  windows: {
    reserve: (key, x, y) => ipcRenderer.sendSync("workspace:reserve", key, x, y),
    release: key => ipcRenderer.send("workspace:release", key),
    focus: key => ipcRenderer.send("workspace:focus", key),
    onClose: callback => subscribeRenderer("workspace:close", callback),
    onVisibility: callback => subscribeRenderer("workspace:visibility", callback),
  },
  speech: {
    state: () => ipcRenderer.invoke("speech:state"),
    install: () => ipcRenderer.invoke("speech:install"),
    cancelInstall: () => ipcRenderer.invoke("speech:cancel-install"),
    importFiles: () => ipcRenderer.invoke("speech:import"),
    uninstall: () => ipcRenderer.invoke("speech:uninstall"),
    configure: value => ipcRenderer.invoke("speech:configure", value),
    arm: () => ipcRenderer.invoke("speech:arm"),
    disarm: () => ipcRenderer.invoke("speech:disarm"),
    transcribe: input => ipcRenderer.invoke("speech:transcribe", input),
    cancel: id => ipcRenderer.invoke("speech:cancel", id),
    subscribe: listener => subscribeRenderer("speech:changed", listener),
    onSuspend: listener => subscribeRenderer("speech:suspend", listener),
  },
  browser: {
    acquire: (topicId, mode) => ipcRenderer.invoke("browser:acquire", topicId, mode),
    release: lease => ipcRenderer.invoke("browser:release", lease),
    library: topicId => ipcRenderer.invoke("browser:library", topicId),
    change: (topicId, action, lease) => ipcRenderer.invoke("browser:change", topicId, action, lease),
    sites: topicId => ipcRenderer.invoke("browser:sites", topicId),
    clear: (topicId, origin) => ipcRenderer.invoke("browser:clear", topicId, origin),
    subscribe(handler) {
      const listener = (_, event) => handler(event);
      ipcRenderer.on("browser:event", listener);
      return () => ipcRenderer.removeListener("browser:event", listener);
    },
  },
  developmentRoot: globalThis.process?.env?.DASHBEAR_DEV_PROFILE,
  chat,
  desk: (op, data) => ipcRenderer.invoke("desk:request", op, data),
  terminal: (token, data) => ipcRenderer.send("desk:terminal", token, data),
  onTerminal(token, callback) {
    const handler = (_, id, frame) => { if (id === token) callback(frame); };
    ipcRenderer.on("desk:frame", handler);
    return () => ipcRenderer.removeListener("desk:frame", handler);
  },
  appUpdate: action => ipcRenderer.invoke("manager:app-update", action),
  onAppUpdate(callback) {
    const handler = (_, state) => callback(state);
    ipcRenderer.on("manager:update-state", handler);
    return () => ipcRenderer.removeListener("manager:update-state", handler);
  },
  sendFeedback: data => ipcRenderer.invoke("manager:feedback", data),
  getState: () => ipcRenderer.invoke("manager:get-state"),
  startKernel: () => ipcRenderer.invoke("manager:start-kernel"),
  stopKernel: () => ipcRenderer.invoke("manager:stop-kernel"),
  restartKernel: () => ipcRenderer.invoke("manager:restart-kernel"),
  detectAgents: () => ipcRenderer.invoke("manager:detect-agents"),
  setAgentMcp: (id, enabled) => ipcRenderer.invoke("manager:set-agent-mcp", id, enabled),
  listTools: () => ipcRenderer.invoke("manager:list-tools"),
  listCli: () => ipcRenderer.invoke("manager:list-cli"),
  listDocs: () => ipcRenderer.invoke("manager:list-docs"),
  readDoc: name => ipcRenderer.invoke("manager:read-doc", name),
  listTopics: () => ipcRenderer.invoke("manager:list-topics"),
  getTopicAgents: topicId => ipcRenderer.invoke("manager:get-topic-agents", topicId),
  saveTopicAgents: request => ipcRenderer.invoke("manager:save-topic-agents", request),
  getTopicReadme: topicId => ipcRenderer.invoke("manager:get-topic-readme", topicId),
  saveTopicReadme: request => ipcRenderer.invoke("manager:save-topic-readme", request),
  createTopic: request => ipcRenderer.invoke("manager:create-topic", request),
  renameTopic: request => ipcRenderer.invoke("manager:rename-topic", request),
  deleteTopic: topic => ipcRenderer.invoke("manager:delete-topic", topic),
  listCommits: request => ipcRenderer.invoke("manager:list-commits", request),
  getCommit: request => ipcRenderer.invoke("manager:get-commit", request),
  listRuns: request => ipcRenderer.invoke("manager:list-runs", request),
  getRun: runId => ipcRenderer.invoke("manager:get-run", runId),
  previewRunCleanup: input => ipcRenderer.invoke("manager:run-cleanup-preview", input),
  runCleanupHistory: () => ipcRenderer.invoke("manager:run-cleanup-history"),
  restoreCleanedRun: runId => ipcRenderer.invoke("manager:run-cleanup-restore", {runId}),
  protectRunFiles: (topicId, paths, runIds = []) => ipcRenderer.invoke("manager:run-cleanup-protect", {topicId, paths, runIds}),
  deleteRun: run => ipcRenderer.invoke("manager:delete-run", run),
  getRunSettings: () => ipcRenderer.invoke("manager:get-run-settings"),
  saveRunSettings: input => ipcRenderer.invoke("manager:save-run-settings", input),
  setRunFavorite: request => ipcRenderer.invoke("manager:set-run-favorite", request),
  releaseRunWorkspace: request => ipcRenderer.invoke("manager:release-run-workspace", request),
  validatePatch: request => ipcRenderer.invoke("manager:validate-patch", request),
  applyPatch: request => ipcRenderer.invoke("manager:apply-patch", request),
  reversePatch: request => ipcRenderer.invoke("manager:reverse-patch", request),
  reconcileRuns: request => ipcRenderer.invoke("manager:reconcile-runs", request),
  getTopicHandoff: topicId => ipcRenderer.invoke("manager:get-topic-handoff", topicId),
  listTopicFiles: request => ipcRenderer.invoke("manager:list-topic-files", request),
  watchTopicDirectory(request, onChange, onError) {
    const id = ++nextDirectoryId;
    directories.set(id, { onChange, onError });
    try { ipcRenderer.send("manager:watch-topic-directory", id, request); }
    catch {
      directories.delete(id);
      onError();
    }
    return () => {
      if (directories.delete(id)) ipcRenderer.send("manager:unwatch-topic-directory", id);
    };
  },
  listTopicReports: topicId => ipcRenderer.invoke("manager:list-topic-reports", topicId),
  ensureReportsDir: topicId => ipcRenderer.invoke("manager:ensure-reports-dir", topicId),
  mcodeAccount: {
    status: () => ipcRenderer.invoke("manager:mcode-status"),
    login: (id, region) => ipcRenderer.invoke("manager:mcode-login", id, region),
    cancel: id => ipcRenderer.invoke("manager:mcode-cancel", id),
    onChallenge(callback) {
      const listener = (_, data) => callback(data);
      ipcRenderer.on("manager:mcode-challenge", listener);
      return () => ipcRenderer.removeListener("manager:mcode-challenge", listener);
    },
  },
  getAgentUsage: options => ipcRenderer.invoke("manager:get-agent-usage", options),
  saveTopicFile: request => ipcRenderer.invoke("manager:save-topic-file", request),
  readTopicFile: request => ipcRenderer.invoke("manager:read-topic-file", request),
  readTopicDocx: request => ipcRenderer.invoke("manager:read-topic-docx", request),
  openTopicFile: request => ipcRenderer.invoke("manager:open-topic-file", request),
  revealTopicFile: request => ipcRenderer.invoke("manager:reveal-topic-file", request),
  listRunFiles: request => ipcRenderer.invoke("manager:list-run-files", request),
  readRunDocument: request => ipcRenderer.invoke("manager:read-run-document", request),
  openRunPath: request => ipcRenderer.invoke("manager:open-run-path", request),
  // 模块化插件通用桥接（无硬编码特定领域逻辑）
  listPlugins: () => ipcRenderer.invoke("manager:list-plugins"),
  reloadPlugins: () => ipcRenderer.invoke("manager:reload-plugins"),
  setEnabledPlugins: enabledIds => ipcRenderer.invoke("manager:set-enabled-plugins", enabledIds),
  setPluginPaths: paths => ipcRenderer.invoke("manager:set-plugin-paths", paths),
  listPluginGuidance: pluginId => ipcRenderer.invoke("manager:list-plugin-guidance", pluginId),
  previewL1: topicId => ipcRenderer.invoke("manager:l1-preview", topicId),
  inspectL1: () => ipcRenderer.invoke("manager:l1-inspect"),
  syncL1: request => ipcRenderer.invoke("manager:l1-sync", request),
  savePluginGuidanceEntry: request =>
    ipcRenderer.invoke("manager:save-plugin-guidance-entry", request),
  resetPluginGuidanceEntry: request =>
    ipcRenderer.invoke("manager:reset-plugin-guidance-entry", request),
  pluginInvoke: request => ipcRenderer.invoke("manager:plugin-invoke", request),
  onBackgroundRefresh(callback) {
    const handler = (_, { topicId, pluginId }) => callback({ topicId, pluginId });
    ipcRenderer.on("manager:background-refresh", handler);
    return () => ipcRenderer.removeListener("manager:background-refresh", handler);
  },
  listTopicArtifacts: request => ipcRenderer.invoke("manager:list-topic-artifacts", request),
  resolveArtifactWorkspace: request => ipcRenderer.invoke("manager:resolve-artifact-workspace", request),
  resolvePluginAsset: request => ipcRenderer.invoke("manager:resolve-plugin-asset", request),
  listPluginBacklinks: request => ipcRenderer.invoke("manager:list-plugin-backlinks", request),
  pluginFsRead: request => ipcRenderer.invoke("manager:plugin-fs-read", request),
  pluginFsWrite: request => ipcRenderer.invoke("manager:plugin-fs-write", request),
  pluginFsOpen: request => ipcRenderer.invoke("manager:plugin-fs-open", request),
  openPluginStandalone: request => ipcRenderer.invoke("manager:open-plugin-standalone", request),
  validateLinkFile: (topicId, relativePath) => ipcRenderer.invoke("manager:validate-link-file", topicId, relativePath),
  openExternalUrl: url => ipcRenderer.invoke("manager:open-external-url", url),
  listGuidance: options => ipcRenderer.invoke("manager:list-guidance", options),
  getGuidanceRaw: input => ipcRenderer.invoke("manager:get-guidance-raw", input),
  saveGuidanceCategory: category =>
    ipcRenderer.invoke("manager:save-guidance-category", category),
  saveGuidanceEntry: entry =>
    ipcRenderer.invoke("manager:save-guidance-entry", entry),
  resetGuidanceEntry: entryId =>
    ipcRenderer.invoke("manager:reset-guidance-entry", entryId),
  getGuidanceFlow: options =>
    ipcRenderer.invoke("manager:get-guidance-flow", options),
  manageGuidanceInstructions: request =>
    ipcRenderer.invoke("manager:manage-guidance-instructions", request),
  manageL4Rules: request =>
    ipcRenderer.invoke("manager:manage-l4-rules", request),
  importGuidanceMarkdown: () =>
    ipcRenderer.invoke("manager:import-guidance-markdown"),
  listInteractions: limit => ipcRenderer.invoke("manager:list-interactions", limit),
  chooseRoot: title => ipcRenderer.invoke("manager:choose-root", title),
  inspectDirectory: (dirPath, mode) => ipcRenderer.invoke("manager:inspect-directory", dirPath, mode),
  addPlugin: () => ipcRenderer.invoke("manager:add-plugin"),
  openConfig: () => ipcRenderer.invoke("manager:open-config"),
  setTitleBarTheme: request => ipcRenderer.invoke("manager:set-titlebar-theme", request),
  onState: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("manager:state", listener);
    return () => ipcRenderer.removeListener("manager:state", listener);
  },
  onHistoryNavigate: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("manager:history-navigate", listener);
    return () => ipcRenderer.removeListener("manager:history-navigate", listener);
  },
});
