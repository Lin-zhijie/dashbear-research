// The desktop bridge has a separate module graph from the MCP process.
// Retire that graph with its kernel instance, including transitive ESM imports.
const { Worker, isMainThread, parentPort } = require("node:worker_threads");
const plugins = require("./plugins.cjs");

if (!isMainThread) {
  parentPort.on("message", async ({ id, method, args }) => {
    try {
      const value = await plugins[method](...args);
      parentPort.postMessage({ id, value });
    } catch (error) {
      parentPort.postMessage({ id, error: String(error.message || error) });
    }
  });
}

function createEmbeddedPlugins() {
  let current, identity, generation = 0;
  function retire() {
    const prior = current;
    current = undefined;
    // Let writes already in flight complete. Requests from the new frame
    // always go to the new worker, never to the retiring one.
    if (prior) {
      prior.retired = true;
      if (!prior.pending.size) void prior.worker.terminate();
    }
  }
  function observe(kernel) {
    if (kernel.state !== "running") {
      if (identity !== undefined) retire();
      identity = undefined;
      return;
    }
    const key = JSON.stringify([kernel.pid, kernel.startedAt, kernel.endpoint]);
    if (identity !== key) {
      retire();
      identity = key;
      generation++;
    }
  }
  function start() {
    const worker = new Worker(__filename);
    const slot = { worker, next: 0, retired: false, pending: new Map() };
    function failed(error) {
      if (slot === current) current = undefined;
      for (const call of slot.pending.values()) call.reject(error);
      slot.pending.clear();
    }
    worker.on("error", failed);
    worker.on("exit", () => failed(Error("插件桥接已停止")));
    worker.on("message", ({ id, value, error }) => {
      const call = slot.pending.get(id);
      if (!call) return;
      slot.pending.delete(id);
      if (error !== undefined) call.reject(Error(error));
      else call.resolve(value);
      if (slot.retired && !slot.pending.size) void worker.terminate();
    });
    worker.unref();
    return slot;
  }
  function call(method, args) {
    if (identity === undefined) return Promise.reject(Error("内核未运行，嵌入插件已暂停"));
    const slot = current ??= start();
    return new Promise((resolve, reject) => {
      const id = ++slot.next;
      slot.pending.set(id, { resolve, reject });
      try { slot.worker.postMessage({ id, method, args }); }
      catch (error) { slot.pending.delete(id); reject(error); }
    });
  }
  return {
    observe,
    get busy() { return !!current?.pending.size; },
    get generation() { return identity === undefined ? 0 : generation; },
    expertSources: (enabled, options) => identity === undefined || !options?.pluginPaths?.length
      ? plugins.expertSources(enabled, { ...options, metadataOnly: true })
      : call("expertSources", [enabled, options]),
    listPlugins: (enabled, options) => identity === undefined || !options?.pluginPaths?.length
      ? plugins.listPlugins(enabled, { ...options, metadataOnly: true })
      : call("listPlugins", [enabled, options]),
    getPluginGuidanceSnapshots: (...args) => identity === undefined || !args[1]?.pluginPaths?.length ? [] : call("getPluginGuidanceSnapshots", args),
    invokePluginAction: (...args) => call("invokePluginAction", args),
    reloadPlugins: async options => {
      retire();
      return plugins.reloadPlugins(options);
    },
  };
}
module.exports = { createEmbeddedPlugins };
