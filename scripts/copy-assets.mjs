import { cp, mkdir } from "node:fs/promises";
import path from "node:path";

const source = path.resolve("src/storage/migrations");
const target = path.resolve("dist/storage/migrations");

await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true, force: true });
