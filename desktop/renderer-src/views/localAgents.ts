
import { useEffect, useSyncExternalStore } from "react";
import type { ChatBridge, ChatProvider } from "../chat-types.js";

type Agent = Awaited<ReturnType<ChatBridge["listProviders"]>>[number];
type Snapshot = { agents: Agent[]; ids: ChatProvider[]; pending: boolean; failed: boolean };
const initial: Snapshot = { agents: [], ids: [], pending: true, failed: false };
const listeners = new Set<() => void>();
let current = initial;
let scan: Promise<Snapshot> | undefined;
let checkedAt = 0;

function publish(value: Snapshot) {
  current = value;
  for (const notify of listeners) notify();
  return value;
}

// Only the host knows which candidates actually launch. Never hydrate availability
// from the model cache, previous sessions or external MCP registrations.
export function detectLocalAgents(refresh = false): Promise<Snapshot> {
  if (scan && !refresh) return scan;
  if (!refresh && Date.now() - checkedAt < 30_000) return Promise.resolve(current);
  const request: Promise<Snapshot> = Promise.resolve()
    .then(() => window.dashbear.chat.listProviders(refresh ? { refresh: true } : undefined))
    .then(rows => {
      if (scan !== request) return current;
      const agents = rows.filter(row => row.available);
      checkedAt = Date.now();
      return publish({ agents, ids: agents.map(row => row.provider), pending: false, failed: false });
    })
    .catch(() => scan === request ? publish({ ...initial, pending: false, failed: true }) : current)
    .finally(() => { if (scan === request) scan = undefined; });
  scan = request;
  publish({ ...current, pending: true, failed: false });
  return request;
}

function onFocus() { void detectLocalAgents(); }
function subscribe(notify: () => void) {
  if (!listeners.size) window.addEventListener("focus", onFocus);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener("focus", onFocus);
  };
}

export function useLocalAgents() {
  const state = useSyncExternalStore(subscribe, () => current, () => initial);
  useEffect(() => { void detectLocalAgents(); }, []);
  return state;
}
