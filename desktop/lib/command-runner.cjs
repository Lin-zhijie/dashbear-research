const { spawn } = require("node:child_process");

const COMMAND_TIMEOUT_MS = 15_000;

/**
 * 运行一个短命子进程并收集 stdout 与 stderr。
 *
 * 永不抛出：spawn 失败、超时和非零退出都通过返回值表达，
 * 便于注册诊断区分“命令不可用”和“命令报告失败”。
 */
function run(command, args, options = {}) {
  return new Promise(resolve => {
    let settled = false;
    let timer;
    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
    };
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        windowsHide: true,
        windowsVerbatimArguments: options.windowsVerbatimArguments === true,
      });
    } catch (error) {
      resolve({
        code: -1,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    timer = setTimeout(() => {
      child.kill();
      finish({
        code: -1,
        stdout: "",
        stderr: `命令超时（${options.timeoutMs ?? COMMAND_TIMEOUT_MS} ms）`,
        timedOut: true,
      });
    }, options.timeoutMs ?? COMMAND_TIMEOUT_MS);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); });
    child.once("error", error => finish({ code: -1, stdout, stderr: error.message }));
    child.once("close", code => finish({ code: code ?? -1, stdout, stderr }));
  });
}

module.exports = { COMMAND_TIMEOUT_MS, run };
