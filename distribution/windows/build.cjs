const { build, Platform, Arch } = require("electron-builder");
const fs = require("node:fs");
const { tempDir } = require("../../packages/user-data/index.cjs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { root, output, metadata, signing, plugins, digest, writeChannel } = require("./channel.cjs");

function copy(from, to, filter) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, filter });
}

// Vite already embeds these in the renderer. Keep their legal notices alongside the app.
const bundledUI = /^(?:@codemirror\/|@lezer\/|@xterm\/|codemirror$|pdfjs-dist$)/;
const notice = /^(?:licen[cs]e|copying|notice|copyright)(?:[.\-_]|$)/i;
function runtimeFilter(source, name) {
  return file => {
    if (file === source) return true;
    const relative = path.relative(source, file).split(path.sep).join("/");
    const base = path.basename(file);
    if (["node_modules", ".git", ".cache"].includes(base)) return false;
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink()) return false;
    if (info.isFile() && notice.test(base)) return true;
    if (name === "node-pty") {
      return relative === "package.json" || relative === "lib" || (relative.startsWith("lib/") && (info.isDirectory() || base.endsWith(".js"))) ||
        relative === "prebuilds" || relative === "prebuilds/win32-x64" ||
        (relative.startsWith("prebuilds/win32-x64/") && !base.endsWith(".pdb"));
    }
    if (name === "better-sqlite3") {
      return relative === "package.json" || relative === "lib" || relative.startsWith("lib/") ||
        relative === "prebuilds" || relative === "prebuilds/win32-x64.node";
    }
    return !/\.(?:map|[cm]?ts|tsx)$/.test(base);
  };
}

// Use the Node ABI of the build machine, including better-sqlite3. Never rebuild it for Electron.
function runtimePackages(base, destination) {
  const { packages } = JSON.parse(fs.readFileSync(path.join(base, "package-lock.json")));
  for (const [name, info] of Object.entries(packages)) {
    if (!name.startsWith("node_modules/") || info.dev) continue;
    // Claude is discovered on the user's machine. The SDK is configured with its explicit path.
    if (name.startsWith("node_modules/@anthropic-ai/claude-agent-sdk-")) continue;
    const source = path.join(base, info.link ? info.resolved : name);
    if (!fs.existsSync(source) && info.optional) continue;
    const installed = JSON.parse(fs.readFileSync(path.join(source, "package.json")));
    if (!info.link && installed.version !== info.version) throw Error("依赖与锁文件不符 " + name);
    if (bundledUI.test(installed.name)) {
      const notices = path.join(destination, "licenses", name);
      for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        if (entry.isFile() && notice.test(entry.name)) copy(path.join(source, entry.name), path.join(notices, entry.name));
      }
      continue;
    }
    copy(source, path.join(destination, name), runtimeFilter(source, installed.name));
  }
}

// Only the installed CLI shares the kernel runtime. The standalone SEA build stays independent.
function buildLauncher(target) {
  try {
    execFileSync("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", target,
      "./distribution/windows/launcher/main.go"], {
      cwd: root, windowsHide: true, stdio: "inherit",
      env: { ...process.env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0", GOTOOLCHAIN: "local" },
    });
  } catch (error) {
    if (error.code === "ENOENT") throw Error("构建 Windows CLI 启动器需要 Go，请安装后重新打包。");
    throw error;
  }
}

async function packageWindows() {
  if (process.platform !== "win32" || process.arch !== "x64") throw Error("需要在 Windows x64 上构建。");
  const preview = process.argv.includes("--preview");
  const signer = signing(preview);
  await plugins();
  const authenticode = !preview && !signer.channel.githubBeta;
  const { name, version, type, main, license, description, productName } = metadata;
  const file = "DashBear-Setup-" + version + "-x64.exe";
  const url = signer.channel.base;
  const stage = fs.mkdtempSync(path.join(tempDir(), "dashbear-win-"));
  try {
    if (!authenticode) {
      process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
      for (const name of ["CSC_LINK", "WIN_CSC_LINK"]) delete process.env[name];
    }
    const json = { name, version, type, main, license, description, productName, author: "DashBear" };
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(json));
    copy(path.join(root, main), path.join(stage, main));
    await build({
      projectDir: stage, targets: Platform.WINDOWS.createTarget(["nsis"], Arch.x64), publish: "never",
      config: {
        appId: "com.dashbear.research-kernel.manager", productName, asar: false, npmRebuild: false,
        directories: { output }, electronVersion: metadata.devDependencies.electron,
        electronDist: path.join(root, "node_modules/electron/dist"),
        forceCodeSigning: authenticode, publish: { provider: "generic", url },
        win: { icon: path.join(root, "desktop/assets/dashbear.ico"), target: "nsis", verifyUpdateCodeSignature: authenticode },
        nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, artifactName: file,
          createDesktopShortcut: true, createStartMenuShortcut: true, runAfterFinish: true },
        async afterPack({ appOutDir }) {
          const resources = path.join(appOutDir, "resources"), app = path.join(resources, "app");
          fs.rmSync(path.join(resources, "default_app.asar"), { force: true });
          const place = name => copy(path.join(root, name), path.join(app, name));
          for (const name of ["desktop/assets", "desktop/lib", "desktop/preload.cjs", "desktop/renderer-dist",
            "shared", "scripts/home", "scripts/init-local-config.mjs", "scripts/run-kernel-background.cjs",
            "scripts/official-plugins.mjs", "config/agent-policy.md", "config/guidance",
            "examples/seed-is-all-you-need/history.bundle", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md",
            "distribution/official-plugins.v1.json", "distribution/windows/package.json",
            "packages/plugin-sdk/dist", "packages/plugin-sdk/package.json", "packages/plugin-sdk/src/layer1.cjs",
            "packages/ui-tokens", "packages/document-kit", "packages/user-data", "docs/Windows安装版.md"]) place(name);
          // Never let an earlier pack:cli replace the small launcher with a full copy of Node,
          // and exclude local-only internal plugin catalogs from external installer payloads.
          copy(path.join(root, "dist"), path.join(app, "dist"), file =>
            file !== path.join(root, "dist/cli/dashbear.exe") &&
            file !== path.join(root, "dist/cli/experts/news.json") &&
            !/\.(?:map|d\.ts)$/.test(file));
          buildLauncher(path.join(app, "dist/cli/dashbear.exe"));
          const docs = execFileSync("git", ["ls-files", "-z", "docs/"], { cwd: root, encoding: "utf8" });
          for (const name of docs.split("\0").filter(Boolean)) {
            if (name !== "docs/Windows安装版.md") place(name);
          }
          copy(process.execPath, path.join(app, "runtime/node.exe"));
          runtimePackages(root, app);
          runtimePackages(__dirname, path.join(app, "distribution/windows"));
          fs.writeFileSync(path.join(app, "distribution/windows-channel.json"), JSON.stringify(signer.channel));
          const env = { ...process.env, NODE_PATH: "" };
          execFileSync(path.join(app, "runtime/node.exe"), ["-e",
            "require('./shared/agent-attachments.cjs'); require('better-sqlite3')(':memory:').close(); require.resolve('./dist/server.js'); require('fs').accessSync('dist/cli/dashbear.exe')"],
          { cwd: app, env, windowsHide: true });
          const cli = path.join(app, "dist/cli/dashbear.exe");
          if (fs.statSync(cli).size > 4 * 1024 * 1024) throw Error("安装版 CLI 含多余的运行时。");
          const report = execFileSync(cli, ["--version", "--json"], { cwd: appOutDir, env, encoding: "utf8", windowsHide: true });
          if (JSON.parse(report).version !== version) throw Error("CLI 与工作台版本不一致。");
        },
      },
    });
    const exe = path.join(output, file);
    const desktop = { version, file, sha512: await digest(exe, "sha512", "base64"), size: fs.statSync(exe).size };
    // Explicit metadata is also needed when the updater is installed in the isolated tool package.
    const latest = { version, files: [{ url: file, sha512: desktop.sha512, size: desktop.size }],
      path: file, sha512: desktop.sha512, releaseDate: new Date().toISOString() };
    fs.writeFileSync(path.join(output, "latest.yml"), JSON.stringify(latest, null, 2) + "\n");
    fs.accessSync(exe + ".blockmap");
    await writeChannel(signer, desktop);
    console.log("仅在本地生成 " + exe);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
packageWindows().catch(error => { console.error(error); process.exitCode = 1; });
