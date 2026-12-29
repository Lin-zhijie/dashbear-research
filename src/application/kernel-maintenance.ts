import type { TopicRecord } from "../domain/types.js";
import type { RunSettings } from "./run-settings.js";

export interface KernelMaintenanceHandle {
  start(): void;
  stop(): void;
  waitIdle(): Promise<void>;
}

export interface KernelMaintenanceDeps {
  loadSettings: () => Promise<RunSettings>;
  listActiveTopics: () => TopicRecord[];
  syncTopic: (topic: TopicRecord) => Promise<unknown>;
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
 * 启动同步后按小时复查，设置变化提前复查。每次只运行一轮。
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
  let nextCleanupSweep = 0;
  let previous = "";

  const shouldStop = () => stopped;

  const runOnce = async (isInitial: boolean): Promise<void> => {
    if (stopped) return;
    const settings = await deps.loadSettings();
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

    const cleanupTime = now();
    const key = JSON.stringify(settings);
    if (stopped || (!isInitial && cleanupTime < nextCleanupSweep && key === previous)) return;
    previous = key;
    nextCleanupSweep = cleanupTime + sweepIntervalMs;
    try {
      await deps.cleanupSweep(new Date(cleanupTime), { shouldStop });
    } catch (error) {
      deps.logEvent("run.cleanup_failed", { reason: String(error) });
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
