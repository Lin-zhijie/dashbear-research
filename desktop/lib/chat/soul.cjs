// 三层 SOUL.md 都以磁盘为准，版本只用于保存前核对，不在聊天库另存副本。
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

const limit = 16000;

function locations(globalDir, topicRoot, roleId) {
  // 与 shared/plugin-discovery.cjs 的插件 ID 一致。下划线不属于合法 ID，转义设备名不会重名。
  if (typeof roleId !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(roleId))
    throw Error("SOUL.md 角色标识无效");
  const id = /^(con|prn|aux|nul|com\d|lpt\d)$/.test(roleId) ? "_" + roleId : roleId;
  function at(root, parts) {
    if (typeof root !== "string" || !path.isAbsolute(root)) throw Error("SOUL.md 根目录无效");
    const dirs = [root];
    for (const part of parts) dirs.push(path.join(dirs.at(-1), part));
    return { dirs, file: path.join(dirs.at(-1), "SOUL.md") };
  }
  return {
    // 固定在角色目录上一层，任何插件 ID 都不能占用这份偏好。
    shared: at(globalDir, ["roles"]),
    global: at(globalDir, ["roles", id]),
    topic: topicRoot === undefined ? undefined : at(topicRoot, [".dashbear", "roles", id]),
  };
}

function checkText(text) {
  if (typeof text !== "string" || text.includes("\0") || !text.isWellFormed()) throw Error("SOUL.md 正文无效");
  if (text.length > limit) throw Error("SOUL.md 不能超过 16000 个字符");
}

async function inspect(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// 逐级检查，不能用 recursive mkdir 穿过课题中预先存在的目录联接。
async function directories(dirs, create = false) {
  for (const dir of dirs) {
    if (create && dir !== dirs[0])
      await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    const stat = await inspect(dir);
    if (!stat && !create) return false;
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw Error("SOUL.md 目录异常，不能使用链接");
  }
  return true;
}

async function read({ dirs, file }) {
  const stat = (await directories(dirs)) && (await inspect(file));
  const hash = createHash("sha256").update(file);
  if (!stat) return { path: file, exists: false, text: "", version: hash.digest("hex") };
  if (!stat.isFile() || stat.nlink !== 1) throw Error("SOUL.md 必须是独立的普通文件");
  if (stat.size > limit * 3 + 3) throw Error("SOUL.md 不能超过 16000 个字符");
  const bytes = await fs.readFile(file);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Error("SOUL.md 需要使用 UTF-8 编码");
  }
  checkText(text);
  // 分隔符使尚未创建的文件与已有空文件版本不同。
  return { path: file, exists: true, text, version: hash.update("\0").update(bytes).digest("hex") };
}

async function readSouls(globalDir, topicRoot, roleId, sharedOnly = false) {
  const files = locations(globalDir, topicRoot, roleId);
  if (sharedOnly) return { shared: await read(files.shared) };
  // 损坏的共享文件不应阻断所有角色的对话。编辑页显示读取错误，不能据此覆盖原件。
  const [shared, global, topic] = await Promise.all([
    read(files.shared).then(file => ({ shared: file }), error => ({ sharedError: String(error.message) })),
    read(files.global), files.topic && read(files.topic),
  ]);
  return { ...shared, global, ...(topic ? { topic } : {}) };
}

async function saveSoul(globalDir, topicRoot, roleId, { scope, text, expectedVersion }) {
  if (scope === "shared" && (roleId !== "core" || topicRoot !== undefined))
    throw Error("所有 Bot 的共同定制只能从全局范围保存");
  if (!["shared", "global", "topic"].includes(scope)) throw Error("SOUL.md 保存范围无效");
  const target = locations(globalDir, topicRoot, roleId)[scope];
  if (!target) throw Error("请先选择课题");
  checkText(text);
  function verify(current) {
    if (current.version !== expectedVersion) throw Error("SOUL.md 已更新，请刷新后再保存");
  }
  const snapshot = () => readSouls(globalDir, topicRoot, roleId, scope === "shared");
  const before = await snapshot();
  verify(before[scope]);
  if (before[scope].text === text) return before;

  await directories(target.dirs, true);
  // 同目录独占临时文件兼作跨窗口写锁。取得写锁后再核对，成功改名时同时释放。
  const temp = target.file + ".tmp";
  const handle = await fs.open(temp, "wx", 0o600).catch((error) => {
    if (error.code === "EEXIST") throw Error("SOUL.md.tmp 已存在，请核对是否有未完成的保存");
    throw error;
  });
  try {
    await handle.writeFile(text).finally(() => handle.close());
    verify(await read(target));
    await fs.rename(temp, target.file);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
  return snapshot();
}

module.exports = { readSouls, saveSoul };
