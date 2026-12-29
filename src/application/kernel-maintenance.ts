import type { TopicRecord } from "../domain/types.js";
import type { GovernanceThresholds } from "./governance-config.js";
import type { RunSettings } from "./run-settings.js";

export interface KernelMaintenanceHandle {
  start(): void;
  stop(): void;
  waitIdle(): Promise<void>;
}

export interface KernelMaintenanceDeps {
  loadSettings: () => Promise<RunSettings>;
  setGovernanceDefaults: (settings: GovernanceThresholds) => void;
  listActiveTopics: () => TopicRecord[];
  syncTopic: (topic: TopicRecord) => Promise<unknown>;
  suspendSweep: (options?: { shouldStop?: () => boolean }) => Promise<{ suspended: unknown[]; skipped: unknown[] }>;
  autoArchiveSweep: (options?: { shouldStop?: () => boolean }) => Promise<{ archived: unknown[]; skipped: unknown[] }>;
  cleanupSweep: (now?: Date, options?: { shouldStop?: () => boolean }) => Promise<unknown>;
  logEvent: (event: string, fields: Record<string, unknown>) => void;
  onError?: (message: string, error: unknown) => void;
  tickIntervalMs?: number;
  sweepIntervalMs?: number;
  now?: () => number;
}

/**
 * 内核后台维护调度器：在 HTTP/MCP 服务监听就绪后异步执行，绝不阻塞启动握手。
 *
 * - 首次启动按「工作区只读同步 → 过期挂起 → 自动归档 → 归档保留期清理」顺序执行；
 * - 运行期间按周期平滑消化过期挂起、自动归档与保留期清理，避免任务全部积压到重启时刻；
 * - 同一时刻至多运行一轮维护，不重叠；停机信号到达时在当前单项结束后尽快收口。
 */
export function createKernelMaintenance(deps: KernelMaintenanceDeps): KernelMaintenanceHandle {
  const tickIntervalMs = deps.tickIntervalMs ?? 60_000;
  const sweepIntervalMs = deps.sweepIntervalMs ?? 3_600_000;
  const now = deps.now ?? Date.now;
  const onError = deps.onError ?? ((message, error) => console.error(message, error));

  let stopped = false;
  let started = false;
  let initialSyncDone = false;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let nextGovernanceSweep = 0;
  let nextCleanupSweep = 0;
  let lastRetention = 0;

  const shouldStop = () => stopped;

  const runOnce = async (isInitial: boolean): Promise<void> => {
    if (stopped) return;
    const settings = await deps.loadSettings();
    deps.setGovernanceDefaults(settings);
    if (stopped) return;

    if (!initialSyncDone) {
      initialSyncDone = true;
      for (const topic of deps.listActiveTopics()) {
        if (stopped) return;
        try {
          await deps.syncTopic(topic);
        } catch (error) {
          onError(`Failed to sync runs from workspace at startup: ${topic.workspaceRoot}`, error);
        }
      }
    }

    const currentTime = now();
    if (!stopped && (isInitial || currentTime >= nextGovernanceSweep)) {
      nextGovernanceSweep = currentTime + sweepIntervalMs;
      try {
        const swept = await deps.suspendSweep({ shouldStop });
        if (isInitial || swept.suspended.length > 0 || swept.skipped.length > 0) {
          deps.logEvent("run.suspend_sweep", {
            suspended: swept.suspended.length,
            skipped: swept.skipped.length,
          });
        }
      } catch (error) {
        onError("Failed to sweep stale runs", error);
      }
      if (stopped) return;
      try {
        const autoArchived = await deps.autoArchiveSweep({ shouldStop });
        if (isInitial || autoArchived.archived.length > 0 || autoArchived.skipped.length > 0) {
          deps.logEvent("run.auto_archive_sweep", {
            archived: autoArchived.archived.length,
            skipped: autoArchived.skipped.length,
          });
        }
      } catch (error) {
        onError("Failed to sweep auto-archive", error);
      }
    }

    if (stopped) return;
    if (!settings.cleanupEnabled) {
      nextCleanupSweep = 0;
      return;
    }
    const cleanupTime = now();
    if (cleanupTime < nextCleanupSweep && lastRetention === settings.retentionDays) return;
    lastRetention = settings.retentionDays;
    nextCleanupSweep = cleanupTime + sweepIntervalMs;
    try {
      await deps.cleanupSweep(new Date(cleanupTime), { shouldStop });
    } catch (error) {
      deps.logEvent("run.archive_cleanup_failed", { reason: String(error) });
    }
  };

  const tick = (isInitial = false) => {
    if (stopped || pending) return;
    pending = runOnce(isInitial)
      .catch(error => {
        onError("Kernel background maintenance failed", error);
      })
      .finally(() => {
        pending = undefined;
      });
  };

  return {
    start() {
      if (started || stopped) return;
      started = true;
      timer = setInterval(() => tick(false), tickIntervalMs);
      timer.unref();
      // 延后到当前 tick 之后启动，确保调用方先完成监听日志输出与握手准备。
      queueMicrotask(() => tick(true));
    },
    stop() {
      stopped = true;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    },
    async waitIdle() {
      await pending;
    },
  };
}
