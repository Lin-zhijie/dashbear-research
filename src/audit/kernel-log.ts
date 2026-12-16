/**
 * 内核运行日志：与监督进程写入的 kernel.log（管理台首页“内核日志”）是同一条流，
 * 因此这里的记录与内核启动、错误输出一起被同一套读取窗口和保留策略管理。
 */
export function logKernelEvent(action: string, details: Record<string, unknown> = {}): void {
  const parts = Object.entries(details)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => {
      if (typeof value !== "string") return `${key}=${JSON.stringify(value)}`;
      return /\s/.test(value) ? `${key}=${JSON.stringify(value)}` : `${key}=${value}`;
    });
  console.error(`[${new Date().toISOString()}] ${action}${parts.length > 0 ? ` ${parts.join(" ")}` : ""}`);
}
