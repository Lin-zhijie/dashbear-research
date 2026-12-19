import React from "react";
import type { CustomL4Rule, GuidanceEntryView } from "../../types.js";
import { describeDiscoveryMechanism } from "./model.js";

interface DiscoveryBannerProps {
  entry: Pick<GuidanceEntryView, "id" | "slug" | "title" | "summary" | "categoryId" | "categorySlug" | "triggers">;
  l4Rules?: readonly CustomL4Rule[];
  onPromoteToL3?: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onBindToL4?: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  compact?: boolean;
}

export const DiscoveryBanner: React.FC<DiscoveryBannerProps> = ({
  entry,
  l4Rules = [],
  onPromoteToL3,
  onBindToL4,
  compact = false,
}) => {
  const info = describeDiscoveryMechanism(entry, l4Rules);

  return (
    <div
      className={`db-g-discovery-bar is-${info.kind} ${compact ? "is-compact" : ""}`}
      data-testid="guidance-discovery-banner"
    >
      <div className="db-g-discovery-main">
        <span className={`db-g-discovery-dot is-${info.kind}`} aria-hidden="true" />
        <div className="db-g-discovery-copy">
          <strong>{info.title}</strong>
          <span>{info.detail}</span>
        </div>
      </div>

      {info.kind !== "always" && (onPromoteToL3 || onBindToL4) && (
        <div className="db-g-discovery-actions">
          {onPromoteToL3 && (
            <button
              type="button"
              className="db-btn db-g-mini-btn"
              onClick={() => onPromoteToL3(entry)}
              title="将本条的核心约束写入 L3 行为红线，让 AI 每次开局 100% 必读"
            >
              提升为 L3 必守红线
            </button>
          )}
          {onBindToL4 && (
            <button
              type="button"
              className="db-btn db-g-mini-btn"
              onClick={() => onBindToL4(entry)}
              title="绑定到创建/接手任务或应用补丁的 L4 动作回执，自动点名提醒 AI 读取"
            >
              绑定到 L4 动作提醒
            </button>
          )}
        </div>
      )}
    </div>
  );
};
