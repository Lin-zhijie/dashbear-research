import { commands } from "../../src/cli/commands.js";
import type { DashBearBridge, PluginDescriptor } from "./types.js";

export type Tool = Awaited<ReturnType<DashBearBridge["listTools"]>>[number];
export type Catalog = Awaited<ReturnType<DashBearBridge["listCli"]>>;
export interface Entry {
  key: string;
  label: string;
  caption: string;
  group: string;
  sourceId?: string;
  tool?: Tool;
  cli?: Catalog["commands"][number];
}

export function toolEntries(tools: Tool[], plugins: PluginDescriptor[] = []): Entry[] {
  const owners = new Map(plugins.filter(p => p.enabled).flatMap(({ manifest }) =>
    manifest.layer1.tools.map(name => [name, manifest] as const)));
  return tools.map(tool => {
    const owner = owners.get(tool.name);
    const main = tool.name.startsWith("research_") && !owner;
    const prefix = tool.name.split("_")[0]!;
    return {
      key: tool.name, label: tool.title || tool.name, caption: tool.name, tool,
      sourceId: main ? "dashbear" : "dashbear-" + (owner?.id ?? prefix),
      group: main ? "DashBear" : owner?.displayName ?? prefix,
    };
  });
}

export function cliEntries(commands: Catalog["commands"]): Entry[] {
  return commands.map(cli => {
    const caption = cli.executable + " " + cli.command;
    return { key: caption, label: cli.title, caption, group: cli.owner, sourceId: cli.executable, cli };
  });
}

export function referenceFor(entry: Entry) {
  if (entry.sourceId !== "dashbear") return;
  const id = entry.cli ? commands.get(entry.cli.command) : entry.tool?.name;
  if (id) return id + ".md";
}

export function searchGroups(entries: Entry[], query: string) {
  const groups = new Map<string, Entry[]>();
  const words = query.trim().toLowerCase().split(/\s+/);
  for (const entry of entries) {
    const { group, label, caption, tool, cli } = entry;
    const text = [group, entry.sourceId === "dashbear" ? "主干" : "", label, caption, tool?.description, cli?.description, cli?.flags.map(f => f.name).join(" "), Object.keys((tool?.inputSchema as { properties?: object })?.properties ?? {}).join(" ")].join(" ").toLowerCase();
    if (!words.every(word => text.includes(word))) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(entry);
  }
  return groups;
}

export interface CatalogSource {
  id: string;
  label: string;
  count: number;
  matches: Entry[];
}

// Match across sources, but only ever render one source. Executable names stay
// distinct even when two plugins share a display name or a subcommand.
export function sourceView(entries: Entry[], query: string, selectedKey?: string) {
  const sources = new Map<string, CatalogSource>();
  const normalized = query.trim().toLowerCase();
  const exact = normalized && entries.find(e => e.key !== "start" && e.key.toLowerCase() === normalized);
  const hits = exact ? new Set([exact]) : normalized ? new Set([...searchGroups(entries, query).values()].flat()) : null;
  let requested: CatalogSource | undefined;
  for (const item of entries) {
    const id = item.sourceId ?? "dashbear";
    if (!sources.has(id)) sources.set(id, {
      id, label: id === "dashbear" ? "主干" : item.group, count: 0, matches: [],
    });
    const source = sources.get(id)!;
    if (item.key === selectedKey) requested = source;
    if (item.key !== "start") source.count++;
    if (!hits || (item.key !== "start" && hits.has(item))) source.matches.push(item);
  }
  const all = [...sources.values()];
  const preferred = requested ?? sources.get("dashbear") ?? all[0];
  const active = preferred?.matches.length ? preferred : all.find(s => s.matches.length) ?? preferred;
  return { all, active };
}

export function visibleSources(all: CatalogSource[], active: CatalogSource, recent?: string) {
  if (all.length <= 3) return all;
  const main = all.find(s => s.id === "dashbear");
  const plugins = all.filter(s => s !== main);
  const shortcut = active !== main ? active : plugins.find(s => s.id === recent && s.matches.length)
    ?? plugins.find(s => s.matches.length) ?? plugins[0]!;
  return main ? [main, shortcut] : [shortcut];
}

type Field = { type?: string; enum?: unknown[]; default?: unknown; description?: string };
export function parameters(entry: Entry | undefined) {
  if (entry?.cli) return entry.cli.flags;
  const schema = entry?.tool?.inputSchema as { properties?: Record<string, Field>; required?: string[] } | undefined;
  return Object.entries(schema?.properties ?? {}).map(([name, field]) => ({
    name, required: schema?.required?.includes(name) ?? false, type: field.type ?? "JSON",
    description: [field.description, field.enum?.join(" / "), field.default !== undefined && "默认 " + JSON.stringify(field.default)]
      .filter(Boolean).join(" · "),
  })).sort((a, b) => Number(b.required) - Number(a.required));
}
