import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { renderPluginLayer1Section } from "@dashbear/plugin-sdk";
import { L1Service, activeTopics } from "../src/application/agent-attachment-sync.js";
import type { PluginHost } from "../src/application/plugin-host.js";
import { ensureTopicAuthFile } from "../src/application/topic-auth-service.js";
import type { TopicRecord } from "../src/domain/types.js";
import type { L1Preview, L1Scan, L1Segment } from "../desktop/renderer-src/types.js";

const shared = createRequire(import.meta.url)("../shared/agent-attachments.cjs");
const policy = "# 🐻 {{BOOTSTRAP_CALL}} · {{TOTAL_TOOLS}}\n\n<!-- DASHBEAR:PLUGINS -->\n\n尾段";
const plugins = ["demo", "second"].map(id => ({ id, displayName: id, standaloneName: id, version: "1",
  description: id, workspaceDir: id, uiIcon: id, standaloneCommand: id, layer1: {
  title: "同名标题", coverage: id, assetLocation: id, tools: [id + "_tool"], bootstrapTool: id + "_bootstrap",
} }));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "l1-"));
  roots.push(root);
  const topic = { id: "top_" + randomUUID(), title: "本地测试", status: "active",
    workspaceRoot: root, workspaceKey: root.toLowerCase() } as TopicRecord;
  ensureTopicAuthFile(topic);
  const config = mkdtempSync(path.join(os.tmpdir(), "l1-policy-"));
  roots.push(config);
  const policyPath = path.join(config, "policy.md");
  writeFileSync(policyPath, policy);
  const host = { enabledManifests: () => plugins, pendingRestart: () => [], discoveryDiagnostics: () => [] } as unknown as PluginHost;
  const service = new L1Service({ listTopics: () => ({ items: [topic] }), getTopic: () => topic }, host, policyPath);
  const scan = async () => await service.execute({ action: "inspect" }) as L1Scan;
  const preview = async () => await service.execute({ action: "preview", topicId: topic.id }) as L1Preview;
  const sync = async (sourceVersion: string, options = {}) =>
    (await service.execute({ action: "sync", scope: "outdated", sourceVersion, ...options }) as L1Scan).topics[0]!;
  return { root, topic, policyPath, file: path.join(root, "AGENTS.md"), service, scan, preview, sync };
}

it.each([0, 1, 2])("插件数 %i，标记、间隔、行号与偏移完整，SDK 同源", count => {
  const selected = plugins.slice(0, count);
  const { renderedText, segments } = shared.buildManagedDocument({ policy, plugins: selected, newline: "\r\n" });
  expect(segments.map((s: L1Segment) => s.content).join("")).toBe(renderedText);
  expect(renderedText).not.toContain("topicId=");
  expect(renderedText).not.toContain("DASHBEAR:PLUGINS");
  expect(new Set(segments.map((s: L1Segment) => s.id)).size).toBe(segments.length);
  for (const s of segments) {
    expect(renderedText.slice(s.startOffset, s.endOffset)).toBe(s.content);
    expect(renderedText.slice(0, s.startOffset).split("\n").length).toBe(s.startLine);
    expect(renderedText.slice(0, s.endOffset - 1).split("\n").length).toBe(s.endLine);
  }
  if (count) expect(renderedText.replaceAll("\r\n", "\n")).toContain(renderPluginLayer1Section(selected));
  expect(segments.filter((s: L1Segment) => s.kind === "plugin")).toHaveLength(count);
});

it("按 active、100、items 和游标完整读取 201 个课题", () => {
  const all = Array.from({ length: 201 }, (_, i) => ({ id: String(i) } as TopicRecord));
  const pages = vi.fn((_caller, { status, limit, cursor }) => {
    expect([status, limit]).toEqual(["active", 100]);
    const i = Number(cursor ?? 0);
    return { items: all.slice(i, i + limit), ...(i + limit < all.length ? { nextCursor: String(i + limit) } : {}) };
  });
  expect(activeTopics({ listTopics: pages, getTopic: vi.fn() })).toEqual(all);
  expect(pages).toHaveBeenCalledTimes(3);
});

it("预览、手动同步、编辑器与实读逐字相同，保留两侧 BOM、混合换行和空白，重复同步不落盘", async () => {
  const { topic, file, service, scan, preview, sync } = fixture();
  const prefix = "\uFEFF abc  \n\r\n", suffix = "\r\n\n  ## 约定  \n\n  ";
  writeFileSync(file, prefix + shared.BEGIN + "\n旧\n" + shared.END + suffix);
  const before = await scan();
  expect(before.topics[0]?.status).toBe("outdated");
  const expected = (await preview()).document.renderedText;
  expect(expected).toContain(topic.id);
  expect((await sync(before.sourceVersion)).outcome).toBe("changed");
  const after = readFileSync(file, "utf8");
  expect(after).toBe(prefix + expected + suffix);
  expect((await preview()).actual).toBe(expected);
  const edited = await service.execute({ action: "read", topicId: topic.id });
  if (!("managedBlock" in edited)) throw Error("课题编辑器缺少受管原文");
  expect(edited.managedBlock).toBe(expected);
  const mtime = statSync(file).mtimeMs;
  expect((await sync(before.sourceVersion)).outcome).toBe("unchanged");
  expect(statSync(file).mtimeMs).toBe(mtime);
  await service.execute({ action: "save", topicId: topic.id, userContent: edited.userContent + "新约定", expectedHash: edited.hash });
  expect(readFileSync(file, "utf8")).toBe(after + "新约定");
});

it("缺文件和缺块需显式补注，目录失效不可创建", async () => {
  const { topic, file, sync, scan, root } = fixture();
  const { sourceVersion, topics } = await scan();
  expect(topics[0]?.canCreate).toBe(true);
  expect((await sync(sourceVersion)).outcome).toBe("skipped");
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, "\uFEFF规则  \n  ");
  const row = (await scan()).topics[0]!;
  expect(row.status).toBe("missing_block");
  expect((await sync(sourceVersion, { scope: "install", topicId: topic.id, expectedHash: row.hash })).outcome).toBe("changed");
  expect(readFileSync(file, "utf8")).toMatch(/^\uFEFF[\s\S]*\n规则  \n  $/);
  rmSync(root, { recursive: true });
  expect((await scan()).topics[0]).toMatchObject({ status: "unreadable_or_missing", reason: expect.any(String) });
  expect(existsSync(root)).toBe(false);
});

it.each([shared.BEGIN, shared.END, shared.END + "\n" + shared.BEGIN,
  [shared.BEGIN, shared.END, shared.BEGIN, shared.END].join("\n"), "<!-- DASHBEAR:AGENTS:BEGIN -->"])(
  "破损或重复标记保留原件 %s", async raw => {
    const { file, scan, sync } = fixture();
    writeFileSync(file, raw);
    const { topics, sourceVersion } = await scan();
    expect(topics[0]?.status).toBe("marker_invalid");
    expect((await sync(sourceVersion)).outcome).toBe("skipped");
    expect(readFileSync(file, "utf8")).toBe(raw);
  });

it("串行竞争保存只有一个成功，拒绝过期模板、撤销身份和写前外部修改", async () => {
  const { root, service, file, scan, sync, topic, policyPath } = fixture();
  const { sourceVersion } = await scan();
  const results = await Promise.allSettled(["甲", "乙"].map(userContent =>
    service.execute({ action: "save", topicId: topic.id, userContent, expectedHash: null })));
  expect(results.map(x => x.status).sort()).toEqual(["fulfilled", "rejected"]);
  writeFileSync(policyPath, policy + "改动");
  await expect(sync(sourceVersion)).rejects.toThrow("来源已变化");
  await expect(shared.ensureTopicAgentsBlock(root, {
    policy, guard: () => writeFileSync(file, "外部保存"),
  })).rejects.toThrow("已在其他位置修改");
  expect(readFileSync(file, "utf8")).toBe("外部保存");
  topic.status = "archived";
  expect((await scan()).topics[0]?.reason).toContain("认证");
  rmSync(policyPath);
  await expect(scan()).rejects.toThrow("ENOENT");
});

it("登记与模板有效更新自动同步，插件与主干共享段落，二次调度不改文件", async () => {
  const { topic, service, file, policyPath } = fixture();
  service.start();
  try {
    service.schedule(topic.id);
    await vi.waitFor(() => expect(readFileSync(file, "utf8")).toContain(topic.id), { timeout: 4000 });
    writeFileSync(policyPath, policy + "有效变化");
    await vi.waitFor(() => expect(readFileSync(file, "utf8")).toContain("有效变化"), { timeout: 5000 });
    const mtime = statSync(file).mtimeMs;
    service.schedule();
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(statSync(file).mtimeMs).toBe(mtime);
  } finally { await service.stop(); }
});
