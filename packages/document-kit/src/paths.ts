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
  const raw = src.split(/[?#]/, 1)[0] ?? "";
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // 含非法转义时按字面路径处理
  }
  const withoutSuffix = decoded.trim();
  if (/^(?:[a-z][a-z0-9+.-]*:|[/\\])|[\u0000-\u001f]/i.test(withoutSuffix)) return null;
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

/** Resolve against the referring document. Absolute local URLs must identify this workspace. */
export function resolveDocumentPath(docPath: string, src: string, workspaceRoot?: string): string | null {
  const raw = src.trim().split(/[?#]/, 1)[0] ?? "";
  if (!workspaceRoot || !/^(?:file:\/\/\/|[a-z]:[/\\]|[/\\])/i.test(raw)) {
    return resolveRunRelativeImagePath(docPath, src);
  }
  let local: string;
  try { local = decodeURIComponent(raw).replaceAll("\\", "/").replace(/^file:\/\//i, ""); }
  catch { return null; }
  const root = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  const windows = /^[a-z]:\//i.test(root);
  if (windows) local = local.replace(/^\/(?=[a-z]:\/)/i, "");
  if (!(windows ? local.toLowerCase().startsWith(root.toLowerCase()) : local.startsWith(root))) return null;
  return resolveRunRelativeImagePath("", encodeURIComponent(local.slice(root.length)));
}

/** Caller supplies the document path relative to the allowed resource root. */
export function classifyImageSource(docPath: string, src: string, workspaceRoot?: string): ImageSourceKind {
  const value = src.trim();
  if (/^data:image\//i.test(value)) return { kind: "data", url: value };
  if (/^https?:\/\//i.test(value)) return { kind: "external", url: value };
  const relativePath = resolveDocumentPath(docPath, value, workspaceRoot);
  if (!relativePath) return { kind: "unsupported", reason: "图片路径超出任务目录" };
  return { kind: "run-relative", path: relativePath };
}
