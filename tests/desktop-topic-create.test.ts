import { describe, expect, it } from "vitest";
import {
  TOPIC_GOAL_MAX,
  TOPIC_TITLE_MAX,
  createTopicIdempotencyKey,
  defaultTopicTitle,
  describeTopicCreateError,
  isAbsoluteWorkspacePath,
  topicCreateErrorHint,
  validateTopicDraft,
} from "../desktop/renderer-src/topic-create.js";

const draft = (over: Partial<{ title: string; goal: string; workspaceRoot: string }> = {}) => ({
  title: "钙钛矿稳定性",
  goal: "回答湿气下的降解路径",
  workspaceRoot: "D:\\workspace\\AI-Research\\perovskite",
  ...over,
});

describe("新建课题：草稿预校验", () => {
  it("完整草稿通过校验", () => {
    expect(validateTopicDraft(draft())).toBeNull();
  });

  it("名称与介绍留空时通过：名称默认取工作区文件夹名，介绍可之后补充", () => {
    expect(validateTopicDraft(draft({ title: "", goal: "" }))).toBeNull();
    expect(validateTopicDraft(draft({ title: "   ", goal: "\n\t " }))).toBeNull();
    expect(validateTopicDraft(draft({ title: "", goal: "", workspaceRoot: "D:\\workspace\\lab" }))).toBeNull();
  });

  it("超长名称与目标在提交前就被拦下，并指向具体字段", () => {
    expect(validateTopicDraft(draft({ title: "题".repeat(TOPIC_TITLE_MAX + 1) }))).toEqual({
      field: "title",
      message: `课题名称不能超过 ${TOPIC_TITLE_MAX} 个字符`,
    });
    expect(validateTopicDraft(draft({ goal: "目".repeat(TOPIC_GOAL_MAX + 1) }))).toEqual({
      field: "goal",
      message: `研究目标不能超过 ${TOPIC_GOAL_MAX} 个字符`,
    });
  });

  it("未选择工作区或选了相对路径时不提交", () => {
    expect(validateTopicDraft(draft({ workspaceRoot: "" }))).toEqual({
      field: "workspaceRoot",
      message: "请选择课题工作区目录",
    });
    expect(validateTopicDraft(draft({ workspaceRoot: "relative\\dir" }))).toEqual({
      field: "workspaceRoot",
      message: "工作区必须是绝对路径",
    });
  });
});

describe("新建课题：默认名称", () => {
  it("取工作区路径的最后一段目录名", () => {
    expect(defaultTopicTitle("D:\\workspace\\AI-Research\\perovskite")).toBe("perovskite");
    expect(defaultTopicTitle("D:\\workspace\\lab\\")).toBe("lab");
    expect(defaultTopicTitle("/home/lab/perovskite")).toBe("perovskite");
    expect(defaultTopicTitle("  D:\\lab\\v2  ")).toBe("v2");
  });

  it("盘符根返回盘符本身，空路径没有可用的目录名", () => {
    expect(defaultTopicTitle("D:\\")).toBe("D:");
    expect(defaultTopicTitle("")).toBe("");
  });

  it("超长目录名按名称上限截断，与内核长度限制一致", () => {
    expect(defaultTopicTitle("D:\\workspace\\" + "题".repeat(TOPIC_TITLE_MAX + 5))).toHaveLength(TOPIC_TITLE_MAX);
  });
});

describe("新建课题：绝对路径判定", () => {
  it("接受盘符、UNC 与根斜杠路径", () => {
    expect(isAbsoluteWorkspacePath("D:\\workspace\\lab")).toBe(true);
    expect(isAbsoluteWorkspacePath("c:/lab")).toBe(true);
    expect(isAbsoluteWorkspacePath("\\\\server\\share\\lab")).toBe(true);
    expect(isAbsoluteWorkspacePath("/lab")).toBe(true);
  });

  it("拒绝相对路径与空串", () => {
    expect(isAbsoluteWorkspacePath("lab\\data")).toBe(false);
    expect(isAbsoluteWorkspacePath("./lab")).toBe(false);
    expect(isAbsoluteWorkspacePath("   ")).toBe(false);
  });
});

describe("新建课题：幂等键", () => {
  it("同一时间与随机片段得到同一个键，保证重试不会重复登记", () => {
    const first = createTopicIdempotencyKey(1_700_000_000_000, "AbC123xyz");
    expect(createTopicIdempotencyKey(1_700_000_000_000, "AbC123xyz")).toBe(first);
    expect(first.startsWith("manager-ui-")).toBe(true);
    expect(first.length).toBeGreaterThanOrEqual(8);
    expect(first).toBe(first.toLowerCase());
  });

  it("不同随机片段得到不同的键", () => {
    expect(createTopicIdempotencyKey(1_700_000_000_000, "alpha1")).not.toBe(
      createTopicIdempotencyKey(1_700_000_000_000, "beta2"),
    );
  });

  it("随机片段缺失或含非法字符时仍生成合法键", () => {
    expect(createTopicIdempotencyKey(0, "")).toMatch(/^manager-ui-0-topic$/);
    expect(createTopicIdempotencyKey(36, "a-b c!!")).toBe("manager-ui-10-abc");
  });
});

describe("新建课题：错误可读化", () => {
  it("去掉 Electron invoke 包装，保留内核错误码与说明", () => {
    expect(
      describeTopicCreateError(
        new Error("Error invoking remote method 'manager:create-topic': Error: TOPIC_WORKSPACE_INVALID: missing directory"),
      ),
    ).toBe("TOPIC_WORKSPACE_INVALID: missing directory");
  });

  it("空消息回退为通用失败说明", () => {
    expect(describeTopicCreateError(new Error("   "))).toBe("创建课题失败");
  });

  it("已知错误码给出可执行的下一步，未知错误不编造建议", () => {
    expect(topicCreateErrorHint("PERMISSION_DENIED: unknown")).toBeNull();
    expect(topicCreateErrorHint("TOPIC_WORKSPACE_CONFLICT: bound") ?? "").toContain("全部课题");
    expect(topicCreateErrorHint("TOPIC_WORKSPACE_INVALID: not a directory") ?? "").toContain("已存在");
    expect(topicCreateErrorHint("INTERNAL_ERROR: boom")).toBeNull();
  });
});
