/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ChatNavigation } from "../desktop/renderer-src/views/sessions/ChatNavigation.js";
import {
  isCompletedNoticeSession,
  isWorkingSession,
  sessionDisplayState,
} from "../desktop/renderer-src/views/sessions/logic.js";
import {
  applySessionActivity,
  pruneTopicActivity,
  summarizeTopicActivity,
  topicTabTooltip,
  type TopicActivityMap,
} from "../desktop/renderer-src/topic-activity.js";
import type { ChatSession } from "../desktop/renderer-src/chat-types.js";

const require = createRequire(import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");

const baseHome: ChatSession = {
  role: "home",
  sessionId: "home-a",
  topicId: "top_a",
  title: "课题 Bot",
  provider: "codex",
  status: "idle",
  preview: "",
  archived: false,
  seq: 1,
  generation: 0,
  updatedAt: 100,
  unread: 0,
};

function makeSession(id: string, patch: Partial<ChatSession> = {}): ChatSession {
  return {
    ...baseHome,
    role: "subchat",
    sessionId: id,
    title: id,
    ...patch,
  };
}

function renderNav(rows: ChatSession[], current?: string) {
  const noop = () => {};
  const bot = {
    topicId: "top_a",
    title: "课题助手",
    homeChatId: "home-a",
    provider: "codex" as const,
    selectedSessionId: current || "home-a",
  };
  return renderToStaticMarkup(
    React.createElement(ChatNavigation, {
      bot,
      rows,
      current,
      legacy: false,
      annotations: 0,
      create: noop,
      home: noop,
      archive: noop,
      open: noop,
      fail: noop,
    }),
  );
}

describe("会话与课题标签：工作中 vs 工作完成双态提示", () => {
  it("状态投影准确区分工作中与工作完成，并严格排除所有派工子 Agent 的完成提示", () => {
    const homeWorking = makeSession("home-a", { role: "home", status: "replying" });
    expect(isWorkingSession(homeWorking)).toBe(true);
    expect(isCompletedNoticeSession(homeWorking)).toBe(false);
    expect(sessionDisplayState(homeWorking)).toMatchObject({
      kind: "running",
      label: "工作中",
      cls: "is-live",
    });

    const personalDone = makeSession("sub-1", { status: "idle", unread: 1 });
    expect(isWorkingSession(personalDone)).toBe(false);
    expect(isCompletedNoticeSession(personalDone)).toBe(true);
    expect(sessionDisplayState(personalDone)).toMatchObject({
      kind: "completed",
      label: "已完成",
      dotState: "completed",
      cls: "is-done",
    });

    // 派工子 Agent（无论 reportToParent / assignment / proposalId 哪种标记）在工作中计入工作态，完工后绝不提示完成
    const workerRunning = makeSession("w-1", {
      parentSessionId: "home-a",
      reportToParent: true,
      assignment: "跑回归",
      status: "replying",
    });
    expect(isWorkingSession(workerRunning)).toBe(true);
    expect(isCompletedNoticeSession(workerRunning)).toBe(false);

    const workerAsking = makeSession("w-ask", {
      parentSessionId: "home-a",
      reportToParent: true,
      workerState: "asking_bot",
      status: "needs_you",
      pendingCount: 1,
    });
    expect(isWorkingSession(workerAsking)).toBe(true);
    expect(isCompletedNoticeSession(workerAsking)).toBe(false);

    const workerDoneWithStaleUnread = makeSession("w-2", {
      parentSessionId: "home-a",
      assignment: "整理表格",
      status: "idle",
      unread: 3,
    });
    expect(isWorkingSession(workerDoneWithStaleUnread)).toBe(false);
    expect(isCompletedNoticeSession(workerDoneWithStaleUnread)).toBe(false);
    expect(sessionDisplayState(workerDoneWithStaleUnread).kind).toBe("idle");

    // 插件常驻专家工作时计入工作态，空闲时不在普通会话通道触发完成提示
    const residentWorking = makeSession("res-lit", {
      residentPage: "plugin:literature",
      roleName: "文献专家",
      status: "replying",
    });
    expect(isWorkingSession(residentWorking)).toBe(true);
    expect(isCompletedNoticeSession(residentWorking)).toBe(false);

    const residentIdleUnread = makeSession("res-lit", {
      residentPage: "plugin:literature",
      roleName: "文献专家",
      status: "idle",
      unread: 2,
    });
    expect(isCompletedNoticeSession(residentIdleUnread)).toBe(false);
  });

  it("跨课题活动聚合严格收敛：进行中/待决策不与已完成并存，进行中与待决策可并存，最后一条待决策优先于进行中", () => {
    let map: TopicActivityMap = {};
    const homeDone = makeSession("home-a", {
      role: "home",
      title: "主聊天",
      status: "idle",
      unread: 1,
      seq: 5,
      updatedAt: 200,
    });
    const subDone = makeSession("sub-done", {
      title: "架构方案讨论",
      status: "idle",
      unread: 1,
      seq: 3,
      updatedAt: 350,
    });
    const workerRunning = makeSession("w-run", {
      title: "实现双态提示",
      parentSessionId: "home-a",
      reportToParent: true,
      status: "replying",
      seq: 4,
      updatedAt: 300,
    });
    const residentRunning = makeSession("res-diag", {
      title: "绘图台助手",
      roleName: "绘图专家",
      residentPage: "plugin:diagram",
      status: "replying",
      seq: 2,
      updatedAt: 400,
    });
    const workerDoneUnread = makeSession("w-done", {
      title: "派工已完工",
      parentSessionId: "home-a",
      assignment: "验证",
      status: "idle",
      unread: 2,
      seq: 6,
      updatedAt: 500,
    });
    const creatorTemp = makeSession("creator-1", {
      topicId: "__topic_creator__:tmp",
      status: "replying",
      seq: 1,
    });

    // 1. 有派工/常驻在工作中时：只提示「工作中」，绝不同时提示「已完成」
    map = applySessionActivity(map, [
      homeDone,
      subDone,
      workerRunning,
      residentRunning,
      workerDoneUnread,
      creatorTemp,
    ]);
    const runningSummary = summarizeTopicActivity(map, "top_a");
    expect(runningSummary.workingCount).toBe(2);
    expect(runningSummary.workingSessions.map((s) => s.sessionId)).toEqual(["res-diag", "w-run"]);
    expect(runningSummary.workingResidentPages).toEqual(["plugin:diagram"]);
    expect(runningSummary.completedCount).toBe(0);
    expect(runningSummary.decisionCount).toBe(0);

    // 2. 主 Bot 推送待决策（即使同轮尚未完全回 idle）+ 后台仍有派工在跑：待决策与进行中并存，且不提示已完成
    const homeWithDecision = {
      ...homeDone,
      status: "replying" as const,
      seq: 6,
      pendingDecision: {
        decisionId: "dec-1",
        messageId: "msg-dec-1",
        title: "主攻路线拍板",
        question: "选路线 1 还是路线 2？",
        createdAt: 600,
      },
    };
    expect(sessionDisplayState(homeWithDecision)).toMatchObject({
      kind: "needs_you",
      label: "待决策",
      cls: "is-warn",
    });
    expect(isWorkingSession(homeWithDecision)).toBe(false);
    map = applySessionActivity(map, [homeWithDecision]);
    const decisionAndWork = summarizeTopicActivity(map, "top_a");
    expect(decisionAndWork.decisionCount).toBe(1);
    expect(decisionAndWork.workingCount).toBe(2);
    expect(decisionAndWork.completedCount).toBe(0);
    const tip = topicTabTooltip("科研课题甲", decisionAndWork);
    expect(tip).toContain("1 项待决策（主攻路线拍板）");
    expect(tip).toContain("2 个 AI 工作中");
    expect(tip).not.toContain("已完成");

    // 3. 后台全停但仍挂待决策：只显示待决策，绝不显示进行中或已完成
    map = applySessionActivity(map, [
      { ...workerRunning, seq: 5, status: "idle", unread: 0 },
      { ...residentRunning, seq: 3, status: "idle", unread: 1 },
      { ...homeWithDecision, seq: 7, status: "idle", unread: 1 },
    ]);
    const onlyDecision = summarizeTopicActivity(map, "top_a");
    expect(onlyDecision.decisionCount).toBe(1);
    expect(onlyDecision.workingCount).toBe(0);
    expect(onlyDecision.completedCount).toBe(0);

    // 4. 决策已解决 + 全部会话结束 + 主 Bot 向用户回报最终轮：此时才提示「已完成」
    map = applySessionActivity(map, [
      { ...homeDone, seq: 8, status: "idle", unread: 1, pendingDecision: undefined },
    ]);
    const finished = summarizeTopicActivity(map, "top_a");
    expect(finished.workingCount).toBe(0);
    expect(finished.decisionCount).toBe(0);
    expect(finished.completedCount).toBe(1);
    expect(finished.completedSessions.map((s) => s.sessionId)).toEqual(["home-a"]);

    // 过期旧 seq 帧不得覆盖新状态
    const sameRef = applySessionActivity(map, [{ ...homeDone, seq: 2, unread: 0 }]);
    expect(sameRef).toBe(map);

    // 查看并已读后自动消退完成提示
    map = applySessionActivity(map, [
      { ...subDone, seq: 4, unread: 0 },
      { ...homeDone, seq: 9, unread: 0 },
    ]);
    expect(summarizeTopicActivity(map, "top_a")).toMatchObject({
      workingCount: 0,
      completedCount: 0,
      decisionCount: 0,
      pendingCount: 0,
      workingResidentPages: [],
    });
    expect(Object.keys(map)).toHaveLength(0);

    // 删除课题时清理残留状态
    map = applySessionActivity(map, [homeDone]);
    map = pruneTopicActivity(map, "top_a");
    expect(summarizeTopicActivity(map, "top_a").completedCount).toBe(0);
  });

  it("ChatNavigation 渲染高辨识度「已完成」与动态「工作中」胶囊，派工完工不亮完成标", () => {
    const html = renderNav(
      [
        { ...baseHome, unread: 1 },
        makeSession("sub-working", { title: "实验分析", status: "replying" }),
        makeSession("sub-done", { title: "论文润色", status: "idle", unread: 2 }),
        makeSession("w-working", {
          title: "后台跑单测",
          parentSessionId: "home-a",
          reportToParent: true,
          status: "replying",
        }),
        makeSession("w-done", {
          title: "后台已完成派工",
          parentSessionId: "home-a",
          assignment: "归集数据",
          status: "idle",
          unread: 3,
        }),
      ],
      "sub-working",
    );

    expect(html).toContain('data-activity="completed"');
    expect(html).toContain("bc-status-pill is-completed");
    expect(html).toContain("已完成");
    expect(html).not.toContain("未读");

    expect(html).toContain('data-activity="working"');
    expect(html).toContain("bc-status-pill is-working");
    expect(html).toContain("工作中");

    // 派工已完成仍归入折叠区，不产生完成提示
    expect(html).toContain("当前派工");
    expect(html.replace(/<[^>]*>/g, "")).toContain("已完成派工1");
    expect(html).not.toContain("后台已完成派工");
  });

  it("后端 listTopicActivity 跨课题轻查询返回活跃与未读完成会话，且 stopTurn 主动停止不误增未读", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-activity-"));
    let releaseSlow: (() => void) | null = null;
    const h = new Host(dir, () => {}, (s: any) => ({
      async send(text: string) {
        if (text.includes("慢任务")) {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve;
          });
        }
      },
      close: vi.fn(),
    }));

    try {
      const { bot: botA } = await h.call("listBotSessions", "top_alpha", dir);
      await h.call("configureBot", { topicId: "top_alpha", title: "量子研究助手" }, dir);
      const { bot: botB } = await h.call("listBotSessions", "top_beta", dir);

      // 课题 A 主聊天正常完成一轮 -> 出现在 listTopicActivity，且带 Bot 展示名
      await h.call(
        "sendMessage",
        {
          topicId: "top_alpha",
          sessionId: botA.homeChatId,
          text: "快速整理",
          clientOperationId: randomUUID(),
        },
        dir,
      );
      await vi.waitFor(() => {
        expect(h.j.session({ topicId: "top_alpha", sessionId: botA.homeChatId }).status).toBe("idle");
      });

      // 课题 B 主聊天开启一轮并手动停止 -> 不应记未读，也不出现在 listTopicActivity
      const slowTurn = await h.call(
        "sendMessage",
        {
          topicId: "top_beta",
          sessionId: botB.homeChatId,
          text: "慢任务",
          clientOperationId: randomUUID(),
        },
        dir,
      );
      await vi.waitFor(() => expect(releaseSlow).not.toBeNull());

      // 运行期间，课题 B 出现在 listTopicActivity 中（status === replying）
      const midActivity = await h.call("listTopicActivity", undefined, dir);
      expect(midActivity).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            topicId: "top_alpha",
            sessionId: botA.homeChatId,
            title: "量子研究助手",
            status: "idle",
            unread: 1,
          }),
          expect.objectContaining({
            topicId: "top_beta",
            sessionId: botB.homeChatId,
            status: "replying",
          }),
        ]),
      );

      // 主动停止课题 B
      await h.call(
        "stopTurn",
        { topicId: "top_beta", sessionId: botB.homeChatId, turnId: slowTurn.turnId },
        dir,
      );
      releaseSlow?.();

      const afterStop = await h.call("listTopicActivity", undefined, dir);
      expect(afterStop.some((s: any) => s.topicId === "top_beta")).toBe(false);
      expect(h.j.session({ topicId: "top_beta", sessionId: botB.homeChatId }).unread).toBe(0);

      // 已读课题 A 后，listTopicActivity 恢复为空
      const alphaSnap = await h.call(
        "getSnapshot",
        { topicId: "top_alpha", sessionId: botA.homeChatId },
        dir,
      );
      await h.call(
        "markRead",
        { topicId: "top_alpha", sessionId: botA.homeChatId, seq: alphaSnap.session.seq },
        dir,
      );
      expect(await h.call("listTopicActivity", undefined, dir)).toEqual([]);
    } finally {
      await h.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
