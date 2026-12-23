/** 同一驻留课题内合并尚未结束的读取。写入后清空，旧请求不能清除新请求。 */
export class TaskRequests {
  private readonly pending = new Map<string, Promise<unknown>>();

  read<T>(key: string, start: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key);
    if (previous) return previous as Promise<T>;
    const request = start().finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key);
    });
    this.pending.set(key, request);
    return request;
  }

  clear() { this.pending.clear(); }
}

export function queueKey(queue: string, type: string, query: string, favorites: boolean) {
  return JSON.stringify([queue, type, query.trim(), favorites]);
}

export function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
}

// 重访先显示原内容，停留后才核对磁盘。首次打开或用户主动刷新时立即读。
export function readOnVisit(warm: boolean, start: () => void) {
  if (!warm) {
    start();
    return () => {};
  }
  const timer = setTimeout(start, 180);
  return () => clearTimeout(timer);
}
