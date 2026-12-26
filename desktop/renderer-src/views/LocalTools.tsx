import { globalViewTitles } from "../types.js";
import { useProviders } from "./ProviderModels.js";
import { ModelPolicyPanel } from "./ModelPolicyPanel.js";
import React, { useEffect, useRef, useState } from "react";
import { installing, installTools, watchInstallation, type Installation, type Tool } from "./tool-install.js";
import "./workbench.css";

export type { Tool } from "./tool-install.js";

const names: Record<string, string> = {
  codex: "Codex CLI",
  claude: "Claude Code",
  agy: "Antigravity",
  mcode: "MiniMax Code",
  shell: "Shell",
  herdr: "Herdr",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  kimi: "Kimi Code",
  qwen: "Qwen Code",
};
export const toolName = (id: string) => names[id] || id;
export const message = (e: unknown) =>
  String(e).replace(/^(?:Error:\s*|Error invoking remote method '[^']+':\s*)+/, "");

// Both the dialog and the management page can be closed while an upgrade runs.
// Keep the operation and its verified result for this renderer session only.
type Update = { tool: Tool; rows: Tool[]; task: Promise<Tool[]> };
let running: Update | undefined;
type UpdateInfo = { latest: string; available: boolean; error?: string };
function InstallStatus({ job }: { job: Installation }) {
  const panel = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { ids, index, started, progress: { stage, percent } } = job;
  const phase = {
    prepare: "正在检查本机环境",
    winget: "正在通过 WinGet 获取并安装组件",
    download: "正在下载安装包",
    install: "正在安装",
    verify: "正在核对版本",
  }[stage];
  const name = toolName(ids[index]);
  return (
    <div className="wb-install-status" ref={panel}>
      <div className="wb-row">
        <strong className="wb-grow" aria-live="polite">
          {ids.length > 1 && (index + 1) + " / " + ids.length + " · "}
          {name} · {phase}{percent != null && " " + percent + "%"}
        </strong>
        <span className="wb-muted">已用 {Math.max(0, Math.floor((now - started) / 1000))} 秒</span>
      </div>
      <div className="wb-update-track" role="progressbar" aria-label={name + " · " + phase}
        aria-valuenow={percent}>
        {percent != null && <span style={{ width: percent + "%" }} />}
      </div>
    </div>
  );
}

export function AgentManager({ agent = "" }: { agent?: string }) {
  return (
    <div className="db-page-scroll wb wb-manager">
      <section>
        <h2>{globalViewTitles.agents}</h2>
        <p className="wb-muted">管理本机 AI 工具、模型供应商，以及主 Bot 的模型调度与偏好策略。</p>
        <LocalTools initialAgent={agent} />
      </section>
    </div>
  );
}
export function LocalTools({
  onClose,
  need,
  initialAgent = "",
}: {
  onClose?: () => void;
  need?: string;
  initialAgent?: string;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<"agents" | "providers" | "policy">("agents"),
    [tools, setTools] = useState<Tool[]>([]);
  const [busy, setBusy] = useState(""),
    [note, setNote] = useState("");
  const [installation, setInstallation] = useState<Installation>();
  const [updating, setUpdating] = useState("");
  const models = useProviders(initialAgent, () => setTab("providers"));
  const [updates, setUpdates] = useState<Record<string, UpdateInfo>>({});
  const round = useRef(0);
  const checking = tools.some((t) => t.selected && t.updateVia && !updates[t.id]);
  const count = Object.values(updates).filter((u) => u.available).length;
  function checkVersion({ id, selected, version, updateVia }: Tool) {
    if (!selected || !updateVia) return;
    const request = round.current;
    void window.dashbear
      .desk("checkUpdate", { id, selected, version })
      .catch((e) => ({ latest: "", available: false, error: message(e) }))
      .then((info) => {
        if (request === round.current) setUpdates((prev) => ({ ...prev, [id]: info }));
      });
  }
  function checkVersions(rows: Tool[]) {
    round.current++;
    setTools(rows);
    setUpdates({});
    rows.forEach(checkVersion);
  }
  function retryVersion(tool: Tool) {
    setUpdates((prev) => {
      const next = { ...prev };
      delete next[tool.id];
      return next;
    });
    checkVersion(tool);
  }
  async function scan(resetNote = true, refresh = true) {
    const request = ++round.current;
    setBusy("正在检测…");
    if (resetNote) setNote("");
    try {
      const rows = await window.dashbear.desk("tools", { refresh });
      if (request === round.current) checkVersions(rows);
    } catch (e) {
      if (request === round.current) {
        setTools([]);
        setUpdates({});
        setNote(message(e));
      }
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    modal.current?.showModal();
    return () => {
      round.current++;
    };
  }, []);
  useEffect(() => watchInstallation((job) => {
    const { rows, ids, index, result } = job;
    setInstallation(result ? undefined : job);
    if (!result) {
      if (job.progress.stage === "prepare") {
        round.current++;
        setUpdates({});
      }
      setBusy("关闭此页后安装仍会继续。");
      setTools(rows);
      return;
    }
    setBusy("");
    if (result === "failed") {
      setNote((index ? ids.slice(0, index).map(toolName).join("、") + " 已安装。" : "") +
        toolName(ids[index]) + " 安装失败。" + message(job.error));
      void scan(false);
    } else {
      checkVersions(rows);
      setNote(ids.map(toolName).join("、") + " 已安装并通过版本检查。" +
        (need && need !== "all" ? "关闭此窗口后可继续新建会话。" : ""));
    }
  }), []);
  useEffect(() => {
    if (tab !== "agents" || busy || installing()) return;
    if (running) void watchUpdate(running);
    else if (!tools.length) void scan(true, false);
  }, [tab]);
  async function watchUpdate(job: Update) {
    const { tool } = job;
    const name = toolName(tool.id);
    round.current++;
    setTools(job.rows);
    setBusy("正在更新 " + name + "…");
    setUpdating(tool.id);
    try {
      const rows = await job.task;
      const next = rows.find((t) => t.id === tool.id);
      if (!next?.selected || !next.version) throw Error("无法核对更新后的版本，请点击「检查更新」重试。");
      const changed = tool.version && tool.version !== next.version;
      checkVersions(rows);
      setNote(
        changed
          ? name + " 已更新，" + tool.version + " → " + next.version + "。请重新打开会话。"
          : name + (tool.version ? " 版本未变，当前为 " : " 当前版本为 ") + next.version + "。",
      );
    } catch (e) {
      setUpdating("");
      setNote(name + " 更新失败。" + message(e));
      await scan(false);
    } finally {
      if (running === job) running = undefined;
      setUpdating("");
      setBusy("");
    }
  }
  async function manage(ids: string[], action: string, value?: string) {
    const label = (
      { install: "安装", upgrade: "更新", uninstall: "卸载", select: "选择版本" } as Record<string, string>
    )[action];
    const tool = tools.find((t) => t.id === ids[0]);
    if (
      action !== "select" &&
      !window.confirm(
        "通过 " +
          (action === "upgrade" ? tool?.updateVia : "WinGet") +
          " " +
          label +
          " " +
          ids.map(toolName).join("、") +
          "？请先保存工作。" +
          (action === "upgrade" ? "\n" + tool?.selected : ""),
      )
    )
      return;
    setNote("");
    if (action === "install") {
      return installTools(ids, tools);
    }
    if (action === "upgrade" && tool) {
      running ??= { tool, rows: tools, task: window.dashbear.desk("manage", { id: tool.id, action, value }) };
      return watchUpdate(running);
    }
    try {
      round.current++;
      let rows: Tool[] = [];
      for (const id of ids) {
        setBusy(label + " " + toolName(id) + "…");
        rows = await window.dashbear.desk("manage", { id, action, value });
        setTools(rows);
      }
      checkVersions(rows);
      setNote(label + "操作已返回，已重新检测。请核对下方版本并重新打开会话。");
    } catch (e) {
      setNote(message(e));
      await scan(false);
    } finally {
      setBusy("");
    }
  }
  const missing = tools.filter((t) => !t.selected && t.package && (t.id === "herdr" || t.id === need));
  const herdr = tools.find((t) => t.id === "herdr");
  const agents = tools.filter((t) => t.id !== "herdr" && (t.selected || ["codex", "claude"].includes(t.id)));
  const toolRow = (t: Tool) => (
    <div key={t.id} className="wb-item" data-tool={t.id}>
      <div className="wb-grow">
        <strong>{toolName(t.id)}</strong>　{t.version || (t.selected ? "已发现" :
          installation?.ids.includes(t.id) ? "" : "未安装")}
        {t.updateVia && <span className="wb-channel">{t.updateVia}</span>}
        {t.candidates.length > 1 ? (
          <select
            aria-label={toolName(t.id) + " 路径"}
            value={t.selected}
            disabled={!!busy}
            onChange={(e) => void manage([t.id], "select", e.target.value)}
          >
            {t.candidates.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        ) : (
          <small>{t.selected || t.package}</small>
        )}
        {updates[t.id]?.error && !updating && (
          <small className="wb-check-error">{updates[t.id].error}</small>
        )}
        {updating === t.id && (
          <div
            className="wb-update-track"
            role="progressbar"
            aria-label={"正在更新 " + toolName(t.id)}
          />
        )}
      </div>
      {!t.selected && t.package && (
        <button className={t.id === "herdr" ? "db-btn primary" : "db-btn"}
          disabled={!!busy} onClick={() => void manage([t.id], "install")}>
          {installation?.ids[installation.index] === t.id ? "安装中…" :
            installation?.ids.includes(t.id) ? "等待安装" : "安装 " + toolName(t.id)}
        </button>
      )}
      {t.id !== "herdr" && models.picker(t.id)}
      {t.selected && t.updateVia && (
        <button
          className={
            "db-btn wb-update-button" + (updates[t.id]?.available && !busy ? " primary" : "")
          }
          disabled={!!busy || (!updates[t.id]?.available && !updates[t.id]?.error)}
          title={
            updates[t.id]?.error ||
            (updates[t.id]?.latest ? "渠道版本 " + updates[t.id].latest : undefined)
          }
          onClick={() => updates[t.id]?.error ? retryVersion(t) : void manage([t.id], "upgrade", t.selected)}
        >
          {updating === t.id
            ? "更新中…"
            : !updates[t.id]
              ? "检查中…"
              : updates[t.id].error
                ? "重新检查"
                : updates[t.id].available
                  ? "更新至 " + updates[t.id].latest
                  : "已是最新版本"}
        </button>
      )}
      {t.selected && !t.updateVia && <span className="wb-muted">原渠道更新</span>}
      {t.managed && (
        <button
          className="db-btn ghost"
          disabled={!!busy}
          onClick={() => void manage([t.id], "uninstall")}
        >
          卸载
        </button>
      )}
    </div>
  );
  const contents = (
    <>
      {onClose && (
        <div className="wb-row">
          <h2 className="wb-grow">{globalViewTitles.agents}</h2>
          <button className="db-btn ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      )}
      <div className="wb-tabs" role="tablist" aria-label="AI 工具与调度分区">
        <button type="button" role="tab" aria-selected={tab === "agents"} aria-pressed={tab === "agents"} onClick={() => setTab("agents")}>
          Agent 配置
        </button>
        <button type="button" role="tab" aria-selected={tab === "providers"} aria-pressed={tab === "providers"} onClick={() => setTab("providers")}>
          模型与供应商
        </button>
        <button type="button" role="tab" aria-selected={tab === "policy"} aria-pressed={tab === "policy"} onClick={() => setTab("policy")}>
          调度与偏好
        </button>
      </div>
      {installation && <InstallStatus job={installation} />}
      {note && <p role="status">{note}</p>}
      {models.dialogs}
      {tab === "providers" ? (
        models.panel
      ) : tab === "policy" ? (
        <ModelPolicyPanel />
      ) : (
        <>
          <div className="wb-row">
            <span className="wb-grow wb-muted">
              {busy ||
                "已发现 " +
                  tools.filter((t) => t.selected).length +
                  " 个本机工具" +
                  (checking ? " · 正在检查更新…" : count ? " · " + count + " 个可更新" : "")}
            </span>
            <button
              className="db-btn wb-check-all"
              title="重新发现 CLI 并检查所有可管理工具的版本"
              disabled={!!busy || checking}
              onClick={() => void scan()}
            >
              {checking && !busy ? "检查中…" : "检查更新"}
            </button>
          </div>
          {!installation && need && missing.some((t) => t.id !== "herdr") && (
            <p>
              <button
                className="db-btn primary"
                disabled={!!busy}
                onClick={() =>
                  void manage(
                    missing.map((t) => t.id),
                    "install",
                  )
                }
              >
                {missing.length > 1 ? "一起安装 · " : "安装本次会话所需的 "}
                {missing.map((t) => toolName(t.id)).join(" + ")}
              </button>
            </p>
          )}
          {herdr && (
            <section className="wb-runtime" aria-label="会话运行环境">
              <h3>会话运行环境</h3>
              <div className="wb-muted">
                内置 CLI 和 Shell 会话都需要 Herdr 来运行和保留终端。仅接入外部 AI 时无需安装。
                {!herdr.selected && !herdr.package && "请先在系统中安装 Herdr，再点击「检查更新」。"}
              </div>
              {toolRow(herdr)}
            </section>
          )}
          {agents.length > 0 && (
            <section className="wb-agents" aria-label="AI 命令行工具">
              <h3>AI 命令行工具</h3>
              <div className="wb-muted">按需安装你使用的 Agent，首次使用时在对应工具中登录。</div>
              {agents.map(toolRow)}
            </section>
          )}
          <p className="wb-muted">
            {herdr?.package && "安装由 WinGet 完成。"}点击「检查更新」可重新检测本机工具。路径选择对新会话生效。
          </p>
        </>
      )}
    </>
  );
  return onClose ? (
    <dialog className="wb-dialog wb" ref={modal} onCancel={onClose}>
      {contents}
    </dialog>
  ) : (
    contents
  );
}

export default function ToolsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="db-btn" onClick={() => setOpen(true)}>
        {globalViewTitles.agents}
      </button>
      {open && <LocalTools onClose={() => setOpen(false)} />}
    </>
  );
}
