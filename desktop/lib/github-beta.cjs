// A beta is a GitHub prerelease. "latest" skips prereleases. Enumerate public tags,
// then construct asset URLs locally. The release list is never used as a trust anchor.
const { compare } = require("./release-feed.cjs");
const host = "Lin-zhijie/dashbear-research";
const beta = /^v(0\.1\.(?:0|[1-9]\d{0,8}))$/;

function desktopBase(version) {
  if (!beta.test("v" + version)) throw Error("测试版标签格式错误。");
  return "https://github.com/" + host + "/releases/download/v" + version + "/";
}

function pluginUrl(id, version) {
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(id) || !beta.test("v" + version)) throw Error("插件地址无效。");
  const name = "dashbear-plugin-" + id;
  return "https://github.com/Lin-zhijie/" + name + "/releases/download/v" + version + "/" + name + "-" + version + ".tar.gz";
}

async function latestBeta(request = fetch) {
  const response = await request("https://api.github.com/repos/" + host + "/releases?per_page=30", {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "DashBear-Update" },
    signal: AbortSignal.timeout(20000), cache: "no-store",
  });
  if (!response.ok) throw Error("无法读取 GitHub 测试版列表，HTTP " + response.status);
  const releases = await response.json();
  const versions = releases.filter(r => !r.draft && r.prerelease &&
    r.assets?.some(a => a.name === "dashbear-win-x64.json" && a.state === "uploaded"))
    .map(r => beta.exec(r.tag_name)?.[1]).filter(Boolean);
  if (!versions.length) throw Error("尚未找到已发布的 DashBear Windows 测试版。");
  return versions.sort(compare).at(-1);
}

module.exports = { latestBeta, desktopBase, pluginUrl };
