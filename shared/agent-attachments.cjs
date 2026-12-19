const {
  promises: fs,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const BEGIN = "<!-- DASHBEAR:AGENTS:BEGIN version=1 -->";
const END = "<!-- DASHBEAR:AGENTS:END -->";
const AGENTS_FILE_NAME = "AGENTS.md";
const BACKUP_SUFFIX = ".dashbear-backup";

/**
 * 第一层能力暴露的唯一落点：课题工作区根目录的 AGENTS.md 受管区块。
 * 区块之外的内容由用户和 Agent 自由编辑，内核不会覆盖。
 * 受管标记不含正则元字符，可以直接参与字符串查找。
 */

/** 策略文件位置；测试可以用 options.policyPath 覆盖。 */
function defaultPolicyPath() {
  return path.join(PROJECT_ROOT, "config", "agent-policy.md");
}

function policyPathFor(options = {}) {
  return options.policyPath ?? defaultPolicyPath();
}

/** 课题工作区根目录下的受管文件；所有课题级注入都以 workspaceRoot 为入口。 */
function topicAgentsPath(workspaceRoot, options = {}) {
  return options.targetPath ?? path.join(workspaceRoot, AGENTS_FILE_NAME);
}

async function readTextIfExists(filePath, fallback = "") {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function readDefaultPolicy(options = {}) {
  return readTextIfExists(policyPathFor(options), "");
}

const CORE_TOOL_COUNT = 15;
const PLUGINS_SLOT = "<!-- DASHBEAR:PLUGINS -->";


function renderPluginsFromManifests(manifests) {
  if (!Array.isArray(manifests) || manifests.length === 0) return "";
  const blocks = manifests.map(manifest => {
    const l1 = manifest.layer1 ?? {};
    const tools = Array.isArray(l1.tools) ? l1.tools : [];
    const toolList = tools.map(name => `\`${name}\``).join("、");
    const triggers = Array.isArray(l1.triggerScenarios) && l1.triggerScenarios.length > 0
      ? `- **强制触发场景**：${l1.triggerScenarios.join("、")}。`
      : null;
    return [
      `### ${l1.title ?? manifest.displayName ?? manifest.id}`,
      "",
      ...(triggers ? [triggers] : []),
      `- **覆盖范围**：${l1.coverage ?? ""}`,
      `- **资产位置**：${l1.assetLocation ?? ""}`,
      `- **独立启动入口（强制）**：涉及上述场景或本插件覆盖领域，且当前上下文尚无本插件有效 bootstrap（首次进入或上下文压缩后）时，**必须先调用** \`${l1.bootstrapTool ?? ""}\`；会话内有效时复用，不重复读取。`,
      `- **MCP 工具（${tools.length}）**：${toolList}`,
      ...(manifest.cli ? [`- **CLI** \`${manifest.cli.executable} --help\``] : []),
    ].join("\n");
  });
  return [
    "## 已挂载能力插件（独立四层，涉及对应领域强制读 bootstrap）",
    "",
    "下列插件由当前内核启用并挂载。**强制规则**：只要任务涉及任一插件的触发场景或覆盖领域，且当前上下文尚无该插件有效 bootstrap（首次进入该领域或上下文压缩后丢失），在开始检索、阅读、分析或落盘前**必须先调用对应插件的独立 bootstrap**；会话内已读且有效时复用。过程证据归当前 Run，长期资产归对应插件目录。",
    "",
    ...blocks.flatMap((block, index) => (index === 0 ? [block] : ["", block])),
  ].join("\n");
}

/** 受管区块内容：核心策略模板 + 动态已启用插件发现段；不含提交约定与用户自定义指令区。 */
async function renderManagedBlock(options = {}) {
  const rawPolicy = await readDefaultPolicy(options);
  const hasExplicitPlugins = options.pluginsSection !== undefined;
  const hasManifestList = Array.isArray(options.plugins);
  const pluginsSection = hasExplicitPlugins
    ? String(options.pluginsSection ?? "").trim()
    : hasManifestList
      ? renderPluginsFromManifests(options.plugins).trim()
      : "";
  const pluginToolCount = typeof options.pluginToolCount === "number"
    ? options.pluginToolCount
    : hasExplicitPlugins
      ? 0
      : hasManifestList
        ? options.plugins.reduce((sum, m) => sum + (Array.isArray(m?.layer1?.tools) ? m.layer1.tools.length : 0), 0)
        : 0;
  const totalTools = CORE_TOOL_COUNT + pluginToolCount;

  const rawTopicId = typeof options.topicId === "string" ? options.topicId.trim() : "";
  const bootstrapCall = rawTopicId.length > 0
    ? `research_get_guidance(category="bootstrap", topicId="${rawTopicId}")`
    : 'research_get_guidance(category="bootstrap")';

  let policy = rawPolicy
    .replaceAll("{{TOTAL_TOOLS}}", String(totalTools))
    .replaceAll("{{BOOTSTRAP_CALL}}", bootstrapCall);
  if (rawTopicId.length > 0 && !rawPolicy.includes("{{BOOTSTRAP_CALL}}")) {
    policy = policy.replaceAll('research_get_guidance(category="bootstrap")', bootstrapCall);
  }
  if (policy.includes(PLUGINS_SLOT)) {
    policy = pluginsSection.length > 0
      ? policy.replace(PLUGINS_SLOT, pluginsSection)
      : policy.replace(new RegExp(`\\r?\\n?${PLUGINS_SLOT}\\r?\\n?`), "\n");
  } else if (pluginsSection.length > 0) {
    policy = `${policy.trimEnd()}\n\n${pluginsSection}`;
  }
  return [BEGIN, "", policy.trim(), "", END].join("\n");
}

function normalizeNewline(content, newline) {
  return String(content ?? "").replaceAll("\r\n", "\n").replaceAll("\n", newline);
}

function findManagedBlockSpan(existing) {
  const start = existing.indexOf(BEGIN);
  if (start === -1) return undefined;
  const end = existing.indexOf(END, start);
  if (end === -1) return undefined;
  return { start, end: end + END.length };
}

/** 保留用户内容与原文件换行风格；已有区块原地替换，没有则追加。 */
function upsertManagedBlock(existing, block) {
  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const normalizedBlock = normalizeNewline(block, newline);
  const span = findManagedBlockSpan(existing);
  if (span !== undefined) {
    const content = existing.slice(0, span.start) + normalizedBlock + existing.slice(span.end);
    return { content, changed: content !== existing };
  }
  const separator = existing.trim() ? newline + newline : "";
  const content = existing.trimEnd() + separator + normalizedBlock + newline;
  return { content, changed: content !== existing };
}

/** 只移除受管区块，区块之外的用户内容原样保留。 */
function removeManagedBlock(existing) {
  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const span = findManagedBlockSpan(existing);
  if (span === undefined) return existing;
  const before = existing.slice(0, span.start).trim();
  const after = existing.slice(span.end).trim();
  const merged = [before, after].filter(part => part.length > 0).join(newline + newline);
  return merged.length > 0 ? merged + newline : "";
}

async function inspectTarget(targetPath) {
  try {
    const stat = await fs.lstat(targetPath);
    return { exists: true, isSymbolicLink: stat.isSymbolicLink(), isFile: stat.isFile() };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { exists: false, isSymbolicLink: false, isFile: false };
    }
    throw error;
  }
}

function describeContent(existing, block) {
  const normalizedExisting = existing.replaceAll("\r\n", "\n");
  const normalizedBlock = block.replaceAll("\r\n", "\n");
  return {
    installed: normalizedExisting.includes(BEGIN) && normalizedExisting.includes(END),
    inSync: normalizedExisting.includes(normalizedBlock.trim()),
  };
}

/** 读取课题工作区 AGENTS.md 的受管区块状态。 */
async function getTopicAgentsState(workspaceRoot, options = {}) {
  const targetPath = topicAgentsPath(workspaceRoot, options);
  const target = await inspectTarget(targetPath);
  const existing = target.exists && target.isFile ? await fs.readFile(targetPath, "utf8") : "";
  const block = await renderManagedBlock(options);
  return { targetPath, exists: target.exists, ...describeContent(existing, block) };
}

async function writeBackup(targetPath, existing, options = {}) {
  if (options.backup === false) return false;
  if (!existing) return false;
  await fs.writeFile(targetPath + BACKUP_SUFFIX, existing, "utf8");
  return true;
}

async function writeFileAtomic(targetPath, content) {
  const temporary = targetPath + "." + process.pid + "." + Date.now() + ".tmp";
  try {
    await fs.writeFile(temporary, content, "utf8");
    await fs.rename(temporary, targetPath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * 幂等注入或更新课题工作区根目录 AGENTS.md 的受管区块。
 * 符号链接和非普通文件一律跳过且不覆盖；只有内容真的变化时才写盘并备份。
 */
async function ensureTopicAgentsBlock(workspaceRoot, options = {}) {
  const targetPath = topicAgentsPath(workspaceRoot, options);
  const target = await inspectTarget(targetPath);
  if (target.exists && target.isSymbolicLink) {
    return {
      targetPath,
      exists: true,
      installed: false,
      inSync: false,
      changed: false,
      skipped: true,
      reason: "symbolic-link",
    };
  }
  if (target.exists && !target.isFile) {
    return {
      targetPath,
      exists: true,
      installed: false,
      inSync: false,
      changed: false,
      skipped: true,
      reason: "not-a-regular-file",
    };
  }
  const existing = target.exists ? await fs.readFile(targetPath, "utf8") : "";
  const block = await renderManagedBlock(options);
  const updated = upsertManagedBlock(existing, block);
  if (!updated.changed) {
    return {
      targetPath,
      exists: true,
      ...describeContent(existing, block),
      changed: false,
      skipped: false,
    };
  }
  await writeBackup(targetPath, existing, options);
  await writeFileAtomic(targetPath, updated.content);
  return {
    targetPath,
    exists: true,
    ...describeContent(updated.content, block),
    changed: true,
    skipped: false,
  };
}

/** 移除课题工作区 AGENTS.md 的受管区块，保留其余内容。 */
async function removeTopicAgentsBlock(workspaceRoot, options = {}) {
  const targetPath = topicAgentsPath(workspaceRoot, options);
  const target = await inspectTarget(targetPath);
  if (!target.exists) {
    return { targetPath, exists: false, installed: false, inSync: false, changed: false, skipped: false };
  }
  if (target.isSymbolicLink) {
    return {
      targetPath,
      exists: true,
      installed: false,
      inSync: false,
      changed: false,
      skipped: true,
      reason: "symbolic-link",
    };
  }
  if (!target.isFile) {
    return {
      targetPath,
      exists: true,
      installed: false,
      inSync: false,
      changed: false,
      skipped: true,
      reason: "not-a-regular-file",
    };
  }
  const existing = await fs.readFile(targetPath, "utf8");
  if (findManagedBlockSpan(existing) === undefined) {
    return { targetPath, exists: true, installed: false, inSync: false, changed: false, skipped: false };
  }
  const updated = removeManagedBlock(existing);
  if (updated === existing) {
    return { targetPath, exists: true, installed: false, inSync: false, changed: false, skipped: false };
  }
  await writeBackup(targetPath, existing, options);
  await writeFileAtomic(targetPath, updated);
  return { targetPath, exists: true, installed: false, inSync: false, changed: true, skipped: false };
}

/**
 * 同步版本：供课题删除或归档等同步路径调用，避免改动既有方法签名。
 * 符号链接和非普通文件同样跳过，不覆盖。
 */
function removeTopicAgentsBlockSync(workspaceRoot, options = {}) {
  const targetPath = topicAgentsPath(workspaceRoot, options);
  let stat;
  try {
    stat = lstatSync(targetPath);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { targetPath, exists: false, installed: false, inSync: false, changed: false, skipped: false };
    }
    throw error;
  }
  if (stat.isSymbolicLink()) {
    return {
      targetPath,
      exists: true,
      installed: false,
      inSync: false,
      changed: false,
      skipped: true,
      reason: "symbolic-link",
    };
  }
  if (!stat.isFile()) {
    return {
      targetPath,
      exists: true,
      installed: false,
      inSync: false,
      changed: false,
      skipped: true,
      reason: "not-a-regular-file",
    };
  }
  const existing = readFileSync(targetPath, "utf8");
  if (findManagedBlockSpan(existing) === undefined) {
    return { targetPath, exists: true, installed: false, inSync: false, changed: false, skipped: false };
  }
  const updated = removeManagedBlock(existing);
  if (updated === existing) {
    return { targetPath, exists: true, installed: false, inSync: false, changed: false, skipped: false };
  }
  if (options.backup !== false && existing) {
    writeFileSync(targetPath + BACKUP_SUFFIX, existing, "utf8");
  }
  const temporary = targetPath + "." + process.pid + "." + Date.now() + ".tmp";
  try {
    writeFileSync(temporary, updated, "utf8");
    renameSync(temporary, targetPath);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // 临时文件可能已经随 rename 消失。
    }
  }
  return { targetPath, exists: true, installed: false, inSync: false, changed: true, skipped: false };
}

module.exports = {
  BEGIN,
  END,
  defaultPolicyPath,
  ensureTopicAgentsBlock,
  getTopicAgentsState,
  readDefaultPolicy,
  removeManagedBlock,
  removeTopicAgentsBlock,
  removeTopicAgentsBlockSync,
  renderManagedBlock,
  topicAgentsPath,
  upsertManagedBlock,
};
