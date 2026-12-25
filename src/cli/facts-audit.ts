import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

export interface TopicFactsRegistry {
  schemaVersion?: number;
  canonicalTerms?: Record<string, string>;
  forbiddenTerms?: string[];
  numericAnchors?: Record<string, string | number>;
  citationCanonicalNames?: Record<string, string>;
  placeholders?: string[];
}

export interface MarkdownLinkIssue {
  line: number;
  kind: "bare-url" | "bare-doi" | "fact-forbidden-term" | "fact-unresolved-placeholder";
  match: string;
  message: string;
}

export function loadTopicFacts(workspaceRoot: string): TopicFactsRegistry | null {
  const filePath = path.join(path.resolve(workspaceRoot), ".dashbear", "facts.json");
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, "utf8");
  return JSON.parse(raw) as TopicFactsRegistry;
}

/**
 * 核查 Markdown 重大报告中的裸 URL / 裸 DOI（未转为可点击 Markdown 链接）以及 `.dashbear/facts.json` 跨台口径。
 */
export function auditMarkdownReport(
  markdown: string,
  facts?: TopicFactsRegistry | null,
): {
  ok: boolean;
  issueCount: number;
  issues: MarkdownLinkIssue[];
} {
  const issues: MarkdownLinkIssue[] = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    // 剔除行内代码和合法 Markdown 链接 [text](url) 后再检测裸链接
    const stripped = line
      .replace(/`[^`\n]+`/g, "")
      .replace(/\[[^\]]+\]\([^)]+\)/g, "")
      .replace(/<https?:\/\/[^>]+>/g, "");

    const urlRe = /\bhttps?:\/\/[^\s)>"'）》，。；]+/gi;
    let m: RegExpExecArray | null;
    while ((m = urlRe.exec(stripped)) !== null) {
      issues.push({
        line: i + 1,
        kind: "bare-url",
        match: m[0],
        message: `第 ${i + 1} 行存在裸 URL「${m[0]}」，重大报告应使用可点击 Markdown 链接 [标题](URL)。`,
      });
    }

    const doiRe = /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+\b/g;
    while ((m = doiRe.exec(stripped)) !== null) {
      issues.push({
        line: i + 1,
        kind: "bare-doi",
        match: m[0],
        message: `第 ${i + 1} 行存在裸 DOI「${m[0]}」，建议转为 [DOI:${m[0]}](https://doi.org/${m[0]})。`,
      });
    }

    if (facts?.forbiddenTerms?.length) {
      for (const term of facts.forbiddenTerms) {
        if (term && line.includes(term)) {
          issues.push({
            line: i + 1,
            kind: "fact-forbidden-term",
            match: term,
            message: `第 ${i + 1} 行命中课题事实账本禁词「${term}」。`,
          });
        }
      }
    }
    if (facts?.placeholders?.length) {
      for (const ph of facts.placeholders) {
        if (ph && line.includes(ph)) {
          issues.push({
            line: i + 1,
            kind: "fact-unresolved-placeholder",
            match: ph,
            message: `第 ${i + 1} 行含未替换占位符「${ph}」。`,
          });
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    issueCount: issues.length,
    issues,
  };
}
