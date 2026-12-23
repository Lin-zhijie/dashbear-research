const crypto = require("node:crypto");
const version = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
function compare(a, b) {
  if (!version.test(a) || !version.test(b)) throw Error("版本号无效。");
  const left = a.split("."), right = b.split(".");
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}
function verify(envelope, channel) {
  const bytes = Buffer.from(envelope.payload, "base64");
  if (!crypto.verify(null, bytes, channel.publicKey, Buffer.from(envelope.signature, "base64"))) {
    throw Error("发行清单签名无效，已取消更新。");
  }
  const feed = JSON.parse(bytes.toString());
  const { desktop, plugins } = feed;
  if (feed.schemaVersion !== 1 || !desktop || !version.test(desktop.version) ||
    desktop.file !== "DashBear-Setup-" + desktop.version + "-x64.exe" ||
    !Number.isSafeInteger(desktop.size) || desktop.size <= 0 || !/^[A-Za-z0-9+/]{86}==$/.test(desktop.sha512) ||
    !Array.isArray(plugins) || new Set(plugins.map(p => p.id)).size !== plugins.length) {
    throw Error("发行清单格式错误。");
  }
  for (const p of plugins) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(p.id) || !version.test(p.version) ||
      p.file !== "dashbear-plugin-" + p.id + "-" + p.version + ".tar.gz" ||
      p.manifestSchema !== 1 || !/^[a-f0-9]{64}$/.test(p.sha256) ||
      !version.test(p.minHostVersion) || (p.maxHostVersion && !version.test(p.maxHostVersion))) {
      throw Error("官方插件清单格式错误。");
    }
  }
  return feed;
}
module.exports = { verify, compare };
