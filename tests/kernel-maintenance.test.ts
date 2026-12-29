import { afterEach, expect, it, vi } from "vitest";
import { createKernelMaintenance } from "../src/application/kernel-maintenance.js";
import { defaultRunSettings } from "../src/application/run-settings.js";
import type { TopicRecord } from "../src/domain/types.js";

afterEach(()=>{ vi.useRealTimers(); });
const topics = [{id:"one"},{id:"two"}] as TopicRecord[];

it("syncs before cleanup, does not overlap ticks, and rechecks settings changes", async()=>{
  vi.useFakeTimers({toFake:["setInterval","clearInterval","Date"]});
  const settings = {...defaultRunSettings};
  const calls: string[] = [];
  let release!: ()=>void;
  const wait = new Promise<void>(resolve=>{release=resolve;});
  const handle = createKernelMaintenance({
    loadSettings:async()=>settings, listActiveTopics:()=>topics,
    syncTopic:async topic=>{calls.push(topic.id);},
    cleanupSweep:async()=>{calls.push("sweep");await wait;}, logEvent:vi.fn(),
  });
  handle.start();
  expect(calls).toEqual([]);
  await vi.advanceTimersByTimeAsync(120000);
  expect(calls).toEqual(["one","two","sweep"]);
  release();
  await handle.waitIdle();
  settings.tmpCleanupEnabled = false;
  await vi.advanceTimersByTimeAsync(60000);
  expect(calls).toEqual(["one","two","sweep","sweep"]);
  await vi.advanceTimersByTimeAsync(3600000);
  expect(calls).toHaveLength(5);
  handle.stop();
});

it("stops after the current sync without starting a cleanup", async()=>{
  const cleanupSweep = vi.fn();
  const syncTopic = vi.fn(async()=>{handle.stop();});
  const handle = createKernelMaintenance({loadSettings:async()=>defaultRunSettings,
    listActiveTopics:()=>topics,syncTopic,cleanupSweep,logEvent:vi.fn()});
  handle.start();
  await Promise.resolve();
  await handle.waitIdle();
  expect(syncTopic).toHaveBeenCalledTimes(1);
  expect(cleanupSweep).not.toHaveBeenCalled();
});
