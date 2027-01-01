const { hint } = require("./memory-targets.cjs");
const transport = require("./transport.cjs");

// 进程只属于当前后台任务或单一增强会话，不复用聊天连接、审批逻辑或宿主工具。
function openMemoryRpc({ spec, cwd, adapter, prompt, onFailure }) {
  let closed = false, failed, failure, signal;
  function fail(error) {
    if (closed || failed) return;
    failed = error;
    failure?.reject(error);
    onFailure?.();
  }
  function onFrame({ method, id, params }) {
    if (closed || failed) return;
    if (id != null) {
      fail(hint("记忆任务请求了额外权限或工具，已停止。"));
      connection.answer(id, null, { code: -32601, message: "No client tools or approvals" });
      return;
    }
    try {
      if (!rpc.onNotification && (method === "model/rerouted" || method === "error"))
        throw hint("后台模型切换或运行失败");
      rpc.onNotification?.(method, params);
    } catch (error) {
      fail(error);
    }
  }
  const disconnected = () => fail(hint("记忆 CLI 连接中断或响应过大。"));
  const connection = transport.connect({ ...spec, maxOutputBytes: 8 * 1024 * 1024 }, cwd, onFrame, disconnected);
  const check = () => {
    if (closed || failed) throw failed || hint("后台会话已结束");
    signal?.throwIfAborted();
  };
  const rpc = {
    fail,
    notify(method, params) {
      check();
      connection.notify(method, params);
    },
    async call(method, params) {
      check();
      // 超时由整个作业统一处理。客户端错误和 stderr 可能回显对话或凭据，不向界面转发。
      try {
        return await connection.call(method, params, 0);
      } catch {
        throw failed || hint("记忆 CLI 拒绝请求，请检查版本、登录、模型与推理档位。");
      }
    },
  };
  async function run(task, input) {
    if (failure) throw hint("后台会话正在使用");
    signal = task.signal;
    check();
    failure = Promise.withResolvers();
    const abort = () => fail(hint("记忆任务已取消"));
    const timer = setTimeout(() => fail(hint("记忆任务超时。")), 90000);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const result = await Promise.race([adapter({ rpc, task, cwd, prompt, input }), failure.promise]);
      check();
      if (typeof result !== "string" || Buffer.byteLength(result) > 512 * 1024)
        throw hint("记忆提案格式不符或超出大小限制。");
      return result;
    } finally {
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      failure = signal = rpc.onNotification = undefined;
    }
  }
  return { run, close() {
    closed = true;
    failure?.reject(hint("记忆任务已取消"));
    return connection.close();
  } };
}

async function runMemoryRpc(options) {
  options.task.signal?.throwIfAborted();
  const client = openMemoryRpc(options);
  try {
    return await client.run(options.task, options.input);
  } finally {
    await client.close();
  }
}

module.exports = { runMemoryRpc, openMemoryRpc };
