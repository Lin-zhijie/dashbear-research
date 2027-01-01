const path = require("node:path");
const { spawn } = require("node:child_process");

// Warm the model only when the user starts recording. Send the samples once,
// after stop. The one-shot process releases all memory (and Windows DLLs) on exit.
function prepare(dir) {
  const execPath = process.env.DASHBEAR_NODE_EXE || (process.versions.electron ? "node" : process.execPath);
  // Electron and the bundled Node may use different V8 serialization versions.
  // A binary pipe also keeps the recording out of arguments and temporary files.
  const worker = spawn(execPath, [path.join(__dirname, "recognize.cjs"), dir], {
    cwd: __dirname, windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const stop = () => { if (!worker.killed) worker.kill(); };
  const watchdog = setTimeout(stop, 11 * 60000);
  const exited = new Promise(resolve => {
    let answer = "";
    worker.stdin.on("error", stop);
    worker.stdout.setEncoding("utf8").on("data", chunk => { answer += chunk; });
    worker.once("error", () => resolve(null));
    worker.once("close", code => {
      clearTimeout(watchdog);
      if (code === 0) {
        try { return resolve(JSON.parse(answer)); } catch {}
      }
      resolve(null);
    });
  });
  return {
    close() { stop(); return exited; },
    async run(pcm, signal) {
      clearTimeout(watchdog);
      const timer = setTimeout(stop, 120000);
      signal.addEventListener("abort", stop, { once: true });
      try {
        signal.throwIfAborted();
        worker.stdin.end(pcm ? Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength) : undefined);
        const result = await exited;
        signal.throwIfAborted();
        if (typeof result !== "string") throw Error("未能载入语音组件或识别超时，请重试。若仍失败，请在设置中重新安装。");
        if (pcm && !result.trim()) throw Error("没有听清，请检查麦克风或靠近一点再说。");
        return result;
      } finally {
        signal.removeEventListener("abort", stop);
        clearTimeout(timer);
        stop();
      }
    },
  };
}
module.exports = { prepare };
