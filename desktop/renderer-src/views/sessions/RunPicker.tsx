import { pluginLabel } from "../../plugin-labels.js";
import React, { useEffect, useState } from "react";
import type { ChatArtifact, ChatRun } from "../../chat-types.js";
import { useRead } from "../RoleUI.js";
import { chooseRuns, type RunChoice } from "./RoleActions.js";

// 仅在用户展开搜索时读取当前页。已关联任务独立保存，不随搜索结果消失。
function RunSearch({
  topicId,
  selected,
  add,
}: {
  topicId: string;
  selected: ChatRun[];
  add: (run: ChatRun) => void;
}) {
  const [filter, search] = useState("");
  const [query, apply] = useState("");
  const [cursors, move] = useState<string[]>([]);
  useEffect(() => {
    if (filter.trim() === query) return;
    const timer = setTimeout(() => {
      apply(filter.trim());
      move([]);
    }, 240);
    return () => clearTimeout(timer);
  }, [filter, query]);
  const cursor = cursors.at(-1);
  const page = useRead(
    async () => {
      const data = await window.dashbear.listRuns({
        topicId,
        limit: 20,
        cursor,
        search: query || undefined,
      });
      return {
        runs: (data.items || []).map((item: { run: ChatRun } | ChatRun) =>
          "run" in item ? item.run : item,
        ) as ChatRun[],
        next: data.nextCursor as string | undefined,
      };
    },
    JSON.stringify([topicId, query, cursor]),
  );
  const next = page.value?.next;
  return (
    <div className="db-run-search">
      <input
        className="db-role-input"
        type="search"
        autoFocus
        aria-label="查找已有通用任务"
        value={filter}
        maxLength={200}
        placeholder="按任务名称查找通用 Run"
        onChange={(e) => search(e.target.value)}
      />
      {filter.trim() === query && (
        <>
          {page.pending}
          {page.value && (
            <>
              {!page.value.runs.length && <small>没有找到可关联的通用任务。</small>}
              <div className="db-run-results">
                {page.value.runs.map((run) => {
                  const linked = selected.some((r) => r.id === run.id);
                  return (
                    <button
                      key={run.id}
                      disabled={linked}
                      title={run.directoryPath || run.id}
                      onClick={() => add(run)}
                    >
                      <span>{run.title}</span>
                      <small>
                        {run.id.slice(-6)} · {linked ? "已关联" : "＋ 关联"}
                      </small>
                    </button>
                  );
                })}
              </div>
              {(cursor || next) && (
                <div className="db-role-line">
                  <button disabled={!cursor} onClick={() => move(cursors.slice(0, -1))}>
                    上一页
                  </button>
                  <button disabled={!next} onClick={() => next && move([...cursors, next])}>
                    下一页
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export function ArtifactSearch({
  cite = false,
  topicId,
  selected,
  add,
}: {
  topicId: string;
  cite?: boolean;
  selected: ChatArtifact[];
  add: (artifact: ChatArtifact) => void;
}) {
  const [filter, search] = useState("");
  const [query, apply] = useState("");
  useEffect(() => {
    if (filter.trim() === query) return;
    const timer = setTimeout(() => apply(filter.trim()), 200);
    return () => clearTimeout(timer);
  }, [filter, query]);
  const page = useRead(
    async () => {
      if (typeof window.dashbear.listTopicArtifacts !== "function") return [];
      const list = await window.dashbear.listTopicArtifacts({
        topicId,
        query: query || undefined,
        limit: 40,
      });
      return Array.isArray(list) ? list : [];
    },
    JSON.stringify(["artifacts", topicId, query]),
  );
  return (
    <div className="db-run-search">
      <input
        className="db-role-input"
        type="search"
        autoFocus
        aria-label="查找产物工作区"
        value={filter}
        maxLength={200}
        placeholder="搜索图示、论文或新闻期号产物工作区…"
        onChange={(e) => search(e.target.value)}
      />
      {filter.trim() === query && (
        <>
          {page.pending}
          {page.value && (
            <>
              {!page.value.length && (
                <small>暂无可关联的产物工作区（可先在对应插件台创建图示、论文或期号）。</small>
              )}
              <div className="db-run-results">
                {page.value.map((item) => {
                  const linked = selected.some((a) => a.id === item.id);
                  return (
                    <button
                      key={item.id}
                      disabled={linked}
                      title={item.relativeDir || item.id}
                      onClick={() =>
                        add({
                          id: item.id,
                          pluginId: item.pluginId,
                          pluginName: item.pluginName && pluginLabel(item.pluginId, item.pluginName),
                          kind: item.kind,
                          key: item.key,
                          title: item.title,
                          relativeDir: item.relativeDir,
                          readmePath: item.readmePath,
                          readmeExists: item.readmeExists,
                          status: "active",
                        })
                      }
                    >
                      <span>
                        {item.pluginName ? `[${pluginLabel(item.pluginId, item.pluginName)}] ` : ""}
                        {item.title}
                      </span>
                      <small>
                        {item.key} · {linked ? "已绑定" : cite ? "引用" : "＋ 绑定"}
                      </small>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

export function RunPicker({
  topicId,
  value,
  change,
  actions,
  artifactActions,
}: {
  topicId: string;
  value: RunChoice;
  change: (choice: RunChoice) => void;
  actions?: (run: ChatRun) => React.ReactNode;
  artifactActions?: (artifact: ChatArtifact) => React.ReactNode;
}) {
  const { runs, currentRunId, artifacts, currentArtifactKey } = value;
  const [axis, setAxis] = useState<"run" | "artifact">(() =>
    artifacts.length > 0 && runs.length === 0 ? "artifact" : "run",
  );
  const [searchingRun, showRunSearch] = useState(false);
  const [searchingArt, showArtSearch] = useState(false);
  const updateRuns = (items: RunChoice["runs"]) =>
    change(chooseRuns(items, currentRunId, artifacts, currentArtifactKey));
  const updateArtifacts = (items: ChatArtifact[]) =>
    change(chooseRuns(runs, currentRunId, items, currentArtifactKey));
  const runGroup = React.useId();
  const artGroup = React.useId();

  return (
    <section className="db-run-picker" aria-label="双轴工作区关联">
      <div className="db-axis-tabs" role="tablist" aria-label="工作区轴向选择">
        <button
          type="button"
          role="tab"
          aria-selected={axis === "run"}
          className={axis === "run" ? "is-active" : ""}
          onClick={() => setAxis("run")}
        >
          通用 Run{runs.length > 0 ? ` · ${runs.length}` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={axis === "artifact"}
          className={axis === "artifact" ? "is-active" : ""}
          onClick={() => setAxis("artifact")}
        >
          产物工作区{artifacts.length > 0 ? ` · ${artifacts.length}` : ""}
        </button>
      </div>

      {axis === "run" ? (
        <>
          <div className="db-role-line">
            <div>
              <strong>通用 Run（行动轴）</strong> · {runs.length}
            </div>
            <button type="button" className="db-btn" aria-expanded={searchingRun} onClick={() => showRunSearch(!searchingRun)}>
              {searchingRun ? "收起查找" : "关联已有任务"}
            </button>
            <button
              type="button"
              className="db-btn"
              disabled={runs.some((r) => r.requestId)}
              onClick={() =>
                updateRuns([...runs, { id: "new", title: "", requestId: crypto.randomUUID() }])
              }
            >
              新建探索任务
            </button>
          </div>
          <small>
            {currentRunId
              ? "代码改造与跨产物综合成果写入当前通用 Run。解除关联不会移动或删除文件。"
              : artifacts.length
                ? "当前聚焦于产物工作区，可按需额外关联通用 Run 实现双轴联动。"
                : "可选择绑定通用 Run，或切到「产物工作区」直接围绕单张图/单篇论文工作。"}
          </small>
          {runs.map((run) => {
            const active = !run.unavailable;
            const label = run.title || "新任务";
            return (
              <div className="db-run-row" key={run.id}>
                <label title={run.directoryPath || run.id}>
                  <input
                    type="radio"
                    name={runGroup}
                    disabled={!active}
                    checked={currentRunId === run.id}
                    aria-label={"设为当前任务 · " + label}
                    onChange={() => change({ runs, currentRunId: run.id, artifacts, currentArtifactKey })}
                  />
                  <span>
                    {run.requestId ? "新探索任务" : label}
                    <small>
                      {run.requestId ? "保存时创建" : run.id.slice(-6)}
                      {currentRunId === run.id
                        ? " · 当前"
                        : !active
                          ? " · 不可用"
                          : ""}
                    </small>
                  </span>
                </label>
                {!run.requestId && actions?.(run)}
                <button
                  type="button"
                  aria-label={"解除关联 · " + label}
                  onClick={() => updateRuns(runs.filter((r) => r.id !== run.id))}
                >
                  移除
                </button>
                {run.requestId && (
                  <input
                    className="db-role-input"
                    aria-label="探索任务名称"
                    placeholder="填写任务名称"
                    maxLength={160}
                    autoFocus
                    value={run.title}
                    onChange={(e) =>
                      updateRuns(
                        runs.map((r) =>
                          r === run ? { ...r, title: e.target.value, requestId: crypto.randomUUID() } : r,
                        ),
                      )
                    }
                  />
                )}
              </div>
            );
          })}
          {searchingRun && <RunSearch topicId={topicId} selected={runs} add={(run) => updateRuns([...runs, run])} />}
        </>
      ) : (
        <>
          <div className="db-role-line">
            <div>
              <strong>产物工作区（产物轴）</strong> · {artifacts.length}
            </div>
            <button type="button" className="db-btn" aria-expanded={searchingArt} onClick={() => showArtSearch(!searchingArt)}>
              {searchingArt ? "收起查找" : "选择产物工作区"}
            </button>
          </div>
          <small>
            {currentArtifactKey
              ? "围绕单个产物（单张图/单篇论文/单期新闻）动工时，脚本、数据与前因后果直接沉淀在该产物目录及 README.md 中，无需另建通用 Run。"
              : "绑定具体产物工作区后，AI 会先读其 README.md 了解前因后果，并在该目录内直接施工。"}
          </small>
          {artifacts.map((art) => {
            const active = art.status === "active";
            return (
              <div className="db-run-row" key={art.id}>
                <label title={art.relativeDir || art.directoryPath || art.id}>
                  <input
                    type="radio"
                    name={artGroup}
                    disabled={!active}
                    checked={currentArtifactKey === art.id}
                    aria-label={"设为当前产物工作区 · " + art.title}
                    onChange={() => change({ runs, currentRunId, artifacts, currentArtifactKey: art.id })}
                  />
                  <span>
                    {art.pluginName ? `[${pluginLabel(art.pluginId, art.pluginName)}] ` : ""}
                    {art.title}
                    <small>
                      {art.relativeDir || art.key}
                      {currentArtifactKey === art.id ? " · 当前" : !active ? " · 不可用" : ""}
                    </small>
                  </span>
                </label>
                {artifactActions?.(art)}
                <button
                  type="button"
                  aria-label={"解除绑定 · " + art.title}
                  onClick={() => updateArtifacts(artifacts.filter((a) => a.id !== art.id))}
                >
                  移除
                </button>
              </div>
            );
          })}
          {searchingArt && (
            <ArtifactSearch
              topicId={topicId}
              selected={artifacts}
              add={(art) => updateArtifacts([...artifacts, art])}
            />
          )}
        </>
      )}
    </section>
  );
}
