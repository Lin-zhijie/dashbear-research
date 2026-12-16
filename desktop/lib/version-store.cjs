// Shared by the original shortcut, run.cmd and the login supervisor.
// Only an installation's own version directories may be selected.
const fs = require("node:fs");
const path = require("node:path");
const { writeJson } = require("./kernel-runtime.cjs");

const versions = ".dashbear-versions";
const release = /^v\d{1,8}\.\d{1,8}\.\d{1,8}-[0-9a-f]{12}-[a-zA-Z0-9]{6}$/;
const electron = path.join("node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const cli = path.join("dist", "cli", process.platform === "win32" ? "dashbear.exe" : "dashbear");

function versionStore(root) {
  const child = path.basename(path.dirname(root)) === versions && release.test(path.basename(root));
  const base = child ? path.dirname(path.dirname(root)) : root;
  const current = child ? path.basename(root) : "original";
  const directory = path.join(base, versions);
  const file = path.join(directory, "state.json");
  function resolve(id) {
    if (id === "original") return base;
    if (typeof id !== "string" || !release.test(id)) throw Error("更新目录记录无效。");
    return path.join(directory, id);
  }
  function read() {
    try {
      const state = JSON.parse(fs.readFileSync(file, "utf8"));
      resolve(state.active);
      if (state.previous) resolve(state.previous);
      if (state.ready) resolve(state.ready);
      return state;
    } catch (err) {
      if (err.code === "ENOENT") return { active: "original" };
      throw err;
    }
  }
  function version(id) {
    const json = JSON.parse(fs.readFileSync(path.join(resolve(id), "package.json"), "utf8"));
    if (json.name !== "dashbear-research-kernel") throw Error("更新目录中的应用名称不匹配。");
    return json.version;
  }
  function usable(id) {
    const folder = resolve(id);
    try {
      if (id !== "original" && (fs.lstatSync(directory).isSymbolicLink() || fs.lstatSync(folder).isSymbolicLink())) return false;
      return [electron, "desktop/main.cjs", "desktop/renderer-dist/index.html", "dist/server.js"]
        .every(name => fs.statSync(path.join(folder, name)).isFile());
    } catch { return false; }
  }
  function selected() {
    try {
      const { active } = read();
      if (active !== current && usable(active)) return resolve(active);
    } catch { /* A broken update record must not prevent opening the original manager. */ }
    return root;
  }
  return { directory, current, resolve, read, version, usable, selected, save: state => writeJson(file, state) };
}
module.exports = { versionStore, electron, cli };
