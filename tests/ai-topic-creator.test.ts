import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  friendlyCreatorToolName,
  selectCreatorTarget,
  previewTargetPath,
} from "../desktop/renderer-src/ai-topic-create.js";
import type { DirectoryInspection } from "../desktop/renderer-src/types.js";

const req = createRequire(import.meta.url);
const { Host } = req("../desktop/lib/chat/host.cjs");
const { composeInstructions, contextBlocks } = req("../desktop/lib/chat/bot-context.cjs");
const { isCreatorTopicId, validateCreateTopicArgs } = req("../desktop/lib/chat/topic-creator.cjs");

function baseInspection(patch: Partial<DirectoryInspection> = {}): DirectoryInspection {
  return {
    exists: true,
    isDirectory: true,
    canonicalPath: "D:\\research\\demo",
    isEmpty: true,
    fileCount: 0,
    dirCount: 0,
    hasGit: false,
    hasTopicAuth: false,
    looksLikeTopicsParent: false,
    sampleEntries: [],
    ...patch,
  };
}

describe("AI 建课题按明确选择确定路径", () => {
  it("首屏只提供两种入口，不提前挂载对话、附件或目录设置", async () => {
    vi.stubGlobal("window", { dashbear: { chat: {} } });
    try {
      const { AiTopicCreatorModal } = await import("../desktop/renderer-src/views/AiTopicCreatorModal.js");
      const markup = renderToStaticMarkup(createElement(AiTopicCreatorModal, {
        open: true, minimized: false, categoryId: "cat",
        onClose: vi.fn(), onMinimize: vi.fn(), onRestore: vi.fn(), onOpenExistingTopic: vi.fn(),
        onTopicReady: vi.fn(), onEnterTopic: vi.fn(), onToast: vi.fn(),
      }));
      expect(markup).toContain("ai-topic-starter-existing");
      expect(markup).toContain("ai-topic-starter-scratch");
      expect(markup).not.toMatch(/ai-topic-creator-(input|attach|folder-bar|send|model-trigger)/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("文件夹的内容不会改变选定的创建方式，上级目录内容不带入新项目", () => {
    for (const inspection of [
      baseInspection(),
      baseInspection({ isEmpty: false, dirCount: 3, looksLikeTopicsParent: true }),
      baseInspection({ isEmpty: false, hasGit: true, sampleEntries: [{ name: "src", directory: true }] }),
    ]) {
      const { canonicalPath: folderPath } = inspection;
      expect(selectCreatorTarget("current", "alias", inspection, "cat")).toEqual({
        target: { folderPath, folderMode: "current", inspection, categoryId: "cat" },
      });
      expect(selectCreatorTarget("child", "alias", inspection, "cat")).toEqual({
        target: { folderPath, folderMode: "child", categoryId: "cat" },
      });
    }
  });

  it("选择已登记项目时可以回原课题，不自动转为新建", () => {
    const existingTopic = { id: "top_123", title: "论文课题" };
    const inspection = baseInspection({ existingTopic });
    expect(selectCreatorTarget("current", "alias", inspection, "")).toMatchObject({
      existingTopic, error: expect.stringContaining("论文课题"),
    });
    expect(selectCreatorTarget("child", "alias", inspection, "")).toMatchObject({
      target: { folderMode: "child" },
    });
  });

  it("路径失效、越界或把开发版课题根当成项目时停在选择页", () => {
    for (const mode of ["current", "child"] as const) {
      for (const patch of [{ exists: false }, { isDirectory: false }, { outsideDevBase: true }]) {
        expect(selectCreatorTarget(mode, "alias", baseInspection(patch), "")).toHaveProperty("error");
      }
    }
    const devRoot = baseInspection({ devModeBase: "D:\\research\\demo" });
    expect(selectCreatorTarget("current", "alias", devRoot, "")).toHaveProperty("error");
    expect(selectCreatorTarget("child", "alias", devRoot, "")).toHaveProperty("target");
  });

  it("新建目录只预览子路径，兼容盘符根目录和 Linux 根目录", () => {
    expect(previewTargetPath("D:\\research\\topics", "rl-eval")).toBe("D:\\research\\topics\\rl-eval");
    expect(previewTargetPath("D:\\", "demo")).toBe("D:\\demo");
    expect(previewTargetPath("/", "demo")).toBe("/demo");
    expect(previewTargetPath("/home/user", "")).toBe("/home/user/〈由 AI 命名〉");
    expect(friendlyCreatorToolName("dashbear_create_topic")).toBe("创建并登记课题");
  });
});

describe("AI 建课题后端暂存会话、工具校验与原子晋升主 Bot", () => {
  let dir: string;
  let parentDir: string;
  let createdWorkspace: string;
  let host: any;
  let frames: any[];
  let createCalls: any[];
  let sentConnections: any[];
  let sentPrompts: string[];
  let nextCreateResult: (req: any) => any;

  function makeHost() {
    host = new Host(
      dir,
      (frame: any) => frames.push(frame),
      (conn: any, _base: string, emit: Function) => {
        sentConnections.push(conn);
        return {
          catalog: { models: [], commands: [] },
          async prepare() {},
          async send(text: string) {
            sentPrompts.push(text);
            emit({ type: "native", id: "native-" + randomUUID() });
            if (conn.topicCreator && typeof conn.onCreateTopic === "function") {
              const receipt = await conn.onCreateTopic(
                validateCreateTopicArgs({
                  title: "多模态 Agent 评测",
                  goal: "建立多模态 Agent 评测基准与实验框架",
                  workspaceRoot: createdWorkspace,
                  createDirectory: true,
                  initReadme: true,
                }),
              );
              emit({
                type: "text",
                final: receipt.promoted
                  ? `课题「${receipt.topic.title}」已建好，我已正式成为本课题的主 Bot。`
                  : `目录已归属课题「${receipt.topic.title}」，已保留原有主聊天。`,
              });
            } else {
              emit({ type: "text", final: "收到，已在正式课题目录下继续推进。" });
            }
          },
          async cancel() {},
          async close() {},
        };
      },
      undefined,
      undefined,
      async (request: any) => {
        createCalls.push(request);
        return nextCreateResult(request);
      },
    );
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ai-topic-creator-"));
    parentDir = join(dir, "workspace-parent");
    createdWorkspace = join(parentDir, "multimodal-eval");
    mkdirSync(parentDir, { recursive: true });
    mkdirSync(createdWorkspace, { recursive: true });
    frames = [];
    createCalls = [];
    sentConnections = [];
    sentPrompts = [];
    nextCreateResult = (request) => ({
      topic: {
        id: "top_11111111-2222-3333-4444-555555555555",
        title: request.title,
        goal: request.goal,
        workspaceRoot: request.workspaceRoot,
        status: "active",
        version: 1,
      },
      reused: false,
      createdDirectory: true,
      createdReadme: true,
    });
    makeHost();
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("建课题仅说明登记职责，保留 README/目录/附件归档要求，首轮热注入建课题场景且未变不重发", () => {
    const adapter: any = {
      codex: true,
      session: {
        role: "home",
        provider: "codex",
        topicCreator: true,
        guidance: { id: "topic-creator" },
        creatorContext: {
          folderPath: parentDir,
          folderMode: "child",
          subfolderName: "demo",
        },
      },
      labels: { 角色: "AI 建课题助手" },
    };
    const instr = composeInstructions(adapter.session);
    expect(instr.text).toContain("dashbear_create_topic");
    expect(instr.text).not.toMatch(/research_get_guidance|dashbear_propose_expert|```dashbear-html|linkCatalog/);
    expect(instr.text).toContain("维护课题 `README.md`");
    expect(instr.text).toContain("合理组织项目结构");
    expect(instr.text).toContain("将用户上传的附件纳入课题目录");

    const first = contextBlocks(adapter, "多模态 Agent 评测基准");
    expect(first.some((b: any) => b.text.includes("【当前场景：AI 建课题窗口（尚未登记课题）】"))).toBe(true);
    expect(first.some((b: any) => b.text.includes("不需要等研究者专门说“帮我建个课题”"))).toBe(true);
    expect(first.some((b: any) => b.text.includes("在此文件夹下新建子文件夹"))).toBe(true);

    // 未变更时不重复发送
    const second = contextBlocks(adapter, "继续");
    expect(second.some((b: any) => b.text.includes("建课题"))).toBe(false);

    // 同一创建方式下，修改名称只增量推送一次。
    adapter.session.creatorContext.subfolderName = "renamed";
    const third = contextBlocks(adapter, "更新目录名");
    expect(third.some((b: any) => b.text.includes("【建课题目录设定已更新】"))).toBe(true);
    expect(third.some((b: any) => b.text.includes(join(parentDir, "renamed")))).toBe(true);

    // 即使尚未选择文件夹，首轮依然热注入建课题场景说明
    const unsetAdapter: any = {
      codex: true,
      session: { role: "home", provider: "codex", topicCreator: true, guidance: { id: "topic-creator" } },
      labels: { 角色: "AI 建课题助手" },
    };
    const unsetFirst = contextBlocks(unsetAdapter, "做一个强化学习推理优化研究");
    expect(unsetFirst.some((b: any) => b.text.includes("【当前场景：AI 建课题窗口（尚未登记课题）】"))).toBe(true);
  });

  it("一句话创建课题后原位原子晋升为主 Bot，保留历史并在下一轮平滑切至正式课题工作区与 core 身份", async () => {
    const draft = await host.call(
      "openTopicCreator",
      {
        provider: "codex",
        creatorContext: {
          folderPath: parentDir,
          folderMode: "child",
          subfolderName: "multimodal-eval",
          categoryId: "cat_ai",
        },
      },
      parentDir,
    );
    expect(isCreatorTopicId(draft.topicId)).toBe(true);
    const originalDraftTopicId = draft.topicId;

    await host.call(
      "sendMessage",
      {
        topicId: originalDraftTopicId,
        sessionId: draft.sessionId,
        text: "帮我建一个多模态 Agent 评测课题",
        clientOperationId: randomUUID(),
      },
      parentDir,
    );

    await vi.waitFor(() => {
      expect(frames.some((f) => f.type === "topicCreated")).toBe(true);
    });

    const createdFrame = frames.find((f) => f.type === "topicCreated");
    expect(createdFrame.promoted).toBe(true);
    expect(createdFrame.previousTopicId).toBe(originalDraftTopicId);
    expect(createdFrame.topicId).toBe("top_11111111-2222-3333-4444-555555555555");
    expect(createdFrame.homeChatId).toBe(draft.sessionId);
    expect(createdFrame.categoryId).toBe("cat_ai");

    await vi.waitFor(async () => {
      const snap = await host.call(
        "getSnapshot",
        { topicId: createdFrame.topicId, sessionId: draft.sessionId },
        createdWorkspace,
      );
      expect(snap.session.status).toBe("idle");
    });

    // 核对新课题的 Bot 指针就是原来的 sessionId，且完整保留了创建阶段的对话历史
    const listed = await host.call("listBotSessions", createdFrame.topicId, createdWorkspace);
    expect(listed.bot.homeChatId).toBe(draft.sessionId);
    expect(listed.bot.selectedSessionId).toBe(draft.sessionId);

    const snap = await host.call(
      "getSnapshot",
      { topicId: createdFrame.topicId, sessionId: draft.sessionId },
      createdWorkspace,
    );
    expect(snap.messages.some((m: any) => m.type === "user" && m.text.includes("多模态 Agent 评测"))).toBe(true);
    expect(snap.messages.some((m: any) => m.type === "assistant" && m.text.includes("正式成为本课题的主 Bot"))).toBe(true);

    // 下一轮继续在主 Bot 对话：应自动切到正式课题根目录、core 身份，并携带创建对话的接续摘要
    await host.call(
      "sendMessage",
      {
        topicId: createdFrame.topicId,
        sessionId: draft.sessionId,
        text: "太好了，先帮我规划第一个实验 Run",
        clientOperationId: randomUUID(),
      },
      createdWorkspace,
    );

    await vi.waitFor(async () => {
      const nextSnap = await host.call(
        "getSnapshot",
        { topicId: createdFrame.topicId, sessionId: draft.sessionId },
        createdWorkspace,
      );
      expect(nextSnap.session.status).toBe("idle");
      expect(nextSnap.messages.some((m: any) => m.type === "assistant" && m.text.includes("正式课题目录下继续推进"))).toBe(
        true,
      );
    });

    expect(sentConnections.length).toBe(2);
    expect(sentConnections[0].guidance.id).toBe("topic-creator");
    expect(sentConnections[1].guidance.id).toBe("core");
    expect(sentConnections[1].cwd).toBe(createdWorkspace);
    expect(sentPrompts[1]).toContain("【课题创建对话无缝接续】");
    expect(sentPrompts[1]).toContain("多模态 Agent 评测");
  });

  it("命中已有且存在主 Bot 的课题时，绝不覆盖原主聊天历史", async () => {
    const existingTopicId = "top_99999999-2222-3333-4444-555555555555";
    const existingListed = await host.call("listBotSessions", existingTopicId, createdWorkspace);
    const existingHomeId = existingListed.bot.homeChatId;

    nextCreateResult = (request) => ({
      topic: {
        id: existingTopicId,
        title: "老课题",
        goal: request.goal,
        workspaceRoot: createdWorkspace,
        status: "active",
        version: 2,
      },
      reused: true,
    });

    const draft = await host.call("openTopicCreator", { provider: "codex" }, parentDir);
    await host.call(
      "sendMessage",
      {
        topicId: draft.topicId,
        sessionId: draft.sessionId,
        text: "把这个目录建成课题",
        clientOperationId: randomUUID(),
      },
      parentDir,
    );

    await vi.waitFor(() => {
      expect(frames.some((f) => f.type === "topicCreated")).toBe(true);
    });
    const createdFrame = frames.find((f) => f.type === "topicCreated");
    expect(createdFrame.promoted).toBe(false);
    expect(createdFrame.reused).toBe(true);
    expect(createdFrame.existingHomeChatId).toBe(existingHomeId);

    // 原课题的 homeChatId 完好无损
    const afterListed = await host.call("listBotSessions", existingTopicId, createdWorkspace);
    expect(afterListed.bot.homeChatId).toBe(existingHomeId);
  });

  it("建课题窗口支持上传文档与图片附件，并把附件原名和本机路径传给 AI 以便归入课题目录", async () => {
    const draft = await host.call(
      "openTopicCreator",
      { provider: "codex", creatorContext: { folderPath: parentDir, folderMode: "child" } },
      parentDir,
    );
    const doc = await host.call("uploadAttachment", {
      topicId: draft.topicId,
      sessionId: draft.sessionId,
      name: "proposal.md",
      mime: "text/markdown",
      bytes: new Uint8Array(Buffer.from("# 初步想法\n", "utf8")),
    });
    const img = await host.call("uploadAttachment", {
      topicId: draft.topicId,
      sessionId: draft.sessionId,
      name: "arch.png",
      mime: "image/png",
      bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    });

    await host.call(
      "sendMessage",
      {
        topicId: draft.topicId,
        sessionId: draft.sessionId,
        text: "按这两个材料建个课题",
        attachmentIds: [doc.id, img.id],
        clientOperationId: randomUUID(),
      },
      parentDir,
    );

    await vi.waitFor(() => {
      expect(frames.some((f) => f.type === "topicCreated")).toBe(true);
    });
    expect(sentPrompts[0]).toContain('本机附件 "proposal.md"');
    expect(sentPrompts[0]).toContain('本机图片附件 "arch.png"');

    const createdFrame = frames.find((f) => f.type === "topicCreated");
    const snap = await host.call(
      "getSnapshot",
      { topicId: createdFrame.topicId, sessionId: draft.sessionId },
      createdWorkspace,
    );
    const userMsg = snap.messages.find((m: any) => m.type === "user");
    expect(userMsg.attachments?.map((a: any) => a.name)).toEqual(["proposal.md", "arch.png"]);
  });

  it("未建课题直接关闭弹窗时 discardTopicCreator 彻底清理暂存会话", async () => {
    const draft = await host.call("openTopicCreator", { provider: "codex" }, parentDir);
    const res = await host.call("discardTopicCreator", { topicId: draft.topicId, sessionId: draft.sessionId });
    expect(res).toEqual({ ok: true });
    await expect(host.call("getSnapshot", { topicId: draft.topicId, sessionId: draft.sessionId })).rejects.toThrow();
  });

  it("roleTools 为 topic-creator 暴露 dashbear_create_topic 且校验并执行回调", async () => {
    const { roleTools } = req("../desktop/lib/chat/role-tools.cjs");
    const calls: any[] = [];
    const fakeSession: any = {
      status: "replying",
      generation: 1,
      turnId: "turn-1",
      guidance: { id: "topic-creator", version: "1" },
      onCreateTopic: async (validated: any) => {
        calls.push(validated);
        return {
          promoted: true,
          createdDirectory: true,
          createdReadme: true,
          topic: {
            id: "top_aaaa1111-2222-3333-4444-555555555555",
            title: validated.title,
            goal: validated.goal,
            workspaceRoot: validated.workspaceRoot,
          },
        };
      },
    };
    const tools = await roleTools(fakeSession, { deferTransport: true });
    try {
      const nativeDefs = await tools.native();
      expect(nativeDefs.map((t: any) => t.name)).toEqual(["dashbear_create_topic"]);
      expect(tools.servers).toBeUndefined();
      expect(await tools.request({ command: "topic create", arguments: {} })).toMatchObject({ ok: false });

      const bad = await tools.call({
        tool: "dashbear_create_topic",
        arguments: { title: "测试", goal: "测试", workspaceRoot: "relative/path" },
      });
      expect(bad.success).toBe(false);
      expect(calls).toHaveLength(0);

      const ok = await tools.call({
        tool: "dashbear_create_topic",
        arguments: {
          title: "新实验课题",
          goal: "验证端到端工具分派",
          workspaceRoot: createdWorkspace,
          createDirectory: true,
        },
      });
      expect(ok.success).toBe(true);
      expect(calls).toHaveLength(1);
      expect(ok.contentItems[0].text).toContain("已自动升级为该课题的唯一课题 Bot");
    } finally {
      tools.close();
    }
  });
});
