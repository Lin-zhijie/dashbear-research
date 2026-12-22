import React, { useEffect, useRef, useState } from "react";
import type { ChatRole, ChatScope, ChatSession, RoleDelivery } from "../chat-types.js";
import { BrandMark } from "../icons.js";
import "./roles.css";

// 请求键只包含影响读结果的参数。切换范围时立即隐藏旧结果，忽略迟到的读取和写入回执。
export function useRead<T>(load: () => Promise<T>, key: string) {
  const sequence = useRef(0);
  const [result, set] = useState<{ key: string; value?: T; error?: string }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const ticket = ++sequence.current;
    set(undefined);
    void load().then(
      (value) => {
        if (ticket === sequence.current) set({ key, value });
      },
      (error) => {
        if (ticket === sequence.current) set({ key, error: String(error) });
      },
    );
    return () => {
      sequence.current++;
    };
  }, [key, attempt]);
  const current = result?.key === key ? result : undefined;
  const ticket = sequence.current;
  return {
    value: current?.value,
    error: current?.error,
    replace: (value: T) => {
      if (ticket === sequence.current) set({ key, value });
    },
    reload: () => {
      if (ticket === sequence.current) retry((n) => n + 1);
    },
    pending: !current ? (
      <small role="status">正在读取…</small>
    ) : current.error ? (
      <p role="alert">
        {current.error}{" "}
        <button className="db-btn" onClick={() => retry((n) => n + 1)}>
          重试
        </button>
      </p>
    ) : null,
  };
}

export function RoleIcon({ icon, name, size = 22 }: { icon?: string | undefined; name?: string | undefined; size?: number }) {
  return icon?.startsWith("data:image/") ? (
    <img alt={name || ""} title={name} width={size} height={size} src={icon} style={{ objectFit: "contain" }} />
  ) : (
    <BrandMark size={size} />
  );
}

export function RoleList({
  roles,
  selected,
  choose,
  configuring = false,
}: {
  roles: ChatRole[];
  selected: string;
  choose: (id: string) => void;
  configuring?: boolean;
}) {
  return (
    <div className="db-role-list" role="group" aria-label={configuring ? "指导根节点切换" : "选择身份"}>
      {roles.map((role) => (
        <button
          key={role.id}
          type="button"
          aria-pressed={role.id === selected}
          data-testid={configuring ? "guidance-root-" + role.id : "child-role-" + role.id}
          data-plugin-root={role.id !== "core" && role.id !== "general"}
          title={role.reason || role.description}
          disabled={!configuring && !role.available}
          onClick={() => choose(role.id)}
        >
          <RoleIcon icon={role.icon} size={38} />
          <span>
            <strong>{role.name}</strong>
            <small>{!role.available ? role.reason || "暂不可用" : role.source}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

export function RoleDialog({
  title,
  close,
  children,
  busy,
}: React.PropsWithChildren<{
  title: string;
  close: () => void;
  busy?: boolean;
}>) {
  return (
    <dialog
      className="db-role-dialog"
      aria-label={title}
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>{title}</strong>
        <button aria-label="关闭" className="db-btn" disabled={busy} onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}

const channels = {
  developerInstructions: "Codex · developerInstructions",
  systemPrompt: "Claude Code · systemPrompt",
  acp: "ACP · 消息",
  reuse: "复用连接",
  tool: "工具调用",
};
export function DeliveryRecord({ row }: { row: RoleDelivery }) {
  const tool = row.tool;
  return (
    <details className="db-role-record">
      <summary>
        {new Date(row.at).toLocaleString()} · {channels[row.channel] || row.channel} ·{" "}
        {tool
          ? tool.tool + (tool.ok ? " 已返回" : " 失败")
          : row.channel === "reuse"
            ? "沿用先前版本"
            : "已提交"}
      </summary>
      <small>
        身份 {row.roleId} · 版本 {row.version} · 连接 {row.connection ?? "未知"} · 记录 {row.id} · 轮次{" "}
        {row.turnId || "未关联"}
      </small>
      {tool && (
        <>
          <p>调用 {tool.callId}</p>
          {tool.ok && (
            <>
              {tool.bootstrap && <p>L2 启动指导已返回</p>}
              {tool.instructions && <p>L3 行为规则已返回</p>}
              {tool.catalog && <p>L2 目录已返回，目录条目不计为正文。</p>}
              {!!tool.entries?.length && <p>返回正文 · {tool.entries.join("、")}</p>}
              {tool.hints && <p>L4 动作提示已返回</p>}
            </>
          )}
        </>
      )}
      {row.scope && <pre>{row.scope}</pre>}
      {row.instructions && <pre>{row.instructions}</pre>}
    </details>
  );
}

export function GuidanceRecords({
  scope,
  turnId,
  roleId,
}: {
  scope: ChatScope;
  turnId?: string;
  roleId?: string;
}) {
  const data = useRead(
    () => window.dashbear.chat.listGuidance(turnId ? { ...scope, turnId } : scope),
    JSON.stringify([scope, turnId]),
  );
  const rows = data.value?.filter(
    (row) => (!turnId || row.turnId === turnId) && (!roleId || row.roleId === roleId),
  );
  return (
    <>
      <small>会话 {scope.sessionId} · 仅列可核实的记录，无法由提交或返回判断模型是否采纳。</small>
      {data.pending}
      {rows?.length === 0 && <p>未找到{turnId ? "本轮" : "此会话"}可核实的投递。</p>}
      {rows?.map((row) => (
        <DeliveryRecord key={row.id} row={row} />
      ))}
    </>
  );
}

export function RoleHistory({ roleId, topicId }: { roleId: string; topicId?: string | undefined }) {
  if (topicId) return <RoleSessions key={topicId} topicId={topicId} roleId={roleId} />;
  return <SelectHistoryTopic roleId={roleId} />;
}

function SelectHistoryTopic({ roleId }: { roleId: string }) {
  const topics = useRead(async () => {
    const data = await window.dashbear.listTopics();
    return data.items ?? data.topics ?? [];
  }, "topics");
  const [topicId, pick] = useState("");
  return (
    <>
      {topics.pending}
      <select aria-label="选择课题" value={topicId} onChange={(e) => pick(e.target.value)}>
        <option value="">选择课题</option>
        {topics.value?.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
          </option>
        ))}
      </select>
      {topicId && <RoleSessions key={topicId} topicId={topicId} roleId={roleId} />}
    </>
  );
}

function RoleSessions({ topicId, roleId }: { topicId: string; roleId: string }) {
  const data = useRead(() => window.dashbear.chat.listBotSessions(topicId), topicId);
  const [sessionId, pick] = useState("");
  const rows = data.value?.sessions.filter(
    (s: ChatSession) =>
      s.role !== "worker" && (s.roleId || (s.role === "home" ? "core" : "general")) === roleId,
  );
  return (
    <>
      {data.pending}
      {rows && (
        <select aria-label="选择会话" value={sessionId} onChange={(e) => pick(e.target.value)}>
          <option value="">{rows.length ? "选择会话" : "没有匹配的会话"}</option>
          {rows.map((s) => (
            <option key={s.sessionId} value={s.sessionId}>
              {s.title}
              {s.archived ? " · 已归档" : ""}
            </option>
          ))}
        </select>
      )}
      {sessionId && <GuidanceRecords scope={{ topicId, sessionId }} roleId={roleId} />}
    </>
  );
}
