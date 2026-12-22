import path from "node:path";
import { safeSlug } from "../infrastructure/filesystem.js";

// 跨端读取仍兼容旧的一位序号。只有当前内核能生成的完整目录名才自动去前缀。
export const DIRECTORY_DATE_SEQUENCE_REGEX = /^(\d{4}-\d{2}-\d{2})-(\d+)-/;

export function runDirectoryName(date: string, sequence: number, slug: string): string {
  return `${date}-${String(sequence).padStart(2, "0")}-${slug}`;
}

/** 只整理用于路径的片段。标题原文保留，日期范围、时间和不规范前缀不猜测。 */
export function runName(input: string, fallback: string) {
  const original = input.trim();
  let fragment = original;
  const warnings: string[] = [];
  while (true) {
    const match = DIRECTORY_DATE_SEQUENCE_REGEX.exec(fragment);
    if (!match) {
      if (/^\d{4}-\d{2}-\d{2}-\d+$/.test(fragment)) {
        warnings.push("日期和数字后没有目录片段，保留原文。可另给 slug。");
      }
      break;
    }
    const date = new Date(match[1]! + "T00:00:00Z");
    const sequence = Number(match[2]);
    const rest = fragment.slice(match[0].length);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]
        || !Number.isSafeInteger(sequence) || sequence < 1
        || runDirectoryName(match[1]!, sequence, rest) !== fragment
        || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(rest)
        || (/^\d+(?:-|$)/.test(rest) && !DIRECTORY_DATE_SEQUENCE_REGEX.test(rest))) {
      warnings.push(`“${original}”可能是日期标题，保留原文。可显式提供不带编号的 slug。`);
      break;
    }
    fragment = rest;
  }
  if (original !== fragment) warnings.push(`已识别目录前缀，日期与序号由内核分配，标题保持原文。`);
  return { fragment, slug: safeSlug(fragment, fallback), warnings };
}

export function runRelativeDirectory(type: string, date: string, sequence: number, slug: string) {
  return path.posix.join("runs", type, runDirectoryName(date, sequence, slug));
}
