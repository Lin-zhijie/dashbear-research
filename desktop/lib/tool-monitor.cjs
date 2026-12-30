// Every registered desktop handler is observed at its public boundary. A more
// specific nested tool owns its own error. Neither arguments nor results persist.
function failedResult(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  if (value.ok === false || value.success === false || value.isError === true ||
      value.status === "failed" || value.status === "error" ||
      (value.error && value.ok !== true && value.success !== true && !value.status)) {
    const error = value.error ?? value;
    return typeof error === "string" ? { message: error } : error || { code: "failed" };
  }
}

const topic = input => {
  const id = typeof input === "string" ? input : input?.topicId;
  return typeof id === "string" && /^top_[0-9a-f-]{36}$/i.test(id) ? id : undefined;
};

function monitorTools(raw, service) {
  const nested = new WeakSet();
  function track(source, action, topicId, error, scope) {
    // Telemetry failures must not become foreground failures.
    try { service()?.tool(source, action, topicId, error, scope); } catch {}
  }
  async function run(source, action, input, invoke, options = {}) {
    const { scope, current, outer } = options;
    const topicId = scope?.scopeId ?? topic(input);
    function record(value, error) {
      if (current && !current()) return;
      if (outer && nested.has(value)) { nested.delete(value); return; }
      if (error && !outer && value && typeof value === "object") nested.add(value);
      if (outer && source === "聊天" && error instanceof Error && error.backgroundReported === true) return;
      if (error?.name === "AbortError" || error?.code === "ABORT_ERR") return;
      track(source, action, topicId, error, scope);
    }
    let result;
    try { result = await invoke(); }
    catch (error) { record(error, error || { code: "failed" }); throw error; }
    record(result, failedResult(result));
    return result;
  }

  const ipc = {
    on: (...args) => raw.on(...args),
    handle(channel, handler) {
      if (channel === "manager:background-history") return raw.handle(channel, handler);
      return raw.handle(channel, (event, ...args) => {
        const split = channel === "desk:request" || channel === "chat:request";
        const action = split ? channel + "." + String(args[0]) : channel;
        const source = channel.startsWith("desk:") ? "终端" : channel.startsWith("browser:") ? "网页工具" :
          channel.startsWith("chat:") ? "聊天" : "工作台";
        return run(source, action, args[split ? 1 : 0], () => handler(event, ...args), { outer: true });
      });
    },
  };
  function frame({ type, message, topicId, sessionId }) {
    if (type !== "appended" && type !== "replacement") return;
    if (message?.type === "tool") {
      const tool = message.tool;
      if (tool?.status === "failed" || tool?.status === "completed") {
        track("会话工具", [sessionId, tool.name], topic(topicId),
          tool.status === "failed" ? { message: tool.error } : undefined);
      }
    } else if (message?.type === "error" || message?.type === "assistant") {
      track("聊天", sessionId, topic(topicId), message.type === "error" ? { message: message.text } : undefined);
    }
  }
  return { ipc, run, frame };
}

// The kernel's small, redacted incident window is separate from the trace log.
// Never open the trace or forward tool arguments, error text or CLI output.
function watchKernelFaults(configPath, background, interval = 1000) {
  const { watchFile, unwatchFile } = require("node:fs");
  const file = configPath + ".tool-faults.json";
  let closed = false;
  let reading = Promise.resolve();
  function read() {
    reading = reading.then(async () => {
      const rows = await require("./kernel-runtime.cjs").readJson(file);
      if (!closed && Array.isArray(rows)) await background.kernel(rows.slice(-128));
    }).catch(() => console.warn("内核异常记录暂时不可读"));
  }
  watchFile(file, { persistent: false, interval }, read);
  read();
  return () => { closed = true; unwatchFile(file, read); };
}

module.exports = { monitorTools, failedResult, watchKernelFaults };
