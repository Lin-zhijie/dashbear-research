import { promises as fs } from "node:fs";
import path from "node:path";
import { logKernelEvent } from "../audit/kernel-log.js";
import { AUTO_ARCHIVE_AFTER_HOURS, SUSPEND_AFTER_HOURS } from "./governance-thresholds.js";

/** 后台维护阈值：缺省取本机设置，可由工作区的 `.dashbear/governance.json` 覆盖。 */
export interface GovernanceThresholds {
  suspendAfterHours: number;
  autoArchiveAfterHours: number;
}

export const GOVERNANCE_CONFIG_FILE = "governance.json";
/** 允许范围：低于 1 小时没有意义，高于一年等于关闭后台维护。 */
export const GOVERNANCE_MIN_HOURS = 1;
export const GOVERNANCE_MAX_HOURS = 24 * 365;

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { expiresAt: number; value: GovernanceThresholds }>();

let defaults = { suspendAfterHours: SUSPEND_AFTER_HOURS, autoArchiveAfterHours: AUTO_ARCHIVE_AFTER_HOURS };

export function setGovernanceDefaults({ suspendAfterHours, autoArchiveAfterHours }: GovernanceThresholds): void {
  if (defaults.suspendAfterHours === suspendAfterHours && defaults.autoArchiveAfterHours === autoArchiveAfterHours) return;
  defaults = { suspendAfterHours, autoArchiveAfterHours };
  clearGovernanceThresholdCache();
}

export function defaultGovernanceThresholds(): GovernanceThresholds {
  return { ...defaults };
}

/** 只供测试与显式刷新使用：清空按工作区缓存的阈值。 */
export function clearGovernanceThresholdCache(): void {
  cache.clear();
}

/**
 * 读取课题工作区的阈值。配置文件是可选的：不存在、读不到或内容非法时回退到本机默认值，
 * 并把非法原因写进内核运行日志；它只调节后台维护时机，不参与任何门禁判断。
 */
export async function loadGovernanceThresholds(workspaceRoot: string): Promise<GovernanceThresholds> {
  const now = Date.now();
  const cached = cache.get(workspaceRoot);
  if (cached !== undefined && cached.expiresAt > now) return cached.value;
  const value = await readThresholds(workspaceRoot);
  cache.set(workspaceRoot, { expiresAt: now + CACHE_TTL_MS, value });
  return value;
}

async function readThresholds(workspaceRoot: string): Promise<GovernanceThresholds> {
  const file = path.join(workspaceRoot, ".dashbear", GOVERNANCE_CONFIG_FILE);
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch {
    // 没有配置文件就是默认行为，不算错误。
    return defaultGovernanceThresholds();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("governance.json 必须是 JSON 对象");
    }
    const record = parsed as Record<string, unknown>;
    const thresholds = defaultGovernanceThresholds();
    for (const key of ["suspendAfterHours", "autoArchiveAfterHours"] as const) {
      const value = record[key];
      if (value === undefined) continue;
      if (
        typeof value !== "number"
        || !Number.isFinite(value)
        || value < GOVERNANCE_MIN_HOURS
        || value > GOVERNANCE_MAX_HOURS
      ) {
        throw new Error(`${key} 必须是 ${GOVERNANCE_MIN_HOURS} 到 ${GOVERNANCE_MAX_HOURS} 之间的数字`);
      }
      thresholds[key] = value;
    }
    return thresholds;
  } catch (error) {
    logKernelEvent("governance.config_invalid", {
      file,
      reason: error instanceof Error ? error.message : String(error),
    });
    return defaultGovernanceThresholds();
  }
}
