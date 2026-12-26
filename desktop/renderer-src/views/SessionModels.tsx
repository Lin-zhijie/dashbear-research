import { isImeKey } from "../ime.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon } from "../icons.js";
import { SessionMenu } from "./SessionMenu.js";

type Provider = { id:string; name:string; urls: Record<string,string>; models:string[] };
export type ModelTarget = { provider:string; model:string };
export type Dialog = {
  kind: "hooks" | "menu" | "session" | "digits" | "readonly";
  cursor:number; labels:string[]; original:string; detail:string; confirmIndex?:number; back?:boolean; levels?:string[]; model?:string;
};

export function ChoicePanel({ dialog, question, pending, choose, terminal }: {
  dialog:Dialog; question:string; pending:boolean;
  choose:(index:number, confirmed?:boolean)=>void; terminal:()=>void;
}) {
  const [confirm,setConfirm] = useState(false);
  const readOnly = dialog.kind === "readonly";
  return <section className="wb-choice-panel" aria-label={question}>
    <div className="wb-choice-title">{question}</div>
    {dialog.detail && <p>{dialog.detail}</p>}
    {dialog.labels.map((name,i) => (
      <button type="button" className="wb-choice" key={i} disabled={pending || readOnly}
        data-cursor={i===dialog.cursor} onClick={() => {
          if (dialog.confirmIndex === i) setConfirm(true);
          else { setConfirm(false); choose(i); }
        }}>
        <span>{i+1}</span><span>{name}</span>
      </button>
    ))}
    {confirm && dialog.confirmIndex !== undefined && <div className="wb-hook-confirm">
      <p>这些 Hooks 可以在沙箱外执行命令。确定信任全部变更？</p>
      <button className="db-btn" disabled={pending} onClick={()=>setConfirm(false)}>取消</button>
      <button className="db-btn primary" disabled={pending} onClick={()=>choose(dialog.confirmIndex!,true)}>确认全部信任</button>
    </div>}
    {readOnly && <p>涉及授权，需在原终端确认。</p>}
    <div className="wb-choice-foot">
      <details><summary>原始提示</summary><pre>{dialog.original}</pre></details>
      {dialog.back && <button className="db-btn ghost" disabled={pending} onClick={()=>choose(-1)}>返回</button>}
      <button className="db-btn ghost" disabled={pending} onClick={terminal}>查看终端</button>
    </div>
  </section>;
}

const effortNames:Record<string,string> = {
  none:"关闭", minimal:"最低", low:"低", medium:"中", high:"高", xhigh:"极高", "extra high":"极高",
  ultra:"超高", max:"最高", auto:"自动", default:"默认",
};

function displayName(id:string) {
  return id.replace(/^gpt-(\d+(?:\.\d+)?)(?:-([a-z]+))?$/i, (_,v,s:string|undefined)=>
    "GPT-"+v+(s?" "+s[0].toUpperCase()+s.slice(1).toLowerCase():""));
}
const normalized = (s:string)=>s.toLowerCase().replace(/[\s_.-]/g,"");
export function MenuCheck() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="wb-menu-check">
    <path d="m2.7 8.4 3.45 3.45L13.3 4" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>;
}

export function EffortPicker({dialog,choose,pending}:{dialog:Dialog; choose:(index:number)=>void; pending:boolean}) {
  const [anchor,setAnchor]=useState<HTMLButtonElement|null>(null);
  const [show,setShow]=useState(true);
  const [index,setIndex]=useState(dialog.cursor);
  const close=useCallback(()=>setShow(false),[]);
  const levels=dialog.levels!;
  const name=effortNames[levels[index]];
  const model=displayName(dialog.model!);
  const ratio = index/(levels.length-1);
  return <>
    <button type="button" ref={setAnchor} className="wb-model-picker" disabled={pending}
      onClick={()=>setShow(v=>!v)} aria-expanded={show} aria-label="选择推理强度">
      <span>{model}</span><em>{name}</em><ChevronDownIcon size={12}/>
    </button>
    {show && anchor && <SessionMenu anchor={anchor} variant="effort" close={close}>
      <div className="wb-effort-title">
        <button type="button" aria-label="返回模型列表" title="返回模型列表" disabled={pending}
          onClick={()=>choose(-1)}><ArrowLeftIcon size={16}/></button>
        <div aria-live="polite"><strong>{name}</strong><span>{model}</span></div>
        <button type="button" className="wb-effort-ok" aria-label="应用到本次会话" title="应用到本次会话"
          disabled={pending} onClick={()=>choose(index)}><MenuCheck/></button>
      </div>
      <div className="wb-effort-track" style={{"--fill":`calc(${ratio*100}% + 12px - ${24*ratio}px)`} as React.CSSProperties}>
        {levels.map((l,i)=><i key={l} data-filled={i<index} style={{left:(100*i/(levels.length-1))+"%"}}/>)}
        <input type="range" min="0" max={levels.length-1} value={index} aria-label="推理强度" aria-valuetext={name}
          title={dialog.labels[index]} disabled={pending} onChange={e=>setIndex(Number(e.target.value))}
          onKeyDown={e=>{ if(!isImeKey(e) && e.key==="Enter" && !pending) choose(index); }}/>
      </div>
    </SessionMenu>}
  </>;
}

export function SessionModels({ topic, kind, model, effort, provider, disabled, native, select }: {
  topic:string; kind:string; model?:string; effort?:string; provider?:string; disabled:boolean;
  native:()=>void; select:(target:ModelTarget)=>void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open,setOpen] = useState(false);
  const [query,setQuery] = useState("");
  const close = useCallback(()=>setOpen(false),[]);
  const [providers,setProviders] = useState<Provider[]>();
  const [official,setOfficial] = useState<string[]>();
  const [error,setError] = useState(false);
  useEffect(()=>{
    if (!open) return;
    let alive = true;
    window.dashbear.desk("provider",{action:"list"}).then((data:{items:Provider[]})=>{
      if (alive) setProviders(data.items.filter(p=>p.urls[kind]));
    }).catch(()=>{ if (alive) { setError(true); setProviders([]); } });
    if (kind === "codex") {
      window.dashbear.desk("catalog",{topic}).then((items:string[])=>{
        if (alive) setOfficial(items);
      }).catch(()=>{ if (alive) setOfficial([]); });
    } else setOfficial(["default","opus","sonnet","haiku"]);
    return ()=>{alive=false;};
  },[open,topic,kind]);
  useEffect(()=>{ if (disabled) close(); },[disabled,close]);
  const groups = [
    ...(providers ?? []),
    {id:"official", name:kind==="codex" ? "OpenAI" : "Anthropic", models:official ?? []},
  ];
  const same=(id:string)=>!!model && id.toLowerCase()===model.toLowerCase();
  const matching = groups.filter(g=>g.models.some(same));
  const active = provider ?? (providers && official && matching.length===1 ? matching[0].id : undefined);
  const term = normalized(query);
  const filtered = groups.map(g=>({...g, models:g.models.filter(m=>normalized(g.name+" "+m).includes(term))}))
    .filter(g=>g.models.length>0).sort((a,b)=>Number(b.id===active)-Number(a.id===active));
  const current = model && !matching.some(g=>g.id===active) && normalized(model).includes(term);
  return <>
    <button type="button" ref={anchor} disabled={disabled} className="wb-model-picker"
      title={model ? "切换模型 · " + model : "切换模型"} aria-label="切换模型" aria-expanded={open}
      onClick={()=>{
        if (!open) { setQuery(""); setError(false); setProviders(undefined); setOfficial(undefined); }
        setOpen(v=>!v);
      }}>
      <span>{model ? displayName(model) : "选择模型"}</span>
      {effort && effortNames[effort] && <em>{effortNames[effort]}</em>}<ChevronDownIcon size={12}/>
    </button>
    {open && !disabled && anchor.current && <SessionMenu anchor={anchor.current} close={close} variant="model">
      <label className="wb-model-search"><SearchIcon size={15}/>
        <input type="search" aria-label="搜索模型或服务" value={query} placeholder="搜索模型或服务" autoComplete="off"
          onChange={e=>setQuery(e.target.value)} />
      </label>
      <div className="wb-model-list" role="menu" aria-label="可选模型">
        {current && <div className="wb-model-current"><span>{displayName(model!)}</span><MenuCheck/></div>}
        {filtered.map(g=><div role="group" aria-label={g.name} key={g.id}>
          <small>{g.name}</small>
          {g.models.map(m=>{
            const checked = g.id===active && same(m);
            return <button type="button" key={m} title={g.name+" · "+m} data-model={m}
              role="menuitemradio" aria-checked={checked}
              onClick={()=>select({provider:g.id,model:m})}>
              <span>{displayName(m)}</span>{checked && <MenuCheck/>}
            </button>;
          })}
        </div>)}
        {error && <small>供应商列表读取失败</small>}
        {(!official || !providers) ? <small>正在读取模型…</small> :
          !filtered.length && !current && <small role="status">未找到匹配的模型</small>}
      </div>
      <hr/>
      <div className="wb-model-actions">
        <button type="button" title="通过当前 CLI 的 /model 菜单选择" onClick={native}>
          {kind==="codex" ? "当前服务 · 模型与推理强度" : "当前服务 · 原生模型菜单"}<ChevronRightIcon size={13}/>
        </button>
        <button type="button" onClick={()=>select({provider:"official",model:""})}>其他官方模型…</button>
      </div>
    </SessionMenu>}
  </>;
}
