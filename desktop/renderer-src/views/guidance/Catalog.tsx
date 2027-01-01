import React, { useEffect, useRef } from "react";
import type { CapabilityCatalog, CapabilityGroup, CapabilityItem, ChatRole } from "../../chat-types.js";
import {
  BlocksIcon, ChevronRightIcon, CloseIcon, ExternalLinkIcon, FileTextIcon, HistoryIcon,
  PlugIcon, SearchIcon, ShieldFileIcon, TerminalIcon, UsersIcon,
} from "../../icons.js";
import { RoleIcon, useRead } from "../RoleUI.js";
import { RoleText } from "./RoleDocuments.js";
import type { GuidanceRoute } from "./navigation.js";
import "./catalog.css";

type Kind = CapabilityGroup["type"];
const kinds: Kind[] = ["平台内置", "MCP", "CLI"];
const kindLabel = (kind: Kind) => kind === "MCP" ? "工作台工具" : kind;
const icons = { 平台内置: BlocksIcon, MCP: PlugIcon, CLI: TerminalIcon };
const platformIcons = new Map([
  ["link.href", ExternalLinkIcon], ["dashbear_propose_expert", UsersIcon], ["dashbear_ask_user", FileTextIcon],
  ["dashbear_answer_worker_question", FileTextIcon],
  ["dashbear_review_worker_approval", ShieldFileIcon], ["dashbear_steer_worker", HistoryIcon],
  ["dashbear_collaborate", SearchIcon],
  ["dashbear_open_pane", ExternalLinkIcon],
]);
const notes = {
  平台内置: "展开可查阅共同引导原文或宿主的工具定义。会话协作工具按任务条件开放。",
  MCP: "工作台按角色直接提供工具，无需登记外部客户端。实际调用以本次会话权限为准。",
  CLI: "列出此身份的配套命令。实际运行还需可用终端、匹配的程序及权限。",
};

interface Props {
  role: ChatRole;
  route: GuidanceRoute;
  navigate: (changes: Partial<GuidanceRoute>, action?: "push" | "replace") => void;
}

function Arguments({ item }: { item: CapabilityItem }) {
  const schema = item.inputSchema;
  // JSON Schema 允许布尔值、联合类型及任意嵌套。摘要只取可读字段，保留完整定义供核对。
  const fields = item.flags ?? Object.entries(schema?.properties ?? {}).map(([name, field]) => {
    const value = field && typeof field === "object" ? field as Record<string, unknown> : {};
    const type = Array.isArray(value.type) ? value.type.filter(t => typeof t === "string").join(" / ") : value.type;
    return {
      name, required: Array.isArray(schema?.required) && schema.required.includes(name),
      description: typeof value.description === "string" ? value.description : "",
      type: typeof type === "string" ? type : "",
    };
  });
  return <>
    {!!fields.length && <dl className="arglist">{fields.map(arg =>
      <div key={arg.name}>
        <dt><code>{arg.name}</code>{arg.required && <b>必填</b>}</dt>
        <dd>{arg.description || arg.type || "参见参数定义"}</dd>
      </div>)}</dl>}
    {schema && <details className="schema"><summary>参数定义</summary><pre>{JSON.stringify(schema, null, 2)}</pre></details>}
  </>;
}

function CatalogRow({ item, kind, opened, reveal }: {
  item: CapabilityItem; kind: Kind; opened: boolean; reveal: () => void;
}) {
  const Icon = (kind === "平台内置" && platformIcons.get(item.name)) || icons[kind];
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (opened) button.current?.scrollIntoView({ block: "nearest" });
  }, [opened]);
  return <div className="catalog-row" data-op={item.name}>
    <button ref={button} type="button" className="db-guide-row" aria-expanded={opened} onClick={reveal}>
      <Icon />
      <span>
        <strong>{item.title || item.name}</strong>
        {item.condition && <span className="conditional">按任务开放</span>}
        <small>{item.text ? item.description : item.name}</small>
      </span>
      <span className="db-guide-action"><ChevronRightIcon /></span>
    </button>
    {opened && <div className="explanation">
      {item.origin && <h4>{item.origin}</h4>}
      {item.condition && <p className="condition">{item.condition}</p>}
      {item.text ? item.name === "dashbear-html"
        ? <div className="literal">{item.text}</div> : <RoleText text={item.text} />
        : <p className="operation">{item.description}</p>}
      <Arguments item={item} />
    </div>}
  </div>;
}

// 只从当前角色已经裁剪的分组计算计数、搜索与详情。工具名可能在不同来源中重复。
export function operationKey(group: CapabilityGroup, item: CapabilityItem) {
  return JSON.stringify([group.type, group.source, group.heading, item.name]);
}

export function CatalogContent({ data, route, name, navigate }: Pick<Props, "route" | "navigate"> & {
  data: CapabilityCatalog; name: string;
}) {
  const { catalogKind, operation, query } = route;
  const needle = query.trim().toLowerCase();
  const totals = { 平台内置: 0, MCP: 0, CLI: 0 };
  for (const group of data.groups) totals[group.type] += group.items.length;
  const groups = needle ? data.groups.map(group => ({
    ...group,
    items: group.items.filter(item => [item.title, item.name, item.description].join(" ").toLowerCase().includes(needle)),
  })).filter(group => group.items.length) : data.groups.filter(group => group.type === catalogKind && group.items.length);
  return <>
    <div className="db-g-top-seg catalog-switch" role="group" aria-label="能力来源">
      {kinds.map(kind => {
        const active = !needle && kind === catalogKind;
        return <button type="button" key={kind} data-kind={kind} className={active ? "is-active" : ""}
          aria-pressed={active} onClick={() => navigate({ catalogKind: kind, operation: "", query: "" })}>
          {kindLabel(kind)}<span>{totals[kind]}</span>
        </button>;
      })}
    </div>
    {data.notices.map((notice, i) => <p key={i} role="status">{notice}</p>)}
    {groups.map(group => <section key={JSON.stringify([group.type, group.source, group.heading])} className="group">
      <h3>{group.heading}<span>{group.source}</span>{needle && <small>{kindLabel(group.type)}</small>}</h3>
      <div className="db-guide-stack">
        {group.items.map(item => {
          const key = operationKey(group, item);
          return <CatalogRow key={key} item={item} kind={group.type} opened={operation === key}
            reveal={() => navigate({ operation: operation === key ? "" : key })} />;
        })}
      </div>
    </section>)}
    {!groups.length && (needle ? <div className="result-empty" role="status">
      <SearchIcon size={24} /><p>在{name}的能力中没有找到「{query.trim()}」</p>
      <button className="db-btn" onClick={() => navigate({ query: "", operation: "" }, "replace")}>清空搜索</button>
    </div> : !data.notices.length && <p role="status">暂无可查阅的{kindLabel(catalogKind)}能力。</p>)}
    {!needle && groups.length > 0 && <p className="cat-note">{notes[catalogKind]}</p>}
  </>;
}

export function Catalog({ route, role, navigate }: Props) {
  const { botId, query } = route;
  const shared = botId === "@all";
  const name = shared ? "所有 Bot" : role.name;
  const result = useRead(async () => window.dashbear.chat.capabilityCatalog({ roleId: botId }), botId);
  const search = (value: string) => navigate({ query: value, operation: "" }, "replace");
  const hint = shared ? "只列出所有角色共有的能力。"
    : botId === "core" ? "使用主干工具和会话协作。专业任务可交给相应的专家。"
    : botId === "general" ? "使用平台通用能力与主干工具，独立处理受托任务。"
    : !role.available ? role.reason || "此角色暂不可用。"
    : "使用主干与" + role.source + "提供的入口。";
  return <div className="db-bot-scroll catalog-view" data-testid="catalog" data-scope={botId}>
    <section className="db-profile db-bot-profile">
      <div className="db-bot-heading">
        {shared ? <UsersIcon size={28} /> : <RoleIcon icon={role.icon} size={36} />}
        <div><h2>{name}</h2><small>{hint}</small></div>
        <div className="find-entry">
          <SearchIcon size={14} />
          <input type="search" aria-label="搜索当前角色的能力" placeholder="搜索名称或命令"
            value={query} onChange={e => search(e.target.value)} />
          {query && <button type="button" aria-label="清空搜索" onClick={() => search("")}><CloseIcon /></button>}
        </div>
      </div>
      {result.pending}
      {result.value && <CatalogContent data={result.value} name={name} route={route} navigate={navigate} />}
    </section>
  </div>;
}
