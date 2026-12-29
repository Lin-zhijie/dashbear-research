// 本机状态最后发布。跨日改写中途退出时，下次持锁读取先核对并回退未发布的日文件。
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");

const hash = text => createHash("sha256").update(text).digest("hex");
const dayFile = /^\d{4}-\d{2}-\d{2}\.md$/;
const index = "index.json";
function conflict() {
  throw Object.assign(Error("课题记忆已更新，请刷新后再保存"), { code: "MEMORY_CONFLICT" });
}

async function inspect(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function directory(root, parts, create) {
  let dir = root;
  for (const part of ["", ...parts]) {
    dir = path.join(dir, part);
    if (create && part)
      await fs.mkdir(dir, { mode: 0o700 }).catch(error => {
        if (error.code !== "EEXIST") throw error;
      });
    const stat = await inspect(dir);
    if (!stat && !create && part) return false;
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw Error("记忆目录不存在或含有链接");
  }
  return true;
}

async function read(file) {
  const stat = await inspect(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1) throw Error("记忆文件必须是独立的普通文件");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await fs.readFile(file));
}

async function replace(file, before, after, signal) {
  if (after === null) {
    if (await read(file) !== before) conflict();
    await fs.unlink(file);
    return;
  }
  const tmp = file + "." + randomUUID() + ".tmp";
  const handle = await fs.open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(after).finally(() => handle.close());
    if (await read(file) !== before) conflict();
    signal?.throwIfAborted();
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

async function locked(dir, operation) {
  const file = path.join(dir, ".write.lock");
  const token = process.pid + ":" + randomUUID();
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      await fs.writeFile(file, token, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || Date.now() >= deadline) throw error;
      const owner = await read(file).catch(issue => {
        if (issue.code !== "ENOENT") throw issue;
      });
      if (/^\d+:[\da-f-]{36}$/.test(owner)) {
        try {
          process.kill(Number(owner.split(":")[0]), 0);
        } catch (issue) {
          if (issue.code === "ESRCH" && await read(file) === owner) await fs.unlink(file);
        }
      }
      await delay(15);
    }
  }
  try {
    return await operation();
  } finally {
    if (await read(file) === token) await fs.unlink(file);
  }
}

class MemoryFiles {
  constructor({ dir, topicId, root }) {
    if (!path.isAbsolute(root) || !path.isAbsolute(dir) || !topicId) throw Error("课题记忆位置无效");
    this.dir = dir;
    this.root = root;
    this.localParts = ["chat", "memory", hash(topicId)];
    this.topicParts = [".dashbear", "memory"];
    this.local = path.join(dir, ...this.localParts);
    this.shared = path.join(root, ...this.topicParts);
    this.state = path.join(this.local, "state.json");
    this.pending = path.join(this.local, "pending.json");
  }

  async target(name, create = false) {
    if (name !== index && !dayFile.test(name)) throw Error("记忆文件名无效");
    const parts = name === index ? this.topicParts : [...this.topicParts, "days"];
    await directory(this.root, parts, create);
    return path.join(this.root, ...parts, name);
  }

  async recover() {
    const raw = await read(this.pending);
    if (!raw) return;
    const tx = JSON.parse(raw);
    if (tx.root !== this.root) throw Error("课题路径已变化，请核对未完成的记忆保存");
    if (JSON.parse(await read(this.state))?.transaction !== tx.id) {
      for (const { name, before, digest } of tx.files) {
        const target = await this.target(name);
        const current = await read(target);
        if (current === before) continue;
        if (hash(JSON.stringify(current)) !== digest) conflict();
        await replace(target, current, before);
      }
    }
    await replace(this.pending, raw, null);
  }

  async run(operation) {
    await directory(this.dir, this.localParts, true);
    return locked(this.local, async () => {
      const shared = await directory(this.root, this.topicParts, false);
      if (!shared) {
        if (await inspect(this.pending)) throw Error("未完成的记忆保存缺少课题目录，请核对原文件");
        return operation(false);
      }
      return locked(this.shared, async () => {
        await this.recover();
        return operation(true);
      });
    });
  }

  // 清空不能依赖每份课题 Markdown 可读。先单独提交本机会话边界。
  async clearLocal(update) {
    await directory(this.dir, this.localParts, true);
    await locked(this.local, async () => {
      if (await inspect(this.pending)) {
        await directory(this.root, this.topicParts, false);
        await locked(this.shared, () => this.recover());
      }
      const before = await read(this.state);
      await replace(this.state, before, JSON.stringify(update(before)));
    });
  }

  async snapshot() {
    const local = await read(this.state);
    const files = new Map([[index, await read(await this.target(index))]]);
    if (await directory(this.root, [...this.topicParts, "days"], false)) {
      const names = await fs.readdir(path.join(this.shared, "days"));
      for (const name of names.filter(name => dayFile.test(name)).sort())
        files.set(name, await read(path.join(this.shared, "days", name)));
    }
    return { local, files, version: hash(JSON.stringify([this.local, this.root, local, ...files])) };
  }

  async publish(snapshot, state, updates, signal, hasLock) {
    if (updates.size && !hasLock) {
      await directory(this.root, this.topicParts, true);
      return locked(this.shared, () => this.publish(snapshot, state, updates, signal, true));
    }
    const id = state.transaction = randomUUID();
    const files = [];
    for (const [name, after] of updates) {
      const before = snapshot.files.get(name) ?? null;
      if (before !== after) files.push({ name, before, digest: hash(JSON.stringify(after)) });
    }
    if ((await this.snapshot()).version !== snapshot.version) conflict();
    signal?.throwIfAborted();
    if (files.length) await replace(this.pending, null, JSON.stringify({ id, root: this.root, files }));
    try {
      for (const { name, before } of files) {
        signal?.throwIfAborted();
        await replace(await this.target(name, true), before, updates.get(name));
      }
      signal?.throwIfAborted();
      await replace(this.state, snapshot.local, JSON.stringify(state), signal);
    } finally {
      if (files.length) await this.recover();
    }
  }
}

module.exports = { MemoryFiles, hash, conflict, index };
