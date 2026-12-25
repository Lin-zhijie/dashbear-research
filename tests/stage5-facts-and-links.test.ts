import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditMarkdownReport, loadTopicFacts } from "../src/cli/facts-audit.js";

const temps: string[] = [];

afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Stage 5 课题真值账本（.dashbear/facts.json）与报告裸链接核验", () => {
  it("识别裸 URL 与裸 DOI，同时放行合法 Markdown 链接与代码块，并核验 facts.json 禁词与占位符", () => {
    const dir = mkdtempSync(join(tmpdir(), "dashbear-facts-"));
    temps.push(dir);
    mkdirSync(join(dir, ".dashbear"), { recursive: true });
    writeFileSync(
      join(dir, ".dashbear", "facts.json"),
      JSON.stringify({
        schemaVersion: 1,
        canonicalTerms: { "旧简称": "800G 高速 RDMA 互连" },
        forbiddenTerms: ["旧简称", "SIGCOMM 2026（未发表误写）"],
        numericAnchors: { linkSpeedGbps: 800, tailLatencyNs: 450 },
        placeholders: ["TBD_METRIC"],
      }),
    );

    const facts = loadTopicFacts(dir);
    expect(facts?.forbiddenTerms).toContain("旧简称");

    const report = [
      "# 调研报告",
      "",
      "合法链接不报错：[FlowTurbo](https://arxiv.org/abs/2501.00001) 与 [DOI:10.1145/1234567](https://doi.org/10.1145/1234567)。",
      "裸链接要拦截：详见 https://example.com/paper.pdf 以及 DOI 10.1145/9876543。",
      "口径问题：本文沿用 旧简称 并包含 TBD_METRIC 占位。",
      "```",
      "https://code-block-ignored.example.com/test",
      "```",
    ].join("\n");

    const res = auditMarkdownReport(report, facts);
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.kind === "bare-url" && i.match.includes("example.com/paper.pdf"))).toBe(true);
    expect(res.issues.some((i) => i.kind === "bare-doi" && i.match === "10.1145/9876543")).toBe(true);
    expect(res.issues.some((i) => i.kind === "fact-forbidden-term" && i.match === "旧简称")).toBe(true);
    expect(res.issues.some((i) => i.kind === "fact-unresolved-placeholder" && i.match === "TBD_METRIC")).toBe(true);
    expect(res.issues.some((i) => i.match.includes("code-block-ignored"))).toBe(false);
  });
});
