import type { DashBearBridge, TopicFileRequest } from "../types.js";

/** One mounted, visible directory. Read after subscribing so no change falls in the gap. */
export function followDirectory<T>(
  bridge: Pick<DashBearBridge, "watchTopicDirectory">,
  request: TopicFileRequest,
  read: () => Promise<T>,
  publish: (value: T) => void,
  reportError: (error: unknown) => void,
) {
  let disposed = false;
  let reading = false;
  let dirty = false;
  let poll: ReturnType<typeof setInterval> | undefined;
  let handshake: ReturnType<typeof setTimeout> | undefined;

  // Only one read in flight. A change during a read needs one fresh pass, even
  // if the earlier read completed successfully with a now obsolete snapshot.
  async function refresh() {
    if (disposed) return;
    if (reading) {
      dirty = true;
      return;
    }
    reading = true;
    try {
      const value = await read();
      if (!disposed) publish(value);
    } catch (error) {
      if (!disposed && !dirty) reportError(error);
    } finally {
      reading = false;
      if (dirty && !disposed) {
        dirty = false;
        void refresh();
      }
    }
  }

  function fallback() {
    clearTimeout(handshake);
    if (disposed || poll !== undefined) return;
    void refresh();
    poll = setInterval(refresh, 4000);
  }

  let stop: (() => void) | undefined;
  if (bridge.watchTopicDirectory) {
    // A reloaded renderer may still be talking to an older desktop process.
    handshake = setTimeout(fallback, 1200);
    try {
      stop = bridge.watchTopicDirectory(request, () => {
        clearTimeout(handshake);
        clearInterval(poll);
        poll = undefined;
        void refresh();
      }, fallback);
    } catch {
      fallback();
    }
  } else fallback();

  return {
    refresh,
    dispose() {
      disposed = true;
      clearTimeout(handshake);
      clearInterval(poll);
      stop?.();
    },
  };
}
