import { afterEach, beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import { promises as fs } from "node:fs";
import { activityWindow } from "../src/storage/run-repository.js";
import { saveRunSettings, defaultRunSettings } from "../src/application/run-settings.js";
import { startTestKernel, structuredContent, TOKEN_UI, TOKEN_A, type TestKernel } from "./helpers.js";

it("近七天按本地自然日计算，跨夏令时仍从当地午夜开始", () => {
  const now = new Date("2026-03-11T15:11:21.333Z");
  expect(activityWindow("Asia/Shanghai", now).windowStart).toBe("2026-03-04T16:00:00.000Z");
  expect(activityWindow("America/New_York", now).windowStart).toBe("2026-03-05T05:00:00.000Z");
});

describe("一个任务列表", () => {
  let k: TestKernel;
  let topicId: string;
  const call = async (operation: string, args: Record<string, unknown>) =>
    structuredContent<any>(await k.client.invoke({ name: "research_" + operation, arguments: args }));
  const create = (name: string) => call("create_run", {
    topicId, title: name, goal: name, runType: "explore", workspaceMode: "none",
    idempotencyKey: "activity-test-" + name,
  });
  const list = (args: Record<string, unknown> = {}) => call("list_runs", { topicId, view: "navigation", ...args });
  beforeEach(async () => {
    k = await startTestKernel();
    topicId = (await call("create_topic", { title: "时间", goal: "任务统计",
      workspaceRoot: k.workspaceA, preferences: {}, idempotencyKey: "test-run-activity" })).topic.id;
  });
  afterEach(async () => k.close());

  it("时间相同时用 ID 稳定翻页，切换排序或筛选后拒绝旧游标", async () => {
    const ids = [];
    for (const name of ["alpha", "beta", "gamma"]) ids.push((await create(name)).run.id);
    const when = new Date(Date.now() - 864000000).toISOString();
    k.database.connection.prepare("UPDATE runs SET created_at=?,last_activity_at=? WHERE topic_id=?").run(when,when,topicId);
    const page = await list({ limit: 2 });
    const end = await list({ cursor: page.nextCursor, limit: 2 });
    expect(page.stats).toMatchObject({ total: 3, recent: 0 });
    expect(end.total).toBe(3);
    expect(end.nextCursor).toBeUndefined();
    expect([...page.items, ...end.items].map(item => item.run.id)).toEqual(ids.sort().reverse());
    expect((await list({ sortBy: "created", direction: "asc" })).items.map((x:any) => x.run.id)).toEqual(ids.sort());
    for (const filter of [{ sortBy: "created" }, { direction: "asc" }, { search: "beta" }, { favorite: true }]) {
      await expect(list({ ...filter, cursor: page.nextCursor })).rejects.toThrow();
    }
    const matches = await list({ search: "BETA", view: "counts" });
    expect(matches).toMatchObject({ total: 1, items: [], stats: { total: 3, recent: 0 } });
    for (const field of ["queue", "includeArchived", "status"]) await expect(list({ [field]: true })).rejects.toThrow();
  });

  it("实质进展改变排序，接手、收藏、声明分工与相同内容重写不刷新", async () => {
    const first = await create("first");
    const runId = first.run.id;
    const second = await create("second");
    const current = async () => (await call("get_run", { runId })).run.lastActivityAt;
    expect(first.cleanupPolicy).toEqual(defaultRunSettings);
    await saveRunSettings(path.join(k.tempRoot,"test-config.json"), { ...defaultRunSettings, tmpIdleHours: 12 });
    const resumed = await call("resume_run", { runId });
    expect(resumed.cleanupPolicy.tmpIdleHours).toBe(12);
    await call("set_run_favorite", { runId, favorite: true });
    expect(await current()).toBe(first.run.lastActivityAt);
    const values = { runId, summary: "有了一份新的测量数据", completed: ["读数"] };
    await call("update_run_progress", { ...values, expectedVersion: resumed.progress.version });
    const time = await current();
    expect(time > second.run.lastActivityAt).toBe(true);
    const report = (await call("get_run_progress", { runId })).progress;
    await call("update_run_progress", { ...values, expectedVersion: report.version, claims: ["复核"] });
    expect(await current()).toBe(time);
    const recent = await list();
    expect(recent.items[0].run).toMatchObject({ id: runId, favorite: true, patchCount: 0 });
    expect(recent.stats).toMatchObject({ total: 2, recent: 2 });
    expect((await list({ sortBy: "created" })).items[0].run.id).toBe(second.run.id);
    const favorite = await list({ favorite: true });
    expect(favorite).toMatchObject({ total: 1, stats: { total: 2 } });
    expect(favorite.items[0].run).not.toHaveProperty("status");
    expect(favorite).not.toHaveProperty("queueCounts");
  });

  it("仅管理台可预览、保护、查看及恢复，正式文档保存通知可重放", async () => {
    const post = (route: string, body: object, token = TOKEN_UI) =>
      fetch(new URL("/desktop/runs/" + route, k.running.endpoint), {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const { run } = await create("report");
    for (const route of ["cleanup/history","cleanup/preview","cleanup/protect","cleanup/restore","activity"]) {
      expect((await post(route, {}, TOKEN_A)).status).toBe(403);
    }
    expect((await post("cleanup/preview", {})).status).toBe(400);
    expect(await (await post("cleanup/preview", defaultRunSettings)).json()).toMatchObject({ok:true,data:{count:0}});
    expect((await post("cleanup/protect",{runIds:[run.id]})).status).toBe(200);
    expect((await post("cleanup/history",{})).status).toBe(200);
    await fs.writeFile(path.join(run.directoryPath,"README.md"),"# 结果");
    const changes = { topicId, relativePath: run.relativeDirectory + "/README.md" };
    expect(await (await post("activity",changes)).json()).toMatchObject({ok:true,data:{changed:true}});
    expect(await (await post("activity",changes)).json()).toMatchObject({ok:true,data:{changed:false}});
  });
});
