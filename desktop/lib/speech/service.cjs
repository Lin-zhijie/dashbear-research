const fs = require("node:fs/promises");
const path = require("node:path");
const { readJson, writeJson } = require("../kernel-runtime.cjs");
const bundle = require("./package.cjs");
const { prepare } = require("./inference.cjs");

const defaults = { enabled: true, cleanup: true, terms: "" };
function vocabulary(text) {
  return [...new Set(text.split(/\r?\n/u).map(s => s.trim()).filter(Boolean))];
}

function settings(value) {
  if (typeof value?.enabled !== "boolean" || typeof value.cleanup !== "boolean" ||
    typeof value.terms !== "string" || value.terms.length > 20500 || !value.terms.isWellFormed())
    throw Error("请核对语音设置。");
  const words = vocabulary(value.terms);
  if (words.length > 200 || words.some(term => term.length > 100 || /\p{Cc}/u.test(term)))
    throw Error("词库最多 200 行，每行最多 100 个字符。");
  // Old preferences may contain a target. Never restore or persist that override.
  return { enabled: value.enabled, cleanup: value.cleanup, terms: words.join("\n") };
}

function createSpeech({ root, fetch, emit, polish, prepareWorker = prepare, pkg = bundle,
  supported = process.platform === "win32" && process.arch === "x64" }) {
  const dir = path.join(root, pkg.release);
  const preferences = path.join(root, "preferences.json");
  let active, warm, installing, initialized, removing = false, saving = false, generation = 0;
  let state = { supported, installed: false, cached: false, installing: false, receivedBytes: 0, downloadBytes: pkg.downloadBytes,
    model: pkg.model, settings: defaults };
  const publish = change => { state = { ...state, ...change }; emit(state); return state; };
  const hasCache = () => fs.readdir(path.join(root, "downloads")).then(list => !!list.length, () => false);
  async function current() {
    initialized ??= Promise.all([pkg.ready(dir), hasCache(), readJson(preferences).then(v => v && settings(v))
      .catch(() => ({ ...defaults, cleanup: false }))])
      .then(([ok, cached, saved]) => { state = { ...state, installed: supported && ok, cached, settings: saved || defaults }; });
    await initialized;
    return state;
  }
  async function configure(value) {
    await current();
    if (saving) throw Error("正在保存设置。");
    const next = settings(value);
    saving = true;
    try {
      await writeJson(preferences, next);
      if (!next.enabled) cancel();
      else active?.stopPolish?.abort();
      return publish({ settings: next });
    } finally { saving = false; }
  }
  async function install(source) {
    await current();
    if (!supported) throw Error("本地语音包目前支持 Windows x64。");
    if (state.installed || installing || removing) return state;
    installing = new AbortController();
    const { signal } = installing;
    publish({ installing: true, receivedBytes: 0, error: undefined });
    let last = 0;
    let error;
    try {
      await pkg.install(root, {
        fetch, signal, source,
        progress(receivedBytes) {
          if (Date.now() - last < 125 && receivedBytes !== pkg.downloadBytes) return;
          last = Date.now();
          publish({ receivedBytes });
        },
        probe: (stage, stop) => prepareWorker(stage).run(null, stop),
      });
    } catch (reason) {
      if (!signal.aborted) error = reason.code === "ENOSPC" ? "磁盘空间不足，请腾出空间后重试。"
        : /^(语音|下载|未能载入|请选择含有)/.test(reason.message) ? reason.message
        : "安装失败，请检查网络和磁盘空间后重试，或从设置导入离线文件。";
    } finally {
      const [installed, cached] = await Promise.all([pkg.ready(dir), hasCache()]);
      installing = undefined;
      publish({ installing: false, installed, cached, receivedBytes: installed ? pkg.downloadBytes : 0, error });
    }
    return state;
  }
  function disarm() {
    generation++;
    const worker = warm;
    warm = undefined;
    return worker?.close();
  }
  async function uninstall() {
    await current();
    if (installing || active || warm || removing) throw Error("请先结束听写或安装。");
    removing = true;
    try {
      for (const child of [dir, path.join(root, "downloads")])
        await fs.rm(child, { recursive: true, force: true, maxRetries: 3 });
      return publish({ installed: false, cached: false, receivedBytes: 0, error: undefined });
    } finally { removing = false; }
  }
  async function available() {
    await current();
    if (!state.settings.enabled || !supported || removing || installing) throw Error("请先启用本地语音输入。");
    if (!state.installed || !(await pkg.ready(dir))) {
      void disarm();
      publish({ installed: false });
      throw Error("请重新安装本地语音组件。");
    }
    if (removing || !state.settings.enabled) throw Error("语音状态已变化，请重试。");
  }
  async function arm() {
    const ticket = generation;
    await available();
    if (ticket !== generation) throw Error("已取消录音。");
    if (warm || active) throw Error("请先结束上一段录音。");
    warm = prepareWorker(dir);
  }
  function cancel(id) {
    if (!id) void disarm();
    if (active && (!id || active.id === id)) active.abort.abort();
  }
  async function transcribe({ id, topicId, sessionId, pcm }) {
    if (active) throw Error("上一段听写仍在处理中。");
    if (![id, topicId, sessionId].every(x => typeof x === "string" && x.length && x.length <= 512) ||
      !(pcm instanceof Float32Array) || !pcm.length || pcm.length > 16000 * 600) {
      void disarm();
      throw Error("录音无效或超过 10 分钟，请重新录制。");
    }
    const abort = new AbortController();
    const { signal } = abort;
    active = { id, abort };
    try {
      await available();
      signal.throwIfAborted();
      const config = state.settings;
      const worker = warm ?? prepareWorker(dir);
      warm = undefined;
      const text = await worker.run(pcm, signal);
      signal.throwIfAborted();
      if (config !== state.settings) return { text, warning: "语音设置已更新，保留听写原文。" };
      if (!config.cleanup) return { text };
      // No dictionary replacements in either the local recognizer or the composer.
      active.stopPolish = new AbortController();
      let result;
      try {
        result = await polish({ id, topicId, sessionId, text, enabled: true,
          signal: AbortSignal.any([signal, active.stopPolish.signal]),
          vocabulary: vocabulary(config.terms) });
      } catch { result = { text, warning: "AI 整理暂不可用，已保留听写原文。" }; }
      signal.throwIfAborted();
      if (config !== state.settings) return { text, warning: "语音设置已更新，保留听写原文。" };
      return { text: result.text, ...(result.text !== text && { original: text }),
        ...(result.warning && { warning: result.warning }) };
    } finally { active = undefined; void disarm(); }
  }
  return {
    current, configure, install, uninstall, arm, disarm, transcribe, cancel,
    cancelInstall() { installing?.abort(); },
    close() { installing?.abort(); cancel(); },
  };
}

module.exports = { createSpeech, settings };
