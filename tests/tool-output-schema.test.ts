import { afterEach, describe, expect, it } from "vitest";
import { progressSchema } from "../src/tools/run-progress-tools.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const trace = { traceId: "tool-output-schema", step() {} };

/** 宿主按 additionalProperties:false 校验结构化输出：服务多返回一个未声明的字段，工具就整体读不出来。 */
function undeclared(value: Record<string, unknown>, declared: string[]): string[] {
  return Object.keys(value).filter(key => !declared.includes(key));
}

describe("工具输出 schema 与实际返回一致", () => {
  it("research_get_run_progress 声明了进展与 claims 的全部字段", async () => {
    const k = await startTestKernel();
    kernel = k;
    const caller = {
      id: "agent-a",
      kind: "external-agent" as const,
    };
    const topic = (await k.service.createTopic(caller, {
      title: "输出 schema 漂移",
      goal: "验证进展输出 schema 覆盖 claims",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
    }, trace)).topic;
    const created = structuredContent<{ run: { id: string } }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "schema",
        goal: "验证输出 schema",
        workspaceMode: "none",
        idempotencyKey: `run-${Date.now()}-${Math.random()}`,
      },
    }));
    const runId = created.run.id;
    const initial = k.runProgressService.get(caller, runId, trace);
    await k.runProgressService.update(caller, {
      runId,
      expectedVersion: initial.version,
      summary: "A 认领接口层",
      claims: ["接口层"],
      completed: [],
      inProgress: [],
      nextSteps: [],
      decisions: [],
      evidence: [],
      artifacts: [],
    }, trace);

    const record = k.runProgressService.get(caller, runId, trace);
    expect(record.claims?.length).toBe(1);
    expect(undeclared(record as unknown as Record<string, unknown>, Object.keys(progressSchema.shape))).toEqual([]);
    const claimShape = progressSchema.shape.claims!.unwrap().element.shape;
    const claimKeys = Object.keys(claimShape);
    const missingClaimKeys = (record.claims ?? []).flatMap(claim => undeclared(claim as unknown as Record<string, unknown>, claimKeys));
    expect(missingClaimKeys).toEqual([]);

    const viaTool = await k.client.invoke({ name: "research_get_run_progress", arguments: { runId } });
    expect(viaTool.isError).toBeFalsy();
  });

});
