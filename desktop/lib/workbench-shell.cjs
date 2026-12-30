const { randomUUID } = require("node:crypto");
const path = require("node:path");

function spawnShell(cwd) {
  const win = process.platform === "win32";
  const file = win
    ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : process.env.SHELL || "/bin/sh";
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(DASHBEAR_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)) delete env[key];
  }
  return require("node-pty").spawn(file, win ? ["-NoLogo", "-NoProfile"] : ["-i"], {
    cwd, env, name: "xterm-256color", cols: 100, rows: 30,
  });
}

// A renderer can detach without closing the shell. Keep a bounded in-memory
// replay for xterm, never write terminal output to the project or chat log.
function createShells(spawn = spawnShell) {
  const sessions = new Map();
  const lookup = ({ topic, id }) => {
    const shell = sessions.get(id);
    if (!shell || shell.topic !== topic) throw Error("终端已关闭，请重新打开");
    return shell;
  };
  function finish(shell, error) {
    if (!sessions.delete(shell.info.id)) return;
    for (const send of shell.listeners) send({ error });
    shell.listeners.clear();
    shell.chunks.length = 0;
  }
  function kill(shell) {
    finish(shell, "终端已关闭");
    shell.pty.kill();
  }
  function create({ id: topic, workspaceRoot: root }) {
    const id = randomUUID();
    const info = { id, label: id, kind: "shell", status: "shell" };
    const pty = spawn(root);
    const shell = { pty, topic, root, info, listeners: new Set(), chunks: [], length: 0 };
    sessions.set(id, shell);
    pty.onData(text => {
      // Coalesce short writes so long-running tasks cannot accumulate a
      // large array of single-character entries.
      const limit = 256 * 1024;
      const chunk = text.slice(-limit);
      const chunks = shell.chunks;
      if (chunks.length && chunks.at(-1).length < 4096) chunks[chunks.length - 1] += chunk;
      else chunks.push(chunk);
      shell.length += chunk.length;
      while (shell.length > limit && chunks.length > 1) shell.length -= chunks.shift().length;
      if (shell.length > limit) {
        chunks[0] = chunks[0].slice(-limit);
        shell.length = limit;
      }
      for (const send of shell.listeners) send({ text });
    });
    pty.on?.("error", () => {
      if (sessions.has(id)) {
        finish(shell, "终端连接中断");
        pty.kill();
      }
    });
    pty.onExit(({ exitCode }) => finish(shell, "终端已退出（" + exitCode + "）"));
    return info;
  }
  function attach(request, send) {
    const shell = lookup(request);
    function write(data) {
      if (!sessions.has(shell.info.id)) return;
      if (typeof data?.text === "string") shell.pty.write(data.text);
      else if (Number.isInteger(data?.cols) && Number.isInteger(data.rows)) {
        shell.pty.resize(Math.min(1000, Math.max(2, data.cols)), Math.min(500, Math.max(1, data.rows)));
      }
    }
    write({ cols: request.cols, rows: request.rows });
    if (shell.length) send({ text: shell.chunks.join("") });
    shell.listeners.add(send);
    return {
      write: data => {
        if (!shell.listeners.has(send)) return;
        try { write(data); }
        catch { kill(shell); }
      },
      stop: () => shell.listeners.delete(send),
    };
  }
  return {
    create, attach,
    list: topic => [...sessions.values()].filter(s => s.topic === topic.id && s.root === topic.workspaceRoot).map(s => s.info),
    close: request => kill(lookup(request)),
    dispose: () => { for (const shell of sessions.values()) kill(shell); },
  };
}

module.exports = { createShells };
