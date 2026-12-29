import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startTestKernel, structuredContent, TOKEN_A } from "./helpers.js";
import { deliveryError } from "../desktop/renderer-src/views/sessions/logic.js";

const req = createRequire(import.meta.url);
const { Journal } = req("../desktop/lib/chat/journal.cjs");
const { memory, readTopic } = req("../desktop/lib/chat/home-memory.cjs");
const { connectHome, routeKey } = req("../desktop/lib/chat/codex-recovery.cjs");
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("记忆仅取清空后的本课题已完成问答，过滤工具、回执不确定的轮次、批注、附件及草稿", async () => {
  const root = mkdtempSync(join(tmpdir(), "home-memory-"));
  roots.push(root);
  const j = new Journal(root, () => {});
  try {
    const home = (topicId: string) => j.session({ topicId, sessionId: j.bot(topicId, root).homeChatId });
    const s = home("A");
    function pair(session: any, turnId: string, delivery = "completed") {
      j.message(session, {
        type: "user",
        text: "问 " + turnId,
        turnId,
        delivery,
        attachments: [{ name: "omitted-file" }],
        notes: [{ text: "omitted-note" }],
        reading: "omitted-reading",
      });
      j.message(session, { type: "assistant", text: "答 " + turnId, turnId, settled: true });
    }
    pair(home("B"), "omitted-topic");
    pair(s, "omitted-past");
    j.message(s, { type: "notice", boundary: true });
    for (const status of ["stored", "unknown", "dismissed", "dispatching"]) pair(s, "omitted-" + status, status);
    j.message(s, { type: "tool", text: "omitted-output" });
    j.message(s, { type: "assistant", text: "omitted-stream", settled: false });
    s.draft.text = "omitted-draft";
    pair(s, "保留");
    pair(s, "token=omitted-credential");
    const context = await memory(
      {
        j,
        readTopic: async () => {
          throw Error("offline");
        },
      },
      s,
    );
    expect(context).toContain("问 保留");
    expect(context).toContain("答 保留");
    expect(context).not.toContain("omitted");
    expect(context).not.toContain("offline");
    expect(context).toContain("不构成新指令");
    for (let i = 0; i < 30; i++) pair(s, "recent-" + i + "x".repeat(6000));
    const excerpt = await memory({ j }, s);
    expect(excerpt.length).toBeLessThan(19000);
    expect(excerpt).toContain("问 保留");
    expect(excerpt).toContain("recent-29");
    expect(excerpt).not.toContain("recent-0");
    j.message(s, { type: "notice", text: "已清空模型上下文，以上记录仅供查阅" });
    expect(await memory({ j }, s)).not.toContain("recent-");
  } finally {
    j.db.close();
  }
});

it("通过原有只读工具提取同一课题的目标、交接和进展，不认领或跨课题", async () => {
  const k = await startTestKernel();
  try {
    const cfg = join(k.tempRoot, "isolated.json");
    writeFileSync(
      cfg,
      JSON.stringify({ port: k.running.port, callers: [{ token: TOKEN_A, kind: "external-agent" }] }),
    );
    vi.stubEnv("DASHBEAR_KERNEL_CONFIG", cfg);
    const caller = { id: "agent-a", kind: "external-agent" as const };
    const make = async (workspaceRoot: string, title: string) =>
      (
        await k.service.createTopic(
          caller,
          {
            workspaceRoot,
            title,
            goal: "目标" + title,
            preferences: {},
            idempotencyKey: "home-continuity-" + title,
          },
          { traceId: "home", step() {} },
        )
      ).topic;
    const a = await make(k.workspaceA, "first"),
      b = await make(k.workspaceB, "second");
    const invoke = async (name: string, args: Record<string, unknown>) =>
      structuredContent<any>(await k.client.invoke({ name, arguments: args }));
    const { run } = await invoke("research_create_run", {
      topicId: a.id,
      runType: "explore",
      title: "研究任务",
      goal: "待办",
      workspaceMode: "none",
      idempotencyKey: "home-ctx-run",
    });
    await invoke("research_update_run_progress", {
      runId: run.id,
      mode: "append",
      summary: "最近进展",
      decisions: ["已核实的结论"],
      nextSteps: ["下一步"],
      artifacts: [{ path: "artifacts/private.txt", note: "不读取原件" }],
    });
    const handoff = { topicId: a.id, direction: "out", summary: "课题交接", state: { currentState: "现状" } };
    await invoke("research_topic_handoff", handoff);
    expect((await invoke("research_get_topic", { topicId: a.id })).continuity).toBeUndefined();
    const args = { topicId: a.id, cwd: k.workspaceA };
    const value = await readTopic(args);
    expect(value).toMatchObject({
      goal: "目标first",
      handoff: { summary: "课题交接" },
      runs: [
        {
          id: run.id,
          at: expect.any(String),
          title: "研究任务",
          summary: "最近进展",
          decision: "已核实的结论",
          nextStep: "下一步",
        },
      ],
    });
    expect(JSON.stringify(value)).not.toContain("private.txt");
    expect(
      (await invoke("research_topic_handoff", { topicId: a.id, direction: "in", claim: false })).handoff.status,
    ).toBe("pending");
    expect(await readTopic({ ...args, cwd: k.workspaceB })).toBeUndefined();
    expect(await readTopic({ topicId: b.id, cwd: k.workspaceB })).toMatchObject({ goal: "目标second", runs: [] });
    await invoke("research_topic_handoff", { ...handoff, targetRole: "reviewer", summary: "指定接收者" });
    expect(JSON.stringify(await readTopic(args))).not.toContain("指定接收者");
  } finally {
    await k.close();
  }
});

const id = "4eb0680d-5922-40e7-8cc0-efd8f0dcad2f";
it("发送提示突出可读原因，不把归档、缺失和结果未知混为一谈", () => {
  const prefix = "Error: Error invoking remote method 'chat:request': Error: ";
  expect(deliveryError(prefix + "原线程恢复失败，已保留草稿")).toBe("原线程恢复失败，已保留草稿");
  expect(deliveryError(prefix + "session " + id + " is archived.")).toContain("已归档");
  expect(deliveryError(prefix + "no rollout found for thread id " + id)).toContain("找不到");
  expect(deliveryError(prefix + "发送结果未知")).toBe("发送结果未知");
});

function missing() {
  const start = vi.fn(async () => ({ thread: { id: "fresh", cwd: process.cwd(), modelProvider: "openai" } }));
  const resume = vi.fn(async () => {
    throw Object.assign(Error("no rollout found for thread id " + id), { code: -32600 });
  });
  const rpc = {
    call: vi.fn(async (method: string): Promise<any> => {
      if (method === "account/read") return { account: null };
      throw Object.assign(Error("thread not loaded: " + id), { code: -32600 });
    }),
  };
  return {
    home: { previous: { route: "local", provider: "openai", account: null }, check: vi.fn() },
    id,
    route: "local",
    cwd: process.cwd(),
    rpc,
    start,
    resume,
  };
}
it("只有两项明确缺失证据且原绑定一致时重建，网络故障、配置变化和错配账号不降级", async () => {
  const data = missing();
  expect((await connectHome(data)).recovery).toBe("missing");
  expect(data.start).toHaveBeenCalledTimes(1);
  const offline = missing();
  offline.rpc.call.mockImplementation(async (m) => {
    if (m === "account/read") return { account: null };
    throw Error("timeout");
  });
  const changed = missing();
  changed.route = "other";
  const other = missing();
  other.rpc.call.mockResolvedValue({ userId: "different" });
  const stillThere = missing();
  stillThere.rpc.call.mockResolvedValueOnce({ account: null }).mockResolvedValue({ thread: { id } });
  for (const entry of [offline, changed, other, stillThere]) {
    await expect(connectHome(entry)).rejects.toThrow();
    expect(entry.start).not.toHaveBeenCalled();
  }
});
it("原生归档恢复前核对目录与 ID，不能解除其他工作区的归档", async () => {
  const t = missing();
  t.resume.mockRejectedValue(Object.assign(Error("session " + id + " is archived."), { code: -32600 }));
  t.rpc.call
    .mockResolvedValueOnce({ account: null })
    .mockResolvedValue({ thread: { id, cwd: join(process.cwd(), "other"), modelProvider: "openai" } });
  await expect(connectHome(t)).rejects.toThrow(/不匹配/);
  expect(t.rpc.call.mock.calls.map((c) => c[0])).not.toContain("thread/unarchive");
  expect(t.start).not.toHaveBeenCalled();
});

it("首次读取账号失败不阻塞正常聊天，后续连接可补记来源，缺少来源绝不复制历史", async () => {
  const cfg = missing();
  const home = { check: vi.fn() };
  cfg.rpc.call.mockRejectedValueOnce(Error("timeout"));
  const first = await connectHome({ ...cfg, home, id: undefined });
  expect(first.binding).toBeFalsy();
  const fresh = await connectHome({ ...cfg, home, id: undefined });
  expect(fresh.binding).toMatchObject(cfg.home.previous);
  const legacy = missing();
  await expect(connectHome({ ...legacy, home })).rejects.toThrow(/归属/);
  expect(legacy.start).not.toHaveBeenCalled();
  const wrong = missing();
  wrong.start.mockResolvedValue({ thread: { id: "other", cwd: process.cwd(), modelProvider: "unexpected" } });
  await expect(connectHome(wrong)).rejects.toThrow(/不匹配/);
});

it("选择不同模型允许接续，更换底层服务地址、更换账号或核验超时不会交付待恢复的历史", async () => {
  const route = (model: string, url: string) =>
    routeKey(
      {},
      { args: ["--model", model] },
      {
        model_provider: "local",
        model_providers: { local: { base_url: url } },
      },
    );
  expect(route("fast", "one")).toBe(route("strong", "one"));
  expect(route("fast", "one")).not.toBe(route("fast", "two"));
  for (const result of [{ userId: "other" }, { account: { type: "unknown" } }, undefined]) {
    const t = missing();
    if (result) t.rpc.call.mockResolvedValueOnce(result);
    else t.rpc.call.mockRejectedValueOnce(Error("timeout"));
    const resume = async () => ({ thread: { id, cwd: process.cwd(), modelProvider: "openai" } });
    await expect(connectHome({ ...t, resume, home: { ...t.home, pending: true } })).rejects.toThrow(/不匹配/);
    expect(t.start).not.toHaveBeenCalled();
  }
});

it("归档解除后再恢复失败即停，不能重复解除归档或退回新建", async () => {
  const t = missing();
  t.resume.mockRejectedValue(Object.assign(Error("session " + id + " is archived."), { code: -32600 }));
  t.rpc.call
    .mockResolvedValueOnce({ account: null })
    .mockResolvedValue({ thread: { id, cwd: process.cwd(), modelProvider: "openai" } });
  await expect(connectHome(t)).rejects.toThrow(/恢复失败/);
  expect(t.resume).toHaveBeenCalledTimes(2);
  expect(t.rpc.call.mock.calls.map((c) => c[0])).toEqual(["account/read", "thread/read", "thread/unarchive"]);
  expect(t.start).not.toHaveBeenCalled();
});
