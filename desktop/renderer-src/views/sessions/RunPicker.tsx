import React, { useEffect, useState } from "react";
import type { ChatRun } from "../../chat-types.js";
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
        status: "active",
        includeArchived: false,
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
        aria-label="查找已有任务"
        value={filter}
        maxLength={200}
        placeholder="按任务名称查找"
        onChange={(e) => search(e.target.value)}
      />
      {filter.trim() === query && (
        <>
          {page.pending}
          {page.value && (
            <>
              {!page.value.runs.length && <small>没有找到可关联的任务。</small>}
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

export function RunPicker({
  topicId,
  value,
  change,
  actions,
}: {
  topicId: string;
  value: RunChoice;
  change: (choice: RunChoice) => void;
  actions?: (run: ChatRun) => React.ReactNode;
}) {
  const [searching, show] = useState(false);
  const { runs, currentRunId } = value;
  const update = (items: RunChoice["runs"]) => change(chooseRuns(items, currentRunId));
  const group = React.useId();
  return (
    <section className="db-run-picker" aria-label="关联任务">
      <div className="db-role-line">
        <div>
          <strong>关联任务</strong> · {runs.length}
        </div>
        <button className="db-btn" aria-expanded={searching} onClick={() => show(!searching)}>
          {searching ? "收起查找" : "关联已有任务"}
        </button>
        <button
          className="db-btn"
          disabled={runs.some((r) => r.requestId)}
          onClick={() =>
            update([...runs, { id: "new", title: "", status: "active", requestId: crypto.randomUUID() }])
          }
        >
          新建探索任务
        </button>
      </div>
      <small>
        {currentRunId
          ? "成果默认写入当前任务。解除关联不会移动或删除文件。"
          : runs.length
            ? "当前没有可用任务，可继续在会话目录工作。"
            : "可暂不关联任务，直接在会话目录工作。"}
      </small>
      {runs.map((run) => {
        const active = run.status === "active";
        const label = run.title || "新任务";
        return (
          <div className="db-run-row" key={run.id}>
            <label title={run.directoryPath || run.id}>
              <input
                type="radio"
                name={group}
                disabled={!active}
                checked={currentRunId === run.id}
                aria-label={"设为当前任务 · " + label}
                onChange={() => change({ runs, currentRunId: run.id })}
              />
              <span>
                {run.requestId ? "新探索任务" : label}
                <small>
                  {run.requestId ? "保存时创建" : run.id.slice(-6)}
                  {currentRunId === run.id
                    ? " · 当前"
                    : !active
                      ? run.status === "archived"
                        ? " · 已归档"
                        : " · 不可用"
                      : ""}
                </small>
              </span>
            </label>
            {!run.requestId && actions?.(run)}
            <button
              aria-label={"解除关联 · " + label}
              onClick={() => update(runs.filter((r) => r.id !== run.id))}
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
                  update(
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
      {searching && <RunSearch topicId={topicId} selected={runs} add={(run) => update([...runs, run])} />}
    </section>
  );
}
