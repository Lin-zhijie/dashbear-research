// Windows x64 bundles a Node runtime. Only these three pinned artifacts are optional.
// Never run an npm lifecycle script or accept a URL or destination from the renderer.
const path = require("node:path");
const fs = require("node:fs/promises");
const { createReadStream, createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");

const model = "X-ASR · 中英双语";
const release = "x-asr-20260603-win-x64-2.0.4";
const archive = "sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03";
const modelFiles = ["tokens.txt", "encoder-epoch-99-avg-1.int8.onnx", "decoder-epoch-99-avg-1.onnx", "joiner-epoch-99-avg-1.int8.onnx"];
function runtime(name, size, hash) {
  const file = name + "-2.0.4.tgz";
  return { file, size, hash, dest: "node_modules/" + name, url: "https://registry.npmjs.org/" + name + "/-/" + file };
}
const files = [
  runtime("sherpa-onnx-node", 15399, "0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a"),
  runtime("sherpa-onnx-win-x64", 9321134, "c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee"),
  { file: archive + ".tar.bz2", size: 136396739, dest: "model",
    hash: "5d02c36d7b44e886b7c8f0d8e051f8713acab96c264bb6ef9e718be39a6a2224",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/" + archive + ".tar.bz2",
    members: modelFiles.map(name => archive + "/" + name) },
];
const downloadBytes = files.reduce((sum, f) => sum + f.size, 0);
const required = [
  ...modelFiles.map(name => "model/" + name),
  "node_modules/sherpa-onnx-node/sherpa-onnx.js",
  ...["sherpa-onnx.node", "sherpa-onnx-c-api.dll", "onnxruntime.dll"].map(name => "node_modules/sherpa-onnx-win-x64/" + name),
];

async function ready(dir) {
  try {
    const receipt = JSON.parse(await fs.readFile(path.join(dir, "installed.json"), "utf8"));
    if (receipt.release !== release) return false;
    return (await Promise.all(required.map(async name => {
      const stat = await fs.lstat(path.join(dir, name));
      return stat.isFile() && stat.size > 0 && stat.size === receipt.sizes[name];
    }))).every(Boolean);
  } catch { return false; }
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest("hex");
}

// Keep incomplete downloads outside the active installation. Resume only a verified range;
// a proxy returning the full file starts a fresh download instead of appending it.
async function obtain(entry, file, { source, fetch, signal, progress }) {
  signal.throwIfAborted();
  let bytes = source ? 0 : (await fs.stat(file).catch(() => null))?.size || 0;
  if (bytes > entry.size) bytes = 0;
  if (bytes < entry.size) {
    let stream;
    if (source) {
      const original = path.join(source, entry.file);
      if (path.relative(original, file) === "") throw Error("请选择含有完整语音包的目录，请勿使用下载缓存。");
      if ((await fs.stat(original).catch(() => null))?.size !== entry.size)
        throw Error("请选择含有完整语音包的目录，缺少或版本不符的文件为 " + entry.file);
      stream = createReadStream(original);
    } else {
      const response = await fetch(entry.url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]),
        cache: "no-store", credentials: "omit", headers: bytes ? { Range: "bytes=" + bytes + "-" } : {},
      });
      if (response.status === 200) bytes = 0;
      else if (response.status !== 206 ||
          response.headers.get("content-range") !== "bytes " + bytes + "-" + (entry.size - 1) + "/" + entry.size) {
        await response.body?.cancel();
        throw Error("语音组件下载失败，请重试或从本地导入。");
      }
      stream = response.body;
    }
    await pipeline(stream, async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.byteLength;
        if (bytes > entry.size) throw Error("语音包大小不符。");
        progress(bytes);
        yield chunk;
      }
    }, createWriteStream(file, { flags: bytes ? "a" : "w" }), { signal });
  }
  signal.throwIfAborted();
  if (bytes !== entry.size) throw Error("下载中断，请继续安装。");
  if (await digest(file) !== entry.hash) {
    await fs.unlink(file);
    throw Error("语音组件校验失败，已丢弃损坏的文件，请重试。");
  }
  progress(bytes);
}

async function install(root, options) {
  const { signal, probe } = options;
  const cache = path.join(root, "downloads");
  const target = path.join(root, release);
  await fs.mkdir(cache, { recursive: true });
  const stage = await fs.mkdtemp(path.join(root, "unpack-"));
  try {
    let done = 0;
    for (const entry of files) {
      const local = path.join(cache, entry.file);
      await obtain(entry, local, { ...options, progress: n => options.progress(done + n) });
      signal.throwIfAborted();
      const cwd = path.join(stage, entry.dest);
      await fs.mkdir(cwd, { recursive: true });
      // Windows' bsdtar handles both gzip and bzip2. Only unpack archives pinned above.
      const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
      await promisify(execFile)(tar, ["-xf", local, "--strip-components", "1", ...(entry.members || [])],
        { cwd, windowsHide: true, signal, timeout: 120000 });
      done += entry.size;
    }
    const sizes = {};
    for (const name of required) sizes[name] = (await fs.stat(path.join(stage, name))).size;
    await fs.writeFile(path.join(stage, "installed.json"), JSON.stringify({ release, sizes }));
    await probe(stage, signal);
    signal.throwIfAborted();
    // A failed download or load must never replace a working model.
    if (await ready(target)) return;
    await fs.rm(target, { force: true, recursive: true });
    await fs.rename(stage, target);
    await fs.rm(cache, { recursive: true, force: true }).catch(() => {});
  } finally {
    await fs.rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

module.exports = { files, model, release, ready, install, obtain, downloadBytes };
