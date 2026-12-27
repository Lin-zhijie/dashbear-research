// 验证 Phase 1-3 核心能力：同线路进程内热切换、跨 Agent/自定义供应商原地交接与反悔恢复、
// 异步直启派工与完成自动唤醒、四层模型偏好解析与回退优先级链。
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatProvider, ChatScope } from "../desktop/renderer-src/chat-types.js";

const require = createRequire(import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");
const modelPolicy = require("../desktop/lib/chat/model-policy.cjs");

const arkProfile = randomUUID();
const catalog = (provider: ChatProvider) => ({
  models: [
    { id: `${provider}-pro`, label: `${provider}-pro`, efforts: ["medium", "high"] },
    { id: `${provider}-fast`, label: `${provider}-fast`, efforts: ["low", "medium"] },
  ],
  commands: [],
  workModes: ["default", "plan"],
});

let dir: string;
let host: any;
let scope: ChatScope;
let sentTexts: Array<{ sessionId: string; provider: string; model?: string; text: string }> = [];
let closeCalls = 0;
let liveOptionCalls: Array<any> = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "chat-hotswap-policy-"));
  sentTexts = [];
  closeCalls = 0;
  liveOptionCalls = [];
  writeFileSync(
    join(dir, "providers.json"),
    JSON.stringify({
      active: {},
      items: [
        {
          id: arkProfile,
          name: "火山方舟",
          models: ["deepseek-v4-1-flash"],
          urls: { codex: "https://ark.invalid/v1", claude: "https://ark.invalid/anthropic" },
        },
      ],
    }),
  );
  host = new Host(dir, () => {}, (s: any, _: string, emit: Function) => ({
    catalog: catalog(s.provider),
    discover: async () => catalog(s.provider),
    setLiveOption: async (next: any) => {
      liveOptionCalls.push(next);
      return true;
    },
    async send(text: string) {
      sentTexts.push({ sessionId: s.sessionId, provider: s.provider, model: s.model, text });
      emit({ type: "native", id: `native-${s.provider}-${s.profileId || "official"}` });
      emit({ type: "text", final: `回复来自 ${s.provider}/${s.model || "default"}` });
    },
    close: vi.fn(() => {
      closeCalls++;
    }),
  }));
  const { bot } = await host.call("listBotSessions", "top_test", dir);
  scope = { topicId: bot.topicId, sessionId: bot.homeChatId };
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

async function waitIdle(sessionId: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await host.call("getSnapshot", { topicId: scope.topicId, sessionId }, dir);
    if (snap.session.status === "idle") return snap;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw Error("session did not reach idle");
}

it("同线路切换模型与强度在进程内热切换，不关闭活连接，并自动记忆 effortByModel", async () => {
  await host.call("sendMessage", { ...scope, text: "第一轮消息", clientOperationId: randomUUID() }, dir);
  await waitIdle(scope.sessionId);
  const closesBefore = closeCalls;

  await host.call(
    "setOption",
    { ...scope, provider: "codex", model: "codex-pro", effort: "high", confirmRoute: true, handoff: true },
    dir,
  );
  expect(closeCalls).toBe(closesBefore);
  expect(liveOptionCalls).toHaveLength(1);
  expect(liveOptionCalls[0]).toMatchObject({ model: "codex-pro", effort: "high" });

  const savedPolicy = await host.call("getModelPolicy");
  expect(savedPolicy.agentDefaults.codex?.effortByModel?.["codex-pro"]).toBe("high");
});

it("跨 Agent 与自定义供应商原地无缝交接：插入分割线、首轮携带预算上下文、发前切回无损恢复原线程、主聊天同步 Bot 默认", async () => {
  await host.call("sendMessage", { ...scope, text: "请帮我梳理 FPGA 论文核心贡献", clientOperationId: randomUUID() }, dir);
  await waitIdle(scope.sessionId);
  const originalNativeId = (await host.call("getSnapshot", scope, dir)).session.nativeId;
  expect(originalNativeId).toBe("native-codex-official");

  // 1. 切到 Claude（跨 Agent 原地切换）
  await host.call(
    "setOption",
    { ...scope, provider: "claude", model: "claude-pro", confirmRoute: true, handoff: true },
    dir,
  );
  let snap = await host.call("getSnapshot", scope, dir);
  expect(snap.session.provider).toBe("claude");
  expect(snap.session.pendingHandoff).toBe(true);
  expect(snap.messages.some((m: any) => m.switchDivider?.toProvider === "claude")).toBe(true);

  // 2. 尚未发消息前切回原 Codex 官方路线：无损恢复原 nativeId
  await host.call(
    "setOption",
    { ...scope, provider: "codex", model: undefined, profileId: undefined, confirmRoute: true, handoff: true },
    dir,
  );
  snap = await host.call("getSnapshot", scope, dir);
  expect(snap.session.nativeId).toBe(originalNativeId);
  expect(snap.session.pendingHandoff).toBeUndefined();

  // 3. 切到自定义供应商火山方舟并发新消息：自动注入预算化历史交接上下文，首轮后清除 pendingHandoff
  await host.call(
    "setOption",
    {
      ...scope,
      provider: "codex",
      profileId: arkProfile,
      model: "deepseek-v4-1-flash",
      confirmRoute: true,
      handoff: true,
    },
    dir,
  );
  const { bot } = await host.call("listBotSessions", scope.topicId, dir);
  expect(bot.profileId).toBe(arkProfile);
  expect(bot.model).toBe("deepseek-v4-1-flash");

  await host.call("sendMessage", { ...scope, text: "基于刚才的梳理给出大纲", clientOperationId: randomUUID() }, dir);
  await waitIdle(scope.sessionId);
  const lastSent = sentTexts.at(-1)!;
  expect(lastSent.text).toContain("【跨助手上下文交接】");
  expect(lastSent.text).toContain("请帮我梳理 FPGA 论文核心贡献");
  expect(lastSent.text).toContain("基于刚才的梳理给出大纲");

  snap = await host.call("getSnapshot", scope, dir);
  expect(snap.session.pendingHandoff).toBeUndefined();
});

it("四层模型策略正确解析角色路由与 tier=fast，且异步派工自动后台执行并回报唤醒主 Bot", async () => {
  await host.call("saveModelPolicy", {
    version: 1,
    dispatch: { autoStart: true, wakeupParent: true },
    agentDefaults: {
      claude: { model: "claude-pro", effort: "high" },
    },
    rolePolicies: {
      general: { provider: "codex", profileId: arkProfile, model: "deepseek-v4-1-flash" },
      fast: { provider: "claude", model: "claude-fast", effort: "low" },
    },
    fallback: {
      mode: "prompt",
      order: [
        { provider: "codex", profileId: arkProfile, model: "deepseek-v4-1-flash" },
        { provider: "claude", model: "claude-pro", effort: "high" },
      ],
    },
  });

  const policy = await host.call("getModelPolicy");
  expect(modelPolicy.resolveSelection(policy, { roleId: "general" })).toMatchObject({
    provider: "codex",
    profileId: arkProfile,
    model: "deepseek-v4-1-flash",
  });
  expect(modelPolicy.resolveSelection(policy, { roleId: "general", tier: "fast" })).toMatchObject({
    provider: "claude",
    model: "claude-fast",
    effort: "low",
  });

  // 模拟主 Bot 异步直启子会话
  const parent = host.j.session(scope);
  const dispatched = await host.dispatchWorker(parent, {
    roleId: "general",
    title: "代码盘点子任务",
    task: "请核对模块依赖并汇报",
  });
  expect(dispatched.provider).toBe("codex");
  expect(dispatched.model).toBe("deepseek-v4-1-flash");

  // 等待子会话完成并自动唤醒父会话
  await waitIdle(dispatched.sessionId);
  await new Promise((r) => setTimeout(r, 80));
  await waitIdle(scope.sessionId);

  const wakeupMsg = sentTexts.find((x) => x.sessionId === scope.sessionId && x.text.includes("【子会话自动回报】"));
  expect(wakeupMsg).toBeDefined();
  expect(wakeupMsg!.text).toContain("代码盘点子任务");

  // 已保存的旧版备选项不能再覆盖研究者的当前线路。
  const before = (await host.call("getSnapshot", scope, dir)).session;
  await expect(host.call("switchToFallback", scope, dir)).rejects.toThrow("未知操作");
  const after = (await host.call("getSnapshot", scope, dir)).session;
  expect([after.provider, after.model, after.profileId]).toEqual([before.provider, before.model, before.profileId]);
});

it("缓存模型目录直读与按需刷新、自由调度策略仅增量注入派工席位、主 Bot 点名选模型与容错回退", async () => {
  const { contextBlocks } = require("../desktop/lib/chat/bot-context.cjs");

  // 1. 预置缓存并验证 listModelCatalog 返回官方缓存 + 自定义供应商模型
  host.recordModelCatalog(JSON.stringify(["codex", ""]), [
    { id: "gpt-6.3-astra", label: "GPT-6.3-Astra", efforts: ["medium", "high", "xhigh"] },
  ]);
  const cat = await host.call("listModelCatalog");
  expect(cat.byProvider.codex.some((m: any) => m.id === "gpt-6.3-astra" && !m.profileId)).toBe(true);
  expect(cat.byProvider.codex.some((m: any) => m.id === "deepseek-v4-1-flash" && m.profileId === arkProfile)).toBe(true);
  expect(cat.profiles.some((p: any) => p.id === arkProfile && p.name === "火山方舟")).toBe(true);

  // 2. 保存自由调度策略并验证增量注入（只给主 Bot，不给无派工权的执行子会话）
  await host.call("saveModelPolicy", {
    version: 1,
    dispatch: { autoStart: true, wakeupParent: true },
    routing: {
      enabled: true,
      instructions: "常规编码优先派给火山方舟 DeepSeek Flash，核心决策用 GPT-6.3-Astra。",
    },
    agentDefaults: { codex: { model: "gpt-6.3-astra", effort: "high" } },
    rolePolicies: {},
    fallback: { mode: "prompt", order: [] },
  });

  const homeConn = await require("../desktop/lib/chat/role-session.cjs").connection(host, host.j.session(scope));
  const homeAdapter: any = { session: homeConn, codex: true };
  const firstBlocks = contextBlocks(homeAdapter, "请拆解任务").map((b: any) => b.text).join("\n");
  expect(firstBlocks).toContain("【可用模型池与调度策略");
  expect(firstBlocks).toContain("火山方舟");
  expect(firstBlocks).toContain("常规编码优先派给火山方舟 DeepSeek Flash");
  // 未变更时第二轮 0 额外注入
  expect(contextBlocks(homeAdapter, "继续")).toEqual([]);

  // 3. 普通执行子会话不应收到调度策略
  const workerSession = await host.call("createSession", { topicId: scope.topicId, roleId: "general" }, dir);
  const workerConn = await require("../desktop/lib/chat/role-session.cjs").connection(
    host,
    host.j.session({ topicId: scope.topicId, sessionId: workerSession.sessionId }),
  );
  const workerBlocks = contextBlocks({ session: workerConn, codex: true }, "执行").map((b: any) => b.text).join("\n");
  expect(workerBlocks).not.toContain("【可用模型池与调度策略");

  // 4. 主 Bot 按策略显式点名「火山方舟」与模型（支持用供应商名称匹配）
  const parent = host.j.session(scope);
  const picked = await host.dispatchWorker(parent, {
    roleId: "general",
    title: "方舟编码任务",
    task: "批量梳理测试",
    provider: "codex",
    profileId: "火山方舟",
    model: "deepseek-v4-1-flash",
    effort: "high",
  });
  expect(picked.provider).toBe("codex");
  expect(picked.model).toBe("deepseek-v4-1-flash");
  expect(picked.fallbackReason).toBeUndefined();
  expect(picked.routeLabel).toContain("火山方舟");
  await waitIdle(picked.sessionId);

  // 5. 若点名了不存在的供应商，优雅回退至默认并在卡片注明原因，不阻塞派工
  const fallbackPicked = await host.dispatchWorker(parent, {
    roleId: "general",
    title: "异常供应商回退测试",
    task: "继续推进",
    provider: "codex",
    profileId: "不存在的渠道",
    model: "ghost-model",
  });
  expect(fallbackPicked.provider).toBe("codex");
  expect(fallbackPicked.model).toBe("gpt-6.3-astra");
  expect(fallbackPicked.fallbackReason).toContain("不存在的渠道");
  await waitIdle(fallbackPicked.sessionId);
  const parentSnap = await host.call("getSnapshot", scope, dir);
  const noticeWithFallback = parentSnap.messages.find((m: any) => m.dispatchedSessionId === fallbackPicked.sessionId);
  expect(noticeWithFallback?.dispatchedRoute?.fallbackReason).toContain("自动回退");
});

it("子会话继承父会话权限、支持策略覆盖、支持运行中热改权限一键放行，并能转呈课题 Bot 代审", async () => {
  const approvalDir = mkdtempSync(join(tmpdir(), "chat-worker-approval-"));
  const parentInbox: Array<{ sessionId: string; text: string }> = [];
  let approvalDecision: any = null;
  let approvalTriggered = 0;

  const h = new Host(approvalDir, () => {}, (s: any, _: string, emit: Function, ask: Function) => ({
    catalog: catalog(s.provider),
    discover: async () => catalog(s.provider),
    async send(text: string) {
      parentInbox.push({ sessionId: s.sessionId, text });
      emit({ type: "native", id: `native-${s.sessionId}` });
      if (text.includes("需要触发审批")) {
        approvalTriggered++;
        const reqId = `req-${approvalTriggered}`;
        approvalDecision = await ask({
          requestId: reqId,
          kind: "approval",
          title: "powershell -Command Get-ChildItem",
          options: [
            { id: "deny", label: "取消本轮" },
            { id: "allow", label: "仅允许一次" },
          ],
        });
      }
      emit({ type: "text", final: "已完成" });
    },
    close: vi.fn(),
  }));

  try {
    const { bot } = await h.call("listBotSessions", "top_perm", approvalDir);
    const homeScope = { topicId: bot.topicId, sessionId: bot.homeChatId };

    // 1. 主聊天切为完全访问时同步 bot.permission，派工子会话默认继承
    await h.call("setOption", { ...homeScope, permission: "fullAccess" }, approvalDir);
    const afterHomePerm = await h.call("listBotSessions", "top_perm", approvalDir);
    expect(afterHomePerm.bot.permission).toBe("fullAccess");

    const parent = h.j.session(homeScope);
    const inheritedChild = await h.dispatchWorker(parent, {
      roleId: "general",
      title: "继承权限子任务",
      task: "普通只读巡检",
    });
    expect(h.j.session({ topicId: bot.topicId, sessionId: inheritedChild.sessionId }).permission).toBe("fullAccess");
    await waitIdleOn(h, bot.topicId, inheritedChild.sessionId, approvalDir);

    // 2. 配置派工策略 workerPermission = "autoReview" 时覆盖默认继承
    await h.call("saveModelPolicy", {
      version: 1,
      dispatch: { autoStart: true, wakeupParent: false, workerPermission: "autoReview", botApproval: true },
      agentDefaults: {},
      rolePolicies: {},
      fallback: { mode: "prompt", order: [] },
    });
    const autoReviewChild = await h.dispatchWorker(parent, {
      roleId: "general",
      title: "自动审查子任务",
      task: "需要触发审批：核对目录",
    });
    const childScope = { topicId: bot.topicId, sessionId: autoReviewChild.sessionId };
    expect(h.j.session(childScope).permission).toBe("autoReview");

    // 等待子会话进入 needs_you 且父会话收到【子会话审批请求】
    await waitUntil(() => {
      const childState = h.j.session(childScope);
      return (
        childState.status === "needs_you" &&
        parentInbox.some((m) => m.sessionId === homeScope.sessionId && m.text.includes("【子会话审批请求】"))
      );
    });
    const escalated = parentInbox.find(
      (m) => m.sessionId === homeScope.sessionId && m.text.includes("【子会话审批请求】"),
    );
    const escalatedReqId = escalated?.text.match(/requestId:\s*([^\s\r\n]+)/)?.[1];
    expect(escalatedReqId).toBeTruthy();

    // 非父会话无权代审
    await expect(
      h.reviewWorkerApproval(h.j.session({ topicId: bot.topicId, sessionId: inheritedChild.sessionId }), {
        sessionId: autoReviewChild.sessionId,
        requestId: escalatedReqId,
        decision: "allow",
        reason: "越权测试",
      }),
    ).rejects.toThrow("仅可代审由当前会话派发的子会话请求");

    // 课题 Bot 调用 reviewWorkerApproval 放行并落盘审计通知
    const reviewRes = await h.reviewWorkerApproval(parent, {
      sessionId: autoReviewChild.sessionId,
      requestId: escalatedReqId,
      decision: "allow",
      reason: "属于约定只读核对范围",
    });
    expect(reviewRes.alreadySettled).toBe(false);
    expect(reviewRes.decision).toBe("allow");
    expect(approvalDecision).toMatchObject({ requestId: escalatedReqId, optionId: "allow" });
    await waitIdleOn(h, bot.topicId, autoReviewChild.sessionId, approvalDir);
    const childSnap = await h.call("getSnapshot", childScope, approvalDir);
    expect(childSnap.messages.some((m: any) => m.type === "notice" && m.text.includes("已代审该操作：已放行"))).toBe(true);

    // 3. 测试待审批态热切权限 + 一键放行（approvePending: true）
    await h.call("saveModelPolicy", {
      version: 1,
      dispatch: { autoStart: true, wakeupParent: false, workerPermission: "default", botApproval: false },
      agentDefaults: {},
      rolePolicies: {},
      fallback: { mode: "prompt", order: [] },
    });
    const manualChild = await h.dispatchWorker(parent, {
      roleId: "general",
      title: "手动升级权限子任务",
      task: "需要触发审批：二次验证",
    });
    const manualScope = { topicId: bot.topicId, sessionId: manualChild.sessionId };
    await waitUntil(() => h.j.session(manualScope).status === "needs_you");

    await h.call(
      "setOption",
      { ...manualScope, permission: "autoReview", approvePending: true },
      approvalDir,
    );
    expect(h.j.session(manualScope).permission).toBe("autoReview");
    await waitIdleOn(h, bot.topicId, manualChild.sessionId, approvalDir);
    expect(approvalDecision).toMatchObject({ optionId: "allow" });
  } finally {
    await h.close();
    rmSync(approvalDir, { recursive: true, force: true });
  }
});

it("派工子会话完工和追问都回报父会话，不重复记未读；代审未放行时转交用户，出错点看即消", async () => {
  const lifeDir = mkdtempSync(join(tmpdir(), "chat-worker-lifecycle-"));
  let releaseParent: (() => void) | null = null;

  const h = new Host(lifeDir, () => {}, (s: any, _: string, emit: Function, ask: Function) => ({
    catalog: catalog(s.provider),
    discover: async () => catalog(s.provider),
    async send(text: string) {
      emit({ type: "native", id: `native-${s.sessionId}` });
      if (text.includes("【子会话审批请求】")) {
        // 模拟课题 Bot 正在审阅（暂停直到测试放行），且最终判定高危不代放，直接回复研究者。
        await new Promise<void>((resolve) => {
          releaseParent = resolve;
        });
        emit({ type: "text", final: "此操作风险较高，请研究者亲自确认。" });
        return;
      }
      if (text.includes("高危审批场景")) {
        await ask({
          requestId: "high-risk",
          kind: "approval",
          title: "rm -rf important",
          options: [
            { id: "deny", label: "取消本轮" },
            { id: "allow", label: "仅允许一次" },
          ],
        });
      }
      if (text.includes("触发报错场景")) {
        throw Error("执行脚本崩溃");
      }
      emit({ type: "text", final: "子会话执行完毕" });
    },
    close: vi.fn(),
  }));

  try {
    const { bot } = await h.call("listBotSessions", "top_life", lifeDir);
    const homeScope = { topicId: bot.topicId, sessionId: bot.homeChatId };
    const parent = h.j.session(homeScope);

    // 1. 正常派工完工后：子会话自身 unread 为 0、workerState 为 settled，父会话收到回报记未读
    const okWorker = await h.dispatchWorker(parent, {
      roleId: "general",
      title: "常规归集任务",
      task: "执行常规整理",
    });
    const okScope = { topicId: bot.topicId, sessionId: okWorker.sessionId };
    await waitUntil(() => {
      const s = h.j.session(okScope);
      return s.status === "idle" && !!s.reportedAt;
    });
    const okSnap = await h.call("getSnapshot", okScope, lifeDir);
    expect(okSnap.session.unread).toBe(0);
    expect(okSnap.session.workerState).toBe("settled");
    expect(okSnap.session.reportedAt).toBeGreaterThan(0);

    // 2. 用户在原派工中追问仍保留回报归属。确认本轮已送达，不能只看未读为零。
    await h.call(
      "sendMessage",
      { ...okScope, text: "我亲自追问一句", clientOperationId: randomUUID() },
      lifeDir,
    );
    await waitIdleOn(h, bot.topicId, okWorker.sessionId, lifeDir);
    await waitUntil(() => {
      const child = h.j.session(okScope);
      return !!child.turnId && child.lastReportedTurnId === child.turnId;
    });
    const followUp = await h.call("getSnapshot", okScope, lifeDir);
    expect(followUp.session).toMatchObject({ unread: 0, workerState: "settled" });
    expect((await h.call("listTopicActivity")).some((row: any) => row.sessionId === okScope.sessionId)).toBe(false);

    // 3. 派工出错中断：unread 仍为 0，workerState 为 failed；用户点开 selectSession 后自动归为 settled
    const failWorker = await h.dispatchWorker(parent, {
      roleId: "general",
      title: "异常崩溃任务",
      task: "触发报错场景",
    });
    const failScope = { topicId: bot.topicId, sessionId: failWorker.sessionId };
    await waitUntil(() => {
      const s = h.j.session(failScope);
      return s.status === "idle" && s.workerState === "failed";
    });
    await waitIdleOn(h, bot.topicId, homeScope.sessionId, lifeDir);
    const failSnap = await h.call("getSnapshot", failScope, lifeDir);
    expect(failSnap.session.unread).toBe(0);
    expect(failSnap.session.workerState).toBe("failed");
    const viewedFail = await h.call("selectSession", failScope, lifeDir);
    expect(viewedFail.workerState).toBe("settled");

    // 4. 审批转呈父 Bot 期间为 asking_bot；若父 Bot 结束本轮未代放，立刻自动升级为 needs_you
    const riskWorker = await h.dispatchWorker(parent, {
      roleId: "general",
      title: "高危操作任务",
      task: "高危审批场景",
    });
    const riskScope = { topicId: bot.topicId, sessionId: riskWorker.sessionId };
    await waitUntil(() => releaseParent !== null);
    const duringReview = await h.call("getSnapshot", riskScope, lifeDir);
    expect(duringReview.session.workerState).toBe("asking_bot");

    // 放行父 Bot 结束审阅（不调用 reviewWorkerApproval）
    releaseParent!();
    await waitIdleOn(h, bot.topicId, homeScope.sessionId, lifeDir);
    const afterEscalation = await h.call("getSnapshot", riskScope, lifeDir);
    expect(afterEscalation.session.workerState).toBe("needs_you");

    // 收尾拒绝挂起请求让子会话干净结束
    const reqMsg = afterEscalation.messages.find((m: any) => m.request?.state === "pending");
    await h.call("respond", { ...riskScope, requestId: reqMsg.request.requestId, optionId: "deny" }, lifeDir);
    await waitIdleOn(h, bot.topicId, riskWorker.sessionId, lifeDir);
  } finally {
    await h.close();
    rmSync(lifeDir, { recursive: true, force: true });
  }
});

async function waitUntil(pred: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw Error("condition timed out");
}

async function waitIdleOn(targetHost: any, topicId: string, sessionId: string, cwd: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await targetHost.call("getSnapshot", { topicId, sessionId }, cwd);
    if (snap.session.status === "idle") return snap;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw Error("session did not reach idle");
}
