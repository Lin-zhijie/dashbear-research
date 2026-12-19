import React, { useMemo, useState } from "react";
import { computeLineDiff } from "./model.js";

interface BuiltinDiffViewProps {
  title: string;
  builtinContent: string;
  currentContent: string;
  builtinUpdateAvailable?: boolean;
  resetting?: boolean;
  onReset: () => void;
  onClose: () => void;
}

export const BuiltinDiffView: React.FC<BuiltinDiffViewProps> = ({
  title,
  builtinContent,
  currentContent,
  builtinUpdateAvailable,
  resetting,
  onReset,
  onClose,
}) => {
  const [onlyChanges, setOnlyChanges] = useState(false);

  const diff = useMemo(
    () => computeLineDiff(builtinContent, currentContent),
    [builtinContent, currentContent],
  );

  const visibleRows = useMemo(
    () => (onlyChanges ? diff.rows.filter(r => r.kind !== "same") : diff.rows),
    [diff.rows, onlyChanges],
  );

  return (
    <div className="db-g-diff-root" data-testid="guidance-builtin-diff">
      <div className="db-g-diff-bar">
        <div className="db-g-diff-meta">
          <strong>对比出厂默认版 · {title}</strong>
          <span className="db-g-diff-stats">
            <span className="is-add">+{diff.added} 新增</span>
            <span className="is-del">-{diff.removed} 删除</span>
            <span className="is-chg">~{diff.changed} 修改</span>
          </span>
          {builtinUpdateAvailable && (
            <span className="db-g-badge is-notice">官方模板已更新</span>
          )}
        </div>
        <div className="db-g-diff-actions">
          <label className="db-g-inline-check">
            <input
              type="checkbox"
              checked={onlyChanges}
              onChange={e => setOnlyChanges(e.target.checked)}
            />
            <span>仅看差异行</span>
          </label>
          <button
            type="button"
            className="db-btn db-btn-danger"
            disabled={resetting}
            onClick={onReset}
          >
            {resetting ? "恢复中…" : "恢复出厂默认"}
          </button>
          <button type="button" className="db-btn" onClick={onClose}>
            返回正文
          </button>
        </div>
      </div>

      <div className="db-g-diff-headers">
        <div>出厂默认版（官方仓库种子）</div>
        <div>你的当前覆写版</div>
      </div>

      <div className="db-g-diff-scroll">
        {visibleRows.length === 0 ? (
          <div className="db-empty">
            <strong>内容与出厂默认版完全一致</strong>
            <span>没有任何行级差异。</span>
          </div>
        ) : (
          <table className="db-g-diff-table">
            <tbody>
              {visibleRows.map((row, idx) => (
                <tr key={idx} className={`is-${row.kind}`}>
                  <td className="db-g-diff-num">{row.leftNum ?? ""}</td>
                  <td className={`db-g-diff-cell is-left is-${row.kind}`}>{row.leftText}</td>
                  <td className="db-g-diff-num">{row.rightNum ?? ""}</td>
                  <td className={`db-g-diff-cell is-right is-${row.kind}`}>{row.rightText}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
