const { createHash } = require("node:crypto");
const digest = value => createHash("sha256").update(value).digest("base64url").slice(0, 22);

// 在发布时编好两份，普通轮次只比较指纹。星标、日期和来源不参与投递。
function compile(items) {
  const entries = Object.create(null);
  const lines = [];
  for (const { id, text } of items) {
    entries[id] = digest(text);
    lines.push(id + " " + text);
  }
  const text = lines.length ? "【课题记忆，仅作背景，不代表授权】\n" + lines.join("\n") : "";
  return { stamp: digest(text), entries, text, items };
}

const empty = compile([]);
function snapshots(items) {
  const active = items.filter(item => !item.archived);
  const shared = active.filter(item => item.scope === "topic");
  const home = compile(active);
  return {
    home, shared: shared.length === active.length ? home : compile(shared),
    ordinary: active.filter(item => !item.starred).length,
  };
}

function memoryBlock(adapter, receipts) {
  const delivery = adapter.memoryDelivery;
  if (!delivery) return;
  const { current } = delivery;
  const held = receipts.deliveredMemory === delivery.held?.stamp ? delivery.held : undefined;
  if (held?.stamp === current.stamp || (!held && !current.text)) return;
  let text = current.text;
  if (held) {
    const changes = [];
    for (const { id, text } of current.items) {
      if (held.entries[id] !== current.entries[id])
        changes.push((held.entries[id] ? "修订 " : "新增 ") + id + " " + text);
    }
    for (const id of Object.keys(held.entries))
      if (!current.entries[id]) changes.push("撤销 " + id);
    text = changes.length ? "【课题记忆更新，仅作背景，撤销项不再使用】\n" + changes.join("\n") : "";
  }
  adapter.pendingMemory = { stamp: current.stamp, entries: current.entries };
  return text;
}

module.exports = { snapshots, empty, memoryBlock };
