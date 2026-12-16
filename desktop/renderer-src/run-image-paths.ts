export type ImageSourceKind =
  | { kind: "data"; url: string }
  | { kind: "external"; url: string }
  | { kind: "run-relative"; path: string }
  | { kind: "unsupported"; reason: string };

/**
 * 把报告里写的图片地址解析为 Run 目录内的相对路径。
 * 相对基准是当前文档所在目录；`..` 一旦越过 Run 根目录就返回 null。
 */
export function resolveRunRelativeImagePath(docPath: string, src: string): string | null {
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // 含非法转义时按字面路径处理
  }
  const withoutSuffix = decoded.split("#")[0]!.split("?")[0]!.trim();
  if (!withoutSuffix) return null;
  const baseDir = docPath.includes("/") ? docPath.slice(0, docPath.lastIndexOf("/")) : "";
  const segments = (baseDir ? baseDir.split("/") : []).concat(withoutSuffix.replaceAll("\\", "/").split("/"));
  const resolved: string[] = [];
  for (const segment of segments) {
    const value = segment.trim();
    if (!value || value === ".") continue;
    if (value === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
      continue;
    }
    resolved.push(value);
  }
  return resolved.length > 0 ? resolved.join("/") : null;
}

/** 判断图片来源能否在 Run 目录内加载；只放行 data: 图片与 Run 内相对路径。 */
export function classifyImageSource(docPath: string, src: string): ImageSourceKind {
  const value = src.trim();
  if (/^data:image\//i.test(value)) return { kind: "data", url: value };
  if (/^https?:\/\//i.test(value)) return { kind: "external", url: value };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) || value.startsWith("/") || value.startsWith("\\")) {
    return { kind: "unsupported", reason: "仅支持任务目录内的相对路径图片" };
  }
  const relativePath = resolveRunRelativeImagePath(docPath, value);
  if (!relativePath) return { kind: "unsupported", reason: "图片路径超出任务目录" };
  return { kind: "run-relative", path: relativePath };
}
