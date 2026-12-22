import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  blocksClose,
  extractRelativeMarkdownTargets,
  isAdvisoryReadme,
  ReadmeService,
} from "../src/application/readme-service.js";
import { createRunScaffold } from "../src/application/run-files.js";
import type { RunRecord } from "../src/domain/run.js";
import type { TopicRecord } from "../src/domain/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function createFixture() {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-readme-narrative-"));
  tempDirs.push(workspaceRoot);
  const runDir = path.join(workspaceRoot, "runs", "explore", "2026-12-19-01-demo");
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(path.join(runDir, "contract.json"), "{}\n", "utf8");
  await fs.writeFile(path.join(runDir, "run.json"), "{}\n", "utf8");

  const topic: TopicRecord = {
    id: "top_00000000-0000-4000-8000-000000000001",
    title: "测试课题",
    goal: "测试自由叙事 README 检查",
    workspaceRoot,
    workspaceKey: workspaceRoot.toLowerCase(),
    status: "active",
    version: 1,
    preferences: {},
    owner: { id: "agent-a", kind: "external-agent" },
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
  const run: RunRecord = {
    id: "run_00000000-0000-4000-8000-000000000001",
    topicId: topic.id,
    runType: "explore",
    status: "active",
    title: "自由叙事演示",
    goal: "验证 3 条客观事实检查",
    slug: "demo",
    categories: ["experiment-study"],
    tags: [],
    directoryPath: runDir,
    relativeDirectory: "runs/explore/2026-12-19-01-demo",
    sequenceNumber: 1,
    runDate: "2026-12-19",
    version: 1,
    owner: { id: "agent-a", kind: "external-agent" },
    candidateStatus: "none",
    disposition: "undecided",
    acceptance: [],
    nonGoals: [],
    lastActivityAt: "2026-12-19T00:00:00.000Z",
    legacy: false,
    favorite: false,
    keepOpen: false,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
  return { workspaceRoot, runDir, topic, run };
}

describe("自由叙事 Run README 客观事实检查", () => {
  it("仅校验存在性、pending 标记与有效正文+无断链，不再要求固定标题或一级资产清单", async () => {
    const { runDir, topic, run } = await createFixture();
    const service = new ReadmeService();
    const readmePath = path.join(runDir, "README.md");

    // 1. 缺失 -> missing，missingAssets 始终为空，requiredSections 始终为空
    const missing = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(missing.status).toBe("missing");
    expect(missing.requiredSections).toEqual([]);
    expect(missing.missingAssets).toEqual([]);
    expect(blocksClose(missing)).toBe(true);

    // 2. 带 pending 标记或脚手架提示块 -> pending
    await fs.writeFile(readmePath, "# 自由叙事演示\n\n<!-- dashbear-readme:pending -->\n\n这是一段超过二十个字的占位说明内容。\n", "utf8");
    const pending = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(pending.status).toBe("pending");
    expect(pending.missingAssets).toEqual([]);

    await fs.writeFile(
      readmePath,
      "# 自由叙事演示\n\n> **给 AI 的汇报要求（写正式汇报时删掉本段与上面的 pending 标记）**\n\n一些内容。\n",
      "utf8",
    );
    const scaffoldPlaceholder = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(scaffoldPlaceholder.status).toBe("pending");

    // 3. 去掉标题与注释后不足 20 字 -> incomplete
    await fs.writeFile(readmePath, "# 一个非常非常长的一级标题本身不应算作正文内容\n\n<!-- 注释也不应计入字数长度 -->\n\n正文太短。\n", "utf8");
    const tooShort = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(tooShort.status).toBe("incomplete");
    expect(tooShort.missingAssets).toEqual([]);
    expect(tooShort.danglingAssets).toEqual([]);

    // 4. 自由叙事正文（无 ## 目标 / ## 范围 / ## 结果 / ## 一级资产）+ 有效链接 + 被忽略的外链/代码块 -> complete
    await fs.mkdir(path.join(runDir, "docs"), { recursive: true });
    await fs.writeFile(path.join(runDir, "docs", "专题 报告.md"), "# 专题\n", "utf8");
    await fs.writeFile(
      readmePath,
      [
        "# 自由叙事演示",
        "## 研究结果",
        "",
        "我们因为旧版检索召回偏低发起了本次调研，对比了 BM25 与向量重排两条路线，完整分析见 [专题报告](docs/%E4%B8%93%E9%A2%98%20%E6%8A%A5%E5%91%8A.md#核心结论 \"报告标题\") 与 [尖括号链接](<docs/专题 报告.md>)。",
        "",
        "外链与协议应被忽略：[网页](https://example.com/a)、[本地](http://localhost:3000)、[邮件](mailto:a@b.com)、[文件](file:///C:/tmp/x)、[Codex](codex://session/1)、[页内锚点](#自由叙事演示)。",
        "",
        "行内代码里的 `[假链接](docs/not-real-inline.md)` 也不应误报。",
        "",
        "```markdown",
        "围栏代码块里的 [假链接](docs/not-real-backtick.md) 不应误报。",
        "```",
        "",
        "~~~md",
        "波浪线围栏里的 [另一个假链接](evidence/missing.log) 也不应误报。",
        "~~~",
        "",
      ].join("\n"),
      "utf8",
    );
    const complete = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(complete.status).toBe("complete");
    expect(complete.requiredSections).toEqual([]);
    expect(complete.missingAssets).toEqual([]);
    expect(complete.danglingAssets).toEqual([]);
    expect(blocksClose(complete)).toBe(false);

    // 5. 正文里出现任何失效相对链接 -> incomplete 并准确报入 danglingAssets
    await fs.appendFile(readmePath, "\n补充一个已删除的 [失效文档](docs/deleted.md#L10) 和重复引用 [再引一次](docs/deleted.md)。\n", "utf8");
    const dangling = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(dangling.status).toBe("incomplete");
    expect(dangling.missingAssets).toEqual([]);
    expect(dangling.danglingAssets).toEqual(["docs/deleted.md"]);
  });

  it("不再为 docs/evidence/patches 等子目录要求或标记 run-directory README，同时保留父级索引 advisory 行为", async () => {
    const { runDir, topic, run } = await createFixture();
    const service = new ReadmeService();
    await fs.writeFile(
      path.join(runDir, "README.md"),
      "# 自由叙事演示\n\n本次调研整理了相关论文、日志与产物，全部文件均可直接通过右侧实时文件树浏览。\n",
      "utf8",
    );
    for (const sub of ["docs", "evidence", "patches", "inputs", "artifacts", "releases"]) {
      await fs.mkdir(path.join(runDir, sub), { recursive: true });
      await fs.writeFile(path.join(runDir, sub, "sample.txt"), "hello\n", "utf8");
    }

    const all = await service.inspectRun(topic, run);
    expect(all.some(item => item.scope === "run-directory")).toBe(false);
    const pending = await service.pendingForClose(topic, run);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.report).toMatchObject({ sectionCount: 0, linkedOutputs: 0 });
    expect(pending[0]?.report?.findings.join()).toContain("尚未链接");

    await fs.writeFile(path.join(runDir, "README.md"),
      "# 计划\n<!-- dashbear-readme:pending -->\n打算做一次实验。\n```md\n## 假结果\n[示例](docs/sample.txt)\n```");
    const draft = await service.inspectReport(topic, run);
    expect(draft).toMatchObject({ status: "pending", requiredForApply: false,
      report: { linkedOutputs: 0, sectionCount: 0, outputDirectories: ["artifacts", "docs", "evidence"] } });
    const page = await service.inspectRun(topic, run, new Map());
    expect(page.find(item => item.scope === "run")?.report).toBeUndefined();

    // 父级 runs/README.md 与 runs/explore/README.md 仍保留 advisory 行为，不阻塞收口
    const parents = all.filter(item => item.scope === "workspace" || item.scope === "run-type");
    expect(parents).toHaveLength(2);
    expect(parents.every(item => isAdvisoryReadme(item))).toBe(true);
    expect(parents.every(item => !blocksClose(item))).toBe(true);
  });

  it("extractRelativeMarkdownTargets 正确跳过围栏代码块、行内代码、外链与锚点", () => {
    const sample = [
      "[ok](docs/a.md) [anchored](./docs/b.md#sec) [`code-label`](evidence/run.log)",
      "[ext](https://a.test) [mail](mailto:x@y.z) [file](file:///a) [codex](codex://1) [hash](#top)",
      "`[inline-fake](nope1.md)`",
      "```ts",
      "[fence-fake](nope2.md)",
      "```",
      "~~~",
      "[tilde-fake](nope3.md)",
      "~~~",
    ].join("\n");
    expect(extractRelativeMarkdownTargets(sample)).toEqual([
      "docs/a.md",
      "docs/b.md",
      "evidence/run.log",
    ]);
  });

  it("createRunScaffold 在匹配自定义 run_scaffold 规则时写入用户自定义汇报提醒块并保持 pending 状态", async () => {
    const { runDir, topic, run } = await createFixture();
    await createRunScaffold({
      run,
      topic,
      workspaceMode: "none",
      acceptance: ["汇报清晰"],
      nonGoals: [],
      customHints: [
        { id: "l4_sc_1", title: "附复现命令", hint: "结尾必须附带可一键复现的测试命令" },
      ],
    });

    const content = await fs.readFile(path.join(runDir, "README.md"), "utf8");
    expect(content).toContain("> **用户自定义汇报提醒**：");
    expect(content).toContain("附复现命令");
    expect(content).toContain("一键复现的测试命令");

    const service = new ReadmeService();
    const inspected = (await service.inspectRun(topic, run)).find(item => item.scope === "run")!;
    expect(inspected.status).toBe("pending");
  });
});
