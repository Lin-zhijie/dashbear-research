const { test } = require("node:test");
const assert = require("node:assert/strict");
const { list, plan, references, run } = require("./release-retention.cjs");
const { pluginUrl } = require("../desktop/lib/github-beta.cjs");

const repo = "Lin-zhijie/dashbear-plugin-literature";
function release(id, changes = {}) {
  return {
    id, tag_name: "v0.1." + id, draft: false, immutable: false, prerelease: true,
    published_at: new Date(Date.UTC(2026, 0, id)).toISOString(),
    assets: [], ...changes,
  };
}
function versions(n) {
  return Array.from({ length: n }, (_, i) => release(i + 1));
}
function plugin(n) {
  const version = "0.1." + n;
  return { id: "literature", version, source: pluginUrl("literature", version),
    sha256: String(n).padStart(64, "0") };
}
const loaded = (releases, locks = new Map()) => async () => ({ releases, locks });
const quiet = () => {};

test("pagination, release dates and the ten-release boundary", async () => {
  const rows = versions(105);
  rows[0].tag_name = "v0.1.900";
  rows[1].immutable = true;
  rows[102].prerelease = false;
  rows[103].draft = true;
  rows[103].published_at = null;
  const result = await list(repo, async (_, path) => path.endsWith("page=1") ? rows.slice(0, 100) : rows.slice(100));
  assert.equal(result.length, 104);
  const deletions = plan(result, new Map());
  assert.equal(deletions.length, 92);
  assert.equal(deletions[0].id, 93);
  assert.equal(deletions.at(-1).id, 1);
  assert.deepEqual(plan(versions(10), new Map()), []);
  await assert.rejects(list(repo, async () => rows.slice(0, 100)), /pagination/);
});

test("current and tagged catalogs, signed feeds and duplicate package assets all protect older releases", async () => {
  const catalog = n => ({ schemaVersion: 1, plugins: [plugin(n)] });
  const signed = { ...plugin(3), file: plugin(3).source.split("/").at(-1) };
  const locks = await references("literature", [{}], [catalog(1), catalog(2)], async () => ({ plugins: [signed] }));
  const rows = versions(15);
  for (const [tag, lock] of locks) {
    rows.find(r => r.tag_name === tag).assets.push({ name: lock.name, digest: "sha256:" + lock.sha256, state: "uploaded" });
  }
  rows[3].assets.push({ name: "alias", digest: "sha256:" + signed.sha256 });
  assert.deepEqual(plan(rows, locks).map(r => r.id), [5]);
  rows[1].assets[0].digest = "unknown";
  assert.throws(() => plan(rows, locks), /Unresolved/);
  await assert.rejects(references("literature", [{}], [{ schemaVersion: 2 }]), /catalog/);
  await assert.rejects(references("literature", [{}], [catalog(1)], async () => { throw Error("bad signature"); }), /signature/);
});

test("manual preview never writes, published event deletes only the old Release by id", async () => {
  const rows = versions(11);
  const calls = [];
  const http = async (target, path, method = "GET") => {
    calls.push([target, path, method]);
    return rows[0];
  };
  await run(repo, "", loaded(rows), http, quiet);
  assert.deepEqual(calls, []);
  await run(repo, "11", loaded(rows), http, quiet);
  assert.deepEqual(calls, [[repo, "/1", "GET"], [repo, "/1", "DELETE"]]);
});

test("an incomplete snapshot, new protection or promotion to stable cancels deletion", async () => {
  const rows = versions(11);
  let calls = 0;
  const http = async (_, path, method) => {
    assert.equal(method, undefined);
    calls++;
    return release(1, { prerelease: false });
  };
  await assert.rejects(run("another/repo", "11", loaded(rows), http, quiet), /Unknown/);
  await assert.rejects(run(repo, "12", loaded(rows), http, quiet), /not visible/);
  let reads = 0;
  await assert.rejects(run(repo, "11", async () => ({
    releases: ++reads === 1 ? rows : rows.slice(1), locks: new Map(),
  }), http, quiet), /Plan changed/);
  assert.equal(calls, 0);
  await assert.rejects(run(repo, "11", loaded(rows), http, quiet), /Release changed/);
  assert.equal(calls, 1);
});
