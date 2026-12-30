import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { roleTools, collaborationTools } = load("../desktop/lib/chat/role-tools.cjs");
const { common, claudeOptions, composeInstructions, linkGuidance, interactiveGuidance } = load("../desktop/lib/chat/bot-context.cjs");
const internal = load("../desktop/lib/chat/internal-tools.cjs");

it("共同能力只装配一次，主副席位不写死专家分工", () => {
  for (const text of [linkGuidance, interactiveGuidance]) expect(common.split(text)).toHaveLength(2);
  for (const role of ["home", "parallel"]) {
    const { text } = composeInstructions({ role, guidance: { id: "core" } });
    expect(text).toContain("可委派角色目录");
    expect(text).toContain("目录为空");
    expect(text).not.toMatch(/必须派 |literature\/diagram/);
  }
  expect(collaborationTools({role:"home"})).toEqual([]);
  expect(collaborationTools({role:"subchat", onAskUser:true})).toEqual([]);
  expect(collaborationTools({role:"parallel", onAskUser:true}).map((item: {name:string})=>item.name))
    .toEqual(["dashbear_ask_user"]);
});

it("建题前原生工具与直接调用 均只接受创建，未列出的动作不能到达内核", async () => {
  const s = { role: "home", topicCreator: true, guidance: { id: "topic-creator" },
    status: "running", generation: 1, turnId: "turn", onCreateTopic: vi.fn(), onAskUser: vi.fn() };
  expect(claudeOptions(s)).not.toHaveProperty("agents");
  const invoke = vi.spyOn(internal, "invoke").mockImplementation(async () => { throw Error("不应调用"); });
  const tools = await roleTools(s);
  try {
    expect((await tools.request({ list: true })).tools.map((t: {name:string})=>t.name)).toEqual(["dashbear_create_topic"]);
    for (const name of ["research_get_guidance", "dashbear_ask_user"]) {
      const native = await tools.call({ tool: name, arguments: {} });
      expect(native.success).toBe(false);
      expect(JSON.stringify(native)).toContain("登记课题前");
      const result = await tools.request({ name, arguments: {} });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("登记课题前");
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(s.onAskUser).not.toHaveBeenCalled();
    expect(s.onCreateTopic).not.toHaveBeenCalled();
  } finally {
    invoke.mockRestore();
    tools.close();
  }
}, 20000);
