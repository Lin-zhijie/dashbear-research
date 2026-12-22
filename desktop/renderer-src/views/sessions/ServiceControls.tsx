// 只允许用户主动改变当前服务的工作模式。上下文占用、账户额度、目标分别来自不同协议。
import React, { useState } from "react";
import type { ChatSession, ChatOptions, ChatSelection } from "../../chat-types.js";
import { scopeOf } from "./logic.js";
export function modeLabel(mode: string) {
  return mode === "plan" ? "计划模式" : mode === "build" ? "构建模式" : "默认模式";
}
export function ServiceControls({
  session: s,
  options,
  configure,
  changeable,
  canClear,
  clearMode,
  refreshModes,
  discoveryFailed,
  offline,
  fail,
}: {
  session: ChatSession;
  options?: ChatOptions;
  configure: (selection: Partial<ChatSelection>) => Promise<void>;
  changeable: boolean;
  canClear: boolean;
  clearMode: () => Promise<void>;
  refreshModes: () => Promise<void>;
  discoveryFailed: boolean;
  offline: boolean;
  fail: (error: unknown) => void;
}) {
  const [pending, wait] = useState(false);
  const limit = s.serviceLimit;
  const goal = s.goal;
  const canRead = s.provider === "codex" && !s.profileId;
  const modes = options?.workModes || [];
  async function request(pause = false) {
    if (pending) return;
    if (pause && !window.confirm("暂停当前原生目标？已执行的操作不会撤销。")) return;
    wait(true);
    try {
      await window.dashbear.chat.serviceStatus({
        ...scopeOf(s),
        ...(pause
          ? { action: "pauseGoal" as const, updatedAt: goal!.updatedAt }
          : { action: "refresh" as const }),
      });
    } catch (e) {
      fail(e);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="bc-service">
      {s.workMode && (
        <>
          <p role="status" className={modes.includes(s.workMode) ? "" : "bc-limited"}>
            已选{modeLabel(s.workMode)} ·{" "}
            {discoveryFailed || options?.modeStatus === "error"
              ? "查询暂时失败，可重新检查"
              : options?.modeStatus !== "known"
                ? "尚未确认服务是否支持"
                : modes.includes(s.workMode)
                  ? "当前可用"
                  : "当前服务不再提供此模式，发送前请清除或改选"}
          </p>
          <button disabled={offline || pending || !canClear} onClick={() => void clearMode()}>
            清除选择，使用客户端默认
          </button>
          {!canClear && <p>请先结束当前轮、处理已存待投递消息或暂停队列。</p>}
          {!modes.includes(s.workMode) && (
            <button disabled={offline || pending} onClick={() => void refreshModes()}>
              重新检查模式
            </button>
          )}
        </>
      )}
      {limit && (
        <>
          <p className={limit.blocked ? "bc-limited" : ""}>
            服务限额 · {limit.blocked ? "上次受限" : "上次报告"}{" "}
            <time>{new Date(limit.observedAt).toLocaleString()}</time>
          </p>
          {limit.windows.map((w, i) => (
            <p key={i}>
              {w.name}
              {w.percent !== undefined && " · 已用 " + w.percent + "%"}
              <br />
              {w.reset
                ? (w.reset > Date.now() ? "预计重置 " : "上次预计重置，需重新核对 ") +
                  new Date(w.reset).toLocaleString()
                : "服务未给出重置时间"}
            </p>
          ))}
        </>
      )}
      {canRead && (
        <button disabled={offline || pending || s.status !== "idle"} onClick={() => void request()}>
          查询当前客户端限额
        </button>
      )}
      {goal && (
        <>
          <p>
            原生目标 · {goal.status}
            <br />
            {goal.objective}
          </p>
          {goal.status === "active" && s.status !== "idle" && canRead && (
            <button disabled={offline || pending} onClick={() => void request(true)}>
              暂停目标
            </button>
          )}
        </>
      )}
      {modes.length > 0 && (
        <>
          <p>下轮工作模式 · 不切换线路，不扩大权限</p>
          {modes.map((mode) => (
            <button
              key={mode}
              disabled={!changeable || pending}
              aria-pressed={s.workMode === mode}
              onClick={() => {
                if (
                  mode !== "plan" &&
                  s.workMode === "plan" &&
                  !window.confirm("退出计划模式？下轮可按原有权限执行操作。")
                )
                  return;
                void configure({ workMode: mode });
              }}
            >
              {modeLabel(mode)}
            </button>
          ))}
        </>
      )}
      {options?.error && <p role="alert">{options.error}</p>}
    </div>
  );
}
