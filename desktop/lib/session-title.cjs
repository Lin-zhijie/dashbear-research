const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");
const { createInterface } = require("node:readline");
const { stripVTControlCharacters } = require("node:util");

const { intro } = require("./annotation-format.json");
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function clean(value) {
  if (typeof value !== "string") return "";
  return stripVTControlCharacters(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").trim();
}

// The pane title is presentation data only. Never route a command by this string.
function sessionTitle(agent, pane, root) {
  const raw = agent?.terminal_title_stripped || pane.terminal_title_stripped ||
    agent?.terminal_title || pane.terminal_title;
  let title = clean(raw);
  for (const cwd of [root, agent?.cwd, pane.cwd]) {
    if (typeof cwd !== "string") continue;
    for (const dir of [cwd, path.win32.basename(cwd)]) {
      const suffix = " | " + dir;
      if (title.toLowerCase().endsWith(suffix.toLowerCase())) title = title.slice(0, -suffix.length).trim();
      if (title === dir) return;
    }
  }
  if (!title || /^(?:codex(?: cli)?|claude(?: code)?|gemini(?: cli)?|opencode|powershell|bash|zsh|cmd(?:\.exe)?|db-\w+-[a-f0-9]{12})$/i.test(title)) return;
  if (title.startsWith(intro)) {
    const question = title.split(/(?:##\s*)?补充要求\s+/).at(1);
    return question?.trim().slice(0,80) || "阅读批注";
  }
  return [...title].slice(0, 100).join("");
}

async function executable(file) {
  if (!file || !path.isAbsolute(file)) return;
  if (process.platform !== "win32" || /\.exe$/i.test(file)) return file;
  if (!/codex\.cmd$/i.test(file)) return;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const triple = (arch === "arm64" ? "aarch64" : "x86_64") + "-pc-windows-msvc";
  const scope = path.join(path.dirname(file), "node_modules", "@openai");
  for (const base of [path.join(scope,"codex","node_modules","@openai"),scope]) {
    for (const dir of ["bin","codex"]) {
      const target = path.join(base, "codex-win32-" + arch,"vendor",triple,dir,"codex.exe");
      if ((await fs.stat(target).catch(() => null))?.isFile()) return target;
    }
  }
}

// One short-lived local RPC connection. No terminal input, resume, or model turn.
// Titles are never interpolated into a command or logged with a transcript.
async function renameThread(file, root, threadId, title, verify, start = spawn) {
  if (!uuid.test(threadId) || !title || title !== clean(title) || title.length > 80) return false;
  return localRpc(file,root,start,{threadId,title,verify});
}

async function codexModels(file,root,start = spawn) {
  const data = await localRpc(file, root, start);
  return Array.isArray(data) ? data : [];
}

// Query a short-lived, read-only catalog on explicit picker open. This
// app-server does not own the live Herdr thread or answer its approvals.
async function localRpc(file, root, start, rename) {
  const bin = await executable(file);
  if (!bin) return false;
  return new Promise(resolve => {
    const args = ["app-server","--listen","stdio://"];
    if (!rename) args.unshift("-c","model_provider=openai");
    const child = start(bin, args, {
      windowsHide:true, cwd:root, stdio:["pipe","pipe","ignore"],
    });
    const input = createInterface({input:child.stdout, crlfDelay:Infinity});
    const timer = setTimeout(() => finish(false), 8500);
    let closed = false;
    function finish(ok) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      input.close();
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      resolve(ok);
    }
    child.once("error", () => finish(false));
    child.once("exit", () => finish(false));
    child.stdin.on("error", () => finish(false));
    child.stdout.on("error", () => finish(false));
    const send = (id,method,params) => child.stdin.write(JSON.stringify({id,method,params}) + "\n");
    let expected = 1;
    input.on("line", async line => {
      if (closed) return;
      try {
        const response = JSON.parse(line);
        if (response.id !== expected || response.method) return;
        if (response.error || !response.result) return finish(false);
        expected++;
        if (response.id === 1) {
          send(undefined,"initialized");
          if (rename) send(2,"thread/read",{threadId:rename.threadId,includeTurns:false});
          else send(2,"model/list",{limit:100, includeHidden:false});
        } else if (response.id === 2) {
          if (!rename) {
            return finish(response.result.data.filter(m=>!m.hidden && typeof m.model === "string" &&
              /^[a-z0-9][a-z0-9_.:+-]{0,127}$/i.test(m.model)).map(m=>m.model));
          }
          const {threadId, title, verify} = rename;
          const thread = response.result.thread;
          if (thread?.id !== threadId || !thread.cwd || path.relative(root,thread.cwd) !== "" ||
              !await verify(thread) || closed) return finish(false);
          send(3,"thread/name/set",{threadId,name:title});
        } else if (response.id === 3) finish(true);
      } catch { finish(false); }
    });
    send(1,"initialize",{clientInfo:{name:"dashbear",title:"DashBear",version:"1.0"}});
  });
}

module.exports = { codexModels, sessionTitle, renameThread, uuid };
