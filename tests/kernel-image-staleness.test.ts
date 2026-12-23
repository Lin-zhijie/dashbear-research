import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { KernelProcess } = require("../desktop/lib/kernel-process.cjs") as {
  KernelProcess: new (projectRoot: string) => {
    currentImage(): Promise<string | undefined>;
    imageIsStale(): Promise<boolean>;
    clearStopIntent(config: { configPath: string }): Promise<void>;
  };
};
const { runtimePaths } = require("../desktop/lib/kernel-runtime.cjs") as {
  runtimePaths: (configPath: string) => { directory: string; stopped: string };
};

const originalProgramData = process.env.ProgramData;
let temporaryRoot: string | undefined;

afterEach(async () => {
  if (originalProgramData === undefined) delete process.env.ProgramData;
  else process.env.ProgramData = originalProgramData;
  if (temporaryRoot !== undefined) await fs.rm(temporaryRoot, { recursive: true, force: true });
  temporaryRoot = undefined;
});

async function setModified(file: string, when: Date): Promise<void> {
  await fs.utimes(file, when, when);
}

/** 建立一个假的工作区与部署镜像目录，返回各自的 dist/server.js 路径。 */
async function setup(options: { runner?: boolean; image?: boolean } = {}): Promise<{
  projectRoot: string;
  workspaceServer: string;
  imageServer: string;
}> {
  temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-image-"));
  const projectRoot = path.join(temporaryRoot, "workspace");
  const runtimeDirectory = path.join(temporaryRoot, "programdata", "DashBear", "research-kernel");
  const imageName = "image-" + "a".repeat(32);
  const imageDirectory = path.join(runtimeDirectory, imageName);
  const workspaceServer = path.join(projectRoot, "dist", "server.js");
  const imageServer = path.join(imageDirectory, "dist", "server.js");
  await fs.mkdir(path.dirname(workspaceServer), { recursive: true });
  await fs.writeFile(workspaceServer, "// workspace\n", "utf8");
  if (options.image !== false) {
    await fs.mkdir(path.dirname(imageServer), { recursive: true });
    await fs.writeFile(imageServer, "// image\n", "utf8");
  }
  if (options.runner !== false) {
    await fs.mkdir(runtimeDirectory, { recursive: true });
    await fs.writeFile(
      path.join(runtimeDirectory, "run-kernel.ps1"),
      `Set-Location -LiteralPath '${imageDirectory}'\n`,
      "utf8",
    );
  }
  process.env.ProgramData = path.join(temporaryRoot, "programdata");
  return { projectRoot, workspaceServer, imageServer };
}

describe("kernel image staleness", { timeout: 20000 }, () => {
  it("reports a fresh image as up to date", async () => {
    const { projectRoot, workspaceServer, imageServer } = await setup();
    await setModified(workspaceServer, new Date("2026-01-01T00:00:00Z"));
    await setModified(imageServer, new Date("2026-01-02T00:00:00Z"));
    const kernel = new KernelProcess(projectRoot);
    expect(await kernel.imageIsStale()).toBe(false);
    expect(await kernel.currentImage()).toContain("image-");
  });

  it("reports an image older than the workspace build as stale", async () => {
    const { projectRoot, workspaceServer, imageServer } = await setup();
    await setModified(imageServer, new Date("2026-01-01T00:00:00Z"));
    await setModified(workspaceServer, new Date("2026-01-02T00:00:00Z"));
    const kernel = new KernelProcess(projectRoot);
    expect(await kernel.imageIsStale()).toBe(true);
  });

  it("treats a missing runner or missing image as stale", async () => {
    const withoutRunner = await setup({ runner: false });
    expect(await new KernelProcess(withoutRunner.projectRoot).imageIsStale()).toBe(true);
    const withoutImage = await setup({ image: false });
    expect(await new KernelProcess(withoutImage.projectRoot).imageIsStale()).toBe(true);
  });
});

describe("kernel stop intent", { timeout: 20000 }, () => {
  it("clears the stopped marker so a redeployed image can start", async () => {
    temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-stop-"));
    const configPath = path.join(temporaryRoot, "config.json");
    await fs.writeFile(configPath, "{}\n", "utf8");
    const files = runtimePaths(configPath);
    await fs.mkdir(files.directory, { recursive: true });
    await fs.writeFile(files.stopped, new Date().toISOString(), "utf8");

    const kernel = new KernelProcess(temporaryRoot);
    await kernel.clearStopIntent({ configPath });
    await expect(fs.access(files.stopped)).rejects.toThrow();
    // 标记本来就不存在时重复清理不应报错。
    await kernel.clearStopIntent({ configPath });
  });

  it("initialize auto-starts kernel even when a prior stopped marker exists", async () => {
    temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-autostart-"));
    const configPath = path.join(temporaryRoot, "config.json");
    await fs.writeFile(configPath, "{}\n", "utf8");
    const files = runtimePaths(configPath);
    await fs.mkdir(files.directory, { recursive: true });
    await fs.writeFile(files.stopped, new Date().toISOString(), "utf8");

    const kernel = new KernelProcess(temporaryRoot) as unknown as {
      state: string;
      refresh: () => Promise<{ state: string }>;
      startInternal: (config: { configPath: string }) => Promise<{ state: string }>;
      initialize: (config: { configPath: string }) => Promise<{ state: string }>;
    };
    let started = 0;
    kernel.refresh = async () => {
      kernel.state = "stopped";
      return { state: "stopped" };
    };
    kernel.startInternal = async () => {
      started += 1;
      kernel.state = "running";
      return { state: "running" };
    };

    const result = await kernel.initialize({ configPath });
    expect(result.state).toBe("running");
    expect(started).toBe(1);

    // 内核已运行时幂等复用，不重复启动。
    kernel.refresh = async () => {
      kernel.state = "running";
      return { state: "running" };
    };
    const reused = await kernel.initialize({ configPath });
    expect(reused.state).toBe("running");
    expect(started).toBe(1);
  });
});
