import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tempDir } from "../packages/user-data/index.cjs";
import { inject } from "postject";

// Use the host runtime, or a matching Node binary for a cross-platform build (no code cache).
const target = process.env.DASHBEAR_TARGET_PLATFORM ?? process.platform;
if (!["win32", "linux"].includes(target)) throw Error("Supported targets: win32, linux");
if (target !== process.platform && !process.env.DASHBEAR_TARGET_NODE) throw Error("Set DASHBEAR_TARGET_NODE");
const exe = path.resolve("dist/cli", target === "win32" ? "dashbear.exe" : "dashbear");
const temp = await mkdtemp(path.join(tempDir(), "dashbear-cli-"));
try {
  const config = path.join(temp, "sea.json");
  const output = path.join(temp, "cli.blob");
  await writeFile(config, JSON.stringify({
    main: path.resolve("dist/cli/dashbear.cjs"), output,
    disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false,
  }));
  execFileSync(process.execPath, ["--experimental-sea-config", config], { stdio: "inherit" });
  await copyFile(process.env.DASHBEAR_TARGET_NODE ?? process.execPath, exe);
  await chmod(exe, 0o755);
  await inject(exe, "NODE_SEA_BLOB", await readFile(output), {
    sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  });
  console.log(exe);
} finally {
  await rm(temp, { recursive: true, force: true });
}
