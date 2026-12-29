import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { TemporaryReferences } from "../src/domain/run-progress.js";
import type { KernelDatabase } from "../src/storage/database.js";

// Model the files left by a v2 client, optionally including its local operation receipt.
// The current kernel must be able to read both without performing a migration on disk.
export async function legacyRunFixture(
  root: string,
  run: { id: string; directoryPath: string },
  options: { database?: KernelDatabase; temporaryReferences?: TemporaryReferences; suffix?: string } = {},
) {
  const source = run.directoryPath;
  const mirror = JSON.parse(await fs.readFile(path.join(source, "run.json"), "utf8"));
  if (mirror.id !== run.id || path.resolve(root, mirror.relativeDirectory) !== source) {
    throw new Error("Inconsistent test Run");
  }
  const relativeDirectory = "runs/archive/adopted/" + path.basename(source) + (options.suffix ?? "");
  const directory = path.join(root, relativeDirectory);
  const operationId = randomUUID();
  const now = new Date().toISOString();
  await fs.mkdir(path.dirname(directory), { recursive: true });
  await fs.rename(source, directory);
  const tmp = path.join(directory, "tmp");
  const entries = await fs.readdir(tmp, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  if (entries.length) await fs.rename(tmp, path.join(root, "old-cache-" + operationId));
  const deletedEphemeral = entries.map(entry => ({
    path: "tmp/" + entry.name, type: entry.isDirectory() ? "directory" : "file",
  }));
  await fs.writeFile(path.join(directory, "run.json"), JSON.stringify({
    ...mirror, schemaVersion: 2, relativeDirectory, directoryPath: directory,
    status: "archived", archiveCategory: "adopted", archivedAt: now, updatedAt: now,
    lastActivityAt: now, version: mirror.version + 1,
  }));
  const manifest = JSON.stringify({
    runId: run.id, topicId: mirror.topicId, operationId, summary: "历史任务清单",
    temporaryReferences: options.temporaryReferences, deletedEphemeral,
  });
  await fs.writeFile(path.join(directory, "manifest.json"), manifest);
  const db = options.database?.connection;
  if (db) {
    db.prepare("UPDATE runs SET directory_path=?, relative_directory=? WHERE id=?")
      .run(directory, relativeDirectory, run.id);
    db.prepare(`INSERT INTO run_archive_operations
      (id,run_id,topic_id,state,category,summary,source_directory,target_directory,manifest_sha256,created_at,updated_at)
      VALUES (?,?,?,'completed','adopted','历史任务清单',?,?,?,?,?)`)
      .run(operationId, run.id, mirror.topicId, source, directory,
        createHash("sha256").update(manifest).digest("hex"), now, now);
  }
  return { directory, relativeDirectory, operationId };
}
