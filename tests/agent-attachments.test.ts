import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

interface TopicAgentsState {
  targetPath: string;
  exists: boolean;
  installed: boolean;
  inSync: boolean;
}

interface TopicAgentsResult extends TopicAgentsState {
  changed?: boolean;
  skipped?: boolean;
  reason?: string;
}

interface AttachmentsModule {
  BEGIN: string;
  END: string;
  defaultPolicyPath(): string;
  topicAgentsPath(workspaceRoot: string): string;
  getTopicAgentsState(workspaceRoot: string, options?: { topicId?: string }): Promise<TopicAgentsState>;
  ensureTopicAgentsBlock(
    workspaceRoot: string,
    options?: {
      commit?: { autoCommit: boolean; scope?: string };
      plugins?: readonly unknown[];
      pluginsSection?: string;
      pluginToolCount?: number;
      topicId?: string;
    },
  ): Promise<TopicAgentsResult>;
  removeTopicAgentsBlock(workspaceRoot: string): Promise<TopicAgentsResult>;
  removeTopicAgentsBlockSync(workspaceRoot: string): TopicAgentsResult;
}

const require = createRequire(import.meta.url);
const attachments = require("../shared/agent-attachments.cjs") as AttachmentsModule;
let tempRoot: string | undefined;

afterEach(async () => {
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

async function workspace(): Promise<string> {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-topic-agents-"));
  return tempRoot;
}

const CORE_TOOL_NAMES = [
  "research_get_topic", "research_list_topics", "research_create_run", "research_resume_run",
  "research_get_run", "research_list_runs", "research_get_guidance", "research_get_run_progress",
  "research_update_run_progress", "research_prepare_run_workspace", "research_release_run_workspace",
  "research_create_patch", "research_validate_patch", "research_apply_patch", "research_reverse_patch",
];

const PLUGIN_TOOL_NAMES = [
  "fake_get_guidance", "fake_probe", "fake_briefing",
];

describe("课题级 AGENTS.md 受管区块", () => {
  it("目标文件不存在时创建并写入受管标记", async () => {
    const root = await workspace();
    const before = await attachments.getTopicAgentsState(root);
    expect(before.exists).toBe(false);
    expect(before.installed).toBe(false);
    expect(before.inSync).toBe(false);
    expect(before.targetPath).toBe(path.join(root, "AGENTS.md"));

    const result = await attachments.ensureTopicAgentsBlock(root);
    expect(result.changed).toBe(true);
    expect(result.skipped).toBeFalsy();

    const content = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(content).toContain("<!-- DASHBEAR:AGENTS:BEGIN version=1 -->");
    expect(content).toContain("<!-- DASHBEAR:AGENTS:END -->");
    expect(content).toContain("DashBear 协作入口");
    expect(content).toContain("本次会话的角色入口");
    expect(content).toContain("所有关联 Run 均可直接工作");
    expect(content).toContain("其他位置建议使用 Patch");
    expect(content).toContain("外部客户端");

    const after = await attachments.getTopicAgentsState(root);
    expect(after.exists).toBe(true);
    expect(after.installed).toBe(true);
    expect(after.inSync).toBe(true);
  });

  it("注入时保留用户内容并生成 .dashbear-backup", async () => {
    const root = await workspace();
    const target = path.join(root, "AGENTS.md");
    await fs.writeFile(target, "# My rules\n\nKeep this line.\n", "utf8");

    const result = await attachments.ensureTopicAgentsBlock(root);
    expect(result.changed).toBe(true);

    const content = await fs.readFile(target, "utf8");
    expect(content).toContain("# My rules");
    expect(content).toContain("Keep this line.");
    expect(content).toContain("<!-- DASHBEAR:AGENTS:BEGIN version=1 -->");
    expect(await fs.readFile(`${target}.dashbear-backup`, "utf8")).toBe("# My rules\n\nKeep this line.\n");
  });

  it("重复注入幂等：文件不变也不重建备份", async () => {
    const root = await workspace();
    const target = path.join(root, "AGENTS.md");
    await fs.writeFile(target, "# My rules\n", "utf8");
    await attachments.ensureTopicAgentsBlock(root);
    const first = await fs.readFile(target, "utf8");

    // 删除备份后再注入一次：内容没有变化就不应重建备份。
    await fs.rm(`${target}.dashbear-backup`, { force: true });
    const second = await attachments.ensureTopicAgentsBlock(root);
    expect(second.changed).toBe(false);
    expect(await fs.readFile(target, "utf8")).toBe(first);
    await expect(fs.access(`${target}.dashbear-backup`)).rejects.toThrow();
  });

  it("移除时只移除受管区块并保留用户内容", async () => {
    const root = await workspace();
    const target = path.join(root, "AGENTS.md");
    await fs.writeFile(target, "# My rules\n\nKeep this line.\n", "utf8");
    await attachments.ensureTopicAgentsBlock(root);

    const removed = await attachments.removeTopicAgentsBlock(root);
    expect(removed.changed).toBe(true);

    const content = await fs.readFile(target, "utf8");
    expect(content).toContain("# My rules");
    expect(content).toContain("Keep this line.");
    expect(content).not.toContain("DASHBEAR:AGENTS:BEGIN");
    expect(content).not.toContain("DASHBEAR:AGENTS:END");
    expect((await attachments.getTopicAgentsState(root)).installed).toBe(false);
  });

  it("提供同步移除版本供删除与归档路径使用", async () => {
    const root = await workspace();
    const target = path.join(root, "AGENTS.md");
    await fs.writeFile(target, "# My rules\n", "utf8");
    await attachments.ensureTopicAgentsBlock(root);

    const removed = attachments.removeTopicAgentsBlockSync(root);
    expect(removed.changed).toBe(true);
    const content = await fs.readFile(target, "utf8");
    expect(content).toContain("# My rules");
    expect(content).not.toContain("DASHBEAR:AGENTS:BEGIN");
  });

  it("拒绝覆盖符号链接或非普通文件", async () => {
    const root = await workspace();
    const target = path.join(root, "AGENTS.md");
    const outside = path.join(root, "outside.md");
    await fs.writeFile(outside, "outside content\n", "utf8");
    let symbolicLink = false;
    try {
      await fs.symlink(outside, target, "file");
      symbolicLink = true;
    } catch {
      // 未开启开发者模式时无法创建符号链接，改用目录覆盖同一个守卫分支。
      await fs.mkdir(target, { recursive: true });
    }

    const result = await attachments.ensureTopicAgentsBlock(root);
    expect(result.skipped).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.reason).toBe(symbolicLink ? "symbolic-link" : "not-a-regular-file");
    if (symbolicLink) {
      expect(await fs.readFile(outside, "utf8")).toBe("outside content\n");
      expect(await fs.readlink(target)).toBe(outside);
    } else {
      expect((await fs.stat(target)).isDirectory()).toBe(true);
    }
  });

  it("策略只暴露能力入口，不含课题认证与客户端专属提示", async () => {
    const root = await workspace();
    await attachments.ensureTopicAgentsBlock(root);
    const content = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");

    expect(content).toContain("research_get_guidance(");
    expect(content).toContain('category="bootstrap"');
    expect(content).toContain("没有角色分配");
    expect(content).toContain("首次实质工作前");
    expect(content).toContain("上下文失效");
    expect(content).toContain("必须先调用一次");
    expect(content).toContain("已有有效指导时复用");
    expect(content).not.toMatch(/plugins\.paths|gent_usage_|dashbear-plugin\.json/);
    expect(content).toContain("用户约定");

    // 共享文件保留外部启动指引，工具由当前连接发现。
    expect(CORE_TOOL_NAMES).toHaveLength(15);
    for (const tool of CORE_TOOL_NAMES.filter(t => t!=="research_get_guidance")) expect(content).not.toContain(tool);
    expect(content).toContain("MCP 工具清单");
    expect(content).not.toContain("已挂载能力插件");
    expect(content).not.toContain("fake_probe");

    expect(content).not.toContain("仅限已注册课题");
    expect(content).not.toContain("未注册课题");
    expect(content).not.toContain(".dashbear/topic-auth.json");
    expect(content).not.toContain("Codex");
    expect(content).not.toContain("重启 Codex");
    expect(content).not.toContain("VPN");
  });

  it("挂载插件后默认共享入口逐字不变，避免其他角色被注入专业指导", async () => {
    const root = await workspace();
    await attachments.ensureTopicAgentsBlock(root);
    const before = await fs.readFile(path.join(root,"AGENTS.md"),"utf8");
    await attachments.ensureTopicAgentsBlock(root, {
      plugins: [
        {
          id: "fake",
          displayName: "测试插件",
          standaloneName: "Fake",
          layer1: {
            title: "测试插件（Fake）",
            coverage: "假插件覆盖范围描述。",
            triggerScenarios: ["假插件触发场景"],
            assetLocation: "`<课题工作区>/fake/`",
            bootstrapTool: 'fake_get_guidance(category="bootstrap")',
            tools: PLUGIN_TOOL_NAMES,
          },
        },
      ],
    });
    const content = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(content).toBe(before);
    expect(content).toContain("对应插件的启动指导");
    for (const tool of PLUGIN_TOOL_NAMES) expect(content).not.toContain(tool);
  });

  it("不再注入提交约定状态小节，即使调用方仍传入 commit 选项", async () => {
    const root = await workspace();
    await attachments.ensureTopicAgentsBlock(root, { commit: { autoCommit: true, scope: "topic" } });
    const enabled = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(enabled).not.toContain("自动提交：");
    expect(enabled).not.toContain("当前课题的提交约定");
    expect(enabled).toContain("<!-- DASHBEAR:AGENTS:BEGIN version=1 -->");

    // 已有旧区块带提交约定时，再次同步会把它移除。
    const stale = enabled.replace("<!-- DASHBEAR:AGENTS:END -->", "## 5. 当前课题的提交约定\n\n- 自动提交：已开启（课题级记录）\n\n<!-- DASHBEAR:AGENTS:END -->");
    await fs.writeFile(path.join(root, "AGENTS.md"), stale, "utf8");
    const cleaned = await attachments.ensureTopicAgentsBlock(root);
    expect(cleaned.changed).toBe(true);
    const plain = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(plain).not.toContain("自动提交：");
    expect(plain).not.toContain("当前课题的提交约定");
  });

  it("传入 topicId 时将主干 bootstrap 调用渲染为带 topicId 的模板，缺省时回退无参调用", async () => {
    const root = await workspace();
    const topicId = "top_11111111-2222-4333-8444-555555555555";
    await attachments.ensureTopicAgentsBlock(root, { topicId });
    const withTopic = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(withTopic).toContain(`research_get_guidance(category="bootstrap", topicId="${topicId}")`);
    expect(withTopic).not.toContain("{{BOOTSTRAP_CALL}}");
    expect((await attachments.getTopicAgentsState(root, { topicId })).inSync).toBe(true);

    await attachments.ensureTopicAgentsBlock(root);
    const withoutTopic = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(withoutTopic).toContain('research_get_guidance(category="bootstrap")');
    expect(withoutTopic).not.toContain(topicId);
    expect(withoutTopic).not.toContain("{{BOOTSTRAP_CALL}}");
  });
});
