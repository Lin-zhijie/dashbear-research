import { randomUUID } from "node:crypto";
import { constants, lstatSync, promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { homeDir, legacyHomeDir } from "../../shared/dashbear-home.cjs";
import { git } from "../infrastructure/git.js";
import { sha256 } from "../infrastructure/repository-state.js";
import type { TopicRepository } from "../storage/topic-repository.js";
import type { TopicService } from "./topic-service.js";
import { TOPIC_AUTH_RELATIVE_PATH, validForTopic } from "./topic-auth-service.js";

const caller = { id: "kernel:bundled-topic", kind: "user-ui" } as const;
const example = "seed-is-all-you-need";
const descriptor = z.object({ title: z.string().trim().min(1), goal: z.string().trim().min(1) });
// 只展开与本版一起分发的课题。重新打包时一并更新摘要。
const bundleSha256 = "5023a22d714e50f914289ed7d2f00eb1a6698a3c7c7fdae5143ead563fe7b991";
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });

function readDescriptor(root: string) {
  const entry = path.join(root, "topic.json");
  if (!stat(entry)?.isFile() || !stat(path.join(root, "README.md"))?.isFile()
      || !stat(path.join(root, "runs"))?.isDirectory()) return;
  return descriptor.parse(JSON.parse(readFileSync(entry, "utf8")));
}

/** 先在临时目录恢复并检查仓库。最后才移入 .git，已有仓库永不更新或重置。 */
async function restoreHistory(root: string, bundle: string, mode: "install" | "history-only"): Promise<void> {
  const bytes = await fs.readFile(bundle);
  if (sha256(bytes) !== bundleSha256) {
    throw new Error("内置课题 history.bundle 与发行版本不符");
  }
  const temp = await fs.mkdtemp(path.join(root, ".restore-"));
  try {
    const source = path.join(temp, "history.bundle");
    const repo = path.join(temp, "topic");
    await fs.writeFile(source, bytes, { flag: "wx" });
    await git(temp, ["-c", "core.hooksPath=", "clone", "--template=", "--single-branch", "--branch", "main",
      "--", source, repo], { env: { GIT_ALLOW_PROTOCOL: "file" } });
    // 部分 Git 版本在删除本地 bundle 远端时会留下悬空的 origin/HEAD。
    await git(repo, ["remote", "set-head", "origin", "--delete"]);
    await git(repo, ["remote", "remove", "origin"]);
    if (!readDescriptor(repo)) throw new Error("内置课题缺少研究资料");

    // 旧工作区只补 Git 元数据。研究者新增、编辑或删除的文件都保持原状。
    for (const item of await fs.readdir(repo, { withFileTypes: true })) {
      if (item.name === ".git") continue;
      if (mode === "history-only" && item.name !== ".gitignore" && item.name !== ".gitattributes") continue;
      const from = path.join(repo, item.name);
      const to = path.join(root, item.name);
      if (stat(to)) continue;
      if (item.isDirectory()) await fs.rename(from, to);
      else await fs.copyFile(from, to, constants.COPYFILE_EXCL);
    }
    if (!stat(path.join(root, ".git"))) await fs.rename(path.join(repo, ".git"), path.join(root, ".git"));
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

/** 只处理固定随附目录。课题登记与 Git 恢复分开，已注销的课题不再自动出现。 */
export async function registerBundledTopic(
  service: TopicService,
  repository: TopicRepository,
  projectRoot = fileURLToPath(new URL("../../", import.meta.url)),
): Promise<void> {
  // An NSIS upgrade replaces the installation directory. Keep editable research in local app data.
  const installed = !!stat(path.join(projectRoot, "runtime", "node.exe"))?.isFile();
  const development = process.env.DASHBEAR_DEV_PROFILE;
  const examples = development ? path.join(development, "topics") : installed
    ? path.join(homeDir(), "examples")
    : path.join(projectRoot, "examples");
  const root = path.join(examples, example);
  if (installed || development) {
    // A registered example keeps its original workspace identity across a home move.
    if (!stat(root)) {
      if (repository.getIdempotency(caller.id, "research_create_topic", example)) return;
      const oldRoot = path.join(legacyHomeDir(), "examples", example);
      if (!development && repository.findActiveByWorkspaceKey(oldRoot.toLowerCase())) return;
    }
    for (const folder of [examples, root]) {
      await fs.mkdir(folder, { recursive: true });
      if (!stat(folder)?.isDirectory()) return;
    }
  }
  if (!stat(examples)?.isDirectory() || !stat(root)?.isDirectory()) return;
  for (const name of [".dashbear", "runs", "diagrams", "experiment", "literature"]) {
    const dir = stat(path.join(root, name));
    if (dir && !dir.isDirectory()) return;
  }

  const current = repository.findActiveByWorkspaceKey((await fs.realpath(root)).toLowerCase());
  const auth = path.join(root, TOPIC_AUTH_RELATIVE_PATH);
  const bundle = path.join(projectRoot, "examples", example, "history.bundle");
  const repo = stat(path.join(root, ".git"));
  if (current) {
    if (repo || !stat(bundle)?.isFile() || !stat(auth)?.isFile() || !readDescriptor(root)) return;
    if (validForTopic(JSON.parse(readFileSync(auth, "utf8")), current)) {
      await restoreHistory(root, bundle, "history-only");
    }
    return;
  }
  if (repository.getIdempotency(caller.id, "research_create_topic", example) || stat(auth)) return;
  if (repo && !repo.isDirectory()) return;
  if (!repo && stat(bundle)?.isFile()) {
    await restoreHistory(root, bundle, readDescriptor(root) ? "history-only" : "install");
  }
  const entry = readDescriptor(root);
  if (!entry) return;
  await service.createTopic(caller, {
    ...entry, workspaceRoot: root, preferences: { language: "zh-CN" }, idempotencyKey: example,
  }, { traceId: randomUUID(), step() {} });
}
