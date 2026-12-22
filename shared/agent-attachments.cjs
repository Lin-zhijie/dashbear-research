const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pluginSections } = require("../packages/plugin-sdk/src/layer1.cjs");

const BEGIN = "<!-- DASHBEAR:AGENTS:BEGIN version=1 -->";
const END = "<!-- DASHBEAR:AGENTS:END -->";
const SLOT = "<!-- DASHBEAR:PLUGINS -->";
const MAX_CONTENT_CHARS = 1_000_000;
const defaultPolicyPath = () => path.resolve(__dirname, "../config/agent-policy.md");
const topicAgentsPath = root => path.join(root, "AGENTS.md");
const contentHash = text => createHash("sha256").update(text).digest("hex");
const lf = text => text.replaceAll("\r\n", "\n");
const readDefaultPolicy = async (options = {}) => decode(await fs.promises.readFile(options.policyPath ?? defaultPolicyPath()));

// 偏移按 JS UTF-16 半开区间，行号从 1 开始，末行取最后一个实际字符所在行。
function buildManagedDocument({ policy, plugins = [], topicId, newline = "\n" }) {
  if (!policy?.trim()) throw Error("L1 主干模板缺失或为空，拒绝写入");
  const id = topicId?.trim();
  const call = 'research_get_guidance(category="bootstrap"' + (id ? ', topicId="' + id + '"' : "") + ')';
  const count = plugins.reduce((sum, plugin) => sum + plugin.layer1.tools.length, 15);
  const source = lf(policy).replaceAll("{{TOTAL_TOOLS}}", String(count))
    .replaceAll(policy.includes("{{BOOTSTRAP_CALL}}") ? "{{BOOTSTRAP_CALL}}" : 'research_get_guidance(category="bootstrap")', call);
  const [head, tail, duplicate] = source.split(SLOT);
  if (duplicate !== undefined || !head.trim() || /DASHBEAR:AGENTS/i.test(source)) throw Error("L1 模板插槽或标记异常");
  const segments = [];
  let renderedText = "", line = 1;
  function add(id, kind, title, raw, pluginId) {
    if (segments.length) append("gap:" + id, "separator", "间隔", "\n\n");
    append(id, kind, title, raw, pluginId);
  }
  function append(id, kind, title, raw, pluginId) {
    const content = lf(raw).replaceAll("\n", newline);
    const startOffset = renderedText.length, startLine = line;
    renderedText += content;
    line += content.split("\n").length - 1;
    segments.push({ id, kind, title, pluginId, content, startOffset, endOffset: renderedText.length,
      startLine, endLine: line - Number(content.endsWith("\n")) });
  }
  add("begin", "marker", "开始", BEGIN);
  add("kernel", "kernel", "主干入口", head.trim());
  // 只有明确声明插件插槽的旧版自定义模板才展开清单。默认共享入口与已安装插件无关。
  const [intro, ...sections] = tail === undefined ? [] : pluginSections(plugins);
  if (intro) add("intro", "intro", "插件公共引导", intro);
  sections.forEach((text, i) => {
    const plugin = plugins[i];
    add("plugin:" + plugin.id, "plugin", plugin.layer1.title, text, plugin.id);
  });
  if (tail?.trim()) add("tail", "kernel", "主干后段", tail.trim());
  add("end", "marker", "结束", END);
  if (!findManagedBlockSpan(renderedText)) throw Error("L1 渲染结果包含非法标记");
  return { renderedText, segments };
}

async function renderManagedBlock(options = {}) {
  return buildManagedDocument({ ...options, policy: options.policy ?? await readDefaultPolicy(options) }).renderedText;
}

// 只识别独占一行且唯一、顺序正确的一对标记。疑似残缺的标记不能当作未注入。
function findManagedBlockSpan(text) {
  const markers = [...text.matchAll(/DASHBEAR\s*:\s*AGENTS\b/gi)];
  if (!markers.length) return undefined;
  const start = text.indexOf(BEGIN), stop = text.indexOf(END), end = stop + END.length;
  if (markers.length !== 2 || start < 0 || stop < start + BEGIN.length ||
      (start && text[start - 1] !== "\n" && !(start === 1 && text[0] === "\uFEFF")) ||
      text[stop - 1] !== "\n" || !/^(?:\r?\n|$)/.test(text.slice(end))) {
    throw Error("AGENTS.md 受管标记重复、破损或顺序错误，已保留原文件");
  }
  return { start, end };
}

function upsertManagedBlock(existing, block) {
  const nl = existing.includes("\r\n") ? "\r\n" : "\n";
  const span = findManagedBlockSpan(existing);
  const normalized = lf(block).replaceAll("\n", nl);
  // 新注入置于 BOM 之后，保留原字节，包括末尾空白和原来的换行。
  const pos = existing.startsWith("\uFEFF") ? 1 : 0;
  const content = span
    ? existing.slice(0, span.start) + normalized + existing.slice(span.end)
    : existing.slice(0, pos) + normalized + nl + existing.slice(pos);
  return { content, changed: content !== existing };
}

function removeManagedBlock(text) {
  const span = findManagedBlockSpan(text);
  return span ? text.slice(0, span.start) + text.slice(span.end) : text;
}

function regular(stat) {
  if (stat?.isSymbolicLink()) return "symbolic-link";
  if (stat && !stat.isFile()) return "not-a-regular-file";
}
function decode(bytes) {
  if (!bytes) return "";
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
const hash = bytes => bytes ? contentHash(bytes) : null;
async function inspect(workspaceRoot, options = {}) {
  const root = await fs.promises.realpath(workspaceRoot);
  if (!(await fs.promises.stat(root)).isDirectory()) throw Error("课题根目录无效");
  const targetPath = topicAgentsPath(root);
  let stat;
  try { stat = await fs.promises.lstat(targetPath); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
  const reason = regular(stat);
  const base = { workspaceRoot: root, targetPath, exists: !!stat, installed: false, inSync: false,
    changed: false, skipped: false, modifiedAt: stat?.mtime.toISOString() ?? null };
  if (reason) return { ...base, status: "unreadable_or_missing", skipped: true, reason };
  const bytes = stat && await fs.promises.readFile(targetPath);
  const content = decode(bytes);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const document = buildManagedDocument({ ...options, newline, policy: options.policy ?? await readDefaultPolicy(options) });
  let span;
  try { span = findManagedBlockSpan(content); }
  catch (e) { return { ...base, document, status: "marker_invalid", skipped: true, reason: e.message }; }
  const actual = span ? content.slice(span.start, span.end) : null;
  const inSync = actual !== null && lf(actual) === lf(document.renderedText);
  const status = inSync ? "synced" : span ? "outdated" : stat ? "missing_block" : "unreadable_or_missing";
  return { ...base, content, hash: hash(bytes), size: stat?.size ?? 0, document, span, actual,
    inSync, installed: !!span, status, canCreate: !stat, maxContentChars: MAX_CONTENT_CHARS };
}

// 临时文件独占创建，备份也以替换方式发布，不跟随既有链接。最后核对和 rename
// 同步执行，避免内核注销或另一项保存插入检查与替换之间。
function publish(state, content, options) {
  const file = state.targetPath, backup = file + ".dashbear-backup";
  function check() {
    options.guard?.();
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (regular(stat) || hash(stat && fs.readFileSync(file)) !== state.hash) {
      throw Error("AGENTS.md 已在其他位置修改，请刷新后再保存");
    }
    return stat;
  }
  function replace(target, value, verify) {
    const tmp = target + "." + randomUUID() + ".tmp";
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      try { fs.writeFileSync(fd, value); } finally { fs.closeSync(fd); }
      verify();
      if (target === file && !state.exists) fs.linkSync(tmp, target);
      else fs.renameSync(tmp, target);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  const original = check();
  if (original && options.backup !== false) {
    replace(backup, state.content, () => {
      if (regular(fs.lstatSync(backup, { throwIfNoEntry: false }))) throw Error("备份路径不安全");
      check();
    });
  }
  replace(file, content, check);
  if (regular(fs.lstatSync(file)) || contentHash(fs.readFileSync(file)) !== contentHash(content)) {
    throw Error("AGENTS.md 写后核验失败，请刷新");
  }
}

const queues = new Map();
function serialized(root, operation) {
  const key = path.resolve(root).toLowerCase();
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(operation, operation).finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
  queues.set(key, next);
  return next;
}

function ensureTopicAgentsBlock(root, options = {}) {
  return serialized(root, async () => {
    const state = await inspect(root, options);
    if (state.skipped) return state;
    if (options.onlyOutdated && !state.installed) return { ...state, skipped: true, reason: "缺失区块需显式补注" };
    if (options.expectedHash !== undefined && state.hash !== options.expectedHash) throw Error("课题文件已变化，请刷新");
    if (state.inSync) return state;
    const { content } = upsertManagedBlock(state.content, state.document.renderedText);
    publish(state, content, options);
    const result = await inspect(root, options);
    if (!result.inSync || result.content !== content) throw Error("写入后文件已变化，请刷新");
    return { ...result, changed: true };
  });
}

// 编辑器隐藏 BOM 和紧贴标记的分隔换行，保存时按原位置还原。两侧均有用户正文时
// 只在仍能确定锚点的情况下写入，避免把中间的受管块悄悄移到文末。
function editorParts(state) {
  const { content, span } = state;
  const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  const before = content.slice(bom.length, span?.start ?? bom.length);
  const after = content.slice(span?.end ?? bom.length);
  const left = before.match(/\r?\n$/)?.[0] ?? "";
  const right = span ? after.match(/^\r?\n/)?.[0] ?? "" : "";
  return { bom, left, right, prefix: before.slice(0, before.length - left.length), suffix: after.slice(right.length) };
}
async function readTopicAgents(root, options = {}) {
  const state = await inspect(root, options);
  if (state.skipped) throw Error(state.reason);
  const { prefix, suffix } = editorParts(state);
  return { ...state, userContent: prefix + suffix, managedBlock: state.actual ?? state.document.renderedText,
    managedBlockInstalled: state.installed };
}
function writeTopicAgents(root, input, options = {}) {
  return serialized(root, async () => {
    if (input?.content !== undefined || typeof input?.userContent !== "string") throw Error("AGENTS 写入只接受 userContent");
    const user = input.userContent;
    if (/DASHBEAR\s*:\s*AGENTS/i.test(user)) throw Error("用户内容不能包含受管标记");
    const state = await readTopicAgents(root, options);
    if (input.expectedHash !== state.hash) throw Error("AGENTS.md 已在其他位置修改，请刷新后再保存");
    const { bom, left, right, prefix, suffix } = editorParts(state);
    let content;
    if (!state.span) content = upsertManagedBlock(bom + user, state.document.renderedText).content;
    else {
      let pos;
      if (user.startsWith(prefix)) pos = prefix.length;
      else if (user.endsWith(suffix)) pos = user.length - suffix.length;
      else throw Error("请分别保存受管区块前后的修改，以保留区块位置");
      const tail = user.slice(pos);
      content = bom + user.slice(0, pos) + left + state.document.renderedText + (right || (tail ? "\n" : "")) + tail;
    }
    if (content.length > MAX_CONTENT_CHARS) throw Error("AGENTS 内容不能超过 " + MAX_CONTENT_CHARS + " 字符");
    findManagedBlockSpan(content);
    if (state.content !== content) publish(state, content, options);
    return readTopicAgents(root, options);
  });
}

// 注销与登记回滚在同步事务里执行，复用同一标记解析、备份和冲突保护。
function removeTopicAgentsBlockSync(root, options = {}) {
  const targetPath = topicAgentsPath(root);
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  const reason = regular(stat);
  const base = { targetPath, exists: !!stat, installed: false, inSync: false, changed: false, skipped: !!reason, reason };
  if (!stat || reason) return base;
  const bytes = fs.readFileSync(targetPath), content = decode(bytes);
  const updated = removeManagedBlock(content);
  if (updated === content) return base;
  publish({ ...base, content, hash: hash(bytes) }, updated, options);
  return { ...base, changed: true };
}

module.exports = {
  BEGIN, END, MAX_CONTENT_CHARS, contentHash, topicAgentsPath, readTopicAgents, writeTopicAgents,
  buildManagedDocument, defaultPolicyPath, readDefaultPolicy, renderManagedBlock, findManagedBlockSpan,
  upsertManagedBlock, removeManagedBlock, ensureTopicAgentsBlock, getTopicAgentsState: inspect,
  removeTopicAgentsBlockSync, removeTopicAgentsBlock: async (...args) => removeTopicAgentsBlockSync(...args),
};
