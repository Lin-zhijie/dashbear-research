import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { RefreshIcon } from "../../icons.js";
import type {
  CustomL4Rule,
  GuidanceAdminPayload,
  GuidanceCategoryView,
  GuidanceEntryView,
  GuidanceFlowEvent,
  GuidanceFlowResponse,
  GuidanceInstructionRule,
  TopicRecord,
} from "../../types.js";
import { ArchitectureOverview } from "./ArchitectureOverview.js";
import { formatClockTime, formatRelativeTime } from "./model.js";

interface GuidanceFlowViewProps {
  active: boolean;
  coreData: GuidanceAdminPayload | null;
  coreCategories: GuidanceCategoryView[];
  coreEntries: GuidanceEntryView[];
  pluginSnapshots: PluginGuidanceSnapshot[];
  instructions: GuidanceInstructionRule[];
  l4Rules: CustomL4Rule[];
  onJumpToEntry: (entryId: string, openEditor?: boolean) => void;
  onJumpToPlugin?: (pluginId: string) => void;
}

type TimeRangeKey = "1h" | "24h" | "all";
type SideTabKey = "timeline" | "learned";

export const GuidanceFlowView: React.FC<GuidanceFlowViewProps> = ({
  active,
  coreData,
  coreCategories,
  coreEntries,
  pluginSnapshots,
  instructions,
  l4Rules,
  onJumpToEntry,
  onJumpToPlugin,
}) => {
  const [topicId, setTopicId] = useState<string>("");
  const [callerId, setCallerId] = useState<string>("");
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("24h");
  const [liveTracking, setLiveTracking] = useState<boolean>(false);
  const [sideTab, setSideTab] = useState<SideTabKey>("timeline");
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  const [registeredTopics, setRegisteredTopics] = useState<TopicRecord[]>([]);
  const [flow, setFlow] = useState<GuidanceFlowResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");

  // Load registered topics when tab activates
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void window.dashbear
      .listTopics()
      .then(res => {
        if (!alive) return;
        const list = Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res?.topics)
            ? res.topics
            : [];
        setRegisteredTopics(list);
      })
      .catch(() => {
        // Non-blocking: fall back to flow.topics if listTopics fails
      });
    return () => { alive = false; };
  }, [active]);

  const fetchFlow = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const sinceHours = timeRange === "1h" ? 1 : timeRange === "24h" ? 24 : undefined;
      const res = await window.dashbear.getGuidanceFlow({
        limit: 80,
        ...(sinceHours !== undefined ? { sinceHours } : {}),
        ...(callerId ? { callerId } : {}),
        ...(topicId ? { topicId } : {}),
      });
      if (res && typeof res === "object" && "summary" in res) {
        setFlow(res);
        setErrorMsg("");
      } else {
        setFlow(null);
        setErrorMsg("当前内核暂未返回 AI 学习轨迹数据（请重启升级到最新内核）。");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg || "暂时无法读取 AI 学习轨迹数据");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [callerId, timeRange, topicId]);

  useEffect(() => {
    if (!active) return;
    void fetchFlow(false);
  }, [active, fetchFlow]);

  // Tab-scoped 3s live polling; immediately cleaned up when tab hidden or toggle OFF
  useEffect(() => {
    if (!active || !liveTracking) return;
    const timer = window.setInterval(() => {
      void fetchFlow(true);
    }, 3000);
    return () => {
      window.clearInterval(timer);
    };
  }, [active, liveTracking, fetchFlow]);

  useEffect(() => {
    if (!selectedEventId || !flow) return;
    if (!flow.events.some(ev => ev.id === selectedEventId)) {
      setSelectedEventId(null);
    }
  }, [flow, selectedEventId]);

  // Merge registered topics + flow.topics query counts
  const topicOptions = useMemo(() => {
    const countMap = new Map<string, number>();
    const titleMap = new Map<string, string>();
    for (const t of registeredTopics) {
      titleMap.set(t.id, t.title || t.id);
    }
    for (const ft of flow?.topics ?? []) {
      countMap.set(ft.topicId, ft.queryCount);
      if (!titleMap.has(ft.topicId) && ft.topicId !== "__global__") {
        titleMap.set(ft.topicId, ft.title || ft.topicId);
      }
    }
    const items: Array<{ id: string; title: string; count: number }> = [];
    for (const [id, title] of titleMap.entries()) {
      if (id === "__global__") continue;
      items.push({ id, title, count: countMap.get(id) ?? 0 });
    }
    items.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, "zh-CN"));
    const globalCount = countMap.get("__global__") ?? 0;
    return { items, globalCount };
  }, [registeredTopics, flow?.topics]);

  const topicTitleLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of registeredTopics) map.set(t.id, t.title || t.id);
    for (const ft of flow?.topics ?? []) {
      if (!map.has(ft.topicId)) map.set(ft.topicId, ft.title || ft.topicId);
    }
    map.set("__global__", "未绑定课题 / 全局");
    return map;
  }, [registeredTopics, flow?.topics]);

  const selectedEvent: GuidanceFlowEvent | null = useMemo(
    () => flow?.events.find(ev => ev.id === selectedEventId) ?? null,
    [flow, selectedEventId],
  );

  const highlightedEntryIds = useMemo(() => {
    if (!selectedEvent) return null;
    const ids = new Set<string>(selectedEvent.returnedEntryIds ?? []);
    if (selectedEvent.entryId) ids.add(selectedEvent.entryId);
    return ids.size > 0 ? ids : null;
  }, [selectedEvent]);

  const activeCoreEntries = useMemo(
    () => coreEntries.filter(e => e.status === "active"),
    [coreEntries],
  );

  const learnedBuckets = useMemo(() => {
    const stats = flow?.nodeStats ?? {};
    const readList: Array<{ entry: GuidanceEntryView; readCount: number; seenCount: number; lastReadAt?: string | null }> = [];
    const indexOnlyList: Array<{ entry: GuidanceEntryView; seenCount: number; lastHitAt?: string | null }> = [];
    const untouchedList: GuidanceEntryView[] = [];

    for (const entry of activeCoreEntries) {
      const st = stats[entry.id];
      if (st && st.contentReadCount > 0) {
        readList.push({
          entry,
          readCount: st.contentReadCount,
          seenCount: st.indexSeenCount,
          lastReadAt: st.lastReadAt ?? st.lastHitAt,
        });
      } else if (st && st.indexSeenCount > 0) {
        indexOnlyList.push({
          entry,
          seenCount: st.indexSeenCount,
          lastHitAt: st.lastHitAt,
        });
      } else {
        untouchedList.push(entry);
      }
    }

    readList.sort((a, b) => b.readCount - a.readCount);
    indexOnlyList.sort((a, b) => b.seenCount - a.seenCount);
    return { readList, indexOnlyList, untouchedList };
  }, [activeCoreEntries, flow]);

  const summary = flow?.summary ?? {
    totalQueries: 0,
    bootstrapCalls: 0,
    contentReads: 0,
    uniqueEntriesRead: 0,
    totalActiveEntries: activeCoreEntries.length,
    coverageRatio: 0,
  };
  const coveragePct = Math.round((summary.coverageRatio || 0) * 100);

  return (
    <div className="db-f-root" data-testid="guidance-flow-view">
      {/* Trace Control Toolbar with Topic Isolation Selector */}
      <div className="db-f-toolbar">
        <div className="db-f-filters">
          <label className="db-f-filter-item">
            <span>课题范围</span>
            <select
              className="db-select db-f-topic-select"
              data-testid="trace-topic-selector"
              value={topicId}
              onChange={e => setTopicId(e.target.value)}
            >
              <option value="">全部课题</option>
              {topicOptions.items.map(t => (
                <option key={t.id} value={t.id}>
                  {t.title}（{t.count} 次调用）
                </option>
              ))}
              <option value="__global__">
                未绑定课题 / 全局（{topicOptions.globalCount} 次）
              </option>
            </select>
          </label>

          <label className="db-f-filter-item">
            <span>调用方</span>
            <select
              className="db-select"
              value={callerId}
              onChange={e => setCallerId(e.target.value)}
            >
              <option value="">全部调用方</option>
              {(flow?.callers ?? []).map(c => (
                <option key={c.callerId} value={c.callerId}>
                  {c.callerId}（{c.queryCount} 次）
                </option>
              ))}
            </select>
          </label>

          <div className="db-seg" role="tablist" aria-label="时间范围">
            <button
              type="button"
              className={timeRange === "1h" ? "is-active" : ""}
              onClick={() => setTimeRange("1h")}
            >
              最近 1 小时
            </button>
            <button
              type="button"
              className={timeRange === "24h" ? "is-active" : ""}
              onClick={() => setTimeRange("24h")}
            >
              今天
            </button>
            <button
              type="button"
              className={timeRange === "all" ? "is-active" : ""}
              onClick={() => setTimeRange("all")}
            >
              全部
            </button>
          </div>
        </div>

        <div className="db-f-actions">
          {flow?.generatedAt && (
            <span className="db-f-updated-at">
              更新于 {formatClockTime(flow.generatedAt)}
            </span>
          )}
          <button
            type="button"
            className="db-btn"
            disabled={loading}
            onClick={() => void fetchFlow(false)}
          >
            <RefreshIcon size={13} />
            <span>{loading ? "刷新中…" : "刷新"}</span>
          </button>
          <button
            type="button"
            className={`db-btn db-f-live-btn ${liveTracking ? "is-live" : ""}`}
            aria-pressed={liveTracking}
            onClick={() => setLiveTracking(prev => !prev)}
            title="开启后每 3 秒自动刷新，离开本页自动停止"
          >
            <span className={`db-f-live-dot ${liveTracking ? "is-on" : ""}`} />
            <span>实时追踪</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="db-f-notice">
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Top KPI Strip */}
      <div className="db-f-kpi-strip">
        <div className="db-f-kpi-card">
          <span className="db-f-kpi-label">总调用次数</span>
          <strong className="db-f-kpi-value">{summary.totalQueries}</strong>
          <span className="db-f-kpi-sub">
            {topicId ? topicTitleLookup.get(topicId) ?? topicId : `${flow?.callers?.length ?? 0} 个活跃调用方`}
          </span>
        </div>
        <div className="db-f-kpi-card">
          <span className="db-f-kpi-label">开局 Bootstrap 次数</span>
          <strong className="db-f-kpi-value">{summary.bootstrapCalls}</strong>
          <span className="db-f-kpi-sub">总纲 + L3 红线 + 目录加载</span>
        </div>
        <div className="db-f-kpi-card">
          <span className="db-f-kpi-label">正文实读次数</span>
          <strong className="db-f-kpi-value is-good">{summary.contentReads}</strong>
          <span className="db-f-kpi-sub">真正加载完整 Markdown 正文</span>
        </div>
        <div className="db-f-kpi-card">
          <span className="db-f-kpi-label">指导覆盖率</span>
          <strong className="db-f-kpi-value">{coveragePct}%</strong>
          <span className="db-f-kpi-sub">
            已实读 {summary.uniqueEntriesRead} / {summary.totalActiveEntries} 条启用指导
          </span>
        </div>
      </div>

      {/* Main Split: Illuminated 4-Layer Architecture + Right Timeline / Learned Panel */}
      <div className="db-f-body">
        <div className="db-f-graph-col">
          <ArchitectureOverview
            mode="trace"
            coreData={coreData}
            coreCategories={coreCategories}
            coreEntries={coreEntries}
            pluginSnapshots={pluginSnapshots}
            instructions={instructions}
            l4Rules={l4Rules}
            nodeStats={flow?.nodeStats}
            bootstrapCalls={summary.bootstrapCalls}
            highlightedEntryIds={highlightedEntryIds}
            onJumpToEntry={onJumpToEntry}
            onJumpToPlugin={onJumpToPlugin}
          />
        </div>

        <aside className="db-f-side-panel">
          <div className="db-f-side-head">
            <div className="db-seg db-f-side-seg" role="tablist">
              <button
                type="button"
                className={sideTab === "timeline" ? "is-active" : ""}
                onClick={() => setSideTab("timeline")}
              >
                调用时间线 ({flow?.events?.length ?? 0})
              </button>
              <button
                type="button"
                className={sideTab === "learned" ? "is-active" : ""}
                onClick={() => setSideTab("learned")}
              >
                已学到 vs 未触达
              </button>
            </div>
            {selectedEvent && sideTab === "timeline" && (
              <button
                type="button"
                className="db-g-link-btn"
                onClick={() => setSelectedEventId(null)}
              >
                取消聚焦
              </button>
            )}
          </div>

          <div className="db-f-side-scroll">
            {sideTab === "timeline" ? (
              !flow || flow.events.length === 0 ? (
                <div className="db-empty">
                  <strong>当前筛选范围内暂无检索记录</strong>
                  <span>
                    当 Claude Code、Codex 或其他 AI 客户端调用 <code>research_get_guidance</code> 时，每个课题的学习轨迹会实时点亮并记录在这里。
                  </span>
                </div>
              ) : (
                <div className="db-f-timeline-list">
                  {flow.events.map(ev => {
                    const isFocused = ev.id === selectedEventId;
                    const isBootstrap = ev.category === "bootstrap" || ev.mode === "bootstrap";
                    const evTopicLabel = ev.topicId
                      ? topicTitleLookup.get(ev.topicId) ?? ev.topicId
                      : null;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        className={`db-f-event-card ${isFocused ? "is-focused" : ""}`}
                        onClick={() => setSelectedEventId(isFocused ? null : ev.id)}
                      >
                        <div className="db-f-event-head">
                          <span className="db-f-event-time">{formatClockTime(ev.at)}</span>
                          <span className="db-f-event-caller" title={`${ev.callerId} (${ev.callerKind})`}>
                            {ev.callerId}
                          </span>
                          <span className={`db-g-badge ${isBootstrap ? "is-seen-soft" : "is-read-soft"}`}>
                            {isBootstrap ? "bootstrap" : ev.mode || ev.category}
                          </span>
                        </div>
                        {(evTopicLabel || ev.query || ev.taskType || ev.artifactType) && (
                          <div className="db-f-event-query">
                            {evTopicLabel && <span>课题：{evTopicLabel}</span>}
                            {ev.query && <span>关键词：{ev.query}</span>}
                            {ev.taskType && <span>任务：{ev.taskType}</span>}
                            {ev.artifactType && <span>产物：{ev.artifactType}</span>}
                          </div>
                        )}
                        <div className="db-f-event-entries">
                          {ev.returnedEntries.length === 0 ? (
                            <span className="db-f-event-none">未命中正文条目</span>
                          ) : (
                            ev.returnedEntries.slice(0, 6).map(re => (
                              <span key={re.id} className="db-f-event-chip">
                                {re.title}
                              </span>
                            ))
                          )}
                          {ev.returnedEntries.length > 6 && (
                            <span className="db-f-event-more">+{ev.returnedEntries.length - 6} 条</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="db-f-learned-wrap">
                <section className="db-f-learned-group">
                  <div className="db-f-learned-head is-read">
                    <span>AI 已真正读入正文</span>
                    <strong>{learnedBuckets.readList.length}</strong>
                  </div>
                  {learnedBuckets.readList.length === 0 ? (
                    <div className="db-f-learned-empty">当前筛选范围内暂无正文实读记录。</div>
                  ) : (
                    learnedBuckets.readList.map(item => (
                      <button
                        key={item.entry.id}
                        type="button"
                        className="db-f-learned-row"
                        onClick={() => onJumpToEntry(item.entry.id, false)}
                      >
                        <div className="db-f-learned-row-main">
                          <span className="db-f-learned-title">{item.entry.title}</span>
                          <span className="db-f-learned-sub">
                            最近实读 {formatRelativeTime(item.lastReadAt)}
                          </span>
                        </div>
                        <span className="db-v-hit-pill is-read">实读 {item.readCount}</span>
                      </button>
                    ))
                  )}
                </section>

                <section className="db-f-learned-group">
                  <div className="db-f-learned-head is-seen">
                    <span>仅扫过目录未读正文</span>
                    <strong>{learnedBuckets.indexOnlyList.length}</strong>
                  </div>
                  {learnedBuckets.indexOnlyList.length === 0 ? (
                    <div className="db-f-learned-empty">无仅扫描目录的条目。</div>
                  ) : (
                    learnedBuckets.indexOnlyList.map(item => (
                      <button
                        key={item.entry.id}
                        type="button"
                        className="db-f-learned-row"
                        onClick={() => onJumpToEntry(item.entry.id, false)}
                      >
                        <div className="db-f-learned-row-main">
                          <span className="db-f-learned-title">{item.entry.title}</span>
                          <span className="db-f-learned-sub">
                            目录曝光 {item.seenCount} 次 · 尚未打开全文
                          </span>
                        </div>
                        <span className="db-v-hit-pill is-seen">仅目录</span>
                      </button>
                    ))
                  )}
                </section>

                <section className="db-f-learned-group">
                  <div className="db-f-learned-head is-idle">
                    <span>未触达盲区</span>
                    <strong>{learnedBuckets.untouchedList.length}</strong>
                  </div>
                  {learnedBuckets.untouchedList.length === 0 ? (
                    <div className="db-f-learned-empty">所有启用条目均已触达！</div>
                  ) : (
                    learnedBuckets.untouchedList.map(entry => (
                      <button
                        key={entry.id}
                        type="button"
                        className="db-f-learned-row is-muted"
                        onClick={() => onJumpToEntry(entry.id, false)}
                      >
                        <div className="db-f-learned-row-main">
                          <span className="db-f-learned-title">{entry.title}</span>
                          <span className="db-f-learned-sub">{entry.slug}</span>
                        </div>
                        <span className="db-v-hit-pill is-idle">0 次</span>
                      </button>
                    ))
                  )}
                </section>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
