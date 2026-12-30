// Optionally pass a directory extracted from the NSIS archive for byte-by-byte verification.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const stage = path.resolve("release/windows/win-unpacked");
const installed = process.argv[2] ? path.resolve(process.argv[2]) : stage;
const app = path.join(installed, "resources/app");

function files(root) {
  return fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort();
}
function compare(left, right) {
  const names = files(left);
  assert.deepEqual(files(right), names);
  for (const file of names) {
    assert.ok(fs.readFileSync(path.join(left, file)).equals(fs.readFileSync(path.join(right, file))), file);
  }
  return names.length;
}

if (installed !== stage) console.log("Files matching win-unpacked:", compare(stage, installed));
const count = compare(path.resolve("node_modules/electron/dist/locales"), path.join(installed, "locales"));
assert.ok(count > 0);
console.log("Electron language packs preserved:", count);
const content = files(app);
assert.deepEqual(content.filter(file => /(^|\/)node\.exe$/i.test(file)), ["runtime/node.exe"]);
assert.deepEqual(content.filter(file => file.startsWith("node_modules/better-sqlite3/prebuilds/")),
  ["node_modules/better-sqlite3/prebuilds/win32-x64.node"]);
assert.ok(fs.statSync(path.join(app, "dist/cli/dashbear.exe")).size < 4 * 1024 * 1024);
assert.deepEqual(content.filter(file => /\.tar\.gz$|^release\/plugins\//i.test(file)), []);
for (const name of ["pdfjs-dist", "@codemirror", "codemirror", "@lezer", "@xterm"]) {
  assert.ok(!fs.existsSync(path.join(app, "node_modules", name)), name);
  assert.ok(content.some(file => file.startsWith("licenses/node_modules/" + name + "/")), name);
}
for (const dir of ["cmaps", "iccs", "standard_fonts", "wasm"]) {
  assert.ok(content.some(file => file.startsWith("desktop/renderer-dist/pdfjs/" + dir + "/")), dir);
}
assert.ok(!content.includes("scripts/home/mcode-login.cmd"), "MiniMax sign-in belongs to the desktop app");
for (const file of ["desktop/lib/mcode-login.cjs", "desktop/lib/chat/mcode-home.cjs", "desktop/renderer-dist/index.html", "dist/cli/dashbear.cjs", "dist/server.js",
  "distribution/windows-channel.json", "distribution/official-plugins.v1.json", "../app-update.yml"]) {
  fs.accessSync(path.join(app, file));
}
console.log("Single Node runtime, Windows x64 SQLite, CLI launcher, licenses, PDF and update assets OK");
