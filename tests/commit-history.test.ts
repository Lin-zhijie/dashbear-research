import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, headCommit } from "../src/infrastructure/git.js";
import { startTestKernel, type TestKernel } from "./helpers.js";

let k: TestKernel;
const trace = { traceId: "commit-history-test", step() {} };
const actor = () => ({ id: "agent-a", kind: "external-agent" as const });
afterEach(async () => { await k?.close(); });

async function setup() {
 k = await startTestKernel();
 await fs.mkdir(path.join(k.workspaceA, "src"));
 await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\ntwo\nthree\n");
 await fs.writeFile(path.join(k.workspaceA, "other.txt"), "original\n");
 await git(k.workspaceA, ["init", "-b", "main"]);
 await git(k.workspaceA, ["config", "user.name", "Test"]);
 await git(k.workspaceA, ["config", "user.email", "test@localhost"]);
 await git(k.workspaceA, ["add", "src/a.txt", "other.txt"]);
 await git(k.workspaceA, ["commit", "-m", "test input"]);
 const topic = (await k.service.createTopic(actor(), { title: "提交历史测试", goal: "读取提交历史", workspaceRoot: k.workspaceA, preferences: {}, idempotencyKey: "commit-history-topic" }, trace)).topic;
 return { topic };
}

describe("课题提交历史只读读取", { timeout: 30000 }, () => {
 it("lists topic commits with statistics across callers", async () => {
  const { topic } = await setup();
  await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\nchanged\nthree\n");
  await git(k.workspaceA, ["add", "src/a.txt"]);
  await git(k.workspaceA, ["commit", "-m", "feat(core): 第二提交"]);
  await fs.writeFile(path.join(k.workspaceA, "other.txt"), "dirty\n");
  const listed = await k.workspaceService.gitService.listCommits(actor(), { limit: 10 }, trace);
  expect(listed.topics).toHaveLength(1);
  expect(listed.topics[0]).toMatchObject({ topicId: topic.id, branch: "main", commitCount: 2, uncommittedCount: 1 });
  expect(listed.items[0]).toMatchObject({ subject: "feat(core): 第二提交", topicId: topic.id, filesChanged: 1 });
  // 内核不执行提交，历史里不会出现任何内核收据字段。
  expect(listed.items[0]).not.toHaveProperty("kernel");
  expect(listed.items[1]).toMatchObject({ subject: "test input", filesChanged: 2 });
  const outside = { id: "agent-outside", kind: "external-agent" as const };
  await expect(k.workspaceService.gitService.listCommits(outside, { topicId: topic.id, limit: 10 }, trace)).resolves.toMatchObject({ topics: [{ topicId: topic.id, commitCount: 2 }] });
 });

 it("reports the full commit count and real truncation independent of limit", async () => {
  const { topic } = await setup();
  for (const index of [1, 2, 3, 4]) {
   await fs.writeFile(path.join(k.workspaceA, `src/b${index}.txt`), `batch ${index}\n`);
   await git(k.workspaceA, ["add", `src/b${index}.txt`]);
   await git(k.workspaceA, ["commit", "-m", `feat(core): 批量提交 ${index}`]);
  }
  const truncated = await k.workspaceService.gitService.listCommits(actor(), { limit: 2 }, trace);
  expect(truncated.items).toHaveLength(2);
  expect(truncated.hasMore).toBe(true);
  expect(truncated.topics[0]).toMatchObject({ topicId: topic.id, commitCount: 5 });
  const complete = await k.workspaceService.gitService.listCommits(actor(), { limit: 5 }, trace);
  expect(complete.items).toHaveLength(5);
  expect(complete.hasMore).toBe(false);
  expect(complete.topics[0]).toMatchObject({ topicId: topic.id, commitCount: 5 });
  const searched = await k.workspaceService.gitService.listCommits(actor(), { limit: 1, search: "批量提交" }, trace);
  expect(searched.items).toHaveLength(1);
  expect(searched.hasMore).toBe(true);
  expect(searched.topics[0]).toMatchObject({ topicId: topic.id, commitCount: 4 });
 });

 it("reads one commit with files and patch and rejects unknown commits", async () => {
  const { topic } = await setup();
  const head = await headCommit(k.workspaceA);
  const detail = await k.workspaceService.gitService.getCommit(actor(), { topicId: topic.id, commit: head.slice(0, 8) }, trace);
  expect(detail.commit).toBe(head);
  expect(detail).toMatchObject({ filesChanged: 2, insertions: 4, deletions: 0 });
  expect(detail.files.map((file: { path: string }) => file.path).sort()).toEqual(["other.txt", "src/a.txt"]);
  expect(String(detail.patch)).toContain("src/a.txt");
  expect(detail.patchTruncated).toBe(false);
  expect(detail).not.toHaveProperty("kernel");
  await expect(k.workspaceService.gitService.getCommit(actor(), { topicId: topic.id, commit: "0".repeat(40) }, trace)).rejects.toThrow("not found");
 });

 it("supports message and hash search over native git history", async () => {
  const { topic } = await setup();
  await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\nchanged\nthree\n");
  await git(k.workspaceA, ["add", "src/a.txt"]);
  await git(k.workspaceA, ["commit", "-m", "fix(core): 修正源码"]);
  const head = await headCommit(k.workspaceA);
  const byHash = await k.workspaceService.gitService.listCommits(actor(), { limit: 10, search: head.slice(0, 8) }, trace);
  expect(byHash.items.map((entry: { commit: string }) => entry.commit)).toContain(head);
  const byMessage = await k.workspaceService.gitService.listCommits(actor(), { limit: 10, search: "修正源码" }, trace);
  expect(byMessage.items[0]).toMatchObject({ commit: head });
  const detail = await k.workspaceService.gitService.getCommit(actor(), { topicId: topic.id, commit: head }, trace);
  expect(detail).toMatchObject({ filesChanged: 1, insertions: 1, deletions: 1 });
  expect(detail).not.toHaveProperty("kernel");
 });
});
