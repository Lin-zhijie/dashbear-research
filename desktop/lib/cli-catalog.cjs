const { promises: fs } = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { assertInside } = require("../../shared/plugin-discovery.cjs");

async function readInside(dir, relative, limit) {
  const file = assertInside(dir, await fs.realpath(assertInside(dir, path.resolve(dir, relative))));
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error("目录文件无效或过大");
  const bytes = await fs.readFile(file);
  if (bytes.length > limit) throw new Error("目录文件过大");
  return bytes;
}

async function readCatalogJson(root, relative) {
  if (typeof relative !== "string" || path.isAbsolute(relative) || !relative.endsWith(".json")) {
    throw new Error("catalog 应为插件目录内的相对 JSON 路径");
  }
  const bytes = await readInside(await fs.realpath(root), relative, 2_097_152);
  return JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
}

// A compatibility catalog is valid only for the plugin build it was made from.
// Bound the working set to one file and never follow a link out of the plugin.
async function catalogFileHashes(root, relativePaths) {
  if (!relativePaths.length || relativePaths.length > 16) throw Error("专家目录的文件数量无效");
  const dir = await fs.realpath(root);
  const files = Object.create(null);
  for (const name of relativePaths) {
    if (/[\\:]/.test(name) || path.posix.isAbsolute(name) || path.posix.normalize(name) !== name)
      throw Error("专家目录需要规范的相对路径");
    const bytes = await readInside(dir, name, 16 * 1024 * 1024);
    files[name] = createHash("sha256").update(bytes).digest("hex");
  }
  return files;
}

function catalogCommands(data, executable) {
  if (data.schemaVersion !== 1 || !Array.isArray(data.commands)) throw new Error("需要 CLI 目录 v1");
  const keys = new Set();
  for (const item of data.commands) {
    if (!item || typeof item.command !== "string" || !item.command.trim() || keys.has(item.command)
      || typeof item.title !== "string" || typeof item.description !== "string"
      || !Array.isArray(item.examples) || item.examples.some(s => typeof s !== "string" || !s.startsWith(executable + " "))
      || !Array.isArray(item.flags) || item.flags.some(f => !f || typeof f.name !== "string"
        || typeof f.type !== "string" || typeof f.required !== "boolean" || typeof f.description !== "string")) {
      throw new Error("命令定义无效或重复");
    }
    keys.add(item.command);
  }
  return data.commands;
}

async function listCatalogs(root, descriptors) {
  const commands = [], errors = [];
  async function append(dir, owner, cli, expected) {
    try {
      if (cli.executable !== expected) throw new Error("可执行名称应为 " + expected);
      for (const item of catalogCommands(await readCatalogJson(dir, cli.catalog), expected)) {
        commands.push({ ...item, executable: expected, owner });
      }
    } catch (error) { errors.push(owner + " · " + error.message); }
  }
  await append(root, "DashBear", { executable: "dashbear", catalog: "./dist/cli/catalog.json" }, "dashbear");
  for (const { pluginDir, manifest } of descriptors) {
    if (manifest.cli) await append(pluginDir, manifest.displayName, manifest.cli, "dashbear-" + manifest.id);
  }
  return { commands, errors };
}
module.exports = { listCatalogs, readCatalogJson, catalogCommands, catalogFileHashes };
