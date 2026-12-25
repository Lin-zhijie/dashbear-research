import { canCloseEditors } from "./file-editors.js";
import React, { useEffect, useMemo, useState } from "react";
import { friendlyTopicDocError, useTopicDoc } from "../topic-doc.js";
import type { PluginDescriptor, TopicModuleId, TopicRecord, TopicReportItem } from "../types.js";
import { TopicDocEditor } from "./TopicDocEditor.js";

interface PluginOverviewMetric {
  label: string;
  value: unknown;
}

interface PluginOverviewCard {
  title: string;
  metrics: PluginOverviewMetric[];
}

interface Props {
  topic: TopicRecord;
  plugins: PluginDescriptor[];
  refreshToken: number;
  visible: boolean;
  onNavigateModule: (module: TopicModuleId, options?: { tasksQueue?: string; reportKey?: string }) => void;
  onTopicDeleted: (topicId: string) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const TopicOverviewView: React.FC<Props> = ({
  topic,
  plugins,
  refreshToken,
  visible,
  onNavigateModule,
  onTopicDeleted,
  onToast,
}) => {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [recentCommits, setRecentCommits] = useState<any[]>([]);
  const [recentReports, setRecentReports] = useState<TopicReportItem[]>([]);
  const [handoff, setHandoff] = useState<any>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [overviewCards, setOverviewCards] = useState<Record<string, PluginOverviewCard | null>>({});
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [docTab, setDocTab] = useState<"readme" | "agents">("readme");

  const reportDocError = (message: string) => onToast(friendlyTopicDocError(message), true);

  const readme = useTopicDoc({
    enabled: docTab === "readme",
    resetKey: `${topic.id}:readme`,
    load: () => window.dashbear.getTopicReadme(topic.id),
    save: (content, expectedHash) =>
      window.dashbear.saveTopicReadme({ topicId: topic.id, content, expectedHash }),
    pickContent: data => data?.content ?? "",
    onError: reportDocError,
  });

  const agents = useTopicDoc({
    enabled: docTab === "agents",
    resetKey: `${topic.id}:agents`,
    load: () => window.dashbear.getTopicAgents(topic.id),
    save: (userContent, expectedHash) =>
      window.dashbear.saveTopicAgents({ topicId: topic.id, userContent, expectedHash }),
    pickContent: data => data?.userContent ?? "",
    onError: reportDocError,
  });

  const handleSaveReadme = async () => {
    if (await readme.save()) onToast("已保存课题 README.md");
  };

  const handleSaveAgents = async () => {
    if (await agents.save()) onToast("已保存课题 AGENTS.md（内核受管区块已自动同步）");
  };

  /** 通用概览扩展点：只有声明了 manifest.overview.action 的插件才出现概览卡。 */
  const overviewPlugins = useMemo(
    () => plugins.filter(p => p.enabled && Boolean(p.manifest.overview?.action)),
    [plugins],
  );

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    // 三块独立展示，慢 Git 历史不挡住队列计数和交接。
    void window.dashbear.listRuns({ topicId: topic.id, view: "counts", includeArchived: true })
      .then(res => { if (alive) setCounts(res?.queueCounts ?? {}); }).catch(() => undefined);
    void window.dashbear.listCommits({ topicId: topic.id, limit: 6 })
      .then(res => {
        if (alive) setRecentCommits(Array.isArray(res?.items) ? res.items : Array.isArray(res?.commits) ? res.commits : []);
      }).catch(() => undefined);
    void window.dashbear.getTopicHandoff(topic.id)
      .then(res => { if (alive) setHandoff(res?.handoff ?? null); }).catch(() => undefined);
    void window.dashbear.listTopicReports(topic.id)
      .then(res => { if (alive) setRecentReports(Array.isArray(res?.items) ? res.items.slice(0, 3) : []); })
      .catch(() => { if (alive) setRecentReports([]); });
    return () => {
      alive = false;
    };
  }, [topic.id, refreshToken, visible]);

  // 插件概览卡：通用调用 manifest.overview.action，指标形状由插件自己决定。
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const loadOverview = async () => {
      const entries = await Promise.all(
        overviewPlugins.map(async p => {
          const action = p.manifest.overview?.action;
          if (!action) return [p.manifest.id, null] as const;
          try {
            const res = await window.dashbear.pluginInvoke({
              pluginId: p.manifest.id,
              topicId: topic.id,
              action,
            });
            const title =
              typeof res?.title === "string"
                ? res.title
                : (p.manifest.overview?.title ?? p.manifest.displayName);
            const rawMetrics = Array.isArray(res?.metrics) ? res.metrics : [];
            const metrics: PluginOverviewMetric[] = rawMetrics.map((metric: any) => ({
              label: String(metric?.label ?? ""),
              value: metric?.value ?? 0,
            }));
            return [p.manifest.id, { title, metrics }] as const;
          } catch {
            return [p.manifest.id, null] as const;
          }
        }),
      );
      if (!alive) return;
      setOverviewCards(Object.fromEntries(entries));
    };
    void loadOverview();
    return () => {
      alive = false;
    };
  }, [topic.id, refreshToken, overviewPlugins, visible]);

  const handleDeleteTopic = async () => {
    if (!canCloseEditors(topic.id)) return;
    setDeleting(true);
    try {
      await window.dashbear.deleteTopic({
        topicId: topic.id,
        version: topic.version,
        reason: deleteReason.trim() || "管理台取消课题登记",
      });
      setDeleteOpen(false);
      onToast("已删除课题登记（工作区目录与文件保持原样）");
      onTopicDeleted(topic.id);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setDeleting(false);
    }
  };

  const stateObj = handoff?.state ?? {};

  return (
    <div className="db-page-scroll" data-testid="view-overview">
      <div className="db-page-header">
        <div>
          <h1 data-testid="overview-topic-title">{topic.title}</h1>
          <p className="db-page-subtitle">{topic.goal || "未填写课题目标"}</p>
          <div style={{ marginTop: 6, fontSize: 12, fontFamily: "var(--db-font-mono)", color: "var(--db-ink-muted)" }}>
            {topic.workspaceRoot}
          </div>
        </div>
        <div className="db-toolbar-group">
          <button
            type="button"
            className="db-btn db-btn-danger"
            onClick={() => setDeleteOpen(true)}
          >
            取消登记
          </button>
        </div>
      </div>

      {/* Run Queue Overview */}
      <div className="db-grid-3" style={{ marginBottom: 16 }}>
        <div className="db-metric-card is-clickable" onClick={() => onNavigateModule("tasks", { tasksQueue: "unlanded" })}>
          <span className="db-metric-label">未落地改动</span>
          <span className="db-metric-value">{counts.unlanded ?? 0}</span>
        </div>
        <div className="db-metric-card is-clickable" onClick={() => onNavigateModule("tasks", { tasksQueue: "active" })}>
          <span className="db-metric-label">活跃任务</span>
          <span className="db-metric-value">{counts.active ?? 0}</span>
        </div>
        <div className="db-metric-card is-clickable" onClick={() => onNavigateModule("tasks", { tasksQueue: "archived" })}>
          <span className="db-metric-label">已归档</span>
          <span className="db-metric-value">{counts.archived ?? 0}</span>
        </div>
      </div>

      <div className="db-grid-2">
        {/* Latest Handoff Card */}
        <div className="db-section-card">
          <div className="db-section-head">
            <h3>最新课题交接</h3>
            <button
              type="button"
              className="db-btn db-btn-ghost"
              data-testid="open-handoff-btn"
              onClick={() => setHandoffOpen(true)}
            >
              查看完整交接
            </button>
          </div>
          {handoff ? (
            <div style={{ fontSize: 13, color: "var(--db-ink-secondary)", lineHeight: 1.6 }}>
              <div style={{ fontWeight: 600, color: "var(--db-ink)", marginBottom: 4 }}>{handoff.summary}</div>
              <div>{stateObj.currentState || "无当前状态说明"}</div>
              {Array.isArray(stateObj.openQuestions) && stateObj.openQuestions.length > 0 && (
                <div style={{ marginTop: 8, fontSize: 12, color: "var(--db-ink-muted)" }}>
                  开放问题：{stateObj.openQuestions.length} 项
                </div>
              )}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>
              尚未生成课题交接单。可在任务收口后调用 <code>research_topic_handoff</code> 记录交接事实。
            </div>
          )}
        </div>

        {/* 插件概览卡（通用扩展点：manifest.overview.action；未声明则完全不显示） */}
        {overviewPlugins.map(p => {
          const card = overviewCards[p.manifest.id];
          const moduleId: TopicModuleId = `plugin:${p.manifest.id}`;
          return (
            <div className="db-section-card" key={p.manifest.id} data-plugin-overview={p.manifest.id}>
              <div className="db-section-head">
                <h3>{card?.title ?? p.manifest.overview?.title ?? p.manifest.displayName}</h3>
                <div className="db-toolbar-group">
                  {p.manifest.standalone ? (
                    <button
                      type="button"
                      className="db-btn db-btn-ghost"
                      data-testid={"overview-open-standalone-" + p.manifest.id}
                      onClick={async () => {
                        try {
                          const res = await window.dashbear.openPluginStandalone({
                            pluginId: p.manifest.id,
                            workspaceRoot: topic.workspaceRoot,
                          });
                          onToast(
                            res.started
                              ? `已启动并打开 ${p.manifest.standaloneName} 独立主页（${res.uiUrl}）`
                              : `已打开 ${p.manifest.standaloneName} 独立主页（${res.uiUrl}）`,
                          );
                        } catch (error) {
                          onToast(error instanceof Error ? error.message : String(error), true);
                        }
                      }}
                    >
                      打开小核主页 ↗
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="db-btn db-btn-ghost"
                    data-testid={"overview-open-plugin-" + p.manifest.id}
                    onClick={() => onNavigateModule(moduleId)}
                  >
                    进入模块
                  </button>
                </div>
              </div>
              {card && card.metrics.length > 0 ? (
                <div style={{ display: "flex", gap: 18, fontSize: 13 }}>
                  {card.metrics.map(metric => (
                    <div key={metric.label}>
                      <div className="db-metric-label">{metric.label}</div>
                      <div style={{ fontSize: 18, fontWeight: 650 }}>{String(metric.value)}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>
                  该模块暂未提供概览指标。
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 重大报告速览（仅在 reports/ 非空时安静出现） */}
      {recentReports.length > 0 && (
        <div className="db-section-card" data-testid="overview-major-reports">
          <div className="db-section-head">
            <h3>重大报告</h3>
            <button type="button" className="db-btn db-btn-ghost" onClick={() => onNavigateModule("reports")}>
              进入报告中心
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {recentReports.map(r => (
              <button
                key={r.key}
                type="button"
                className="db-btn db-btn-ghost"
                style={{
                  justifyContent: "space-between",
                  padding: "7px 8px",
                  height: "auto",
                  textAlign: "left",
                  borderBottom: "1px solid var(--db-border-subtle)",
                  borderRadius: 6,
                }}
                onClick={() => onNavigateModule("reports", { reportKey: r.key })}
              >
                <span style={{ fontWeight: 560, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {r.title}
                </span>
                <span style={{ fontFamily: "var(--db-font-mono)", fontSize: 11.5, color: "var(--db-ink-muted)", flexShrink: 0 }}>
                  {r.date || "未标日期"}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Recent Commits */}
      <div className="db-section-card" data-testid="recent-commits">
        <div className="db-section-head">
          <h3>最近提交</h3>
          <button type="button" className="db-btn db-btn-ghost" onClick={() => onNavigateModule("git")}>
            前往 Git 历史
          </button>
        </div>
        {recentCommits.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>暂无 Git 提交记录或课题目录未初始化 Git。</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {recentCommits.map((c: any) => (
              <div
                key={c.commit || c.hash || c.sha}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "6px 0",
                  borderBottom: "1px solid var(--db-border-subtle)",
                  fontSize: 13,
                }}
              >
                <span style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {c.subject || c.message}
                </span>
                <span style={{ fontFamily: "var(--db-font-mono)", fontSize: 11.5, color: "var(--db-ink-muted)", flexShrink: 0 }}>
                  {String(c.shortCommit || c.commit || c.hash || "").slice(0, 7)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 课题文档：README.md 与 AGENTS.md 的查看、编辑与保存 */}
      <div className="db-section-card" data-testid="topic-docs-card">
        <div className="db-section-head">
          <h3>课题文档</h3>
          <div className="db-seg" role="tablist">
            <button
              type="button"
              className={docTab === "readme" ? "is-active" : ""}
              data-topic-doc-tab="readme"
              onClick={() => setDocTab("readme")}
            >
              README.md
            </button>
            <button
              type="button"
              className={docTab === "agents" ? "is-active" : ""}
              data-topic-doc-tab="agents"
              onClick={() => setDocTab("agents")}
            >
              AGENTS.md
            </button>
          </div>
        </div>

        {docTab === "readme" ? (
          <TopicDocEditor topicId={topic.id} visible={visible} refreshToken={refreshToken}
            onToast={onToast} workspaceRoot={topic.workspaceRoot} testIdPrefix="topic-readme"
            label="README.md"
            targetPath={readme.data?.targetPath}
            exists={readme.data?.exists ?? false}
            content={readme.draft}
            dirty={readme.dirty}
            loading={readme.loading}
            saving={readme.saving}
            emptyHint="该课题工作区还没有 README.md，编写内容后保存即可创建。"
            onChange={readme.setDraft}
            onReload={() => void readme.reload(true)}
            onSave={() => void handleSaveReadme()}
          />
        ) : (
          <TopicDocEditor topicId={topic.id} visible={visible} refreshToken={refreshToken}
            onToast={onToast} workspaceRoot={topic.workspaceRoot} testIdPrefix="topic-agents"
            label="AGENTS.md"
            targetPath={agents.data?.targetPath}
            exists={agents.data?.exists ?? false}
            content={agents.draft}
            dirty={agents.dirty}
            loading={agents.loading}
            saving={agents.saving}
            managedBlock={agents.data?.managedBlock}
            managedNote={`${agents.data?.managedBlockInstalled ? "磁盘实读 · 保存时原位更新" : "尚未注入 · 保存时创建"}，仅编辑下方课题约定。`}
            emptyHint="在此编写本课题专属约定、代码风格、实验边界等..."
            onChange={agents.setDraft}
            onReload={() => void agents.reload(true)}
            onSave={() => void handleSaveAgents()}
          />
        )}
      </div>

      {/* Handoff Modal */}
      {handoffOpen && (
        <div className="db-modal-backdrop" onClick={() => setHandoffOpen(false)}>
          <div className="db-modal" data-testid="handoff-modal" style={{ width: 680, maxWidth: "92vw" }} onClick={e => e.stopPropagation()}>
            <div className="db-section-head">
              <h2>课题交接 · {topic.title}</h2>
              <button type="button" className="db-btn db-btn-ghost" onClick={() => setHandoffOpen(false)}>关闭</button>
            </div>
            {handoff ? (
              <div style={{ maxHeight: "66vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
                <div>
                  <strong>{handoff.summary}</strong>
                  <div style={{ fontSize: 12, color: "var(--db-ink-muted)", marginTop: 2 }}>
                    状态：{handoff.status ?? "open"} · 更新于 {handoff.updatedAt ?? handoff.createdAt ?? "-"}
                  </div>
                </div>
                {stateObj.currentState && (
                  <div className="db-section-card" style={{ marginBottom: 0 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>当前状态</div>
                    <div>{stateObj.currentState}</div>
                  </div>
                )}
                {[
                  ["已完成", stateObj.completed],
                  ["已拍板决策", stateObj.decisions],
                  ["开放问题", stateObj.openQuestions],
                  ["下一步核对", stateObj.nextChecks],
                  ["风险提示", stateObj.risks],
                ].map(([label, items]) =>
                  Array.isArray(items) && items.length > 0 ? (
                    <div key={String(label)}>
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>{String(label)}</div>
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {items.map((item: string, idx: number) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null,
                )}
                {Array.isArray(stateObj.evidence) && stateObj.evidence.length > 0 && (
                  <div>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>证据索引</div>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {stateObj.evidence.map((ev: any, idx: number) => (
                        <li key={idx}><code>{ev.path}</code> — {ev.note}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="db-empty">
                <strong>暂无交接记录</strong>
                <span>当前课题还没有通过 research_topic_handoff 写入交接单。</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete Topic Modal */}
      {deleteOpen && (
        <div className="db-modal-backdrop" onClick={() => setDeleteOpen(false)}>
          <div className="db-modal" style={{ width: 460 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>取消课题登记</h3>
            <p style={{ fontSize: 13, color: "var(--db-ink-secondary)", lineHeight: 1.5 }}>
              仅从 DashBear 内核移除「{topic.title}」的课题登记，<strong>不会删除</strong>磁盘上的课题工作区目录与文件。
            </p>
            <div className="db-field">
              <label>原因（可选）</label>
              <input
                className="db-input"
                value={deleteReason}
                onChange={e => setDeleteReason(e.target.value)}
                placeholder="例如：课题已迁移或测试完成"
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="db-btn" onClick={() => setDeleteOpen(false)}>取消</button>
              <button type="button" className="db-btn db-btn-danger" disabled={deleting} onClick={() => void handleDeleteTopic()}>
                {deleting ? "处理中..." : "确认取消登记"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
