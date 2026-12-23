const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../..");
const providedRoot = process.argv[2];

const fixture = [
  'const fs = require("node:fs");',
  'const mode = process.argv[2];',
  'const args = process.argv.slice(3);',
  'async function inspect() {',
  '  const chunks = [];',
  '  for await (const chunk of process.stdin) chunks.push(chunk);',
  '  const input = Buffer.concat(chunks);',
  '  const report = {',
  '    script: process.argv[1], argv: args, cwd: process.cwd(), node: process.execPath,',
  '    token: process.env.DASHBEAR_LAUNCHER_TEST_ENV ?? null,',
  '    absent: Object.hasOwn(process.env, "DASHBEAR_LAUNCHER_TEST_ABSENT"),',
  '    path: process.env.Path ?? process.env.PATH ?? null,',
  '    stdin: input.toString("hex"),',
  '  };',
  '  process.stdout.write("报告:" + JSON.stringify(report) + "\\n");',
  '  process.stderr.write("错误:" + input.toString("hex") + "\\n");',
  '}',
  'async function main() {',
  '  if (mode === "inspect") return inspect();',
  '  if (mode === "files") {',
  '    const [input, output, prefix] = args;',
  '    fs.writeFileSync(output, prefix + ":" + fs.readFileSync(input, "utf8"));',
  '    process.stderr.write("文件输出完成\\n");',
  '    return;',
  '  }',
  '  if (mode === "stream") {',
  '    process.stdin.pipe(process.stdout);',
  '    process.stdin.on("end", () => process.stderr.write(args[0] ?? ""));',
  '    return;',
  '  }',
  '  if (mode === "exit") process.exit(Number(args[0]));',
  '  process.stderr.write("未知测试模式\\n");',
  '  process.exitCode = 64;',
  '}',
  'main().catch(error => { console.error(error); process.exitCode = 1; });',
  "",
].join("\n");

const specialArgs = [
  "",
  "含 空格 的参数",
  'quote"inside',
  "尾斜杠\\",
  "C:\\Program Files\\Dash Bear\\",
  "两个尾斜杠\\\\",
  "中文参数",
  '混合 "引号" 与尾斜杠\\',
  "shell & | < > ^ %PATH% 字符",
];

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function environment(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (["path", "dashbear_launcher_test_env", "dashbear_launcher_test_absent"].includes(key.toLowerCase())) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function canonical(name) {
  return fs.realpathSync.native(name).toLowerCase();
}

function run(launcher, args, options) {
  const result = spawnSync(launcher, args, { windowsHide: true, ...options });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null);
  return result;
}

function failureMessage(result) {
  return `status=${result.status} stderr=${String(result.stderr ?? "")}`;
}

async function test() {
  assert.equal(process.platform, "win32", "此测试仅用于 Windows x64");
  if (providedRoot !== undefined) assert.ok(path.isAbsolute(providedRoot), "参数必须是 resources/app 的绝对路径");

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dashbear-launcher-test-"));
  try {
    const app = path.join(temp, "Dash Bear 安装 版", "resources", "app");
    const cli = path.join(app, "dist", "cli");
    const runtime = path.join(app, "runtime");
    const launcher = path.join(cli, "dashbear.exe");
    const script = path.join(cli, "dashbear.cjs");
    const node = path.join(runtime, "node.exe");
    fs.mkdirSync(cli, { recursive: true });
    fs.mkdirSync(runtime, { recursive: true });
    if (providedRoot === undefined) {
      const env = { ...process.env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0" };
      execFileSync("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", launcher,
        "./distribution/windows/launcher/main.go"], { cwd: repoRoot, env, stdio: "inherit", windowsHide: true });
    } else {
      copy(path.join(providedRoot, "dist", "cli", "dashbear.exe"), launcher);
    }
    fs.copyFileSync(providedRoot === undefined ? process.execPath : path.join(providedRoot, "runtime", "node.exe"), node);
    fs.writeFileSync(script, fixture);

    const work = path.join(temp, "工作 目录");
    const emptyPath = path.join(temp, "empty-path");
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(emptyPath, { recursive: true });
    const env = environment({ DASHBEAR_LAUNCHER_TEST_ENV: "环境 值", Path: emptyPath });

    const input = Buffer.from("标准输入\nsecond line\0", "utf8");
    const inspected = run(launcher, ["inspect", ...specialArgs], { cwd: work, env, input, encoding: "utf8" });
    assert.equal(inspected.status, 0, failureMessage(inspected));
    assert.ok(inspected.stdout.startsWith("报告:"), inspected.stdout);
    const report = JSON.parse(inspected.stdout.slice("报告:".length));
    assert.deepEqual(report.argv, specialArgs);
    assert.equal(report.stdin, input.toString("hex"));
    assert.equal(inspected.stderr, "错误:" + input.toString("hex") + "\n");
    assert.equal(report.token, "环境 值");
    assert.equal(report.absent, false);
    assert.equal(report.path, emptyPath);
    assert.equal(canonical(report.script), canonical(script));
    assert.equal(canonical(report.node), canonical(node));
    assert.equal(canonical(report.cwd), canonical(work));
    console.log("argv、环境、stdin/stdout/stderr 与 cwd 传递 OK");

    const relativeWork = path.join(temp, "相对 工作 目录");
    fs.mkdirSync(relativeWork, { recursive: true });
    fs.writeFileSync(path.join(relativeWork, "相对输入.txt"), "文件内容\n", "utf8");
    const files = run(launcher, ["files", "相对输入.txt", "相对输出.txt", "处理"], {
      cwd: relativeWork, env, encoding: "utf8",
    });
    assert.equal(files.status, 0, failureMessage(files));
    assert.equal(files.stdout, "");
    assert.equal(files.stderr, "文件输出完成\n");
    assert.equal(fs.readFileSync(path.join(relativeWork, "相对输出.txt"), "utf8"), "处理:文件内容\n");

    const streamInput = Buffer.from([0, 1, 2, 10, 13, 32, 65, 127, 128, 255]);
    const streamError = "错误 流 ✓\n";
    const streamed = run(launcher, ["stream", streamError], { cwd: work, env, input: streamInput });
    assert.equal(streamed.status, 0, failureMessage(streamed));
    assert.deepEqual(streamed.stdout, streamInput);
    assert.equal(streamed.stderr.toString("utf8"), streamError);
    console.log("相对文件读写与二进制流透传 OK");

    for (const code of [0, 7, 42, 300]) {
      const exited = run(launcher, ["exit", String(code)], { cwd: work, env, encoding: "utf8" });
      assert.equal(exited.status, code, `退出码 ${code}: ${failureMessage(exited)}`);
      assert.equal(exited.stdout, "");
      assert.equal(exited.stderr, "");
    }
    console.log("子进程退出码透传 OK");

    const missingScriptApp = path.join(temp, "missing-script", "resources", "app");
    copy(launcher, path.join(missingScriptApp, "dist", "cli", "dashbear.exe"));
    copy(node, path.join(missingScriptApp, "runtime", "node.exe"));
    const missingScript = run(path.join(missingScriptApp, "dist", "cli", "dashbear.exe"), ["--version"], {
      cwd: work, env, encoding: "utf8",
    });
    assert.notEqual(missingScript.status, 0);
    assert.match(missingScript.stderr, /dashbear: .*dashbear\.cjs/);
    assert.equal(missingScript.stdout, "");

    const missingNodeApp = path.join(temp, "missing-node", "resources", "app");
    copy(launcher, path.join(missingNodeApp, "dist", "cli", "dashbear.exe"));
    fs.writeFileSync(path.join(missingNodeApp, "dist", "cli", "dashbear.cjs"), fixture);
    const missingNode = run(path.join(missingNodeApp, "dist", "cli", "dashbear.exe"), ["--version"], {
      cwd: work, env, encoding: "utf8",
    });
    assert.notEqual(missingNode.status, 0);
    assert.match(missingNode.stderr, /dashbear: .*node\.exe/);
    assert.equal(missingNode.stdout, "");

    const brokenNodeApp = path.join(temp, "broken-node", "resources", "app");
    copy(launcher, path.join(brokenNodeApp, "dist", "cli", "dashbear.exe"));
    fs.writeFileSync(path.join(brokenNodeApp, "dist", "cli", "dashbear.cjs"), fixture);
    fs.mkdirSync(path.join(brokenNodeApp, "runtime"), { recursive: true });
    fs.writeFileSync(path.join(brokenNodeApp, "runtime", "node.exe"), "not an executable");
    const brokenNode = run(path.join(brokenNodeApp, "dist", "cli", "dashbear.exe"), ["--version"], {
      cwd: work, env, encoding: "utf8",
    });
    assert.notEqual(brokenNode.status, 0);
    assert.match(brokenNode.stderr, /dashbear: 无法启动 Node 运行时 .*node\.exe/);
    assert.equal(brokenNode.stdout, "");
    console.log("缺失脚本、缺失运行时与启动失败提示 OK");

    const size = fs.statSync(launcher).size;
    console.log(`Windows 启动器实测通过。大小 ${size} 字节 (${(size / 1024 / 1024).toFixed(2)} MiB)。`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test().catch(error => { console.error(error); process.exitCode = 1; });
