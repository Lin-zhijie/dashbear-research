"use strict";

/** 只有完整快照才能用来恢复或清理页签与置顶。中途失败交给上层保留上一份快照。 */
async function listActiveTopics(readPage) {
  const topics = new Map();
  const cursors = new Set();
  let cursor;
  do {
    const page = await readPage({ status: "active", limit: 100, ...(cursor ? { cursor } : {}) });
    const items = page?.items ?? page?.topics;
    if (!Array.isArray(items)) throw new Error("课题列表响应不完整");
    for (const topic of items) {
      if (!topic?.id || typeof topic.id !== "string") throw new Error("课题记录缺少标识");
      if (!topics.has(topic.id)) topics.set(topic.id, topic);
    }
    cursor = page.nextCursor;
    if (cursor == null || cursor === "") break;
    if (typeof cursor !== "string" || cursors.has(cursor) || !items.length) {
      throw new Error("课题列表分页游标异常");
    }
    cursors.add(cursor);
  } while (cursor);
  return { items: [...topics.values()] };
}

module.exports = { listActiveTopics };
