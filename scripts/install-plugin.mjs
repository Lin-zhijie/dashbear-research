import { installOfficial, selectPlugins } from "./official-plugins.mjs";

const [id, source, ...rest] = process.argv.slice(2);
try {
  if (!id || id.includes(",") || id === "none" || rest.length || (source !== undefined && !/^--source=.+/.test(source))) {
    throw Error("用法 node scripts/install-plugin.mjs <插件ID> [--source=本地发行包路径]");
  }
  const [plugin] = await selectPlugins(["--plugins=" + id]);
  await installOfficial(plugin, source?.slice("--source=".length));
} catch (error) {
  console.error("[DashBear] " + error.message);
  process.exitCode = 1;
}
