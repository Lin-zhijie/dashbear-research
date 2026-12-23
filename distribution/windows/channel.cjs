const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const output = path.join(root, "release/windows");
const metadata = require("../../package.json");

const { desktopBase, pluginUrl } = require("../../desktop/lib/github-beta.cjs");

function signing(preview, githubBeta = process.argv.includes("--github-beta")) {
  if (githubBeta) {
    if (preview || process.env.DASHBEAR_UPDATE_BASE || process.env.DASHBEAR_RELEASE_KEY_FILE) {
      throw Error("GitHub 测试版使用独立的下载地址和签名密钥，不能混用其他渠道。");
    }
    const key = require("./beta-key.cjs").readKey();
    const publicKey = crypto.createPublicKey(key).export({ type: "spki", format: "pem" });
    return { channel: { base: desktopBase(metadata.version), publicKey, githubBeta: true, preview: false }, key };
  }
  if (!preview && !process.env.DASHBEAR_UPDATE_BASE) throw Error("正式打包需要 DASHBEAR_UPDATE_BASE，试用请加 --preview。");
  const url = new URL(process.env.DASHBEAR_UPDATE_BASE || "http://127.0.0.1:37629/");
  if ((!preview && url.protocol !== "https:") ||
    (preview && (url.protocol !== "http:" || url.hostname !== "127.0.0.1")) ||
    url.username || url.password || url.search || url.hash || !url.pathname.endsWith("/")) {
    throw Error("正式渠道需要 HTTPS 目录，预览渠道仅允许本机回环 HTTP 目录。");
  }
  const file = process.env.DASHBEAR_RELEASE_KEY_FILE;
  if (!file && !preview) throw Error("缺少外部 Ed25519 签名密钥 DASHBEAR_RELEASE_KEY_FILE。");
  const key = file ? crypto.createPrivateKey(fs.readFileSync(file)) : crypto.generateKeyPairSync("ed25519").privateKey;
  if (key.asymmetricKeyType !== "ed25519") throw Error("发行签名需要 Ed25519 私钥。");
  const publicKey = crypto.createPublicKey(key).export({ type: "spki", format: "pem" });
  return { channel: { base: url.href, publicKey, preview }, key };
}

async function digest(file, algorithm, encoding) {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

async function plugins() {
  const { officialPlugins } = await import("../../scripts/official-plugins.mjs");
  const entries = await officialPlugins();
  for (const p of entries) {
    if (p.source !== pluginUrl(p.id, p.version)) {
      throw Error("官方插件必须指向插件仓库的版本化发行包 " + p.id);
    }
  }
  return entries;
}

// Keep the desktop hash unchanged for plugin-only releases. Never sign arbitrary local EXEs.
async function writeChannel({ channel, key }, desktop) {
  const entries = await plugins();
  // Only the signed catalog crosses repositories. Plugin files stay in their own releases.
  const bytes = Buffer.from(JSON.stringify({
    schemaVersion: 1, desktop, plugins: entries.map(({ source, ...p }) => ({ ...p, file: path.basename(source) })),
  }));
  const envelope = { payload: bytes.toString("base64"), signature: crypto.sign(null, bytes, key).toString("base64") };
  require("../../desktop/lib/release-feed.cjs").verify(envelope, channel);
  fs.writeFileSync(path.join(output, "dashbear-win-x64.json"), JSON.stringify(envelope) + "\n");
}

async function updatePlugins() {
  const signer = signing(process.argv.includes("--preview"));
  const feed = JSON.parse(fs.readFileSync(path.join(output, "dashbear-win-x64.json")));
  const { desktop } = require("../../desktop/lib/release-feed.cjs").verify(feed, signer.channel);
  await writeChannel(signer, desktop);
}

if (require.main === module) updatePlugins().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { root, output, metadata, signing, plugins, digest, writeChannel };
