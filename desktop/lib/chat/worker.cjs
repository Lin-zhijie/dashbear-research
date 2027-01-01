// Electron 的独立 Node 子进程，父通道断开时主动回收本机 CLI。
const { Host } = require("./host.cjs");
const { clean } = require("./live.cjs");
const post = (payload) => {
  if (process.connected) process.send(payload, () => {});
};
const smoke =
  process.env.DASHBEAR_DESKTOP_SMOKE_SCREENSHOT &&
  process.env.DASHBEAR_SMOKE_WORKSPACE &&
  process.env.DASHBEAR_USER_DATA_DIR &&
  process.env.DASHBEAR_CHAT_FIXTURE === "1";
const fixture = smoke ? require("../chat-smoke.cjs") : undefined;
const lookups = new Map();
const artifactLookups = new Map();
const topicCreations = new Map();
let serial = 0;
function lookupRun(topicId, runId, memory = false) {
  return new Promise((resolve) => {
    const id = ++serial;
    const finish = (record) => {
      clearTimeout(timer);
      lookups.delete(id);
      resolve(record);
    };
    const timer = setTimeout(finish, 15000);
    lookups.set(id, finish);
    post(memory ? { id, memoryTopic: topicId } : { id, lookupRun: { topicId, runId } });
  });
}
function lookupArtifact(topicId, ref) {
  return new Promise((resolve) => {
    const id = ++serial;
    const finish = (record) => {
      clearTimeout(timer);
      artifactLookups.delete(id);
      resolve(record);
    };
    const timer = setTimeout(finish, 15000);
    artifactLookups.set(id, finish);
    post({ id, lookupArtifact: { topicId, ref } });
  });
}
function createTopic(request) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const finish = (result, error) => {
      clearTimeout(timer);
      topicCreations.delete(id);
      if (error) reject(Error(error));
      else resolve(result);
    };
    const timer = setTimeout(() => finish(null, "创建课题超时，请稍后核对课题列表"), 30000);
    topicCreations.set(id, finish);
    post({ id, createTopic: request });
  });
}
const { readTopic } = require("./home-memory.cjs");
const host = new Host(
  process.argv[2],
  (frame) => post({ frame }),
  fixture?.fixture,
  lookupRun,
  readTopic,
  createTopic,
  lookupArtifact,
  topicId => lookupRun(topicId, undefined, true),
);
const panes = require("./pane-requests.cjs").paneRequests(post);
host.openPane = panes.open;
host.memory.onSuggestion = suggestion => post({ suggestion });
host.memory.onFailure = memoryFailure => post({ memoryFailure });
host.memory.onRecovered = event => post({ memoryFailure: { ...event, recovered: true } });
let ending;
function finish() {
  return (ending ??= host.close().finally(() => process.exit(0)));
}
process.on("disconnect", finish);
process.on("message", async ({ id, op, input, cwd, topicTitle, registry, lookupId, record, artifactLookupId, artifactRecord, createTopicId, topicResult, topicError }) => {
  if (lookupId) return lookups.get(lookupId)?.(record);
  if (artifactLookupId) return artifactLookups.get(artifactLookupId)?.(artifactRecord);
  if (createTopicId) return topicCreations.get(createTopicId)?.(topicResult, topicError);
  if (op === "shutdown") return finish();
  try {
    if (op === "paneReceipt") return post({ id, value: panes.receipt(input) });
    if (op === "updateIdle") {
      if ([...host.live.values()].some(live => live.active())) throw Error("请等聊天回复结束或停止当前轮次后再更新。");
      return post({ id, value: true });
    }
    if (registry) await host.syncRoles(registry);
    if (op === "refreshRoles") return;
    const value =
      fixture && op === "listProviders" ? fixture.providers : await host.call(op, input, cwd, topicTitle);
    post({ id, value });
  } catch (error) {
    post({ id, error: clean(error.message), backgroundReported: error.backgroundReported === true });
  }
});
