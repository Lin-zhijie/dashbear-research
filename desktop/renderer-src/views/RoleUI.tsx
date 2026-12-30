import React, { useEffect, useRef, useState } from "react";
import type { ChatRole } from "../chat-types.js";
import { BotIcon, ChevronRightIcon, UsersIcon } from "../icons.js";
import type { GuidanceMode } from "./guidance/navigation.js";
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
    <BotIcon size={size} />
  );
}

const isPluginRole = (role: ChatRole) => role.id !== "core" && role.id !== "general";

export function RoleList({
  roles,
  selected,
  choose,
  configuring = false,
  directory = false,
  mode,
  preferred = selected,
}: {
  roles: ChatRole[];
  selected: string;
  choose: (id: string) => void;
  configuring?: boolean;
  directory?: boolean;
  mode?: GuidanceMode;
  preferred?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const subtitle = mode === "standards" ? "按角色查看工作规范" : mode === "catalog" ? "所有角色共有的能力" : "共同引导与偏好";
  useEffect(() => {
    // 只跟随主动选择滚动。进入规范页临时恢复的角色不移动侧栏。
    if (configuring) list.current?.querySelector("button[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [configuring, directory, preferred, roles.length]);

  function option(role: ChatRole) {
    const current = role.id === selected;
    const source = role.available ? role.source : role.reason || "暂不可用";
    return (
      <button
        key={role.id}
        type="button"
        aria-pressed={current}
        data-testid={configuring ? "guidance-root-" + role.id : "child-role-" + role.id}
        data-plugin-root={isPluginRole(role)}
        title={[role.name, source, role.description].filter(Boolean).join("\n")}
        disabled={!configuring && !role.available}
        onClick={() => choose(role.id)}
      >
        <RoleIcon icon={role.icon} size={configuring ? 32 : 36} />
        <span>
          <strong>{role.name}</strong>
          <small>{source}</small>
        </span>
        {directory && current && <ChevronRightIcon />}
      </button>
    );
  }

  function group(label: string, items: ChatRole[]) {
    return items.length > 0 && (
      <div role="group" aria-label={label}>
        <div className="db-nav-group-head"><span className="db-nav-group-label">{label}</span></div>
        {items.map(option)}
      </div>
    );
  }

  return (
    <div ref={list} className={directory ? "db-role-directory" : "db-role-list"}
      role="group" aria-label={configuring ? "指导角色" : "选择身份"}>
      {mode && <button type="button" data-testid="guidance-root-shared"
        disabled={mode === "standards"} title={subtitle}
        aria-pressed={selected === "@all"} onClick={() => choose("@all")}>
        <UsersIcon size={22} /><span><strong>所有 Bot</strong><small>{subtitle}</small></span>
        {directory && selected === "@all" && <ChevronRightIcon />}
      </button>}
      {directory ? (
        <>
          {group("内置角色", roles.filter(role => !isPluginRole(role)))}
          {group("插件专家", roles.filter(isPluginRole))}
        </>
      ) : roles.map(option)}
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
