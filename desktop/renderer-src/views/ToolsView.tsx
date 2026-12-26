import { isImeKey } from "../ime.js";
import { globalViewTitles } from "../types.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightIcon, BlocksIcon, BookOpenIcon, CopyIcon, RefreshIcon, SearchIcon, TerminalIcon } from "../icons.js";
import { readOnVisit, remember, TaskRequests } from "../task-requests.js";
import { renderMarkdown } from "../markdown.js";
import type { ToolsSubRoute } from "../navigation-history.js";
import type { PluginDescriptor } from "../types.js";
import { CatalogSources } from "./CatalogSources.js";
import { cliEntries, parameters, referenceFor, searchGroups, sourceView, toolEntries, type Catalog, type CatalogSource, type Entry, type Tool } from "../tool-catalog.js";
import "./tools.css";

type Props = {
  plugins: PluginDescriptor[];
  request?: { seq: number; sub?: ToolsSubRoute } | null;
  onNavigate?: (sub: ToolsSubRoute, mode: "push" | "replace") => void;
  onToast: (message: string, isError?: boolean) => void;
  runtimeKey: string;
};
type Directory = { tools?: Tool[]; commands?: Catalog; docs?: Entry[]; error?: string };

// 设置分区会卸载。只保留当前运行环境的只读目录预览，返回后再核对。
const pending = new TaskRequests();
const directories = new Map<string, Directory>();
const documents = new Map<string, string>();

async function loadDirectory(tab: NonNullable<ToolsSubRoute["subTab"]>): Promise<Directory> {
  if (tab === "docs") return { docs: (await window.dashbear.listDocs()).map(docEntry) };
  if (tab === "cli") return { commands: await window.dashbear.listCli() };
  return { tools: await window.dashbear.listTools() };
}

const tabs = [
  ["tools", "MCP 工具", BlocksIcon],
  ["cli", "CLI 命令", TerminalIcon],
  ["docs", "接口文档", BookOpenIcon],
] as const;
const intro: Entry = { key: "start", label: "快速开始", caption: "dashbear --help", group: "DashBear", sourceId: "dashbear" };

function docEntry({ name, title }: { name: string; title: string }): Entry {
  const id = name.slice(0, -3);
  const label = name === "README.md" ? "MCP 接口总览" : title.replace(/^research_\w+\s*[：:]\s*/, "");
  return { key: name, label,
    caption: id.startsWith("research_") && label !== id ? id : "",
    group: title.startsWith("dashbear ") ? "CLI 操作参考" : id.startsWith("research_") ? "主干接口" : "指南" };
}

function DocReader({ name, openDoc, onToast }: { name: string; openDoc: (name: string) => void; onToast: Props["onToast"] }) {
  const [html, setHtml] = useState(() => documents.get(name) ?? "");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const stop = readOnVisit(documents.has(name), () => {
      void pending.read("doc/" + name, () => window.dashbear.readDoc(name)).then(doc => {
        if (!active) return;
        const content = renderMarkdown(doc.content);
        remember(documents, name, content, 8);
        setHtml(content);
      }).catch(e => {
        if (!active) return;
        documents.delete(name);
        setHtml("");
        setError(String(e));
      });
    });
    return () => { active = false; stop(); };
  }, [name]);
  if (!html) return <p>{error || "正在读取文档…"}</p>;
  return <div className="db-prose" onClick={e => {
    const link = (e.target as HTMLElement).closest("a");
    if (!link) return;
    e.preventDefault();
    const path = link.dataset.relHref?.split("#")[0];
    if (path) openDoc(path.split("/").pop()!);
    else onToast("请在项目文档中查看此链接");
  }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function ToolsView({ plugins, request, onNavigate, runtimeKey, onToast }: Props) {
  const [route, setRoute] = useState<ToolsSubRoute>(request?.sub ?? {});
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [catalogs, setCatalogs] = useState<Record<string, { key: string; data: Directory }>>({});
  const list = useRef<HTMLDivElement>(null);
  const lastEntry = useRef(new Map<string, string>());
  const [recent, setRecent] = useState<string>();
  const { subTab: tab = "tools", docName, toolName, command } = route;
  const mcp = tab === "tools";
  const cli = tab === "cli";
  const scope = JSON.stringify([tab, runtimeKey, plugins.map(p => [p.manifest.id, p.manifest.version, p.enabled, p.loadError])]);
  const key = refresh + "/" + scope;
  const checked = catalogs[tab]?.key === key;
  const current = checked ? catalogs[tab].data : directories.get(scope);

  useEffect(() => {
    if (request) { setRoute(request.sub ?? {}); setQuery(""); }
  }, [request?.seq]);
  useEffect(() => {
    // 每个标签仅保留最近一份目录。快速切回时复用在途请求，过期结果不能覆盖当前页。
    if (checked) return;
    let active = true;
    const publish = (data: Directory) => {
      if (!active) return;
      if (data.error) directories.delete(scope);
      else remember(directories, scope, data, 3);
      setCatalogs(previous => ({ ...previous, [tab]: { key, data } }));
    };
    const stop = readOnVisit(!!current, () => {
      void pending.read(scope, () => loadDirectory(tab)).then(publish, error => publish({ error: String(error) }));
    });
    return () => { active = false; stop(); };
  }, [key, scope, tab, current, checked]);

  const navigate = (change: ToolsSubRoute, keepQuery = false) => {
    const next = { ...route, ...change };
    setRoute(next);
    if (!keepQuery) setQuery("");
    onNavigate?.(next, "push");
  };
  const openDoc = (name: string) => {
    if (current?.docs && !current.docs.some(d => d.key === name)) return onToast("该文件位于接口目录之外，请在项目文档中查看");
    navigate({ subTab: "docs", docName: name });
  };
  const copy = (value: string) => navigator.clipboard.writeText(value)
    .then(() => onToast("已复制")).catch(() => onToast("复制失败，请手动选择文本", true));
  const snippet = (value: string) => <div className="tc-snippet">
    <code>{value}</code>
    <button aria-label={"复制 " + value} title="复制" onClick={() => void copy(value)}><CopyIcon size={15} /></button>
  </div>;

  const selectedKey = mcp ? toolName : cli ? command : docName;
  const entries = useMemo(() => mcp ? toolEntries(current?.tools ?? [], plugins)
    : cli ? [intro, ...cliEntries(current?.commands?.commands ?? [])] : current?.docs ?? [],
    [mcp, cli, current, plugins]);
  const { all, active } = sourceView(tab === "docs" ? [] : entries, query, selectedKey);
  const groups = active ? new Map([[active.id, active.matches]]) : searchGroups(entries, query);
  const rows = [...groups.values()].flat();
  const selected = rows.find(item => item.key === selectedKey) ?? rows[0];
  const chooseEntry = (item: Entry, keepQuery: boolean) => {
    if (item.sourceId) {
      lastEntry.current.set(tab + "/" + item.sourceId, item.key);
      if (item.sourceId !== "dashbear") setRecent(item.sourceId);
    }
    navigate(mcp ? { toolName: item.key } : cli ? { command: item.key } : { docName: item.key }, keepQuery);
  };
  const switchSource = (target: CatalogSource) => {
    const saved = lastEntry.current.get(tab + "/" + target.id);
    const options = target.matches.length ? target.matches : entries.filter(e => e.sourceId === target.id);
    const entry = options.find(e => e.key === saved) ?? options[0];
    if (entry) chooseEntry(entry, target.matches.length > 0);
  };
  const tool = selected?.tool;
  const spec = selected?.cli;
  const cmd = spec?.executable === "dashbear" ? spec.command : undefined;
  const name = tool?.name;
  const fields = parameters(selected);
  const reference = selected && referenceFor(selected);
  const detailKey = [key, tab, selected?.key].join("/");
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [detailKey]);

  return <section className="tc" data-testid="settings-tools">
    <header>
      <div>
        <h1>{globalViewTitles.tools}</h1>
        <p className="db-page-subtitle">查阅 MCP 工具、CLI 命令及接口文档。</p>
      </div>
      <div className="tc-tabs">{tabs.map(([id, label, Icon]) =>
        <button key={id} data-catalog-tab={id} aria-pressed={tab === id} onClick={() => navigate({ subTab: id })}>
          <Icon />{label}
        </button>)}</div>
    </header>
    <div className="tc-toolbar">
      {active && <CatalogSources key={tab} all={all} active={active} recent={recent}
        filtering={!!query.trim()} onSelect={switchSource} />}
      {tab === "docs" && <span>接入指南、MCP 接口与 CLI 操作参考</span>}
      {tab !== "docs" && <span className="tc-total" data-count={mcp ? current?.tools?.length : current?.commands?.commands.length}>
        {current && !current.error && (query.trim()
          ? "匹配 " + all.reduce((n, s) => n + s.matches.length, 0) + " 项"
          : mcp ? "共 " + current.tools?.length + " 个工具" : "共 " + current.commands?.commands.length + " 条命令")}
      </span>}
      {cli && <button className="tc-action" onClick={() => openDoc("CLI.md")}>安装与接入 <ArrowRightIcon /></button>}
      <button className="tc-refresh" title="刷新目录" aria-label="刷新目录" onClick={() => {
        pending.clear();
        directories.clear();
        documents.clear();
        setRefresh(r => r + 1);
      }}><RefreshIcon /></button>
    </div>
    <div className="tc-panel">
      <aside>
        <label className="tc-search"><SearchIcon /><input type="search" placeholder={mcp ? "搜索全部工具" : cli ? "搜索所有来源" : "搜索文档标题"}
          aria-label="搜索目录" value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !isImeKey(e) && selected) chooseEntry(selected, false); }} /></label>
        <div className="tc-list" ref={list}>
          {[...groups].map(([group, items]) => <div key={group}>
            {!active && <h3>{group}</h3>}
            {items.map(item => <button key={item.key} data-entry={item.key} aria-current={selected === item}
              onClick={() => chooseEntry(item, true)}>
              <span>{item.label}</span>{item.caption && item.caption !== item.label && <code>{item.cli?.command ?? item.caption}</code>}
            </button>)}
          </div>)}
          {!rows.length && current && !current.error && <p>{query ? "没有匹配项" : "当前分组为空"}</p>}
        </div>
      </aside>
      <article key={detailKey}>
        {current?.error && <p role="alert">读取失败，请刷新重试。{current.error}</p>}
        {current?.commands?.errors.map(error => <p key={error} role="alert">{error}</p>)}
        {!current && !cli ? <p>正在读取目录…</p> : !selected ? (!current?.error && <p>{query ? "请尝试其他关键词" : "暂无可显示的条目"}</p>)
          : tab === "docs" ? <DocReader name={selected.key} openDoc={openDoc} onToast={onToast} />
          : selected === intro ? <>
            <h2>命令行快速开始</h2>
            <p>这里展示主干和已启用插件随附的命令。全局安装独立更新，版本号相同也可能缺少命令。首次使用或换版后，请用配套程序的 <code>--help --json</code> 核对。</p>
            <h4>检查安装与连接</h4>
            {snippet("dashbear --version")}{snippet("dashbear doctor --json")}
            <h4>查阅插件命令</h4>
            <p>选择上方插件查看它的命令。搜索框会同时查找其他来源，按 Enter 打开匹配项。</p>
            <button className="tc-action" onClick={() => openDoc("插件CLI.md")}>插件 CLI 目录规范 <ArrowRightIcon /></button>
            <h4>查阅帮助和参数</h4>
            {snippet("dashbear --help --json")}{snippet("dashbear schema run archive --json")}
            <p>用 <code>--input</code> 读取 JSON 文件，<code>--json</code> 保留结构化结果、警告和即时引导，<code>--out</code> 将完整结果写入新文件。</p>
          </> : <>
            <div className="tc-title">
              <h2>{selected.label}</h2>
              {reference && <button className="tc-action" onClick={() => openDoc(reference)}>接口文档 <ArrowRightIcon /></button>}
            </div>
            {mcp && name && <button className="tc-id" title="复制工具名" onClick={() => void copy(name)}><code>{name}</code><CopyIcon size={14} /></button>}
            {tool?.description && <p>{tool.description}</p>}
            {spec && <>
              <button className="tc-id" title="复制命令名" onClick={() => void copy(selected.caption)}><code>{selected.caption}</code><CopyIcon size={14} /></button>
              <p>{spec.description}</p>
              {(spec.examples.length ? spec.examples : [selected.caption + " --help"]).map(value =>
                <React.Fragment key={value}>{snippet(value)}</React.Fragment>)}
              {cmd && <p className="tc-hint">示例中的 T、R、哈希或文件名请按实际替换。用 {selected.caption} --help 查阅用法。</p>}
              {cmd === "run archive" && <p>示例只预演，去掉 --dry-run 会执行归档。</p>}
              {cmd === "run reconcile" && <p>默认预演，加 --apply 执行修复。</p>}
              {cmd === "handoff in" && <p>示例仅读取，去掉 --no-claim 会认领交接。</p>}
            </>}
            {(tool || spec) && <><h4>{cli ? "命令选项" : "输入参数"} <small>{fields.length}</small></h4>
              {fields.length ? <table><thead><tr><th>名称</th><th>类型</th><th>要求</th></tr></thead>
                <tbody>{fields.map(field => <tr key={field.name}>
                  <td><code>{field.name}</code>{field.description && <div>{field.description}</div>}</td>
                  <td>{field.type}</td><td>{field.required ? <strong>必填</strong> : "可选"}</td>
                </tr>)}</tbody></table> : <p>无输入参数</p>}</>}
          </>}
      </article>
    </div>
  </section>;
}
