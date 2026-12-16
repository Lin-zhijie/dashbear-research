import { ResearchError } from "../errors/research-error.js";

/**
 * 工作区相对路径规范化：统一为正斜杠、去掉前导 "./"，并拒绝逃逸与空段。
 * patch 的包含/排除范围、仓库锁路径都依赖同一套规则。
 */
export function normalizeRelativePath(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:\//.test(normalized) ||
    normalized.split("/").some(segment => segment === ".." || segment.length === 0)
  ) {
    throw new ResearchError(
      "VALIDATION_ERROR",
      "Paths must be non-empty relative paths without '..' segments",
      { path: value },
    );
  }
  return normalized;
}
