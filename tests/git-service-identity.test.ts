import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { git } from "../src/infrastructure/git.js";
import { gitBuffer } from "../src/infrastructure/repository-state.js";
const exec = promisify(execFile);

it("trusts only the authorized cwd across service identities without global exceptions", { timeout: 30000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-git-identity-"));
  const other = path.join(root, "other");
  try {
    await exec("git", ["init", root]);
    await exec("git", ["init", other]);
    const env = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" };
    await expect(exec("git", ["status", "--porcelain"], { cwd: root, env })).rejects.toThrow();
    expect((await git(root, ["status", "--porcelain"], { env })).stdout).toContain("other/");
    expect((await gitBuffer(root, ["status", "--porcelain"], env)).toString()).toContain("other/");
    await expect(git(root, ["-C", other, "status", "--porcelain"], { env })).rejects.toMatchObject({ code: "WORKSPACE_OPERATION_FAILED" });
    await expect(gitBuffer(root, ["-C", other, "status", "--porcelain"], env)).rejects.toThrow();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
