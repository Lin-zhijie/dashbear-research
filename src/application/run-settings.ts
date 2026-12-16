import { promises as fs } from "node:fs";
import { z } from "zod";
import { writeTextAtomic } from "../infrastructure/filesystem.js";
import { AUTO_ARCHIVE_AFTER_HOURS, SUSPEND_AFTER_HOURS } from "./governance-thresholds.js";

// Keep destructive preferences local to the kernel profile, outside synced workspaces.
const hours = z.number().min(1).max(24 * 365);
const settingsSchema = z.object({
  suspendAfterHours: hours,
  autoArchiveAfterHours: hours,
  cleanupEnabled: z.boolean(),
  retentionDays: z.number().int().positive(),
}).strict();

export type RunSettings = z.infer<typeof settingsSchema>;
export const defaultRunSettings: Readonly<RunSettings> = {
  suspendAfterHours: SUSPEND_AFTER_HOURS,
  autoArchiveAfterHours: AUTO_ARCHIVE_AFTER_HOURS,
  cleanupEnabled: false,
  retentionDays: 30,
};

export async function readRunSettings(configPath: string): Promise<RunSettings> {
  try {
    return settingsSchema.parse(JSON.parse(await fs.readFile(configPath + ".runs.json", "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...defaultRunSettings };
    throw new Error("无法读取 Run 设置，自动清理已停用。请检查 " + configPath + ".runs.json", { cause: error });
  }
}

export async function saveRunSettings(configPath: string, input: unknown): Promise<RunSettings> {
  const settings = settingsSchema.parse(input);
  await writeTextAtomic(configPath + ".runs.json", JSON.stringify(settings, null, 2) + "\n");
  return settings;
}
