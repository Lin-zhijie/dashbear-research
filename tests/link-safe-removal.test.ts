import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeRunTemporaryEntries } from "../src/application/archive-service.js";
import { removeLinksWithin, removePathWithoutFollowingLinks } from "../src/infrastructure/filesystem.js";
import { createWorktree, git, headCommit, removeWorktree } from "../src/infrastructure/git.js";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-link-safe-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    // Node 的 fs.rm 不跟随联接，测试目录可以整体删除。
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function exists(target: string): Promise<boolean> {
  return fs.lstat(target).then(() => true, () => false);
}

describe("清理不得跟随联接", { timeout: 30000 }, () => {
  it("递归删除只摘除联接本身，目标内容保持不动", async () => {
    const root = await tempRoot();
    const outside = path.join(root, "outside");
    await fs.mkdir(path.join(outside, "@scope"), { recursive: true });
    await fs.writeFile(path.join(outside, "@scope", "keep.txt"), "keep\n");
    const tree = path.join(root, "tree");
    await fs.mkdir(path.join(tree, "real"), { recursive: true });
    await fs.writeFile(path.join(tree, "real", "file.txt"), "real\n");
    await fs.symlink(outside, path.join(tree, "deps"), "junction");

    const removed = await removePathWithoutFollowingLinks(tree);

    expect(await exists(tree)).toBe(false);
    expect(await fs.readFile(path.join(outside, "@scope", "keep.txt"), "utf8")).toBe("keep\n");
    expect(removed).toHaveLength(1);
    expect(removed[0]!.path).toBe(path.join(tree, "deps"));
    expect(removed[0]!.target).toBeDefined();
  });

  it("removeLinksWithin 只摘除链接，其余内容原样保留", async () => {
    const root = await tempRoot();
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "keep.txt"), "keep\n");
    const tree = path.join(root, "tree");
    await fs.mkdir(path.join(tree, "nested"), { recursive: true });
    await fs.writeFile(path.join(tree, "nested", "file.txt"), "file\n");
    await fs.symlink(outside, path.join(tree, "nested", "deps"), "junction");

    const removed = await removeLinksWithin(tree);

    expect(removed.map(link => path.basename(link.path))).toEqual(["deps"]);
    expect(await exists(path.join(tree, "nested", "deps"))).toBe(false);
    expect(await fs.readFile(path.join(tree, "nested", "file.txt"), "utf8")).toBe("file\n");
    expect(await fs.readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep\n");
  });

  it("removeWorktree 在交给 git 之前摘除联接，目标内容不被 git 删除", async () => {
    const root = await tempRoot();
    const repository = path.join(root, "repo");
    await fs.mkdir(repository);
    await fs.writeFile(path.join(repository, "a.txt"), "one\n");
    await git(repository, ["init", "-b", "main"]);
    await git(repository, ["config", "user.name", "Test"]);
    await git(repository, ["config", "user.email", "test@localhost"]);
    await git(repository, ["add", "a.txt"]);
    await git(repository, ["commit", "-m", "init"]);
    const outside = path.join(root, "outside");
    await fs.mkdir(path.join(outside, "@types"), { recursive: true });
    await fs.writeFile(path.join(outside, "@types", "keep.txt"), "keep\n");
    const worktree = path.join(root, "candidate-worktree");
    await createWorktree(repository, worktree, await headCommit(repository));
    await fs.symlink(outside, path.join(worktree, "node_modules"), "junction");

    await removeWorktree(repository, worktree);

    expect(await exists(worktree)).toBe(false);
    expect(await fs.readFile(path.join(outside, "@types", "keep.txt"), "utf8")).toBe("keep\n");
  });

  it("归档清理 tmp 目录时保留联接目标并如实记录链接", async () => {
    const root = await tempRoot();
    const workspaceRoot = path.join(root, "workspace");
    const runDirectory = path.join(workspaceRoot, "runs", "change", "run-1");
    const tmpDirectory = path.join(runDirectory, "tmp");
    await fs.mkdir(tmpDirectory, { recursive: true });
    await fs.writeFile(path.join(tmpDirectory, "scratch.txt"), "scratch\n");
    await fs.writeFile(path.join(runDirectory, "README.md"), "# Run\n");
    const outside = path.join(root, "outside");
    await fs.mkdir(path.join(outside, "@vitest"), { recursive: true });
    await fs.writeFile(path.join(outside, "@vitest", "keep.txt"), "keep\n");
    await fs.symlink(outside, path.join(tmpDirectory, "deps"), "junction");

    const deleted = await removeRunTemporaryEntries(runDirectory);

    expect(await exists(tmpDirectory)).toBe(false);
    expect(await fs.readFile(path.join(outside, "@vitest", "keep.txt"), "utf8")).toBe("keep\n");
    expect(await fs.readFile(path.join(runDirectory, "README.md"), "utf8")).toBe("# Run\n");
    expect(deleted.some(entry => entry.path === "tmp" && entry.type === "directory")).toBe(true);
    const link = deleted.find(entry => entry.path === "tmp/deps");
    expect(link?.type).toBe("symlink");
    expect(link?.target).toBeDefined();
  });
});
