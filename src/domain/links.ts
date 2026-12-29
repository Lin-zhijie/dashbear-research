import type { PluginManifest } from "@dashbear/plugin-sdk";

const viewLabels = { overview: "概览", tasks: "任务", reports: "报告", files: "文件", git: "Git", terminal: "终端" };
export type LinkView = keyof typeof viewLabels | `plugin:${string}`;

export function linkViews(manifests: readonly PluginManifest[]): { view: LinkView; label: string }[] {
  return [
    ...Object.entries(viewLabels).map(([view, label]) => ({ view: checkedView(view), label })),
    ...manifests.filter(m => m.ui?.mode === "iframe").map(m => ({ view: checkedView("plugin:" + m.id), label: m.displayName })),
  ];
}

function checkedView(view: string): LinkView {
  if (Object.hasOwn(viewLabels, view) || /^plugin:[a-z0-9][a-z0-9-]{0,47}$/.test(view)) return view as LinkView;
  throw Error("无法识别此工作台页面。");
}

export type LinkTarget = { topicId: string } & (
  | { type: "view"; view: LinkView }
  | { type: "web"; url: string }
  | { type: "report"; path: string }
  | { type: "file"; path: string; anchor?: string | undefined }
  | { type: "run"; runId: string; path?: string | undefined; anchor?: string | undefined }
  | { type: "session"; sessionId: string; messageId?: string | undefined }
  | { type: "plugin"; pluginId: string; kind: string; key?: string; available: boolean; path?: string | undefined; page?: number | undefined; anchor?: string | undefined }
);

export function linkCatalog(manifests: readonly PluginManifest[]) {
  return manifests.flatMap(({ id: pluginId, workspaceDir, ui }) =>
    (ui?.mode === "iframe" ? ui.links ?? [] : []).map(({ kind, label, extensions }) =>
      ({ pluginId, workspaceDir, kind, label, extensions: extensions ?? [] })));
}
export type LinkCatalog = ReturnType<typeof linkCatalog>;

const controls = /[\u0000-\u001f\u007f]/;
function value(raw: string) {
  if (!raw?.trim() || controls.test(raw)) throw Error("链接中有空值或控制字符。");
  return raw;
}

function id(raw: string) {
  if (!/^[\w.-]+$/.test(value(raw)) || raw === "." || raw === "..") throw Error("链接中的标识符无效。");
  return raw;
}

export function linkPath(raw: string) {
  const path = value(raw).replaceAll("\\", "/");
  if (path.includes(":") || path.split("/").some(p => !p.trim() || p === "." || p === "..")) {
    throw Error("链接需指向课题内的相对路径。");
  }
  return path;
}

// The report index verifies that this is an entry or a bundle's primary file.
function reportPath(raw: string) {
  const path = linkPath(raw);
  if (!/^reports\/[^/]+(?:\/[^/]+)?$/.test(path)) throw Error("重大报告链接需指向 reports/ 下的报告或套件入口。");
  return path;
}

function decode(raw: string) {
  try { return decodeURIComponent(raw); }
  catch { throw Error("链接编码无效。"); }
}

// Do not pass internal links through URL. It normalizes encoded dot segments before validation.
export function parseAddress(href: string, currentTopic: string, catalog: LinkCatalog): LinkTarget {
  value(href);
  if (/^https?:\/\//i.test(href)) {
    const parsed = URL.parse(href);
    if (!/^https?:\/\/[^/\\\s][^\\\s]*$/i.test(href) || !parsed?.hostname || parsed.username || parsed.password) {
      throw Error("网页地址无效。");
    }
    return { type: "web", topicId: currentTopic, url: href };
  }
  const match = /^dashbear:\/\/(view|file|report|run|session|plugin)\/([^?#]+)(?:\?([^#]*))?(?:#(.*))?$/.exec(href);
  if (!match) throw Error("无法识别此链接。");
  const [, type, raw, query = "", hash] = match;
  const params = new Map<string, string>();
  for (const pair of query ? query.split("&") : []) {
    const eq = pair.indexOf("=");
    const name = pair.slice(0, eq);
    if (eq < 1 || params.has(name)) throw Error("链接参数缺失或重复。");
    params.set(name, value(decode(pair.slice(eq + 1).replaceAll("+", " "))));
  }
  const topicId = id(params.get("topic") ?? currentTopic);
  params.delete("topic");
  const anchor = hash ? { anchor: value(decode(hash)) } : {};
  if (type === "view" && !params.size && hash === undefined && !raw!.includes(":")) {
    return { type, topicId, view: checkedView(raw!.replace(/^plugin\//, "plugin:")) };
  }
  if (type === "report" && !params.size && !hash) return { type, topicId, path: reportPath(decode(raw!)) };
  if (type === "file" && !params.size) return { type, topicId, path: linkPath(decode(raw!)), ...anchor };
  if (type === "session" && !hash) {
    const message = params.get("message");
    params.delete("message");
    if (!params.size) return { type, topicId, sessionId: id(decode(raw!)), ...(message ? { messageId: id(message) } : {}) };
  }
  if (type === "run" || type === "plugin") {
    const path = params.has("path") ? { path: linkPath(params.get("path")!) } : {};
    params.delete("path");
    if (type === "run" && !params.size) return { type, topicId, runId: id(decode(raw!)), ...path, ...anchor };
    if (type === "plugin") {
      const [pluginId, kind, key, ...rest] = raw!.split("/");
      const page = params.get("page");
      params.delete("page");
      if (page && (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page)))) throw Error("页码必须是正整数。");
      if (!rest.length && key && !params.size) return {
        type, topicId, pluginId: id(pluginId!), kind: id(kind!), key: value(decode(key)),
        available: catalog.some(item => item.pluginId === pluginId && item.kind === kind),
        ...path, ...anchor, ...(page ? { page: Number(page) } : {}),
      };
    }
  }
  throw Error("对象链接格式或参数无效。");
}

// Also encode parentheses so generated addresses can be pasted into Markdown without truncation.
function encode(raw: string) {
  return encodeURIComponent(value(raw)).replaceAll("(", "%28").replaceAll(")", "%29");
}

export function formatLink(target: LinkTarget): string {
  if (target.type === "web") {
    if (parseAddress(target.url, target.topicId, []).type !== "web") throw Error("网页地址无效。");
    return target.url;
  }
  let object: string;
  const query = ["topic=" + encode(id(target.topicId))];
  switch (target.type) {
    case "view": object = "view/" + checkedView(target.view).replace("plugin:", "plugin/"); break;
    case "report": object = "report/" + encode(reportPath(target.path)); break;
    case "file": object = "file/" + encode(linkPath(target.path)); break;
    case "run": object = "run/" + id(target.runId); break;
    case "session":
      object = "session/" + id(target.sessionId);
      if (target.messageId) query.push("message=" + encode(id(target.messageId)));
      break;
    case "plugin":
      if (!target.key) {
        if (!target.path) throw Error("缺少插件对象标识。");
        return formatLink({ type: "file", topicId: target.topicId, path: target.path, anchor: target.anchor });
      }
      object = "plugin/" + id(target.pluginId) + "/" + id(target.kind) + "/" + encode(target.key);
      if (target.page !== undefined) {
        if (!Number.isSafeInteger(target.page) || target.page < 1) throw Error("页码必须是正整数。");
        query.push("page=" + target.page);
      }
      break;
  }
  if ((target.type === "run" || target.type === "plugin") && target.path) query.push("path=" + encode(linkPath(target.path)));
  const hash = "anchor" in target && target.anchor ? "#" + encode(target.anchor) : "";
  return "dashbear://" + object + "?" + query.join("&") + hash;
}
