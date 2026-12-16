const { promises: fs } = require("node:fs");
const path = require("node:path");
const { assertInside } = require("../../shared/plugin-discovery.cjs");

async function readCatalog(root, cli) {
  if (typeof cli.catalog !== "string" || path.isAbsolute(cli.catalog) || !cli.catalog.endsWith(".json")) {
    throw new Error("catalog 应为插件目录内的相对 JSON 路径");
  }
  const dir = await fs.realpath(root);
  const file = assertInside(dir, await fs.realpath(assertInside(dir, path.resolve(dir, cli.catalog))));
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > 2_097_152) throw new Error("目录文件无效或大于 2 MiB");
  const data = JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
  if (data.schemaVersion !== 1 || !Array.isArray(data.commands)) throw new Error("需要 CLI 目录 v1");
  const keys = new Set();
  for (const item of data.commands) {
    if (!item || typeof item.command !== "string" || !item.command.trim() || keys.has(item.command)
      || typeof item.title !== "string" || typeof item.description !== "string"
      || !Array.isArray(item.examples) || item.examples.some(s => typeof s !== "string" || !s.startsWith(cli.executable + " "))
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
      for (const item of await readCatalog(dir, cli)) {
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
module.exports = { listCatalogs };
