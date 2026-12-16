import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { withOperations, connectTestClient, startTestKernel, structuredContent, TOKEN_A, TOKEN_UI } from "../helpers.js";

const execFileAsync = promisify(execFile);

interface WireRecord {
  sequence: number;
  at: string;
  method: string;
  url: string;
  requestBody: string;
  status: number;
  responseBody: string;
}

interface ReadmeInfo {
  path: string;
  scope: "workspace" | "project-config" | "run-type" | "run" | "run-directory";
  requiredForApply: boolean;
  requiredSections: string[];
  assets: Array<{ name: string; type: "file" | "directory"; linkPaths: string[] }>;
  missingAssets: string[];
  status: string;
}

async function completeReadmes(readmes: ReadmeInfo[]): Promise<void> {
  for (const readme of readmes) {
    const assetRows = readme.assets.length === 0
      ? "当前无一级资产。"
      : [
          "| 资产 | 用途 |",
          "|---|---|",
          ...readme.assets.map(asset =>
            `| [${asset.name}](${encodeURI(asset.linkPaths[0]!)}) | 已登记实际资产。 |`),
        ].join("\n");
    const content = readme.scope === "run"
      ? [
          "# 验收 Run",
          "",
          "## 目标",
          "",
          "验证改动引导、候选 worktree、patch 和归档。",
          "",
          "## 范围",
          "",
          "包括源码修改、新文件、patch 验证和应用。",
          "",
          "## 结果",
          "",
          "所有自动化断言通过，patch 已正式应用并完成归档。",
          "",
          "## 一级资产",
          "",
          assetRows,
          "",
        ].join("\n")
      : [
          `# ${readme.scope}`,
          "",
          "## 内容",
          "",
          "本目录由 Agent 根据本次验收 Run 的实际资产填写。",
          "",
          "## 一级资产",
          "",
          assetRows,
          "",
        ].join("\n");
    await fs.writeFile(readme.path, content, "utf8");
  }
}

const evidenceDir = process.env.DASHBEAR_ACCEPTANCE_EVIDENCE_DIR
  ? path.resolve(process.env.DASHBEAR_ACCEPTANCE_EVIDENCE_DIR)
  : path.join(os.tmpdir(), "dashbear-run-patch-acceptance");
await fs.mkdir(evidenceDir, { recursive: true });

const kernel = await startTestKernel();
const wireRecords: WireRecord[] = [];
let sequence = 0;

function bodyText(body: BodyInit | null | undefined): string {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return body === null || body === undefined ? "" : "[streamed body]";
}

const wireFetch = async (
  input: URL | Request | string,
  init?: RequestInit,
): Promise<Response> => {
  const response = await fetch(input, init);
  const clone = response.clone();
  wireRecords.push({
    sequence: ++sequence,
    at: new Date().toISOString(),
    method: init?.method ?? (input instanceof Request ? input.method : "GET"),
    url: String(input instanceof Request ? input.url : input),
    requestBody: bodyText(init?.body),
    status: response.status,
    responseBody: await clone.text(),
  });
  return response;
};

await fs.mkdir(path.join(kernel.workspaceA, "src"), { recursive: true });
await fs.writeFile(path.join(kernel.workspaceA, ".gitignore"), "runs/**/tmp/\n", "utf8");
await fs.writeFile(path.join(kernel.workspaceA, "README.md"), "# Acceptance\n", "utf8");
await fs.writeFile(path.join(kernel.workspaceA, "src", "example.txt"), "before\n", "utf8");
for (const args of [
  ["init"],
  ["config", "user.email", "acceptance@example.com"],
  ["config", "user.name", "DashBear Acceptance"],
  ["add", "--", ".gitignore", "README.md", "src/example.txt"],
  ["commit", "-m", "initial"],
]) {
  await execFileAsync("git", args, { cwd: kernel.workspaceA, windowsHide: true });
}

const sdkClient = new Client(
  { name: "dashbear-run-patch-acceptance", version: "0.2.0" },
  { versionNegotiation: { mode: { pin: "2026-07-28" } } },
);
const transport = new StreamableHTTPClientTransport(new URL(kernel.running.endpoint), {
  authProvider: { token: async () => TOKEN_A },
  fetch: wireFetch,
});
await sdkClient.connect(transport);
const client = withOperations(sdkClient, kernel.running.endpoint, TOKEN_A);

try {
  const listedTools = await client.listTools();
  const topic = structuredContent<{ topic: { id: string } }>(await client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "Run Patch 验收",
      goal: "验证 Run、改动引导和 patch 链路",
      workspaceRoot: kernel.workspaceA,
      preferences: {},
      idempotencyKey: "acceptance-run-topic-0001",
    },
  }));

  const daily = structuredContent<{
    run: { id: string; directoryPath: string };
    reused: boolean;
    workflowGuidance: {
      runTypeChoice: { hint: string; daily: string };
      patchFirst: { hint: string; exceptions: string[] };
      lightPatch: { hint: string; createPatch: { arguments: { source: string } } };
      dailyReport: string;
    };
  }>(await client.invoke({
    name: "research_create_run",
    arguments: {
      topicId: topic.topic.id,
      runType: "daily",
      title: "验收日常整理",
      goal: "验证 daily 复用",
      workspaceMode: "none",
      idempotencyKey: "acceptance-daily-0001",
      acceptance: ["同一日期和 bucket 复用同一个 daily Run"],
    },
  }));
  const dailyAgain = structuredContent<{ run: { id: string }; reused: boolean }>(
    await client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.topic.id,
        runType: "daily",
        title: "验收日常整理二",
        goal: "继续验证 daily 复用",
        workspaceMode: "none",
        idempotencyKey: "acceptance-daily-0002",
        acceptance: ["继续使用同一 daily Run"],
      },
    }),
  );

  const change = structuredContent<{
    run: { id: string; version: number; directoryPath: string };
    workspace: { workspacePath: string; baseCommit: string };
    readmes: ReadmeInfo[];
  }>(await client.invoke({
    name: "research_create_run",
    arguments: {
      topicId: topic.topic.id,
      runType: "change",
      title: "验收源码变更",
      goal: "验证候选 worktree 和 patch",
      workspaceMode: "isolated",
      idempotencyKey: "acceptance-change-0001",
      deliveryKey: "acceptance-change",
      acceptance: ["候选 patch 可验证、应用、撤销并归档"],
    },
  }));
  const eagerDirectories = await Promise.all(
    ["docs", "inputs", "evidence", "artifacts", "patches"].map(async directory => ({
      directory,
      exists: await fs.stat(path.join(change.run.directoryPath, directory))
        .then(() => true, () => false),
    })),
  );
  await fs.writeFile(path.join(change.workspace.workspacePath, "src", "example.txt"), "after\n", "utf8");
  await fs.writeFile(path.join(change.workspace.workspacePath, "src", "new.txt"), "new\n", "utf8");
  const patch = structuredContent<{
    patch: { id: string; status: string; affectedPaths: string[]; patchPath: string };
    validation: { valid: boolean };
  }>(await client.invoke({
    name: "research_create_patch",
    arguments: {
      runId: change.run.id,
      expectedVersion: change.run.version,
      title: "验收源码 patch",
      slug: "acceptance-source",
      source: "candidate",
      includePaths: ["src"],
      validateAfterCreate: true,
      // 本验收随后要显式释放工作区并核对保全快照，因此不让 patch 生成后自动释放。
      releaseWorkspaceAfterCreate: false,
    },
  }));
  const pendingReadmes = structuredContent<{ readmes: ReadmeInfo[] }>(
    await client.invoke({
      name: "research_get_run",
      arguments: { runId: change.run.id },
    }),
  );
  // README 与一级资产不完整不再阻止正式应用：缺失只作为体检事实返回。
  const earlyApply = await client.invoke({
    name: "research_apply_patch",
    arguments: { runId: change.run.id, patchId: patch.patch.id },
  });
  const appliedContents = await fs.readFile(
    path.join(kernel.workspaceA, "src", "example.txt"),
    "utf8",
  );
  // 应用之后补齐 README：收口前仍然要留下下一位 Agent 可读的一级资产索引。
  await completeReadmes(pendingReadmes.readmes);
  await client.invoke({
    name: "research_reverse_patch",
    arguments: { runId: change.run.id, patchId: patch.patch.id },
  });
  const reversedContents = await fs.readFile(
    path.join(kernel.workspaceA, "src", "example.txt"),
    "utf8",
  );
  await client.invoke({
    name: "research_apply_patch",
    arguments: { runId: change.run.id, patchId: patch.patch.id },
  });
  const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
  const beforeClose = structuredContent<{ run: { version: number } }>(
    await ui.invoke({ name: "research_get_run", arguments: { runId: change.run.id } }),
  );
  // research_update_run 只返回精简回执；完整 Run 用 research_get_run 读取。
  const updated = structuredContent<{ receipt: { version: number; status: string; disposition: string } }>(
    await ui.invoke({
      name: "research_update_run",
      arguments: {
        runId: change.run.id,
        expectedVersion: beforeClose.run.version,
        patch: {
          disposition: "adopted",
        },
      },
    }),
  );
  const released = structuredContent<{
    run: { version: number; candidateStatus: string };
    release: { affectedPaths: string[]; manifestPath: string };
  }>(await ui.invoke({
    name: "research_release_run_workspace",
    arguments: {
      runId: change.run.id,
      expectedVersion: updated.receipt.version,
      reason: "验收归档前释放候选工作区并保存保全快照",
    },
  }));
  const archived = structuredContent<{
    archivePath: string;
    category: string;
    tmpCleaned: boolean;
    deletedEphemeral: Array<{ path: string; type: string }>;
    inventory: Array<{ path: string }>;
  }>(await ui.invoke({
    name: "research_archive_run",
    arguments: {
      runId: change.run.id,
      expectedVersion: released.run.version,
      category: "adopted",
      summary: "验证 patch 应用、反向和归档",
    },
  }));
  await ui.close();

  const tmpExists = await fs.stat(path.join(archived.archivePath, "tmp"))
    .then(() => true, () => false);
  const assertions = [
    ["发现 15 个主干 MCP 工具", listedTools.tools.length === 15],
    ["返回体给出改动引导", daily.workflowGuidance.runTypeChoice.hint.length > 0
      && daily.workflowGuidance.patchFirst.exceptions.length > 0
      && daily.workflowGuidance.lightPatch.createPatch.arguments.source === "official-dirty"
      && daily.workflowGuidance.dailyReport.length > 0],
    ["daily 复用同一 Run", daily.run.id === dailyAgain.run.id && dailyAgain.reused],
    ["Change Run 不在创建时铺开全部目录", eagerDirectories.every(item => !item.exists)],
    ["change 创建候选 worktree", change.workspace.workspacePath.includes("candidate-worktree")],
    ["patch 包含新文件", patch.patch.affectedPaths.includes("src/new.txt")],
    ["patch 创建后验证通过", patch.patch.status === "validated" && patch.validation.valid],
    ["README 未完成不再阻止正式应用", earlyApply.isError !== true
      && pendingReadmes.readmes.some(readme => readme.status !== "complete")],
    ["只校验实际使用的目录 README", pendingReadmes.readmes.length >= 4],
    ["patch 已应用到正式工作区", appliedContents.trim() === "after"],
    ["patch 可反向撤销", reversedContents.trim() === "before"],
    ["Run 保持 active 并更新处置结论", updated.receipt.status === "active" && updated.receipt.disposition === "adopted"],
    ["候选工作区释放前保存完整快照", released.run.candidateStatus === "none"
      && released.release.affectedPaths.includes("src/new.txt")],
    ["adopted 归档成功", archived.category === "adopted"],
    ["归档清理 tmp", archived.tmpCleaned && !tmpExists],
    ["归档记录清空 tmp 的内容", archived.deletedEphemeral.some(item =>
      item.path === "tmp" && item.type === "directory")],
    ["归档包含 patch", archived.inventory.some(item =>
      item.path === "patches/0001-acceptance-source.patch")],
    ["每次 MCP 调用有内部轨迹", kernel.traceSink.records.every(record => record.steps.length > 0)],
  ] as const;

  await fs.writeFile(
    path.join(evidenceDir, "mcp-wire.ndjson"),
    `${wireRecords.map(record => JSON.stringify(record)).join("\n")}\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(evidenceDir, "application-trace.ndjson"),
    `${kernel.traceSink.records.map(record => JSON.stringify(record)).join("\n")}\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(evidenceDir, "acceptance-summary.md"),
    [
      "# Run、改动引导与 Patch MCP 验收",
      "",
      `执行时间：${new Date().toISOString()}`,
      "",
      "## 断言",
      "",
      ...assertions.map(([name, result]) => `- ${name}：${String(result)}`),
      "",
      "## 轨迹",
      "",
      `- MCP wire：${wireRecords.length} 条`,
      `- application trace：${kernel.traceSink.records.length} 条`,
      "",
    ].join("\n"),
    "utf8",
  );
  console.log(JSON.stringify({ assertions }, null, 2));
  if (assertions.some(([, result]) => !result)) process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
  await kernel.close();
}
