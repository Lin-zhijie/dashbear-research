import React, { useCallback, useEffect, useState } from "react";
import type { ChatProvider, ChatSelection } from "../../chat-types.js";
import { SessionMenu } from "../SessionMenu.js";
import { providers } from "./logic.js";

type Permission = NonNullable<ChatSelection["permission"]>;
const shield = "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z";
const modes = {
  default: {
    label: "请求批准",
    hint: "写入文件、执行命令或调用受限工具前先询问你。",
    icon: "M7 12V5.5a1.75 1.75 0 0 1 3.5 0V10m0-4.5V3.8a1.75 1.75 0 0 1 3.5 0V10m0-4.5a1.75 1.75 0 0 1 3.5 0V11m0-3a1.75 1.75 0 0 1 3.5 0v6a8 8 0 0 1-8 8c-3.4 0-5.4-1.4-7.2-4l-3.3-5.1c-1.2-2 1.4-3.9 3-2.2L7 12Z",
  },
  autoReview: {
    label: "自动审批",
    hint: "工作区内编辑与常规操作自动放行，高风险操作由客户端审查或询问。",
    icon: shield + "M8.5 12l2.5 2.5 4.5-5",
  },
  fullAccess: {
    label: "完全访问",
    hint: "跳过操作审批与沙箱拦截，直接放行命令与工具调用（交互式提问除外）。",
    icon: shield + "M12 8v4m0 3v.2",
  },
  readOnly: {
    label: "只读",
    hint: "保持只读沙箱，禁止批准写入或执行需要额外权限的命令。",
    icon: "M8 10V7a4 4 0 0 1 8 0v3m-4 4v3M7 10h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z",
  },
} satisfies Record<Permission, { label: string; hint: string; icon: string }>;

const availableModesByProvider: Record<ChatProvider, Permission[]> = {
  codex: ["default", "autoReview", "fullAccess", "readOnly"],
  agy: ["default", "autoReview", "fullAccess"],
  mcode: ["default", "autoReview", "fullAccess"],
  claude: ["default", "autoReview", "fullAccess"],
  dsh: ["default", "fullAccess"],
  opencode: ["default", "fullAccess"],
};

function PermissionIcon({ mode }: { mode: Permission }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={modes[mode].icon} />
    </svg>
  );
}

export function PermissionPicker({ provider = "codex", value = "default", disabled, onOpen, onChange }: {
  provider?: ChatProvider;
  value?: Permission;
  disabled: boolean;
  onOpen: () => void;
  onChange: (permission: Permission) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const close = useCallback(() => setAnchor(undefined), []);
  useEffect(() => { if (disabled) close(); }, [disabled, close]);
  const offered = availableModesByProvider[provider] || ["default"];
  const current: Permission = offered.includes(value) ? value : "default";
  const description = `${providers[provider] || provider} · ${modes[current].label} · ${modes[current].hint}`;
  return (
    <>
      <button
        className="bc-permission"
        data-permission={current}
        aria-label="权限模式"
        aria-description={description}
        aria-haspopup="menu"
        aria-expanded={!!anchor && !disabled}
        title={description}
        disabled={disabled}
        onClick={(e) => {
          if (anchor) return close();
          onOpen();
          setAnchor(e.currentTarget);
        }}
      >
        <PermissionIcon mode={current} />
      </button>
      {anchor && !disabled && (
        <SessionMenu anchor={anchor} close={close} alignStart variant="permission">
          <div className="bc-permissions" role="menu" aria-label="权限模式">
            {offered.map((mode) => (
              <React.Fragment key={mode}>
                {mode === "readOnly" && <hr />}
                <button
                  role="menuitemradio"
                  aria-checked={mode === current}
                  data-permission={mode}
                  title={modes[mode].hint}
                  onClick={() => {
                    if (mode === current) return anchor.focus();
                    close();
                    onChange(mode);
                  }}
                >
                  <PermissionIcon mode={mode} />
                  {modes[mode].label}
                </button>
              </React.Fragment>
            ))}
          </div>
        </SessionMenu>
      )}
    </>
  );
}
