// 仅用于合成课题。子进程独立打开数据库，在指定写入点等待父进程许可。
import { promises as fs } from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { KernelDatabase } from "../src/storage/database.ts";
import { RunService } from "../src/application/run-service.ts";
import { WorkspaceService } from "../src/application/workspace-service.ts";

if (!process.send) throw Error("测试必须通过 fork 运行");
const [file, mode, raw] = process.argv.slice(2);
if (!path.basename(path.dirname(file)).startsWith("dashbear-kernel-test-")) throw Error("只允许测试库");
const db = await KernelDatabase.open(file);
db.initialize();
const workspace = new WorkspaceService(db);
const service = new RunService(db, workspace);
const input = JSON.parse(raw);
const send = data => process.send({ pid: process.pid, ...data });
const gate = async () => {
  const resumed = once(process, "message");
  send({ event: "paused" });
  await resumed;
};
if (mode === "workspace") {
  const prepare = workspace.prepare.bind(workspace);
  workspace.prepare = async (...args) => {
    const result = await prepare(...args);
    await gate();
    return result;
  };
}
if (mode === "mkdir") {
  const mkdir = fs.mkdir;
  fs.mkdir = async (p, ...args) => {
    if (path.basename(p).endsWith("-probe") && !args[0]?.recursive) await gate();
    return mkdir(p, ...args);
  };
}
if (mode === "index") {
  const rename = fs.rename;
  let fired = false;
  fs.rename = async (a, b) => {
    if (!fired && b.endsWith(path.join("runs", "README.md"))) {
      fired = true;
      await gate();
      throw Object.assign(Error("synthetic EPERM on index rename"), { code: "EPERM" });
    }
    return rename(a, b);
  };
}
send({ event: "start" });
try {
  const { run, reused } = await service.create({ id: String(process.pid), kind: "external-agent" }, input,
    { traceId: String(process.pid), step() {} });
  const dir = run.directoryPath;
  const files = await fs.readdir(dir).catch(() => []);
  const index = await fs.readFile(path.join(path.dirname(dir), "README.md"), "utf8").catch(() => "");
  const mirror = await fs.readFile(path.join(dir, "run.json"), "utf8").catch(() => "{}");
  const ready = ["contract.json", "progress.json", "README.md", "run.json"].every(name => files.includes(name))
    && index.includes(path.basename(dir) + "/README.md") && JSON.parse(mirror).id === run.id;
  send({ event: "result", id: run.id, version: run.version, candidate: run.candidateStatus, reused, ready });
} catch (error) {
  send({ event: "result", error: error.code, message: error.message });
} finally {
  db.close();
  process.disconnect();
}
