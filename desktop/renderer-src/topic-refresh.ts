import type { TopicRecord } from "./types.js";

type TopicPage = { items?: TopicRecord[]; topics?: TopicRecord[] };

export function createTopicRefresh(read: () => Promise<TopicPage>, apply: (list: TopicRecord[]) => void) {
  let pending: Promise<void> | undefined;
  let generation = 0;

  // Polls share in-flight work. Entry and explicit refresh supersede older snapshots.
  return (fresh = false) => {
    if (!fresh && pending) return pending;
    const request = ++generation;
    pending = read().then(page => {
      const items = Array.isArray(page?.items) ? page.items : page?.topics;
      if (request === generation && Array.isArray(items)) apply(items);
    }, () => {
      // A temporarily unavailable kernel must not clear open tabs or pins.
    }).finally(() => {
      if (request === generation) pending = undefined;
    });
    return pending;
  };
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
