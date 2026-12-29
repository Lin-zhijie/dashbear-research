import { useEffect, useState } from "react";
import { formatLink, requestLink } from "../../links.js";
import type { ArtifactWorkspaceItem, PluginDescriptor } from "../../types.js";

type Results = { items: ArtifactWorkspaceItem[]; pending: boolean; failed: string[] };

export function openArtifact(
  topicId: string, item: ArtifactWorkspaceItem, plugins: PluginDescriptor[],
  onNotify: (message: string, error?: boolean) => void,
) {
  const plugin = plugins.find(p => p.enabled && !p.loadError && p.manifest.id === item.pluginId);
  try {
    if (plugin?.manifest.ui?.links?.some(link => link.kind === item.kind)) {
      const href = formatLink({ type: "plugin", topicId, pluginId: item.pluginId,
        kind: item.kind, key: item.key, available: true });
      requestLink({ topicId, href });
    } else if (item.readmeExists && item.readmePath) {
      requestLink({ topicId, href: formatLink({ type: "file", topicId, path: item.readmePath }) });
    } else {
      onNotify("此产物没有可用的预览或档案入口，请从所属研究工具打开。", true);
    }
  } catch (error) {
    onNotify(error instanceof Error ? error.message : String(error), true);
  }
}

// Publish the first source immediately. A slow source must not hold up other
// results, and a cancelled query must never publish to the next search.
export function searchArtifactSources(
  topicId: string, query: string, plugins: PluginDescriptor[], publish: (results: Results) => void,
) {
  let cancelled = false;
  const sources = plugins.filter(p => p.enabled && !p.loadError && p.manifest.artifactWorkspace?.listAction);
  let remaining = sources.length;
  const failed: string[] = [];
  const items: ArtifactWorkspaceItem[] = [];
  if (query && remaining) {
    for (const { manifest } of sources) {
      void window.dashbear.listTopicArtifacts({ topicId, pluginId: manifest.id, query, limit: 6 })
        .then(list => {
          if (!cancelled) items.push(...list.filter(item => item.pluginId === manifest.id));
        })
        .catch(() => failed.push(manifest.displayName))
        .finally(() => {
          if (cancelled) return;
          remaining--;
          items.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "") || a.id.localeCompare(b.id));
          publish({ items: items.slice(0, 12), pending: remaining > 0, failed: [...failed] });
        });
    }
  } else {
    publish({ items: [], pending: false, failed: [] });
  }
  return () => { cancelled = true; };
}

export function useArtifactSearch(topicId: string, query: string, plugins: PluginDescriptor[]): Results {
  const [state, setState] = useState<Results & { topicId: string; query: string; plugins: PluginDescriptor[] }>();
  const enabled = !!query && plugins.some(p => p.enabled && !p.loadError && p.manifest.artifactWorkspace?.listAction);
  useEffect(() => {
    setState(undefined);
    if (!enabled) return;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      cancel = searchArtifactSources(topicId, query, plugins, next => setState({ ...next, topicId, query, plugins }));
    }, 200);
    return () => { clearTimeout(timer); cancel?.(); };
  }, [topicId, query, plugins, enabled]);
  return state && state.query === query && state.topicId === topicId && state.plugins === plugins
    ? state : { items: [], pending: enabled, failed: [] };
}
