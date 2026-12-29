import { SideRailHandle } from "@dashbear/ui-tokens/side-rail";
import { usePaneTarget } from "./sessions/PaneLocation.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type { GitSubRoute } from "../navigation-history.js";
import type { TopicRecord } from "../types.js";

interface Props {
  topic: TopicRecord;
  navRequest?: { seq: number; sub?: GitSubRoute } | null;
  onNavChange?: (sub: GitSubRoute, mode: "push" | "replace") => void;
  visible?: boolean;
  refreshToken: number;
  onToast: (message: string, isError?: boolean) => void;
}

function commitShaOf(item: any): string {
  return String(item?.commit ?? item?.hash ?? item?.sha ?? "");
}

function formatCommitDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const GitHistoryView: React.FC<Props> = ({ topic, visible = true, navRequest, onNavChange, refreshToken, onToast }) => {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [limit, setLimit] = useState(30);
  const [hasMore, setHasMore] = useState(false);

  const [commits, setCommits] = useState<any[]>([]);
  const [topicMeta, setTopicMeta] = useState<any>(null);
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<any>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [showPatch, setShowPatch] = useState(true);
  const [loading, setLoading] = useState(false);

  const listCacheRef = useRef<Map<string, { items: any[]; topicMeta: any; hasMore: boolean }>>(new Map());
  const detailCacheRef = useRef<Map<string, any>>(new Map());
  const reqSeqRef = useRef(0);
  const lastNavSeqRef = useRef(0);
  const pendingHashRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!navRequest || navRequest.seq === lastNavSeqRef.current) return;
    lastNavSeqRef.current = navRequest.seq;
    const targetHash = navRequest.sub?.commitHash;
    if (targetHash !== undefined) {
      pendingHashRef.current = targetHash;
      setSelectedHash(targetHash);
    }
  }, [navRequest]);

  // Debounce search so typing never spams git log
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadCommits = async (forceRefresh = false) => {
    const seq = ++reqSeqRef.current;
    const key = `${topic.id}::${limit}::${debouncedSearch}`;
    const cached = !forceRefresh ? listCacheRef.current.get(key) : undefined;
    if (cached) {
      setCommits(cached.items);
      setTopicMeta(cached.topicMeta);
      setHasMore(cached.hasMore);
      if (pendingHashRef.current !== undefined) {
        const target = pendingHashRef.current;
        pendingHashRef.current = undefined;
        setSelectedHash(target);
      } else if (cached.items.length > 0 && !cached.items.some(c => commitShaOf(c) === selectedHash)) {
        const firstSha = commitShaOf(cached.items[0]);
        setSelectedHash(firstSha);
        onNavChange?.({ commitHash: firstSha }, "replace");
      }
    } else {
      setLoading(true);
    }

    try {
      const res = await window.dashbear.listCommits({
        topicId: topic.id,
        limit,
        search: debouncedSearch || undefined,
      });
      const list = Array.isArray(res?.items) ? res.items : Array.isArray(res?.commits) ? res.commits : [];
      const meta = Array.isArray(res?.topics) ? res.topics[0] ?? null : null;
      const more = res?.hasMore === true;
      listCacheRef.current.set(key, { items: list, topicMeta: meta, hasMore: more });
      if (seq !== reqSeqRef.current) return;

      setCommits(list);
      setTopicMeta(meta);
      setHasMore(more);
      if (pendingHashRef.current !== undefined) {
        const target = pendingHashRef.current;
        pendingHashRef.current = undefined;
        setSelectedHash(target);
      } else if (list.length > 0 && !list.some((c: any) => commitShaOf(c) === selectedHash)) {
        const firstSha = commitShaOf(list[0]);
        setSelectedHash(firstSha);
        onNavChange?.({ commitHash: firstSha }, "replace");
      } else if (list.length === 0) {
        setSelectedHash(null);
        setCommitDetail(null);
      }
    } catch (error) {
      if (seq === reqSeqRef.current && !cached) {
        onToast(error instanceof Error ? error.message : String(error), true);
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!visible) return;
    void loadCommits(false);
    return () => { ++reqSeqRef.current; };
  }, [topic.id, debouncedSearch, limit, refreshToken, visible]);

  const visibleCommits = commits;

  useEffect(() => {
    if (!visible) return;
    if (!selectedHash) {
      setCommitDetail(null);
      setDetailError(null);
      return;
    }
    const cached = detailCacheRef.current.get(selectedHash);
    if (cached) {
      setCommitDetail(cached);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    let alive = true;
    setDetailLoading(true);
    setDetailError(null);
    void window.dashbear
      .getCommit({ topicId: topic.id, commit: selectedHash })
      .then(res => {
        if (!alive) return;
        detailCacheRef.current.set(selectedHash, res);
        setCommitDetail(res);
      })
      .catch(err => {
        if (!alive) return;
        setDetailError(err instanceof Error ? err.message : String(err));
        setCommitDetail(null);
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => { alive = false; };
  }, [topic.id, selectedHash, visible]);

  usePaneTarget(topic.id, "git", visible, selectedHash ? {
    key: selectedHash,
    anchor: detailLoading ? "定位中" : detailError ? "不可用" : showPatch ? "提交差异" : "提交详情",
  } : { title: "提交历史" });
  const selectedSummary = useMemo(
    () => commits.find(c => commitShaOf(c) === selectedHash) ?? null,
    [commits, selectedHash],
  );

  return (
    <div className="db-page-fixed" data-testid="view-git">
      <div className="db-toolbar">
        <div className="db-toolbar-group">
          <span className="db-pill">总提交 {topicMeta?.commitCount ?? commits.length}</span>
          {typeof topicMeta?.uncommittedCount === "number" && (
            <span className="db-pill">工作区未提交 {topicMeta.uncommittedCount}</span>
          )}
          {topicMeta?.branch && <span className="db-pill">分支 {topicMeta.branch}</span>}
        </div>
        <div className="db-toolbar-group">
          <input
            className="db-input"
            style={{ width: 220 }}
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            placeholder="搜索提交信息、作者或哈希..."
          />
          <button
            type="button"
            className="db-btn"
            onClick={() => {
              detailCacheRef.current.clear();
              void loadCommits(true);
            }}
            disabled={loading}
          >
            {loading ? "加载中..." : "刷新"}
          </button>
        </div>
      </div>

      <div className="db-split">
        <div className="db-split-content" data-testid="commit-detail-pane">
          <div className="db-page-scroll">
            {detailLoading && !commitDetail ? (
              <div className="db-empty" style={{ marginTop: 48 }}>
                <strong>{selectedSummary?.subject || "正在读取提交详情..."}</strong>
                <span>正在加载变更文件与 Diff...</span>
              </div>
            ) : detailError ? (
              <div className="db-empty" style={{ marginTop: 48 }}>
                <strong>提交详情读取失败</strong>
                <span>{detailError}</span>
              </div>
            ) : commitDetail ? (
              <>
                <div className="db-section-head" style={{ alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <h2 style={{ margin: 0, fontSize: 17 }}>{commitDetail.subject}</h2>
                    <div style={{ fontSize: 12, color: "var(--db-ink-muted)", marginTop: 6, fontFamily: "var(--db-font-mono)" }}>
                      {commitDetail.commit} · {commitDetail.authorName} &lt;{commitDetail.authorEmail}&gt; · {formatCommitDate(commitDetail.committedAt)}
                    </div>
                  </div>
                  {commitDetail.patch && (
                    <button type="button" className="db-btn" onClick={() => setShowPatch(s => !s)}>
                      {showPatch ? "隐藏 Diff" : "展开 Diff"}
                    </button>
                  )}
                </div>

                {commitDetail.body && String(commitDetail.body).trim() && (
                  <div className="db-section-card" style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.6 }}>
                    {commitDetail.body}
                  </div>
                )}

                {Array.isArray(commitDetail.files) && commitDetail.files.length > 0 && (
                  <div className="db-section-card" data-testid="commit-files-card">
                    <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
                      变更文件（{commitDetail.files.length} 个 · +{commitDetail.insertions ?? 0} / -{commitDetail.deletions ?? 0}）
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 5, fontFamily: "var(--db-font-mono)", fontSize: 12 }}>
                      {commitDetail.files.map((f: any, idx: number) => (
                        <div
                          key={idx}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            padding: "3px 0",
                            borderBottom: "1px solid var(--db-border-subtle)",
                          }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            <span className="db-pill" style={{ marginRight: 8 }}>{f.status ?? "M"}</span>
                            {f.path}
                          </span>
                          <span style={{ flexShrink: 0, color: "var(--db-ink-muted)" }}>
                            <span style={{ color: "var(--db-success)" }}>+{f.insertions ?? 0}</span>{" "}
                            <span style={{ color: "var(--db-danger)" }}>-{f.deletions ?? 0}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {showPatch && commitDetail.patch && (
                  <div>
                    {commitDetail.patchTruncated && (
                      <div style={{ fontSize: 12, color: "var(--db-ink-muted)", marginBottom: 6 }}>
                        Diff 体积较大，当前仅展示前 200 KB 内容。
                      </div>
                    )}
                    <div className="db-code-block" data-testid="commit-patch-viewer" style={{ maxHeight: 560 }}>
                      {String(commitDetail.patch).split("\n").map((line, i) => {
                        const cls = line.startsWith("+") && !line.startsWith("+++")
                          ? "db-diff-add"
                          : line.startsWith("-") && !line.startsWith("---")
                            ? "db-diff-del"
                            : line.startsWith("@@")
                              ? "db-diff-hunk"
                              : "";
                        return <span key={i} className={`db-diff-line ${cls}`}>{line}</span>;
                      })}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="db-empty" style={{ marginTop: 64 }}>
                <strong>选择提交查看变更与 Diff</strong>
              </div>
            )}
          </div>
        </div>

        <div className="db-split-index db-rail-index">
          <SideRailHandle />
          <div className="db-list-scroll" data-testid="commits-list">
            {loading && visibleCommits.length === 0 ? (
              <div className="db-empty"><span>正在读取 Git 提交历史...</span></div>
            ) : visibleCommits.length === 0 ? (
              <div className="db-empty">
                <strong>{topicMeta?.error ? "无法读取 Git 仓库" : "暂无 Git 提交记录"}</strong>
                <span>{topicMeta?.error || "当前筛选条件下没有匹配的提交。"}</span>
              </div>
            ) : (
              <>
                {visibleCommits.map((c: any) => {
                  const sha = commitShaOf(c);
                  const shortSha = c.shortCommit || sha.slice(0, 7);
                  return (
                    <button
                      key={sha}
                      type="button"
                      className={`db-list-row ${selectedHash === sha ? "is-active" : ""}`}
                      data-commit-row={sha}
                      onClick={() => {
                        setSelectedHash(sha);
                        onNavChange?.({ commitHash: sha }, "push");
                      }}
                    >
                      <div className="db-list-row-title">
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {c.subject || "(无标题提交)"}
                        </span>
                      </div>
                      <div className="db-list-row-meta">
                        <span style={{ fontFamily: "var(--db-font-mono)" }}>{shortSha}</span>
                        <span>{c.authorName || ""}</span>
                        <span>{formatCommitDate(c.committedAt)}</span>
                        {typeof c.filesChanged === "number" && (
                          <span>{c.filesChanged} 文件 (+{c.insertions ?? 0}/-{c.deletions ?? 0})</span>
                        )}
                      </div>
                    </button>
                  );
                })}
                {hasMore && (
                  <button
                    type="button"
                    className="db-btn"
                    style={{ margin: "6px 4px", justifyContent: "center" }}
                    disabled={loading}
                    onClick={() => setLimit(prev => Math.min(200, prev + 30))}
                  >
                    {loading ? "正在加载更多..." : "加载更多提交"}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
