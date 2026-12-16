import type { InstallProgress } from "../types.js";

export interface Tool {
  id: string;
  selected?: string;
  version?: string;
  candidates: string[];
  package?: string;
  managed?: boolean;
  updateVia?: string;
}

export type Installation = {
  ids: string[];
  index: number;
  started: number;
  rows: Tool[];
  progress: InstallProgress;
  result?: "done" | "failed" | undefined;
  error?: unknown;
};

// One installation survives switching pages and reopening the tools dialog.
let active: Installation | undefined;
const listeners = new Set<(job: Installation) => void>();

export function watchInstallation(listener: (job: Installation) => void) {
  listeners.add(listener);
  if (active) listener(active);
  return () => { listeners.delete(listener); };
}

export function installing() {
  return !!active;
}

export async function installTools(ids: string[], rows: Tool[]) {
  if (active || !ids.length) return;
  const started = Date.now();
  let index = 0;
  function publish(progress: InstallProgress, result?: Installation["result"], error?: unknown) {
    const job = { ids, index, started, rows, progress, result, error };
    active = result ? undefined : job;
    for (const listener of listeners) listener(job);
  }
  const off = window.dashbear.onInstallProgress((id, progress) => {
    if (id === ids[index]) publish(progress);
  });
  try {
    for (;;) {
      publish({ stage: "prepare" });
      const id = ids[index];
      rows = await window.dashbear.desk("manage", { id, action: "install" });
      const tool = rows.find((row) => row.id === id);
      if (!tool?.selected || !tool.version) throw Error("未能核实版本，请重新检测。");
      if (index + 1 === ids.length) break;
      index++;
    }
    publish({ stage: "verify" }, "done");
  } catch (error) {
    publish({ stage: "verify" }, "failed", error);
  } finally {
    off();
  }
}
