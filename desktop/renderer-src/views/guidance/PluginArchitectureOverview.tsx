import { L1Inspector } from "./L1Inspector.js";
import React, { useEffect, useMemo, useState } from "react";
import {
  OverviewColumn,
  OverviewEntry,
  OverviewHeader,
  OverviewMethods,
  OverviewStep,
  useOverviewDrawer,
} from "./OverviewParts.js";
import type { PluginGuidanceEntryFull, PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { renderMarkdown } from "@dashbear/document-kit";
import {
  extractPluginEntryExtended,
  extractPluginSnapshotExtended,
  isPluginPlaybookEntry,
} from "./model.js";

type PluginNodeSelection =
  | { kind: "l1-plugin" }
  | { kind: "bootstrap" }
  | { kind: "entry"; entry: PluginGuidanceEntryFull }
  | { kind: "l3-instructions" }
  | { kind: "l4-action" };

function entrySource(entry: PluginGuidanceEntryFull) {
  const ext = extractPluginEntryExtended(entry);
  return !ext.builtin ? "自建" : ext.overridden ? "已覆写" : "内置";
}

interface PluginArchitectureOverviewProps {
  snapshot: PluginGuidanceSnapshot;
  pluginVersion?: string | undefined;
  onJumpToPluginTab: (tab: "usage" | "playbooks" | "personal", itemId?: string) => void;
}

export const PluginArchitectureOverview: React.FC<PluginArchitectureOverviewProps> = ({
  snapshot,
  pluginVersion,
  onJumpToPluginTab,
}) => {
  const [selection, setSelection] = useState<PluginNodeSelection | null>(null);
  const drawer = useOverviewDrawer(Boolean(selection), () => setSelection(null));
  useEffect(() => setSelection(null), [snapshot.pluginId]);

  const snapExt = useMemo(() => extractPluginSnapshotExtended(snapshot), [snapshot]);

  const activeEntries = useMemo(
    () => snapshot.entries.filter(e => extractPluginEntryExtended(e).status === "active"),
    [snapshot.entries],
  );
  const { playbookEntries, personalEntries, domainEntries } = useMemo(() => {
    const playbookEntries: PluginGuidanceEntryFull[] = [];
    const personalEntries: PluginGuidanceEntryFull[] = [];
    const domainEntries: PluginGuidanceEntryFull[] = [];
    for (const entry of activeEntries) {
      const playbook = isPluginPlaybookEntry(entry, snapshot.categories);
      const personal = !extractPluginEntryExtended(entry).builtin;
      if (playbook) playbookEntries.push(entry);
      if (personal) personalEntries.push(entry);
      if (!personal && !playbook) domainEntries.push(entry);
    }
    return { playbookEntries, personalEntries, domainEntries };
  }, [activeEntries, snapshot.categories]);
  const instructions = snapshot.instructions ?? [];
  const bootstrapTool = snapshot.bootstrapTool || `${snapshot.pluginId}_get_guidance(category="bootstrap")`;
  const philosophySource = snapExt.overriddenPhilosophy ? "已覆写" : "内置";

  const renderEntry = (entry: PluginGuidanceEntryFull) => (
    <OverviewEntry
      key={entry.id}
      title={entry.title}
      content={entry.content}
      summary={entry.summary}
      source={`${entrySource(entry)} · ${entry.slug || entry.id}`}
      selected={selection?.kind === "entry" && selection.entry.id === entry.id}
      onOpen={() => setSelection({ kind: "entry", entry })}
    />
  );

  const resolveTabForPluginEntry = (entry: PluginGuidanceEntryFull): "usage" | "playbooks" | "personal" => {
    const ext = extractPluginEntryExtended(entry);
    if (!ext.builtin) return "personal";
    if (isPluginPlaybookEntry(entry, snapshot.categories)) return "playbooks";
    return "usage";
  };

  return (
    <div {...drawer} className={`db-v-layout db-map-layout ${selection ? "has-drawer" : ""}`} data-testid="plugin-architecture-overview">
      <div className="db-v-canvas">
        <div className="db-map">
          <OverviewHeader title={snapshot.pluginTitle} version={pluginVersion} active={activeEntries.length}
            playbooks={playbookEntries.length} rules={instructions.length} />
          <OverviewStep level={1} title={`${snapshot.pluginTitle}启动入口`} detail={bootstrapTool}
            hint="核对共享 AGENTS.md" selected={selection?.kind === "l1-plugin"}
            onOpen={() => setSelection({ kind: "l1-plugin" })} />
          <OverviewMethods>
            <OverviewColumn
              kind="standards"
              title="规范与领域指南"
              entries={domainEntries}
              renderEntry={renderEntry}
              lead={
                <OverviewEntry
                  title={`${snapshot.pluginTitle}工作原则`}
                  content={snapshot.philosophy}
                  source={`${philosophySource} · Bootstrap 哲学`}
                  selected={selection?.kind === "bootstrap"}
                  onOpen={() => setSelection({ kind: "bootstrap" })}
                />
              }
            />
            <OverviewColumn kind="playbooks" title="Playbook 剧本" entries={playbookEntries}
              renderEntry={renderEntry} empty="暂无启用的剧本，可前往「Playbook 剧本」新建" />
            <OverviewColumn kind="personal" title="我的经验" entries={personalEntries}
              renderEntry={renderEntry} empty={`还没有为${snapshot.pluginTitle}添加经验`}
              onAdd={() => onJumpToPluginTab("personal")} />
          </OverviewMethods>
          <OverviewStep level={3} title="行为红线"
            detail={instructions.length ? `共 ${instructions.length} 条，启动时读取` : "暂未声明独立行为红线"}
            hint={instructions.slice(0, 3).join("\n")} selected={selection?.kind === "l3-instructions"}
            onOpen={() => setSelection({ kind: "l3-instructions" })} />
          <div className="db-map-stem" />
          <OverviewStep level={4} title="工具回执" detail="按操作附加下一步提示"
            selected={selection?.kind === "l4-action"} onOpen={() => setSelection({ kind: "l4-action" })} />
        </div>
      </div>

      {/* Right Detail Drawer */}
      {selection?.kind === "l1-plugin" ? <L1Inspector onClose={() => setSelection(null)} /> : selection && (
        <aside className="db-v-drawer" data-testid="plugin-overview-drawer">
          <div className="db-v-drawer-head">
            <div className="db-v-drawer-title-col">
              <span className="db-v-drawer-layer">
                {selection.kind === "bootstrap" && "L2 · 插件独立 Bootstrap 哲学"}
                {selection.kind === "entry" && `L2 · ${snapshot.pluginTitle} 指导条目`}
                {selection.kind === "l3-instructions" && "L3 · 插件行为红线"}
                {selection.kind === "l4-action" && "L4 · 插件动作即时提示"}
              </span>
              <h3>
                {selection.kind === "bootstrap" && `${snapshot.pluginTitle} · 独立哲学`}
                {selection.kind === "entry" && selection.entry.title}
                {selection.kind === "l3-instructions" && "行为红线清单"}
                {selection.kind === "l4-action" && "工具回执"}
              </h3>
            </div>
            <button type="button" className="db-btn db-btn-ghost" onClick={() => setSelection(null)}>
              关闭
            </button>
          </div>

          <div className="db-v-drawer-body">
            {selection.kind === "bootstrap" && <p className="db-v-drawer-note">{philosophySource} · {bootstrapTool}</p>}
            {selection.kind === "entry" && (
              <p className="db-v-drawer-note">{entrySource(selection.entry)} · {selection.entry.slug || selection.entry.id}</p>
            )}
            {selection.kind === "bootstrap" && (
              <div className="db-v-drawer-section">
                <div className="db-v-drawer-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() => onJumpToPluginTab("usage", "__bootstrap__")}
                  >
                    去宽屏编辑器修改 / 覆写
                  </button>
                </div>
                <div className="db-v-drawer-preview">
                  <div className="db-v-drawer-label">正文预览</div>
                  <div
                    className="db-prose db-v-mini-prose"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(snapshot.philosophy || "") }}
                  />
                </div>
              </div>
            )}

            {selection.kind === "entry" && (
              <div className="db-v-drawer-section">
                {selection.entry.summary && (
                  <div className="db-v-drawer-summary">
                    <div className="db-v-drawer-label">AI 在插件目录中看到的选型说明</div>
                    <p>{selection.entry.summary}</p>
                  </div>
                )}
                <div className="db-v-drawer-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() =>
                      onJumpToPluginTab(resolveTabForPluginEntry(selection.entry), selection.entry.id)
                    }
                  >
                    去宽屏编辑器修改 / 覆写
                  </button>
                </div>
                <div className="db-v-drawer-preview">
                  <div className="db-v-drawer-label">正文预览</div>
                  <div
                    className="db-prose db-v-mini-prose"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(selection.entry.content || "") }}
                  />
                </div>
              </div>
            )}

            {selection.kind === "l3-instructions" && (
              <div className="db-v-drawer-section">
                <p className="db-v-drawer-note">
                  以下行为红线由 <code>{snapshot.pluginTitle}</code> 在 <code>bootstrap.instructions</code> 中直接随开局下发给 AI：
                </p>
                <ol className="db-g-plugin-l3-list">
                  {instructions.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ol>
              </div>
            )}

            {selection.kind === "l4-action" && (
              <div className="db-v-drawer-section">
                <p><strong>工具完成操作时，可在结果中附加下一步提示。</strong></p>
                <p>具体提示取决于插件和本次操作。预览指令不会调用工具。</p>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};
