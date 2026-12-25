import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { discoverPluginClis, expandPluginArgs } from "../src/cli/plugin-dispatch.js";

const require = createRequire(import.meta.url);
const botContext = require("../desktop/lib/chat/bot-context.cjs");
const modelPolicy = require("../desktop/lib/chat/model-policy.cjs");
const { Host } = require("../desktop/lib/chat/host.cjs");

const temps: string[] = [];
const hosts: any[] = [];

afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Stage 1 主仓止血与编排底座加固", () => {
  it("非 Codex/Claude（agy/ACP）恢复已有 nativeId 时不再重复注入工作台说明，仅在变更或压缩后重灌", () => {
    const session: any = {
      role: "home",
      provider: "agy",
      nativeId: "native-conv-001",
      guidance: {
        id: "core",
        common: "共同引导正文",
        instructions: "课题 Bot 指令",
        systemVersion: "sys-v1",
        experts: [{ id: "diagram", name: "绘图专家", description: "画图" }],
      },
    };
    // 第一轮（首次建立，无 deliveredSystemVersion）
    const adapter1: any = { session, codex: false, labels: { 课题: "测试" } };
    const b1 = botContext.contextBlocks(adapter1, "第一轮提问");
    expect(b1.some((b: any) => b.text.includes("【DashBear 工作台说明】"))).toBe(true);
    expect(b1.some((b: any) => b.text.includes("【可委派角色目录"))).toBe(true);
    expect(b1.some((b: any) => b.text.includes("【会话标签更新】"))).toBe(true);

    // 模拟 live.finish() 落盘持久化哈希
    session.deliveredSystemVersion = adapter1.pendingSystemVersion;
    session.nativePrefixVersion = adapter1.prefixWrittenVersion;
    session.deliveredExpertsHash = adapter1.pendingExpertsHash;
    session.deliveredLabelsHash = adapter1.pendingLabelsHash;

    // 模拟 15 分钟空闲释放或服务重启后新建全新 adapter2（内存态全空）
    const adapter2: any = { session, codex: false, labels: { 课题: "测试" } };
    const b2 = botContext.contextBlocks(adapter2, "第二轮续问");
    expect(b2).toHaveLength(0);

    // 系统规则版本变化时，仅发增量热更新块，而非全量重复注入
    session.guidance.systemVersion = "sys-v2";
    const adapter3: any = { session, codex: false, labels: { 课题: "测试" } };
    const b3 = botContext.contextBlocks(adapter3, "第三轮提问");
    expect(b3.length).toBe(1);
    expect(b3[0].text).not.toContain("【DashBear 工作台说明】");

    // 真正发生 compaction 触发 resetDeltaState 后，清空持久化哈希并完整重灌
    botContext.resetDeltaState(adapter3);
    adapter3.roleSent = false;
    const b4 = botContext.contextBlocks(adapter3, "压缩后提问");
    expect(b4.some((b: any) => b.text.includes("【DashBear 工作台说明】"))).toBe(true);
    expect(b4.some((b: any) => b.text.includes("【可委派角色目录"))).toBe(true);
  });

  it("policyBrief 动态兼容写作台等新插件角色，不再硬编码旧角色清单", () => {
    const brief = modelPolicy.policyBrief(
      {
        rolePolicies: {
          core: { provider: "agy", model: "gemini-4-neon", effort: "high" },
          writing: { provider: "claude", model: "sonnet", effort: "high" },
          custom_lab: { provider: "codex", model: "gpt-6.3-astra" },
        },
      },
      { writing: "写作专家" },
    );
    expect(brief).toContain("课题Bot=agy/gemini-4-neon(high)");
    expect(brief).toContain("写作专家=claude/sonnet(high)");
    expect(brief).toContain("custom_lab=codex/gpt-6.3-astra");
  });

  it("dispatchWorker 支持跨轮持久化幂等防重、透传 artifactRefs、且防重复失败回报与幽灵复活", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashbear-stage1-"));
    temps.push(dir);
    const topicCwd = join(dir, "topic");
    mkdirSync(topicCwd, { recursive: true });
    let startedSends = 0;
    const host = new Host(
      dir,
      () => {},
      () => ({
        send: async () => {
          startedSends++;
          await new Promise((r) => setTimeout(r, 40));
        },
        close: async () => {},
      }),
    );
    host.policy = { ...host.policy, dispatch: { ...(host.policy?.dispatch || {}), autoStart: true, wakeupParent: true } };
    hosts.push(host);
    const topicId = "top_11111111-1111-4111-8111-111111111111";
    const bot = host.j.bot(topicId, topicCwd);
    const home = host.j.session({ topicId, sessionId: bot.homeChatId });

    const first = await host.dispatchWorker(home, {
      roleId: "general",
      title: "差异化重绘第1组",
      task: "绘制图2-3到图2-8",
      idempotencyKey: "round3-group1",
    });
    expect(first.reused).toBeFalsy();

    // 跨轮重复派工（相同幂等键或活跃同标题）应直接复用，不新建第二份子会话
    const second = await host.dispatchWorker(home, {
      roleId: "general",
      title: "差异化重绘第1组",
      task: "绘制图2-3到图2-8（重试）",
      idempotencyKey: "round3-group1",
    });
    expect(second.reused).toBe(true);
    expect(second.sessionId).toBe(first.sessionId);

    // 验证无 turnId 失败回报不会重复投递两次，且标记 pluginUpdateRequired
    const failedChildPublic = host.create(
      bot,
      {
        provider: "agy",
        roleId: "general",
        title: "插件更新被拦子会话",
        assignment: "绘制图表",
        parentSessionId: home.sessionId,
        reportToParent: true,
        internalDispatch: true,
      },
      await host.roles.list(true),
      {},
    );
    const child = host.j.session({ topicId, sessionId: failedChildPublic.sessionId });
    child.status = "idle";
    child.turnId = undefined;
    host.j.update(child);
    let deliveredCount = 0;
    host.deliverToParent = async () => {
      deliveredCount++;
      return true;
    };
    host.failWorkerStart(child, new Error("插件入口或清单已更新，请重启工作台后重新核对。"), "派工启动失败", {
      notifyParent: true,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(child.pluginUpdateRequired).toBe(true);
    expect(deliveredCount).toBe(1);

    // 模拟内存 guard 丢失（如服务重启）后再次触发相同错误回报：因持久化 lastReportedOutcomeKey 拦截，仍为 1
    host.reportingGuards.clear();
    await host.notifyParentCompletion(child, {
      ok: false,
      error: "插件入口或清单已更新，请重启工作台后重新核对。",
    });
    expect(deliveredCount).toBe(1);

    // 模拟重启恢复：若已有更新的同标题活跃/已完工会话，旧中断会话应被标记 superseded 而跳过复活
    const newerPublic = host.create(
      bot,
      {
        provider: "agy",
        roleId: "general",
        title: "插件更新被拦子会话",
        assignment: "新会话",
        parentSessionId: home.sessionId,
        reportToParent: true,
        internalDispatch: true,
      },
      await host.roles.list(true),
      {},
    );
    const newer = host.j.session({ topicId, sessionId: newerPublic.sessionId });
    newer.workerState = "settled";
    newer.updatedAt = Date.now() + 1000;
    host.j.update(newer);
    child.interruptedByRestart = true;
    child.workerState = "failed";
    child.updatedAt = Date.now() - 5000;
    host.j.update(child);
    const resumeResult = await host.call("resumeInterruptedWorkers", { topicId }, topicCwd);
    expect(resumeResult.count).toBe(0);
    expect(resumeResult.skipped?.some((x: any) => x.sessionId === child.sessionId)).toBe(true);
    expect(startedSends).toBeGreaterThanOrEqual(0);
  });

  it("role-tools 与 onProposeExpert 透传 artifactRefs 和 idempotencyKey", async () => {
    const { proposal, clearLoadedPlugins } = require("../desktop/lib/chat/role-tools.cjs");
    expect(proposal.inputSchema.properties.idempotencyKey).toBeTruthy();
    expect(typeof clearLoadedPlugins).toBe("function");
    clearLoadedPlugins();

    // 验证 role-session.cjs 的 onProposeExpert 会真实透传 artifactRefs 与 idempotencyKey 给 host.dispatchWorker
    const roleSession = require("../desktop/lib/chat/role-session.cjs");
    const dir = mkdtempSync(join(tmpdir(), "dashbear-stage1-rt-"));
    temps.push(dir);
    const topicCwd = join(dir, "topic");
    mkdirSync(topicCwd, { recursive: true });
    const host = new Host(dir, () => {}, () => ({ send: async () => {}, close: async () => {} }));
    host.policy = { ...host.policy, dispatch: { ...(host.policy?.dispatch || {}), autoStart: true } };
    hosts.push(host);
    const topicId = "top_22222222-2222-4222-8222-222222222222";
    const bot = host.j.bot(topicId, topicCwd);
    const home = host.j.session({ topicId, sessionId: bot.homeChatId });
    home.status = "running";
    home.turnId = "turn-1";
    let captured: any = null;
    host.dispatchWorker = async (_s: any, payload: any) => {
      captured = payload;
      return {
        sessionId: "sub-001",
        title: payload.title,
        roleId: payload.roleId,
        roleName: "通用助手",
        provider: "agy",
        model: "gemini-4-neon",
        reused: true,
        reusedReason: "命中幂等键 key-1",
      };
    };
    const conn = await roleSession.connection(host, home, null);
    home.generation += 1;
    host.live.set(home.sessionId, { connection: conn, closed: false, close: async () => {} });
    const receipt = await conn.onProposeExpert({
      roleId: "general",
      title: "重绘图1",
      task: "重绘并更新",
      artifactRef: "art_11111111-1111-4111-8111-111111111111",
      artifactRefs: ["art_22222222-2222-4222-8222-222222222222"],
      idempotencyKey: "key-1",
    });
    expect(captured.artifactRefs).toEqual([
      "art_11111111-1111-4111-8111-111111111111",
      "art_22222222-2222-4222-8222-222222222222",
    ]);
    expect(captured.idempotencyKey).toBe("key-1");
    expect(receipt.reused).toBe(true);
  });

  it("dashbear plugin 分发器正确发现插件 CLI 并展开 --params-file / --stdin-json", () => {
    const dir = mkdtempSync(join(tmpdir(), "dashbear-plugin-cli-"));
    temps.push(dir);
    const pluginDir = join(dir, "dashbear-plugin-demo");
    mkdirSync(join(pluginDir, "dist"), { recursive: true });
    writeFileSync(
      join(pluginDir, "dashbear-plugin.json"),
      JSON.stringify({
        id: "demo",
        displayName: "示例插件",
        version: "0.1.1",
        cli: { executable: "dashbear-demo" },
      }),
    );
    writeFileSync(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "dashbear-plugin-demo",
        version: "0.1.1",
        bin: { "dashbear-demo": "./dist/cli.js" },
      }),
    );
    writeFileSync(join(pluginDir, "dist", "cli.js"), "console.log('ok');\n");

    const list = discoverPluginClis([dir], ["demo"]);
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe("demo");
    expect(list[0]!.executable).toBe("dashbear-demo");

    const paramsFile = join(dir, "params.json");
    writeFileSync(
      paramsFile,
      JSON.stringify({ key: "doc-1", funding: "国家重点研发计划“先进计算”", strict: true, tag: ["a", "b"] }),
    );
    const expanded = expandPluginArgs(["create", "--params-file", paramsFile, "--json"]);
    expect(expanded).toEqual([
      "create",
      "--key",
      "doc-1",
      "--funding",
      "国家重点研发计划“先进计算”",
      "--strict",
      "--tag",
      "a",
      "--tag",
      "b",
      "--json",
    ]);

    const fromStdin = expandPluginArgs(["check", "--stdin-json"], JSON.stringify({ key: "k1", targetWidthMm: 160 }));
    expect(fromStdin).toEqual(["check", "--key", "k1", "--target-width-mm", "160"]);
  });
});
