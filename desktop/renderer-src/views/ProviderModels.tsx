import { isImeKey } from "../ime.js";
import React, { useState, useEffect, useRef } from "react";
import { ChevronDownIcon, SearchIcon } from "../icons.js";
import { invalidateModels } from "./sessions/modelCatalog.js";
type Routes = Partial<Record<"codex" | "claude", string>>;
type Preset = Routes & { name: string };
type Profile = { id: string; name: string; urls: Routes; models: string[] };
type ProbeResult = {
  ok: boolean;
  status?: number;
  latencyMs: number;
  endpoint: string;
  modelCount?: number;
  message: string;
};
type Choice = { id: string; agent: string; name: string; model: string; url?: string };
type Config = {
  path: string;
  model: string;
  provider: string;
  endpoint: string;
  override: boolean;
  changed: boolean;
  custom: boolean;
};
type Ticket = { ticket: string; warning: string; current: string; path: string };
const label = (agent: string) => (agent === "codex" ? "Codex CLI" : "Claude Code");
async function call(action: string, d: object = {}) {
  const result = await window.dashbear.desk("provider", { action, ...d });
  if (["save", "edit", "delete", "apply"].includes(action)) invalidateModels();
  return result;
}
const errorText = (e: unknown) => String(e).replace(/^.*?Error: (?:Error: )?/, "");
const routesLabel = (urls: Routes) =>
  [urls.codex && "Codex CLI", urls.claude && "Claude Code"].filter(Boolean).join(" · ");
function Editor({
  presets,
  item,
  close,
  saved,
}: {
  presets: Preset[];
  item?: Profile;
  close: () => void;
  saved: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [preset, setPreset] = useState("");
  const [name, setName] = useState(item?.name || "");
  const [urls, setUrls] = useState<Routes>(item?.urls || {});
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [models, setModels] = useState<string[]>(item?.models || []);
  const [available, setAvailable] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const choose = (value: string) => {
    const match = presets.find((p) => p.name === value);
    setPreset(value);
    setUrls({ codex: match?.codex || "", claude: match?.claude || "" });
    setName(match?.name || "");
    setModels([]);
    setAvailable([]);
    setError("");
    setProbe(null);
    setDraft("");
    setKey("");
    setVisible(false);
    setQuery("");
  };
  const extra = draft
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean);
  const merged = Array.from(new Set([...models, ...extra]));
  const canFetch = !!(item || (key.trim() && (urls.codex || urls.claude)));
  async function discover() {
    setError("");
    setPending("fetch");
    try {
      const ids: string[] = await call("models", item ? { id: item.id } : { urls, key: key.trim() });
      setAvailable(ids);
      setQuery("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending("");
    }
  }
  async function checkConnection() {
    setError("");
    setProbe(null);
    setPending("test");
    try {
      const result: ProbeResult = await call("test", item ? { id: item.id } : { urls, key: key.trim() });
      setProbe(result);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending("");
    }
  }
  async function save() {
    setError("");
    setPending("save");
    try {
      if (item) await call("edit", { id: item.id, name, models: merged });
      else
        await call("save", {
          agent: urls.codex ? "codex" : "claude",
          name,
          urls,
          key: key.trim(),
          models: merged,
        });
      saved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending("");
    }
  }
  const filtered = available.filter((m) => m.toLowerCase().includes(query.trim().toLowerCase()));
  const chosen = new Set(models);
  return (
    <dialog
      ref={ref}
      className="wb-dialog wb-provider-edit"
      onCancel={(e) => {
        e.preventDefault();
        if (pending !== "save") close();
      }}
    >
      <div className="wb-row">
        <h2 className="wb-grow">{item ? "编辑供应商" : "添加供应商"}</h2>
        <button className="db-btn ghost" aria-label="关闭" disabled={pending === "save"} onClick={close}>
          ×
        </button>
      </div>
      <fieldset disabled={!!pending}>
        {!item && (
          <label>
            供应商
            <select aria-label="供应商" value={preset} onChange={(e) => choose(e.target.value)}>
              <option disabled value="">
                请选择供应商
              </option>
              {presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
              <option value="custom">其他 · 自定义</option>
            </select>
          </label>
        )}
        {(item || preset) && (
          <>
            <label>
              配置名称
              <input
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：项目专用"
              />
            </label>
            {preset === "custom" ? (
              <>
                <small>填写支持的协议地址，至少一项。两个地址共用密钥时需属于同一站点。</small>
                {(["codex", "claude"] as const).map((a) => (
                  <label key={a}>
                    {a === "codex" ? "Codex CLI · Responses" : "Claude Code · Anthropic Messages"} Base URL
                    <input
                      type="url"
                      placeholder="https://"
                      value={urls[a] || ""}
                      onChange={(e) => {
                        setUrls({ ...urls, [a]: e.target.value.trim() });
                        setKey("");
                        setAvailable([]);
                        setError("");
                        setProbe(null);
                      }}
                    />
                  </label>
                ))}
              </>
            ) : (
              <div className="wb-endpoints">
                {(["codex", "claude"] as const).map(
                  (a) =>
                    urls[a] && (
                      <small key={a}>
                        <b>{label(a)}</b> {urls[a]}
                      </small>
                    ),
                )}
              </div>
            )}
            {!item ? (
              <label>
                API Key
                <div className="wb-key">
                  <input
                    autoComplete="off"
                    type={visible ? "text" : "password"}
                    value={key}
                    onChange={(e) => {
                      setKey(e.target.value);
                      setAvailable([]);
                      setError("");
                      setProbe(null);
                    }}
                    placeholder="输入供应商提供的密钥"
                  />
                  <button type="button" onClick={() => setVisible(!visible)}>
                    {visible ? "隐藏" : "显示"}
                  </button>
                </div>
              </label>
            ) : (
              <small>沿用已保存的密钥和地址。如需更换，请添加新的供应商配置。</small>
            )}
            <div className="wb-row">
              <strong className="wb-grow">模型 · {models.length}</strong>
              <button type="button" className="db-btn" disabled={!canFetch} onClick={checkConnection}>
                {pending === "test" ? "测试中…" : "测试连通性"}
              </button>
              <button type="button" className="db-btn" disabled={!canFetch} onClick={discover}>
                {pending === "fetch" ? "正在获取…" : "自动获取"}
              </button>
            </div>
            {probe && (
              <div
                className={`wb-probe-result ${probe.ok ? "is-ok" : "is-fail"}`}
                role="status"
                title={probe.endpoint}
              >
                <span className="wb-probe-dot" aria-hidden="true" />
                <span className="wb-probe-msg">{probe.message}</span>
                {!probe.ok && (
                  <small className="wb-probe-meta">{probe.latencyMs} ms</small>
                )}
              </div>
            )}
            <div className="wb-row">
              <input
                className="wb-grow"
                aria-label="手动添加模型"
                placeholder="输入模型 ID，多个用逗号分隔"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeKey(e)) {
                    e.preventDefault();
                    setModels(merged);
                    setDraft("");
                  }
                }}
              />
              <button
                className="db-btn"
                disabled={!extra.length}
                onClick={() => {
                  setModels(merged);
                  setDraft("");
                }}
              >
                ＋ 添加
              </button>
            </div>
            {models.length > 0 && (
              <div className="wb-chips">
                {models.map((m) => (
                  <button
                    key={m}
                    title={"移除 " + m}
                    onClick={() => setModels(models.filter((v) => v !== m))}
                  >
                    {m} ×
                  </button>
                ))}
              </div>
            )}
            {available.length > 0 ? (
              <div className="wb-results">
                <div className="wb-row">
                  <input
                    className="wb-grow"
                    placeholder={"搜索 " + available.length + " 个可选模型"}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  <button
                    className="db-btn ghost"
                    onClick={() => setModels(Array.from(new Set([...models, ...filtered])))}
                  >
                    添加全部
                  </button>
                </div>
                <div>
                  {filtered.map((m) => (
                    <label key={m}>
                      <input
                        type="checkbox"
                        checked={chosen.has(m)}
                        onChange={(e) =>
                          setModels(e.target.checked ? [...models, m] : models.filter((x) => x !== m))
                        }
                      />
                      {m}
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <small>点击「自动获取」会用此密钥向供应商请求模型列表。也可以手动添加。</small>
            )}
          </>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="wb-row wb-footer">
        <button className="db-btn" disabled={pending === "save"} onClick={close}>
          取消
        </button>
        <button
          className="db-btn primary"
          disabled={!canFetch || !name.trim() || !merged.length || !!pending}
          onClick={save}
        >
          保存
        </button>
      </div>
    </dialog>
  );
}

function Picker({
  agent,
  initialTarget,
  config,
  active,
  items,
  preview,
  manage,
  busy,
}: {
  agent: "codex" | "claude";
  initialTarget: React.MutableRefObject<string>;
  config?: Config;
  active?: string;
  items: Profile[];
  preview: (p: Choice) => void;
  manage: () => void;
  busy: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const search = query.trim().toLowerCase();
  const current = items.find((i) => i.id === active);
  const official = !!config && !config.custom && !config.changed && !current;
  const title = !config
    ? "读取配置…"
    : config.changed
      ? "配置已变更"
      : current
        ? current.name + " · " + config.model
        : official
          ? "官方登录"
          : "现有配置 · " + (config.model || config.provider || config.endpoint);
  const options = (open ? items : [])
    .filter((p) => p.urls[agent])
    .map((p) => ({ ...p, models: p.models.filter((m) => (p.name + " " + m).toLowerCase().includes(search)) }))
    .filter((p) => p.models.length);
  function hide() {
    menu.current?.hidePopover();
    setOpen(false);
  }
  function show() {
    const el = menu.current!,
      rect = anchor.current!.getBoundingClientRect();
    setQuery("");
    setOpen(true);
    const above = innerHeight - rect.bottom < 300 && rect.top > innerHeight - rect.bottom;
    el.style.left = Math.max(10, rect.right - Math.min(innerWidth - 20, 310)) + "px";
    el.style.top = above ? "auto" : rect.bottom + 5 + "px";
    el.style.bottom = above ? innerHeight - rect.top + 5 + "px" : "auto";
    el.style.maxHeight = Math.min(400, (above ? rect.top : innerHeight - rect.bottom) - 15) + "px";
    el.showPopover();
    el.querySelector("input")?.focus();
  }
  useEffect(() => {
    if (initialTarget.current === agent) {
      initialTarget.current = "";
      show();
    }
  }, []);
  useEffect(() => {
    const el = menu.current!;
    const toggle = () => setOpen(el.matches(":popover-open"));
    const close = (e: Event) => {
      if (el.matches(":popover-open") && (!(e.target instanceof Node) || !el.contains(e.target))) hide();
    };
    el.addEventListener("toggle", toggle);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      el.removeEventListener("toggle", toggle);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);
  function select(p: Choice) {
    hide();
    preview(p);
  }
  return (
    <>
      <button
        className="db-btn wb-pick"
        aria-label={label(agent) + " 选择模型"}
        title={title}
        aria-expanded={open}
        ref={anchor}
        disabled={busy}
        onClick={() => (open ? hide() : show())}
      >
        <span>{title}</span>
        <ChevronDownIcon />
      </button>
      <div
        ref={menu}
        popover="auto"
        className="wb-picker"
        onKeyDown={(e) => {
          if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key) || isImeKey(e)) return;
          const buttons = Array.from(
            menu.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
          );
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (e.key === "Enter") {
            if (index < 0 && search && !e.repeat) buttons[0]?.click();
            return;
          }
          e.preventDefault();
          buttons[
            index < 0 ? 0 : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
          ]?.focus();
        }}
      >
        <div className="wb-find">
          <SearchIcon />
          <input
            aria-label="搜索模型"
            value={query}
            placeholder="搜索供应商或模型"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {config?.changed && (
          <small role="alert">
            {agent === "claude"
              ? "模型、服务地址、认证方式或配置路径与记录不符。"
              : "共享配置与上次写入不符。"}
            请核对 {config.path} 后刷新。
          </small>
        )}
        {config?.override && <small>ANTHROPIC_MODEL 可能覆盖所选模型。</small>}
        {"官方登录".includes(search) && (
          <button
            disabled={!config || config.changed || official}
            onClick={() => select({ agent, id: "official", name: "官方登录", model: "" })}
          >
            <span>{official ? "✓" : ""}</span>官方登录
          </button>
        )}
        {open &&
          options.map((p) => (
            <div key={p.id}>
              <small>{p.name}</small>
              {p.models.map((model) => {
                const selected = !config?.changed && p.id === active && model === config?.model;
                return (
                  <button
                    key={model}
                    disabled={selected || !config || config.changed}
                    onClick={() => select({ agent, id: p.id, name: p.name, model, url: p.urls[agent] })}
                  >
                    <span>{selected ? "✓" : ""}</span>
                    {model}
                  </button>
                );
              })}
            </div>
          ))}
        {!options.length && (
          <small>{search ? "无匹配模型" : "尚未添加适用于 " + label(agent) + " 的模型"}</small>
        )}
        {active && !search && (
          <button
            disabled={!config || config.changed}
            onClick={() => select({ agent, id: "restore", name: "首次切换前的配置", model: "" })}
          >
            <span />
            恢复原配置
          </button>
        )}
        <button
          className="wb-manage-models"
          onClick={() => {
            hide();
            manage();
          }}
        >
          管理模型与供应商
        </button>
      </div>
    </>
  );
}

export function useProviders(initialAgent: string, manage: () => void) {
  const initialTarget = useRef(initialAgent);
  const [items, setItems] = useState<Profile[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [active, setActive] = useState<Record<string, string>>({});
  const [configs, setConfigs] = useState<Record<string, Config>>({});
  const [editing, setEditing] = useState<{ item?: Profile }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [toast, setToast] = useState("");
  const [testingId, setTestingId] = useState<string>("");
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>({});
  const [confirm, setConfirm] = useState<(Ticket & { p: Choice }) | null>(null);
  const popup = useRef<HTMLDialogElement>(null);
  const seq = useRef(0);
  const title = confirm?.p.agent === "codex" ? "Codex" : "Claude";
  useEffect(() => {
    if (confirm) popup.current?.showModal();
  }, [confirm]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 5500);
    return () => clearTimeout(id);
  }, [toast]);
  async function refresh() {
    const turn = ++seq.current;
    const errors: string[] = [];
    const settings = async (agent: string) => {
      try {
        return await call("settings", { agent });
      } catch (e) {
        errors.push(errorText(e));
      }
    };
    const list = call("list").then((data) => {
      if (turn !== seq.current) return;
      setItems(data.items);
      setPresets(data.presets);
      setActive(data.active);
    });
    const loadConfig = async (agent: string) => {
      const cfg = await settings(agent);
      if (turn === seq.current) setConfigs((old) => ({ ...old, [agent]: cfg }));
    };
    await Promise.all([list, loadConfig("codex"), loadConfig("claude")]);
    if (seq.current !== turn) return;
    setNotice(errors.join(" "));
  }
  useEffect(() => {
    void refresh().catch((e) => setNotice(errorText(e)));
    return () => {
      seq.current++;
    };
  }, []);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    setToast("");
    try {
      await fn();
    } catch (e) {
      setNotice(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function preview(p: Choice) {
    void act(async () => {
      const result = await call("preview", { agent: p.agent, id: p.id, model: p.model });
      setConfirm({ ...result, p });
    });
  }
  async function testProfile(p: Profile) {
    if (testingId) return;
    setTestingId(p.id);
    try {
      const result: ProbeResult = await call("test", { id: p.id });
      setProbeResults((old) => ({ ...old, [p.id]: result }));
    } catch (e) {
      setProbeResults((old) => ({
        ...old,
        [p.id]: { ok: false, latencyMs: 0, endpoint: "", message: errorText(e) },
      }));
    } finally {
      setTestingId("");
    }
  }
  const picker = (a: string) =>
    a === "codex" || a === "claude" ? (
      <Picker
        agent={a}
        initialTarget={initialTarget}
        config={configs[a]}
        active={active[a]}
        items={items}
        busy={busy}
        preview={preview}
        manage={manage}
      />
    ) : null;
  const panel = (
    <>
      <div className="wb-row wb-config-head">
        <h3 className="wb-grow">自定义供应商</h3>
        <button className="db-btn" onClick={() => setEditing({})} disabled={!presets.length || busy}>
          ＋ 添加供应商
        </button>
      </div>
      <p className="wb-muted">保存后，在「Agent 配置」中选择模型。每个 CLI 只展示支持其协议的供应商。</p>
      {items.length === 0 && (
        <div className="wb-no-providers">还没有自定义供应商。可继续使用原有登录或配置。</div>
      )}
      {items.map((p) => {
        const result = probeResults[p.id];
        const isTesting = testingId === p.id;
        return (
          <div className="wb-provider" key={p.id}>
            <div className="wb-provider-main">
              <details>
                <summary>
                  <b>{p.name}</b> <span>{p.models.length} 个模型</span>
                  <small>{routesLabel(p.urls)}</small>
                </summary>
                <div className="wb-chips">
                  {p.models.map((m) => (
                    <span key={m}>{m}</span>
                  ))}
                </div>
              </details>
              {result && (
                <div
                  className={`wb-probe-result ${result.ok ? "is-ok" : "is-fail"}`}
                  role="status"
                  title={result.endpoint}
                >
                  <span className="wb-probe-dot" aria-hidden="true" />
                  <span className="wb-probe-msg">{result.message}</span>
                  {!result.ok && result.latencyMs > 0 && (
                    <small className="wb-probe-meta">{result.latencyMs} ms</small>
                  )}
                  <button
                    type="button"
                    className="wb-probe-close"
                    aria-label="关闭测试结果"
                    onClick={() =>
                      setProbeResults((old) => {
                        const next = { ...old };
                        delete next[p.id];
                        return next;
                      })
                    }
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
            <div className="wb-provider-actions">
              <button
                type="button"
                className="db-btn ghost"
                disabled={busy || !!testingId}
                onClick={() => void testProfile(p)}
              >
                {isTesting ? "测试中…" : "测试"}
              </button>
              <button className="db-btn ghost" disabled={busy} onClick={() => setEditing({ item: p })}>
                编辑
              </button>
              <button
                className="db-btn ghost"
                disabled={busy || Object.values(active).includes(p.id)}
                onClick={() => {
                  if (window.confirm("删除 " + p.name + " 的所有模型和密钥？"))
                    void act(async () => {
                      await call("delete", { id: p.id, agent: p.urls.codex ? "codex" : "claude" });
                      setProbeResults((old) => {
                        const next = { ...old };
                        delete next[p.id];
                        return next;
                      });
                      await refresh();
                    });
                }}
              >
                删除
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
  const dialogs = (
    <>
      {notice && !confirm && <div role="alert">{notice}</div>}
      {busy && !confirm && !toast && (
        <div className="db-toast wb-switch-toast" aria-live="polite">
          正在核对配置…
        </div>
      )}
      {toast && (
        <div className="db-toast wb-switch-toast" aria-live="polite">
          {toast}
        </div>
      )}
      {editing && (
        <Editor
          item={editing.item}
          presets={presets}
          close={() => setEditing(undefined)}
          saved={() => {
            setEditing(undefined);
            void act(async () => {
              await refresh();
              setToast("已保存。请在「Agent 配置」中选择模型。");
            });
          }}
        />
      )}
      {confirm && (
        <dialog
          className="wb-dialog wb-confirm"
          ref={popup}
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) setConfirm(null);
          }}
        >
          <h2>切换配置会影响 {title} 桌面端</h2>
          <p>
            {confirm.current} →{" "}
            <strong>{[confirm.p.name, confirm.p.model].filter(Boolean).join(" · ")}</strong>
          </p>
          {confirm.p.url && <p className="wb-muted">{confirm.p.url}</p>}
          {confirm.p.id === "official" && (
            <p>移除用户配置中的自定义路由，保留原有登录记录。若尚未登录，请重启后在对应平台登录。</p>
          )}
          {confirm.p.agent === "claude" && confirm.p.id !== "restore" && (
            <p>将备份并替换旧的密钥、模型和服务地址。可从模型菜单恢复原配置。</p>
          )}
          <small>{confirm.path}</small>
          <p>所有课题和 CLI 共用这份配置。新请求可能发往所选服务并产生费用。</p>
          <p>请保存工作，完全退出 {title} 桌面端，包括托盘及后台进程。</p>
          <p role="status">{confirm.warning || "未发现对应桌面进程，写入前会再次检查。"}</p>
          {notice && <p role="alert">{notice}</p>}
          <div className="wb-row wb-footer">
            <button autoFocus className="db-btn" disabled={busy} onClick={() => setConfirm(null)}>
              取消
            </button>
            {(confirm.warning || notice) && (
              <button className="db-btn" disabled={busy} onClick={() => preview(confirm.p)}>
                重新检测
              </button>
            )}
            <button
              className="db-btn primary"
              disabled={busy || !!confirm.warning || !!notice}
              onClick={() =>
                void act(async () => {
                  const msg = await call("apply", {
                    agent: confirm.p.agent,
                    id: confirm.p.id,
                    model: confirm.p.model,
                    ticket: confirm.ticket,
                    consent: true,
                  });
                  setConfirm(null);
                  setToast(
                    msg.includes("进程变化")
                      ? msg
                      : "已切换至 " +
                          [confirm.p.name, confirm.p.model].filter(Boolean).join(" · ") +
                          "。请重启 " +
                          title +
                          " 桌面端，并重新打开 CLI 会话。",
                  );
                  await refresh();
                })
              }
            >
              确定
            </button>
          </div>
        </dialog>
      )}
    </>
  );
  return { picker, panel, dialogs };
}
