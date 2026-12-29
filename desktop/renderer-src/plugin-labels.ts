import history from "../../distribution/plugin-name-history.json";
import type { PluginDescriptor } from "./types.js";

// 仅兼容正式改名前的精确名称，不改第三方或用户自定义的同名工具。
const renames = new Map(history.map(entry => [entry.id, entry]));

export function pluginLabel(id: string, name: string) {
  const rename = renames.get(id);
  return rename && name === rename.previous ? rename.current : name;
}

export function withPluginLabels(plugin: PluginDescriptor): PluginDescriptor {
  const { manifest } = plugin;
  const displayName = pluginLabel(manifest.id, manifest.displayName);
  const standaloneName = pluginLabel(manifest.id, manifest.standaloneName);
  if (displayName === manifest.displayName && standaloneName === manifest.standaloneName) return plugin;
  return { ...plugin, manifest: { ...manifest, displayName, standaloneName } };
}

export function matchesPluginName({ id, displayName }: PluginDescriptor["manifest"], query: string) {
  const rename = renames.get(id);
  const previous = rename && displayName === rename.current ? rename.previous : "";
  return [id, displayName, previous].some(label => label.toLowerCase().includes(query));
}
