import { promises as fs, readFileSync } from "node:fs";
import { z } from "zod";
import { writeTextAtomic } from "../infrastructure/filesystem.js";

const hours = z.number().min(1).max(24 * 365);
export const settingsSchema = z.object({
  tmpCleanupEnabled: z.boolean(),
  tmpIdleHours: hours,
  cleanupEnabled: z.boolean(),
  retentionDays: z.number().int().positive(),
}).strict();

export type RunSettings = z.infer<typeof settingsSchema>;
export const defaultRunSettings: Readonly<RunSettings> = {
  tmpCleanupEnabled: true, tmpIdleHours: 24, cleanupEnabled: false, retentionDays: 30,
};

function decode(text: string) {
  const value = JSON.parse(text);
  // The old switch covered only archived directories, never live research.
  if (z.object({ suspendAfterHours: hours, autoArchiveAfterHours: hours,
    cleanupEnabled: z.boolean(), retentionDays: z.number().int().positive() }).strict().safeParse(value).success) {
    return { ...defaultRunSettings };
  }
  return settingsSchema.parse(value);
}

function fallback(error: unknown, configPath: string) {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...defaultRunSettings };
  throw new Error("无法读取 Run 设置，自动清理已停用。请检查 " + configPath + ".runs.json", { cause: error });
}

export async function readRunSettings(configPath: string): Promise<RunSettings> {
  try { return decode(await fs.readFile(configPath + ".runs.json", "utf8")); }
  catch (error) { return fallback(error, configPath); }
}

// Only used for the final authorization check inside the synchronous write transaction.
export function currentRunSettings(configPath: string): RunSettings {
  try { return decode(readFileSync(configPath + ".runs.json", "utf8")); }
  catch (error) { return fallback(error, configPath); }
}

export async function saveRunSettings(configPath: string, input: unknown): Promise<RunSettings> {
  const settings = settingsSchema.parse(input);
  await writeTextAtomic(configPath + ".runs.json", JSON.stringify(settings, null, 2) + "\n");
  return settings;
}
