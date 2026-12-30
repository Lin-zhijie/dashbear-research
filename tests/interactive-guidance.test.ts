import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { present } from "../src/protocol/presentation.js";

const load = createRequire(import.meta.url);
const { claudeOptions, common, composeInstructions, contextBlocks } = load("../desktop/lib/chat/bot-context.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { providers } = load("../desktop/lib/chat/transport.cjs");

it("交互演示与源码有不同标记，持久交付沿用课题文件链接", () => {
  expect(common).toContain("```dashbear-html");
  expect(common).toContain("`html` 代码块");
  expect(common).toContain("不访问网络、文件或宿主接口");
  expect(common).toMatch(/window\.dashbearPreview\.setSelection\(text\).*2000.*引用选择.*草稿.*不自动发送/);
  expect(common).toMatch(/UTF-8.*\.html.*\.htm.*文件链接/);
});

it.each([
  ["home", "core"],
  ["parallel", "core"],
  ["subchat", "general"],
  ["subchat", "literature"],
])("%s / %s 在指令预览和各引擎的首次投递中共用一份交互说明", async (role, roleId) => {
  const seat = { role, roleId, topicId: "top_test", cwd: process.cwd(), guidance: { id: roleId, instructions: "手册" } };
  const session = { ...seat, provider: "codex" };
  const { sections, text } = composeInstructions(session);
  expect(sections[0].text).toContain(common);
  expect(text.match(/dashbear-html/g)).toHaveLength(1);

  const adapter = new RpcAdapter(session, "", vi.fn(), vi.fn());
  adapter.rpc = { call: vi.fn(async () => ({ thread: { id: "test" } })) };
  await adapter.start();
  expect(adapter.rpc.call).toHaveBeenCalledWith("thread/start", expect.objectContaining({ developerInstructions: text }));
  expect(claudeOptions({ ...seat, provider: "claude" }).systemPrompt.append).toBe(text);

  const acp = { session: { ...seat, provider: "agy" } };
  expect(contextBlocks(acp, "演示")[0].text).toContain(text);
});

it("外部启动指导给出可移交的离线格式，内部不重复注入，普通经验不带交付说明", () => {
  const guide = (channel: "mcp" | "internal") =>
    present("research_get_guidance", { mode: "bootstrap" }, true, channel).access as { hint: string };
  expect(guide("mcp").hint).toMatch(/\.html.*\.htm.*8 MiB.*file.*无需服务器.*dashbear-html.*1 MiB.*外部客户端/);
  expect(guide("internal").hint).not.toContain("dashbear-html");
  expect(present("research_get_guidance", { mode: "entry" }, false)).not.toHaveProperty("access");
});

it("建课题仅提示正式课题的交互能力和使用时机", () => {
  const session = { role: "home", topicCreator: true, guidance: { id: "topic-creator" } };
  expect(composeInstructions(session).text).toContain("进入正式课题会话后才支持 dashbear-html");
  expect(contextBlocks({ session, codex: true }, "建一个课题").some((b: { text: string }) =>
    b.text.includes("静态 Markdown") && b.text.includes("进入正式课题会话后"))).toBe(true);
});

it.each(providers as string[])("%s 恢复旧规则时每个席位均获一次交互与链接说明，下一轮不重复", provider => {
  const seats = [
    { role: "home", roleId: "core" }, { role: "parallel", roleId: "core" },
    { role: "subchat", roleId: "general" }, { role: "subchat", roleId: "expert" },
    { role: "subchat", roleId: "expert", residentPage: "plugin:expert" },
  ];
  for (const seat of seats) {
    const session = { ...seat, provider, nativeId: "existing", deliveredSystemVersion: "old",
      guidance: { id: seat.roleId, instructions: "手册" } };
    const adapter = { session, codex: provider === "codex" };
    const turn = () => contextBlocks(adapter, "普通提问").map((b: { text: string }) => b.text).join("\n");
    const first = turn();
    expect(first.match(/dashbear-html/g)).toHaveLength(1);
    expect(first).toContain("research_get_topic");
    expect(turn()).not.toContain("dashbear-html");
  }
});
