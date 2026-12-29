const { hint } = require("./memory-targets.cjs");
const transport = require("./transport.cjs");

// 一次任务使用独立进程，绝不复用正在聊天的 RPC 连接、审批逻辑或宿主工具。
async function runMemoryRpc({ spec, cwd, task, prompt, input, adapter }) {
  const signal = task.signal;
  signal?.throwIfAborted();
  const failure = Promise.withResolvers();
  let closed = false, failed;
  function fail(error) {
    if (closed || failed) return;
    failed = error;
    failure.reject(error);
  }
  function onFrame({ method, id, params }) {
    if (closed || failed) return;
    if (id != null) {
      fail(hint("记忆任务请求了额外权限或工具，已停止。"));
      connection.answer(id, null, { code: -32601, message: "No client tools or approvals" });
      return;
    }
    try {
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
    closed = true;
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    await connection.close();
  }
}

module.exports = { runMemoryRpc };
