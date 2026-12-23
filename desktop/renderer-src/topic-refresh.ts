import type { TopicRecord } from "./types.js";

type TopicPage = { items?: TopicRecord[]; topics?: TopicRecord[] };

export function createTopicRefresh(
  read: () => Promise<TopicPage>,
  apply: (list: TopicRecord[]) => void,
  onFailure?: () => void,
) {
  let pending: Promise<void> | undefined;
  let refreshedAt = -Infinity;
  let generation = 0;

  // Polls share in-flight work. Entry and explicit refresh supersede older snapshots.
  function refresh(fresh = false) {
    if (!fresh && pending) return pending;
    const request = ++generation;
    pending = read().then(page => {
      const items = Array.isArray(page?.items) ? page.items : page?.topics;
      if (request !== generation) return;
      if (Array.isArray(items)) {
        refreshedAt = Date.now();
        apply(items);
      }
      else onFailure?.();
    }, () => {
      // A temporarily unavailable kernel must not clear open tabs or pins.
      if (request === generation) onFailure?.();
    }).finally(() => {
      if (request === generation) pending = undefined;
    });
    return pending;
  }
  // 写入已带回最新记录，丢弃写入前发起的读取，无需为单次改名重新拉取全部分页。
  return Object.assign(refresh, {
    // 快切键反复开合时短暂复用完整目录。显式刷新和“全部课题”入口仍主动读。
    forSwitcher() {
      return pending ?? (Date.now() - refreshedAt < 5000 ? Promise.resolve() : refresh());
    },
    invalidate() {
      generation++;
      pending = undefined;
      refreshedAt = -Infinity;
    },
  });
}

export function watchAllTopics(refresh: (fresh: boolean) => Promise<void>, page: Pick<Document, "hidden"> & EventTarget = document) {
  const enter = () => {
    if (!page.hidden) void refresh(true);
  };
  enter();
  const timer = setInterval(() => {
    if (!page.hidden) void refresh(false);
  }, 30_000);
  page.addEventListener("visibilitychange", enter);
  return () => {
    clearInterval(timer);
    page.removeEventListener("visibilitychange", enter);
  };
}
