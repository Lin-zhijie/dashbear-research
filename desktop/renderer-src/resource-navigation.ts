import { windows } from "./windows/manager.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PluginDescriptor, TopicModuleId, TopicRecord, TopicReportsPayload } from "./types.js";
import type { MaterialLocation, NavLocation } from "./navigation-history.js";
import { parseLink, resolveReportTarget, type LinkRequest } from "./links.js";
import { dispatchSessionPane, type ArtifactPreview, type SessionPaneRequest } from "./views/sessions/session-pane-bus.js";
import type { PaneRequest, PaneReceipt } from "./chat-types.js";

function fallbackPreviewFromPath(path: string, title: string, page?: number, anchor?: string): ArtifactPreview | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) return { kind: "pdf", title, path, page };
  if (/\.(?:png|jpe?g|svg|webp|gif)$/i.test(lower)) return { kind: "image", title, path };
  if (/\.(?:md|markdown)$/i.test(lower)) return { kind: "markdown", title, path, anchor };
  return null;
}

async function resolvePluginArtifactPreview(
  topicId: string,
  pluginId: string,
  kind: string,
  key: string | undefined,
  path: string | undefined,
  page: number | undefined,
  anchor: string | undefined,
): Promise<ArtifactPreview | null> {
  try {
    const res = await window.dashbear.pluginInvoke({
      pluginId,
      topicId,
      action: "object.preview",
      payload: { kind, key, path, page, anchor },
    });
    const data = res?.preview ?? res;
    if (data && (data.kind === "pdf" || data.kind === "image" || data.kind === "markdown")) {
      if (typeof data.title !== "string" || !data.title.trim()) return null;
      if (data.kind === "markdown" && typeof data.markdown === "string") return data;
      if (typeof data.path !== "string" || !data.path) return null;
      return data as ArtifactPreview;
    }
  } catch {
    // 插件未声明 object.preview 或调用失败时，回退至原生路径轻预览。
  }
  if (path) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const preview = fallbackPreviewFromPath(path, key || name, page, anchor);
    if (preview && key) {
      try { await window.dashbear.validateLinkFile(topicId, path); }
      catch { return null; }
    }
    return preview;
  }
  return null;
}

type Location = Extract<NavLocation,{kind:"topic"}>;
type Source = NonNullable<Location["chat"]>;
export type PageVisit = {
  seq: number;
  topicId: string;
  module: TopicModuleId;
  link?: MaterialLocation & {seq:number};
  source?: Source;
  fromAgent?: boolean;
  confirmedKey?: string;
  docPath?: string;
};
type Options = {
  topicId?: string | null;
  module?: TopicModuleId;
  activePage?: TopicModuleId;
  topics: TopicRecord[];
  plugins: PluginDescriptor[];
  paneGuard?: (source: PaneRequest, page?: TopicModuleId) => PaneReceipt | undefined;
  navigate:(loc:Location, mode:"push"|"replace", sourceSessionId?: string, reportIndex?: TopicReportsPayload)=>void;
  remember:(loc:Location)=>void;
  toast:(message:string,error?:boolean)=>void;
};
export function linkedLocation(topicId:string, module:TopicModuleId, object:MaterialLocation): Location {
  const loc:Location = {kind:"topic",topicId,module,object};
  if (module === "files") loc.filePath = object.path;
  if (module === "tasks") loc.tasks = {runId:object.key,docPath:object.path,detailTab:"files"};
  return loc;
}

// The history stack owns destinations. Only this window can mint a temporary
// source, and only the view that actually opened the object can confirm it.
export function useResourceNavigation(options:Options) {
  const latest = useRef(options);
  latest.current = options;
  const sequence = useRef(0);
  const pending = useRef<PageVisit | undefined>(undefined);
  const [visit,show] = useState<PageVisit>();
  const publish = useCallback((next?:PageVisit)=>{
    pending.current = next;
    show(next);
  },[]);
  const dismiss = useCallback(()=>{
    ++sequence.current;
    publish();
  },[publish]);
  const start = useCallback((location:NavLocation,source?:Source,fromAgent = false)=>{
    const seq = ++sequence.current;
    publish(location.kind === "topic" && location.object ? {
      seq,topicId:location.topicId,module:location.module,source,link:{...location.object,seq},
      docPath:location.tasks?.docPath, ...(fromAgent ? { fromAgent } : {}),
    } : undefined);
  },[publish]);

  useLayoutEffect(()=>{
    const v = pending.current;
    if (v && windows.items().some(item => item.topicId === v.topicId)) return;
    if (!v || v.topicId !== options.topicId || v.module !== (options.activePage ?? options.module)) dismiss();
  },[options.topicId,options.module,options.activePage,dismiss]);

  const located = useCallback((seq:number,key?:string,error?:string,timedOut=false)=>{
    const v = pending.current;
    if (!v?.link || v.seq !== seq || v.seq !== sequence.current) return;
    if (!error && key) {
      publish({...v,confirmedKey:key,link:undefined});
      return;
    }
    const {path} = v.link;
    const {toast,navigate} = latest.current;
    const reason = error || "无法定位到目标对象";
    dismiss();
    // An explicit refusal may protect an editor or a newer manual selection.
    if (v.fromAgent || !timedOut || !path || !v.module.startsWith("plugin:")) return toast(reason,true);
    const check = sequence.current;
    void window.dashbear.validateLinkFile(v.topicId,path).then(()=>{
      if (sequence.current !== check) return;
      const loc = linkedLocation(v.topicId,"files",{path});
      toast(reason+"，已打开原文件");
      start(loc,v.source);
      navigate(loc,"replace");
    }).catch(()=>{
      if (sequence.current === check) toast(reason+"，原文件也不可用",true);
    });
  },[dismiss,publish,start]);
  useEffect(()=>{
    if (!visit?.link) return;
    const timer = window.setTimeout(()=>located(visit.seq,undefined,"等待目标页面定位超时",true),15000);
    return ()=>window.clearTimeout(timer);
  },[visit,located]);

  const follow = useCallback(async (request: LinkRequest, claim?: () => Promise<boolean>): Promise<PaneReceipt | void> => {
    const {topicId: active,module,topics,plugins,navigate,remember,toast} = latest.current;
    const topicId = request?.topicId;
    if (!topicId || (active !== topicId && !windows.items().some(i => i.topicId === topicId))) return "hidden";
    const guard = (page?: TopicModuleId) => {
      if (!claim) return;
      if (!request.sessionId || !request.messageId || !latest.current.paneGuard) return "hidden";
      return latest.current.paneGuard({ topicId, sessionId: request.sessionId, messageId: request.messageId, href: request.href }, page);
    };
    const unavailable = guard();
    if (unavailable) return unavailable;
    // 异步解析期间焦点可能移到另一个窗口，投递仍跟随发起会话。
    const split = windows.items().some(item => item.topicId === topicId && item.sessionId);
    const sourceSessionId = claim ? request.sessionId : split ? request.sessionId ?? windows.focusedSession(topicId) : undefined;
    const route = sourceSessionId ? { sourceSessionId } : {};
    let ticket = sequence.current;
    // 解析期间用户可能已切换会话或主动导航。只在投递前领取一次原轮次请求。
    const commit = async (apply: () => boolean, page?: TopicModuleId): Promise<PaneReceipt> => {
      if (sequence.current !== ticket) return "stale";
      if (claim) {
        if (!await claim() || sequence.current !== ticket) return "stale";
        const blocked = guard(page);
        if (blocked) return blocked;
        ticket = ++sequence.current;
        if (pending.current?.link) publish();
      }
      return apply() ? "accepted" : "hidden";
    };
    const reveal = (item: SessionPaneRequest) => commit(() => {
      let accepted = !claim;
      dispatchSessionPane({ ...route, ...item, ...(claim && { onReveal: () => { accepted = true; } }) });
      return accepted;
    });
    try {
      if (claim && !request.href.startsWith("dashbear://")) return "invalid";
      const address = parseLink(request,plugins);
      if (claim && (address.type === "session" || address.type === "web" || address.topicId !== topicId)) return "invalid";
      if (address.type === "web") {
        if (module === "sessions" && window.dashbear.browser) {
          let accepted = false;
          dispatchSessionPane({ ...route, topicId, kind: "web", url: address.url, accepted: () => { accepted = true; } });
          if (accepted) return;
        }
        await window.dashbear.openExternalUrl(address.url);
        return;
      }
      if (!topics.some(t=>t.id === address.topicId)) throw Error("链接指向的课题不可用");
      if (!claim) {
        ticket = ++sequence.current;
        if (pending.current?.link) publish();
      }
      let index: TopicReportsPayload | undefined;
      const target = await resolveReportTarget(address, request, async id => {
        index = await window.dashbear.listTopicReports(id);
        return index;
      });
      if (sequence.current !== ticket) return;
      const dest = target.topicId;
      const source = request.sessionId && request.messageId ?
        {sessionId:request.sessionId,messageId:request.messageId} : undefined;
      let loc:Location;
      const inSessionsSameTopic = module === "sessions" && dest === topicId;
      switch(target.type) {
        case "view":
          if (target.view === "terminal") {
            if (!inSessionsSameTopic) throw Error("终端面板只能在当前课题会话中打开");
            return reveal({ topicId: dest, kind: "terminal" });
          }
          loc = { kind: "topic", topicId: dest, module: target.view };
          break;
        case "report":
          loc = { kind: "topic", topicId: dest, module: "reports", reportKey: target.path };
          break;
        case "session": {
          const {sessions} = await window.dashbear.chat.listBotSessions(dest);
          if (!sessions.some(s=>s.topicId===dest && s.sessionId===target.sessionId && !s.archived &&
            ["home", "parallel", "subchat"].includes(s.role))) throw Error("会话不存在或已归档");
          loc={kind:"topic",topicId:dest,module:"sessions",chat:{sessionId:target.sessionId,messageId:target.messageId}};
          break;
        }
        case "run": {
          const {run} = await window.dashbear.getRun(target.runId);
          if (!run || run.topicId !== dest || run.id !== target.runId) throw Error("找不到该课题下的任务");
          loc=linkedLocation(dest,"tasks",{key:run.id,path:target.path || "README.md",anchor:target.anchor});
          break;
        }
        case "plugin":
          if (target.available) {
            if (!target.key && target.path) await window.dashbear.validateLinkFile(dest,target.path);
            if (sequence.current !== ticket) return;
            if (inSessionsSameTopic && !request.openInPlugin) {
              const preview = await resolvePluginArtifactPreview(
                dest, target.pluginId, target.kind, target.key, target.path, target.page, target.anchor,
              );
              if (sequence.current !== ticket) return;
              if (preview) {
                const pluginMeta = plugins.find(p => p.manifest.id === target.pluginId);
                return reveal({
                  topicId: dest,
                  kind: "artifact",
                  item: {
                    id: `${target.pluginId}:${target.kind}:${target.key || target.path || preview.title}`,
                    pluginId: target.pluginId,
                    pluginName: pluginMeta?.manifest.displayName || target.pluginId,
                    objectKind: target.kind,
                    key: target.key,
                    path: target.path,
                    page: target.page,
                    anchor: target.anchor,
                    preview,
                  },
                });
              }
            }
            const {path,key,kind,page,anchor} = target;
            loc=linkedLocation(dest,("plugin:"+target.pluginId) as TopicModuleId,{path,key,kind,page,anchor});
            break;
          }
          if (!target.path) throw Error("此对象所需的插件或链接类型不可用");
          await window.dashbear.validateLinkFile(dest,target.path);
          if (sequence.current !== ticket) return;
          if (!claim) toast("插件或链接类型不可用，已打开原文件");
          if (inSessionsSameTopic) return reveal({ topicId: dest, kind: "file", path: target.path, anchor: target.anchor });
          loc=linkedLocation(dest,"files",{path:target.path,anchor:target.anchor});
          break;
        case "file":
          await window.dashbear.validateLinkFile(dest,target.path);
          if (inSessionsSameTopic) {
            if (sequence.current !== ticket) return;
            return reveal({ topicId: dest, kind: "file", path: target.path, anchor: target.anchor });
          }
          loc=linkedLocation(dest,"files",{path:target.path,anchor:target.anchor});
          break;
      }
      return commit(() => {
        if (source && module==="sessions") remember({kind:"topic",topicId,module,chat:source});
        start(loc, dest===topicId ? source : undefined, !!claim);
        if (target.type === "report" && index) navigate(loc, "push", dest === topicId ? sourceSessionId : undefined, index);
        else if (sourceSessionId && dest === topicId && target.type !== "session") navigate(loc, "push", sourceSessionId);
        else navigate(loc, "push");
        return true;
      }, loc.module);
    } catch(error) {
      if (claim) return "missing";
      if (sequence.current === ticket) toast(error instanceof Error ? error.message : String(error),true);
    }
  },[start,publish]);
  useEffect(()=>{
    const receive = (event:Event)=>void follow((event as CustomEvent<LinkRequest>).detail);
    window.addEventListener("dashbear:open-link",receive);
    return ()=>window.removeEventListener("dashbear:open-link",receive);
  },[follow]);
  // 工具调用只从受信任的桌面桥进入。Markdown 和页面事件仍须研究者点击。
  useEffect(() => window.dashbear?.chat?.onOpenPane?.(async (request, claim) =>
    (await follow(request, claim)) ?? "stale"), [follow]);
  return {visit, pending, start, dismiss, located};
}
