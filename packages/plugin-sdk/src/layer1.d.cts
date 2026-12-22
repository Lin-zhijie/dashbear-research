import type { PluginManifest } from "./index.js";
/** 公共引言和按清单顺序排列的独立插件正文。 */
export function pluginSections(manifests: readonly PluginManifest[]): string[];
