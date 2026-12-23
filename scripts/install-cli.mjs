import { constants } from "node:fs";
import { copyFile, mkdir, readFile, writeFile, unlink, chmod, lstat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

if (process.env.DASHBEAR_DEV_PROFILE) throw Error("开发模式请使用 npm run dashbear:dev。");
const file = process.platform === "win32" ? "dashbear.exe" : "dashbear";
const target = path.join(homedir(), ".local", "bin", file);
const receipt = target + ".dashbear-sha256";
const digest = async name => createHash("sha256").update(await readFile(name)).digest("hex");
async function inspect(name) {
  const stat = await lstat(name).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (stat && !stat.isFile()) throw Error("Not a regular file: " + name);
  return stat;
}
const exists = await inspect(target);
const stamped = await inspect(receipt);
if (exists && (!stamped || (await readFile(receipt, "utf8")) !== await digest(target))) {
  throw Error("Not managed by this installer or locally changed: " + target);
}
if (process.argv.includes("--remove")) {
  if (exists) await unlink(target);
  if (stamped) await unlink(receipt);
} else {
  const source = path.resolve("dist/cli", file);
  const hash = await digest(source);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target, exists ? 0 : constants.COPYFILE_EXCL);
  await chmod(target, 0o755);
  await writeFile(receipt, hash);
  console.log(target);
}
