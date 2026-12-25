import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatProvider, ModelCatalogSnapshot } from "../chat-types.js";
import { providers } from "./sessions/logic.js";
import { recentModels, syncCatalogSnapshot } from "./sessions/modelCatalog.js";

/**
 * 全站共享模型自动探测 Hook：
 * - 页面载入时自动检测本机已安装客户端，并对尚无官方模型缓存的客户端在后台并发静默探测；
 * - 任意下拉框切换 Agent 或展开空列表时按需自动探测；
 * - 探测结果同时回写后端磁盘缓存与前端 modelCatalog 共享快照，全站任意入口一次测完处处复用。
 */
export function useAutoModelDiscovery(
  catalog: ModelCatalogSnapshot | null,
  setCatalog: React.Dispatch<React.SetStateAction<ModelCatalogSnapshot | null>>,
  showToast: (note: string) => void,
) {
  const [probing, setProbing] = useState<Partial<Record<ChatProvider, boolean>>>({});
  const inFlight = useRef(new Set<ChatProvider>());
  const autoTried = useRef(new Set<ChatProvider>());
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const hasOfficialCached = useCallback(
    (p: ChatProvider, snap: ModelCatalogSnapshot | null) => {
      const fromBackend = (snap?.byProvider?.[p] || []).some((m) => m && !m.profileId);
      if (fromBackend) return true;
      return (recentModels(p)?.models || []).some((m) => m && !m.profileId);
    },
    [],
  );

  const probeProvider = useCallback(
    async (p: ChatProvider, { silent = false }: { silent?: boolean } = {}) => {
      if (inFlight.current.has(p)) return;
      inFlight.current.add(p);
      setProbing((prev) => ({ ...prev, [p]: true }));
      try {
        const updated = await window.dashbear.chat.listModelCatalog({ provider: p, refresh: true });
        if (!alive.current) return;
        const list = updated.byProvider?.[p] || [];
        if (list.length) syncCatalogSnapshot(p, list);
        setCatalog(updated);
        if (!silent) {
          showToast(updated.error ? `${providers[p]}：${updated.error}` : `${providers[p]} 已更新 ${list.length} 个模型`);
        }
      } catch (e) {
        if (!alive.current) return;
        if (!silent) showToast(e instanceof Error ? e.message : String(e));
      } finally {
        inFlight.current.delete(p);
        if (alive.current) setProbing((prev) => ({ ...prev, [p]: false }));
      }
    },
    [setCatalog, showToast],
  );

  // 首次拿到 catalog 后，自动检测本机已安装但尚无官方模型缓存的客户端并后台补齐。
  const bootScanned = useRef(false);
  useEffect(() => {
    if (!catalog || bootScanned.current) return;
    bootScanned.current = true;
    void window.dashbear.chat
      .listProviders()
      .then((tools) => {
        if (!alive.current) return;
        for (const item of tools || []) {
          if (!item?.available) continue;
          const p = item.provider;
          if (!hasOfficialCached(p, catalog) && !autoTried.current.has(p)) {
            autoTried.current.add(p);
            void probeProvider(p, { silent: true });
          }
        }
      })
      .catch(() => {});
  }, [catalog, hasOfficialCached, probeProvider]);

  const ensureProviderModels = useCallback(
    (p: ChatProvider) => {
      if (hasOfficialCached(p, catalog) || autoTried.current.has(p) || inFlight.current.has(p)) return;
      autoTried.current.add(p);
      void probeProvider(p, { silent: true });
    },
    [catalog, hasOfficialCached, probeProvider],
  );

  const refreshProviderModels = useCallback(
    (p: ChatProvider) => {
      autoTried.current.add(p);
      return probeProvider(p, { silent: false });
    },
    [probeProvider],
  );

  return { probing, ensureProviderModels, refreshProviderModels };
}
