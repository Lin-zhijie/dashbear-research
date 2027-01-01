import { resolveDocumentPath } from "@dashbear/document-kit/paths";
import { linkCatalog, linkPath, linkViews, parseAddress, type LinkTarget } from "../../src/domain/links.js";
import type { DashBearBridge, PluginDescriptor } from "./types.js";

export { formatLink, type LinkTarget } from "../../src/domain/links.js";

export interface LinkRequest {
  topicId: string;
  sessionId?: string;
  messageId?: string;
  href: string;
  docPath?: string;
  workspaceRoot?: string | undefined;
  /** Cross-plugin editor navigation stays in a full workspace. */
  openInPlugin?: boolean;
}

export function requestLink(detail: LinkRequest) {
  window.dispatchEvent(new CustomEvent("dashbear:open-link", { detail }));
}

export function parseLink(request: LinkRequest, plugins: readonly PluginDescriptor[]): LinkTarget {
  const { topicId, docPath = "", workspaceRoot } = request;
  const href = request.href.trim();
  const manifests = plugins.filter(p => p.enabled && !p.loadError).map(p => p.manifest);
  const catalog = linkCatalog(manifests);
  if (/^(?:https?|dashbear):/i.test(href)) {
    const target = parseAddress(href, topicId, catalog);
    if (target.type === "view" && !linkViews(manifests).some(item => item.view === target.view))
      throw Error("工作台页面不可用，请检查插件加载状态。");
    return target;
  }
  // Legacy Markdown paths are relative to the referring document. An explicit file URI
  // always opens in Files, even when an extension would match exactly one plugin.
  const hash = href.indexOf("#");
  const raw = (hash < 0 ? href : href.slice(0, hash)).split("?")[0]!;
  let anchor: string;
  try {
    decodeURIComponent(raw);
    anchor = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1));
  } catch { throw Error("链接编码无效。"); }
  if (/[\u0000-\u001f\u007f]/.test(href + anchor)) throw Error("链接中有控制字符。");
  const resolved = raw ? resolveDocumentPath(docPath, raw, workspaceRoot) : hash === 0 ? docPath : "";
  if (!resolved) throw Error("链接协议不支持，或文件超出当前课题范围。");
  const path = linkPath(resolved);
  const file = { topicId, path, ...(anchor ? { anchor } : {}) };
  if (!documentReference(request)) return { type: "file", ...file };
  const matches = catalog.filter(item => path.startsWith(item.workspaceDir + "/") &&
    item.extensions.some(ext => path.toLowerCase().endsWith(ext.toLowerCase())));
  if (matches.length === 1) {
    const { pluginId, kind } = matches[0]!;
    return { type: "plugin", ...file, pluginId, kind, available: true };
  }
  return { type: "file", ...file };
}

// Explicit source links always keep their editor. Only ordinary document
// references can be promoted to a registered task or a report index entry.
function documentReference(request: LinkRequest) {
  return !/^(?:dashbear|file):/i.test(request.href.trim());
}

export async function resolveRunReference(
  target: Extract<LinkTarget, {type: "file" | "run"}>, request: LinkRequest,
  bridge: Pick<DashBearBridge, "readTopicFile" | "getRun">,
) {
  let directory: string | undefined;
  let runId: string;
  let path = target.path;
  if (target.type === "run") {
    runId = target.runId;
  } else {
    if (!documentReference(request)) return;
    const match = /^(runs\/(?:explore|change|daily|archive\/[^/]+)\/[^/]+)(?:\/(.+))?$/.exec(target.path);
    if (!match) return;
    directory = match[1]!;
    path = match[2];
    let marker;
    try {
      const file = await bridge.readTopicFile({topicId:target.topicId, relativePath:directory + "/run.json"});
      marker = JSON.parse(file.content || "{}");
    } catch { return; } // An unregistered directory may still contain ordinary files.
    if (typeof marker?.id !== "string" || !/^run_[\w.-]+$/.test(marker.id) || marker.topicId !== target.topicId) return;
    runId = marker.id;
  }
  // A local marker alone cannot select a different task, even in the same topic.
  const {run} = await bridge.getRun(runId);
  if (!run || run.topicId !== target.topicId || run.id !== runId ||
      (directory && run.relativeDirectory?.replaceAll("\\", "/") !== directory)) {
    throw Error("任务与课题或登记目录不符。");
  }
  return { key:runId, path:path || "README.md", ...(target.anchor ? {anchor:target.anchor} : {}) };
}

export async function resolveReportTarget(
  target: Exclude<LinkTarget, { type: "web" }>, request: LinkRequest,
  list: (topicId: string) => Promise<{ items: { key: string; primaryPath: string | null }[] }>,
) {
  if (target.type !== "report" && !(target.type === "file" && target.path.startsWith("reports/") &&
    !target.anchor && documentReference(request))) return target;
  const index = await list(target.topicId).catch(error => {
    if (target.type === "report") throw error;
    return undefined;
  });
  const report = index?.items.find(item => item.key === target.path || item.primaryPath === target.path);
  if (report) return { type: "report" as const, topicId: target.topicId, path: report.key };
  if (target.type === "report") throw Error("未在该课题的重大报告中找到此入口，请核对报告路径。");
  return target;
}
