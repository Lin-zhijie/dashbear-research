import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";
import { git } from "../src/infrastructure/git.js";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { registerPatchTools } from "../src/tools/patch-tools.js";
import type { CoreRegistry } from "../src/protocol/core-registry.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const noTrace = { traceId: "patch-merge", step() {} };

function caller(k: TestKernel) {
  return {
    id: "agent-a",
    kind: "external-agent" as const,
  };
}

const BASE = ["alpha", "beta", "gamma", "delta", "epsilon", ""].join("\n");

async function setup() {
  const k = await startTestKernel();
  kernel = k;
  await fs.mkdir(path.join(k.workspaceA, "src"), { recursive: true });
  await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), BASE, "utf8");
  await git(k.workspaceA, ["init", "-b", "main"]);
  await git(k.workspaceA, ["config", "user.name", "Test"]);
  await git(k.workspaceA, ["config", "user.email", "test@localhost"]);
  await git(k.workspaceA, ["add", "src/a.txt"]);
  await git(k.workspaceA, ["commit", "-m", "seed"]);
  const topic = (await k.service.createTopic(caller(k), {
    title: "patch 放宽测试",
    goal: "验证上下文偏移、干净三方合并与冲突结构化输出",
    workspaceRoot: k.workspaceA,
    preferences: {},
    idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
  }, noTrace)).topic;
  const created = structuredContent<{
    run: { id: string; version: number };
  }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId: topic.id,
      runType: "change",
      title: "patch 放宽",
      goal: "验证合并与冲突",
      idempotencyKey: `run-${Date.now()}-${Math.random()}`,
      acceptance: ["合并与冲突可验证"],
    },
  }));
  // Run 默认在正式工作区工作；独享 worktree 只在显式准备后存在，
  // 而 patch 的唯一来源就是这份候选工作区，所以用例必须先准备它。
  const prepared = structuredContent<{
    runVersion: number;
    workspacePath: string;
    candidateStatus: string;
  }>(await k.client.invoke({
    name: "research_prepare_run_workspace",
    arguments: {
      runId: created.run.id,
      expectedVersion: created.run.version,
      mode: "isolated",
    },
  }));
  expect(prepared.candidateStatus).toBe("prepared");
  return { k, created, prepared };
}

async function createPatch(k: TestKernel, runId: string, version: number) {
  return k.client.invoke({
    name: "research_create_patch",
    arguments: {
      runId,
      expectedVersion: version,
      title: "候选改动",
      source: "candidate",
      validateAfterCreate: false,
    },
  });
}

async function applyPatch(k: TestKernel, runId: string, patchId: string) {
  return k.client.invoke({
    name: "research_apply_patch",
    arguments: { runId, patchId },
  });
}

describe("patch 应用放宽", { timeout: 60000 }, () => {
  it("改动不同位置时通过干净三方合并落地，两边改动都在", async () => {
    const { k, created, prepared } = await setup();
    const worktreeFile = path.join(prepared.workspacePath, "src/a.txt");
    await fs.writeFile(worktreeFile, ["ALPHA-from-worktree", "beta", "gamma", "delta", "epsilon", ""].join("\n"), "utf8");
    // 主干在同一文件的不同位置前进：前像不再逐字匹配，但可以干净合并。
    await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), ["alpha", "beta", "gamma", "delta", "EPSILON-from-main", ""].join("\n"), "utf8");

    const createdPatch = structuredContent<{ patch: { id: string } }>(
      await createPatch(k, created.run.id, prepared.runVersion),
    );
    const applied = await applyPatch(k, created.run.id, createdPatch.patch.id);
    expect(applied.isError).not.toBe(true);
    // 第四层 applyGuidance：成功时说明“已应用≠已提交”与回退顺序
    const appliedGuidance = structuredContent<{ applyGuidance?: { state: string; hint: string; facts: string[]; recoverySteps: string[] } }>(applied).applyGuidance;
    expect(appliedGuidance?.state).toBe("applied");
    expect(appliedGuidance?.hint).toContain("没有提交");
    expect(appliedGuidance?.facts.join("\n")).toContain("回退");
    expect(appliedGuidance?.recoverySteps).toEqual([]);

    const content = await fs.readFile(path.join(k.workspaceA, "src/a.txt"), "utf8");
    expect(content).toContain("ALPHA-from-worktree");
    expect(content).toContain("EPSILON-from-main");
    expect(content).not.toContain("<<<<<<<");
  });

  it("同一处真冲突时拒绝应用，主干不出现冲突标记", async () => {
    const { k, created, prepared } = await setup();
    await fs.writeFile(
      path.join(prepared.workspacePath, "src/a.txt"),
      ["alpha", "beta", "GAMMA-from-worktree", "delta", "epsilon", ""].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(k.workspaceA, "src/a.txt"),
      ["alpha", "beta", "GAMMA-from-main", "delta", "epsilon", ""].join("\n"),
      "utf8",
    );

    const createdPatch = structuredContent<{ patch: { id: string } }>(
      await createPatch(k, created.run.id, prepared.runVersion),
    );
    const applied = await applyPatch(k, created.run.id, createdPatch.patch.id);
    expect(applied.isError).toBe(true);
    expect(JSON.stringify(applied.content)).toContain("PATCH_APPLY_FAILED");
    expect(JSON.stringify(applied.content)).toContain("conflictDetails");
    // 第四层 applyGuidance：失败不是“代码错了”，而是他人并发改动或基线过期，给出重来步骤
    expect(applied.structuredContent).toMatchObject({
      traceId: expect.any(String),
      error: { code: "PATCH_APPLY_FAILED", details: { applyGuidance: { state: "failed" } } },
    });
    expect(JSON.stringify(applied.content)).toContain("applyGuidance");
    expect(JSON.stringify(applied.content)).toContain("别慌");
    expect(JSON.stringify(applied.content)).toContain("recoverySteps");
    expect(JSON.stringify(applied.content)).toContain("research_prepare_run_workspace");

    const content = await fs.readFile(path.join(k.workspaceA, "src/a.txt"), "utf8");
    expect(content).toContain("GAMMA-from-main");
    expect(content).not.toContain("<<<<<<<");
    expect(content).not.toContain("GAMMA-from-worktree");
  });

  it("冲突不可干净解决时 patch 验证如实报告不可应用", async () => {
    const { k, created, prepared } = await setup();
    await fs.writeFile(
      path.join(prepared.workspacePath, "src/a.txt"),
      ["alpha", "beta", "GAMMA-from-worktree", "delta", "epsilon", ""].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(k.workspaceA, "src/a.txt"),
      ["alpha", "beta", "GAMMA-from-main", "delta", "epsilon", ""].join("\n"),
      "utf8",
    );

    const createdPatch = structuredContent<{ patch: { id: string } }>(
      await createPatch(k, created.run.id, prepared.runVersion),
    );
    const validated = structuredContent<{
      patch: { validation: { targetApplicable?: boolean; targetConflicts?: string[]; targetUnmergeable?: unknown[] } };
    }>(await k.client.invoke({
      name: "research_validate_patch",
      arguments: { runId: created.run.id, patchId: createdPatch.patch.id },
    }));
    expect(validated.patch.validation.targetConflicts).toContain("src/a.txt");
    expect(validated.patch.validation.targetApplicable).toBe(false);
    expect((validated.patch.validation.targetUnmergeable ?? []).length).toBeGreaterThan(0);
  });

  it("apply_patch 成功时将匹配的自定义 L4 规则注入 applyGuidance.customHints", async () => {
    const { k, created, prepared } = await setup();
    await fs.writeFile(
      path.join(prepared.workspacePath, "src/a.txt"),
      ["ALPHA-custom-l4", "beta", "gamma", "delta", "epsilon", ""].join("\n"),
      "utf8",
    );
    const createdPatch = structuredContent<{ patch: { id: string } }>(
      await createPatch(k, created.run.id, prepared.runVersion),
    );

    const handlers = new Map<string, (args: any) => Promise<CallToolResult>>();
    const registry: CoreRegistry = {
      registerTool(name, _def, handler) {
        handlers.set(name, handler as (args: any) => Promise<CallToolResult>);
      },
    };
    registerPatchTools(registry, {
      caller: caller(k),
      service: k.patchService,
      traceSink: k.traceSink,
      governance: k.runGovernanceService,
      resolveRunContext: runId => {
        const run = k.runService.getRunsRepository().findById(runId);
        return run === undefined ? undefined : { runType: run.runType, categories: run.categories };
      },
      l4RuleMatcher: ctx => ctx.trigger === "apply_patch" && ctx.runType === "change"
        ? [{
          id: "l4_apply_smoke",
          title: "补丁落地后冒烟",
          hint: "立即运行受影响模块的单测并记录结果",
          recommendedEntryIds: [],
        }]
        : [],
    });

    const applied = await handlers.get("research_apply_patch")!({
      runId: created.run.id,
      patchId: createdPatch.patch.id,
    });
    expect(applied.isError).not.toBe(true);
    const out = applied.structuredContent as {
      applyGuidance: { state: string; customHints?: Array<{ id: string; title: string; hint: string }> };
    };
    expect(out.applyGuidance.state).toBe("applied");
    expect(out.applyGuidance.customHints).toEqual([
      {
        id: "l4_apply_smoke",
        title: "补丁落地后冒烟",
        hint: "立即运行受影响模块的单测并记录结果",
      },
    ]);
  });
});
