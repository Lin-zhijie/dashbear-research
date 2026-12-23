// The caller owns the releases. The checked-out host supplies both the policy and the catalog history.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { verify } = require("../desktop/lib/release-feed.cjs");
const { pluginUrl } = require("../desktop/lib/github-beta.cjs");

const HOST = "Lin-zhijie/dashbear-research";
const KEEP = 10;
const CATALOG = "distribution/official-plugins.v1.json";
const FEED = "dashbear-win-x64.json";
// The public key shipped with the Windows beta. A new signing key needs an explicit policy update.
const publicKey = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAi8eQwsgDm1DeWB5pF5H7bqM5OhnYm9J92EoS0yYjaps=\n-----END PUBLIC KEY-----";

function pluginId(repo) {
  if (repo === HOST) return null;
  const match = /^Lin-zhijie\/dashbear-plugin-([a-z][a-z0-9-]{0,47})$/.exec(repo);
  assert(match, "Unknown release repository");
  return match[1];
}

async function api(repo, path, method = "GET") {
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GH_TOKEN) headers.Authorization = "Bearer " + process.env.GH_TOKEN;
  const response = await fetch("https://api.github.com/repos/" + repo + "/releases" + path, {
    headers, method, redirect: "error", signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, method === "DELETE" ? 204 : 200, method + " releases " + response.status);
  return method === "GET" ? response.json() : undefined;
}

async function list(repo, request = api) {
  const rows = new Map();
  for (let page = 1; ; page++) {
    const batch = await request(repo, "?per_page=100&page=" + page);
    assert(Array.isArray(batch), "Invalid release list");
    for (const r of batch) {
      assert(Number.isSafeInteger(r.id) && r.id > 0 && !rows.has(r.id), "Inconsistent release pagination");
      assert(typeof r.draft === "boolean" && typeof r.prerelease === "boolean" && r.tag_name && Array.isArray(r.assets));
      if (!r.draft) assert(Number.isFinite(Date.parse(r.published_at)), "Missing publication date");
      rows.set(r.id, r);
    }
    if (batch.length < 100) return [...rows.values()].filter(r => !r.draft);
  }
}

// An old installer can still install its original plugin after its Release has been removed.
// Keep catalog entries from every source tag, plus main. Read identical Git blobs only once.
function sourceCatalogs(releases, checkRemote) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  assert.equal(git("rev-parse", "--is-shallow-repository"), "false", "Need complete host history");
  const refs = new Map([["refs/heads/main", "refs/remotes/origin/main"]]);
  for (const tag of git("tag", "--list", "v*").split("\n").filter(Boolean)) {
    refs.set("refs/tags/" + tag, "refs/tags/" + tag);
  }
  for (const r of releases) assert(refs.has("refs/tags/" + r.tag_name), "Host release tag missing");
  if (checkRemote) {
    const lines = git("ls-remote", "--refs", "origin", "refs/heads/main", "refs/tags/v*").split("\n");
    assert.equal(lines.length, refs.size, "Host refs changed");
    for (const line of lines) {
      const [oid, ref] = line.split("\t");
      assert(refs.has(ref) && git("rev-parse", "--verify", refs.get(ref)) === oid, "Stale host checkout");
    }
  }
  const blobs = new Set([...refs.values()].map(ref => git("rev-parse", "--verify", ref + ":" + CATALOG)));
  return [...blobs].map(oid => JSON.parse(git("cat-file", "blob", oid)));
}

async function signedFeed(release) {
  const asset = release.assets.find(a => a.name === FEED);
  assert(asset?.state === "uploaded" && asset.size > 0 && asset.size <= 262144, "Missing release feed");
  const url = "https://github.com/" + HOST + "/releases/download/" + encodeURIComponent(release.tag_name) + "/" + FEED;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  assert(response.ok, "Cannot fetch signed feed");
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, asset.size);
  assert.equal("sha256:" + createHash("sha256").update(bytes).digest("hex"), asset.digest);
  const feed = verify(JSON.parse(bytes), { publicKey });
  assert.equal("v" + feed.desktop.version, release.tag_name, "Feed and tag disagree");
  return feed;
}

async function references(id, hosts, catalogs, readFeed = signedFeed) {
  assert(hosts.length && catalogs.length, "Cannot establish host references");
  const locks = new Map();
  function record(entry, signed) {
    const url = pluginUrl(entry.id, entry.version);
    const name = url.split("/").at(-1);
    assert.equal(signed ? entry.file : entry.source, signed ? name : url, "Unexpected plugin source");
    assert(/^[a-f0-9]{64}$/.test(entry.sha256), "Bad plugin digest");
    if (entry.id !== id) return;
    const tag = "v" + entry.version;
    if (locks.has(tag)) assert.equal(locks.get(tag).sha256, entry.sha256, "Conflicting plugin digests");
    locks.set(tag, { name, sha256: entry.sha256 });
  }
  for (const catalog of catalogs) {
    assert(catalog.schemaVersion === 1 && Array.isArray(catalog.plugins), "Invalid source catalog");
    for (const entry of catalog.plugins) record(entry, false);
  }
  for (const host of hosts) {
    const feed = await readFeed(host);
    for (const entry of feed.plugins) record(entry, true);
  }
  return locks;
}


// Do not let a stable release or a protected older plugin displace one of the latest ten.
function plan(releases, locks) {
  for (const [tag, lock] of locks) {
    const asset = releases.find(r => r.tag_name === tag)?.assets.find(a => a.name === lock.name);
    assert(asset?.state === "uploaded" && asset.digest === "sha256:" + lock.sha256, "Unresolved plugin " + tag);
  }
  const protectedAssets = new Set([...locks.values()].flatMap(l => [l.name, "sha256:" + l.sha256]));
  return releases.filter(r => !r.draft && r.prerelease)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || b.id - a.id)
    .slice(KEEP)
    .filter(r => r.immutable === false && !locks.has(r.tag_name) &&
      !r.assets.some(a => protectedAssets.has(a.name) || protectedAssets.has(a.digest)));
}

async function snapshot(repo, applying) {
  const id = pluginId(repo);
  const releases = await list(repo);
  if (!id) return { releases, locks: new Map() };
  const hosts = await list(HOST);
  const locks = await references(id, hosts, sourceCatalogs(hosts, applying));
  return { releases, locks };
}

// Rebuild the plan before writing and re-read the specific release before every deletion.
// There is deliberately no Git refs endpoint or --cleanup-tag operation in this workflow.
async function run(repo, publishedId, load = snapshot, request = api, log = console.log) {
  pluginId(repo);
  const applying = Boolean(publishedId);
  const { releases, locks } = await load(repo, applying);
  if (applying) assert(releases.some(r => String(r.id) === publishedId && !r.draft), "Publication not visible");
  const selected = plan(releases, locks);
  log(applying ? "Published" : "Preview", repo, "prereleases", releases.filter(r => r.prerelease).length,
    "protected plugins", [...locks.keys()], "removal candidates", selected.map(r => r.tag_name));
  if (!applying || !selected.length) return;
  const current = await load(repo, true);
  assert.deepEqual(plan(current.releases, current.locks).map(r => r.id), selected.map(r => r.id), "Plan changed");
  for (const r of selected) {
    const path = "/" + r.id;
    const live = await request(repo, path);
    assert(live.id === r.id && live.tag_name === r.tag_name && live.published_at === r.published_at &&
      live.updated_at === r.updated_at && live.draft === false && live.prerelease === true &&
      live.immutable === false && String(r.id) !== publishedId, "Release changed, stopping");
    assert.deepEqual(live.assets.map(a => [a.id, a.name, a.digest]), r.assets.map(a => [a.id, a.name, a.digest]));
    await request(repo, path, "DELETE");
    log("Removed prerelease", r.tag_name, "preserved tag");
  }
}

if (require.main === module) {
  const { GITHUB_REPOSITORY, GITHUB_EVENT_NAME, PUBLISHED_ID, GH_TOKEN } = process.env;
  if (PUBLISHED_ID) assert(GITHUB_EVENT_NAME === "release" && GH_TOKEN, "Only release events may delete");
  run(GITHUB_REPOSITORY || HOST, PUBLISHED_ID).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { list, references, plan, run };
