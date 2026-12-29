import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpenIcon, BotIcon } from "../icons.js";
import type { GuidanceSubRoute } from "../navigation-history.js";
import type {
  CustomL4Rule,
  CustomL4RuleInput,
  GuidanceAdminPayload,
  GuidanceCategoryView,
  GuidanceEntryView,
  GuidanceInstructionRule,
  GuidanceSaveCategoryInput,
  GuidanceSaveEntryInput,
  PluginGuidanceSavePayload,
} from "../types.js";
import { ArchitectureOverview } from "./guidance/ArchitectureOverview.js";
import { CategoryFormModal } from "./guidance/CategoryFormModal.js";
import { CoachingGuideDrawer } from "./guidance/CoachingGuideDrawer.js";
import { GuidanceFlowView } from "./guidance/GuidanceFlowView.js";
import { PersonalExperienceView } from "./guidance/PersonalExperienceView.js";
import { PlaybookLibraryView } from "./guidance/PlaybookLibraryView.js";
import { PluginArchitectureOverview } from "./guidance/PluginArchitectureOverview.js";
import { PluginStandardsView } from "./guidance/PluginStandardsView.js";
import { QuickTeachModal, type QuickTeachPreset } from "./guidance/QuickTeachModal.js";
import { UsageStandardsView } from "./guidance/UsageStandardsView.js";
import {
  autoExtractSummaryAndTriggers,
  BUILTIN_PHILOSOPHY_ID,
  createImportedDraft,
  createQuickPlaybookDraft,
  ensureValidSlug,
  GENERAL_CAT_ID,
  isDashbearUsageCategory,
  isPersonalCategory,
  isWorkflowCategory,
  WORKFLOW_CAT_ID,
  type EntryDraft,
} from "./guidance/model.js";
import "./guidance.css";
import { RoleList, useRead } from "./RoleUI.js";
import { RoleRoot } from "./guidance/RoleRoot.js";


type TopViewTab = "overview" | "usage" | "playbooks" | "personal" | "trace";

interface Props {
  sidebar?: HTMLElement | null;
  topics?: { id: string; title: string }[];
  initialTopicId?: string;
  openMemory?: (topicId: string) => void;
  initialRoute?: GuidanceSubRoute;
  navRequest?: { seq: number; sub?: GuidanceSubRoute } | null;
  onNavChange?: (sub: GuidanceSubRoute, mode: "push" | "replace") => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const GuidanceView: React.FC<Props> = ({ sidebar, openMemory, topics = [], initialTopicId = "", initialRoute, navRequest, onNavChange, onToast }) => {
  const initial = navRequest?.sub ?? initialRoute;
  // 旧版「通用助手」路由只提供角色设置，迁到 Bot 定制。
  const [bots, setBots] = useState(initial?.scopeTab !== "core" && initial?.scopeTab !== "plugins");
  const [botId, setBotId] = useState(initial?.scopeTab === "general" ? "general" : initial?.botId || "@all");
  const [topicId, chooseTopic] = useState(initialTopicId);
  const [activeRoot, setActiveRoot] = useState(initial?.scopeTab === "plugins" && initial.pluginId || "core");
  const roleData = useRead(() => window.dashbear.chat.listRoles({}), "guidance");
  const roles = roleData.value || [];
  const selectedId = bots ? botId : activeRoot;
  const activeRole = roles.find(role => role.id === (selectedId === "@all" ? "core" : selectedId));
  const [topTab, setTopTab] = useState<TopViewTab>("overview");
  const lastNavSeqRef = useRef(0);

  // Core guidance state
  const [coreData, setCoreData] = useState<GuidanceAdminPayload | null>(null);
  const [selectedCoreId, setSelectedCoreId] = useState(
    initial?.coreId && initial.coreId !== "__philosophy__" ? initial.coreId : BUILTIN_PHILOSOPHY_ID,
  );
  const [coreEntryBody, setCoreEntryBody] = useState<string>("");
  const [coreEntryLoading, setCoreEntryLoading] = useState(false);
  const coreBodyCacheRef = useRef<Map<string, string>>(new Map());

  // L3 behavior guardrails state
  const [instructions, setInstructions] = useState<GuidanceInstructionRule[]>([]);
  const [instructionsLoading, setInstructionsLoading] = useState(false);
  const [instructionsError, setInstructionsError] = useState("");

  // L4 custom trigger rules state
  const [l4Rules, setL4Rules] = useState<CustomL4Rule[]>([]);
  const [l4Loading, setL4Loading] = useState(false);
  const [l4Error, setL4Error] = useState("");

  // Plugin guidance state
  const pluginRoot = !bots && activeRoot !== "core" ? activeRoot : "";
  const plugin = useRead(async () => {
    if (!pluginRoot) return [];
    const snaps = await window.dashbear.listPluginGuidance(pluginRoot);
    return snaps.filter(s => s.pluginId === pluginRoot);
  }, pluginRoot);
  const pluginSnapshots = plugin.value || [];
  const [selectedPluginItem, setSelectedPluginItem] = useState(initial?.pluginItem ?? "__bootstrap__");

  // Modals & drawers
  const [quickTeachOpen, setQuickTeachOpen] = useState(false);
  const [quickTeachPreset, setQuickTeachPreset] = useState<QuickTeachPreset | null>(null);
  const [helpDrawerOpen, setHelpDrawerOpen] = useState(false);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<GuidanceCategoryView | null>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const [rawOutput, setRawOutput] = useState("");

  // External draft / jump-to-edit signals
  const [externalDraft, setExternalDraft] = useState<EntryDraft | null>(null);
  const [externalDraftSeq, setExternalDraftSeq] = useState(0);
  const [startInEditSeq, setStartInEditSeq] = useState(0);

  const loadCore = useCallback(async () => {
    try {
      const res = await window.dashbear.listGuidance();
      setCoreData(res);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  }, [onToast]);

  const loadInstructions = useCallback(async () => {
    setInstructionsLoading(true);
    try {
      const res = await window.dashbear.manageGuidanceInstructions({ action: "list" });
      if (res && Array.isArray(res.items)) {
        setInstructions(res.items);
        setInstructionsError("");
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setInstructionsError(msg || "当前内核暂不支持在线编辑 L3 红线（重启升级内核后可用）。");
    } finally {
      setInstructionsLoading(false);
    }
  }, []);

  const loadL4Rules = useCallback(async () => {
    setL4Loading(true);
    try {
      const res = await window.dashbear.manageL4Rules({ action: "list" });
      if (res && Array.isArray(res.rules)) {
        setL4Rules(res.rules);
        setL4Error("");
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setL4Error(msg || "当前内核暂不支持自定义 L4 动作提示（重启升级内核后可用）。");
    } finally {
      setL4Loading(false);
    }
  }, []);

  useEffect(() => {
    if (bots || activeRoot !== "core" || coreData) return;
    void loadCore();
    void loadInstructions();
    void loadL4Rules();
  }, [bots, activeRoot, coreData, loadCore, loadInstructions, loadL4Rules]);

  // Fallback instructions preview from coreData when L3 list hasn't returned yet
  const effectiveInstructions = useMemo<GuidanceInstructionRule[]>(() => {
    if (instructions.length > 0) return instructions;
    if (Array.isArray(coreData?.instructions)) {
      return coreData.instructions.map((text, idx) => ({
        id: `builtin_${idx + 1}`,
        text,
        builtin: true,
        enabled: true,
        builtinText: text,
      }));
    }
    return [];
  }, [instructions, coreData?.instructions]);

  const coreCategories: GuidanceCategoryView[] = useMemo(
    () => (Array.isArray(coreData?.categories) ? coreData.categories : []),
    [coreData],
  );

  const coreEntries: GuidanceEntryView[] = useMemo(() => {
    if (!coreData) return [];
    const fromCats = Array.isArray(coreData.categories)
      ? coreData.categories.flatMap(c => (Array.isArray(c.entries) ? c.entries : []))
      : [];
    if (fromCats.length > 0) return fromCats;
    if (Array.isArray(coreData.entryIndex)) return coreData.entryIndex;
    return [];
  }, [coreData]);

  // Determine which tab owns a given core entry
  const resolveTabForEntry = useCallback(
    (entryId: string): TopViewTab => {
      if (entryId === BUILTIN_PHILOSOPHY_ID || entryId === "__philosophy__") return "usage";
      const entry = coreEntries.find(e => e.id === entryId);
      if (!entry) return "usage";
      const cat = coreCategories.find(c => c.id === entry.categoryId);
      if (cat && isDashbearUsageCategory(cat)) return "usage";
      if (entry.categorySlug === "dashbear_usage") return "usage";
      if (cat && isWorkflowCategory(cat)) return "playbooks";
      if (entry.categorySlug === "workflow") return "playbooks";
      return "personal";
    },
    [coreEntries, coreCategories],
  );

  // Apply host history navigation requests
  useEffect(() => {
    if (!navRequest || navRequest.seq === lastNavSeqRef.current) return;
    lastNavSeqRef.current = navRequest.seq;
    const sub = navRequest.sub;
    if (!sub) return;
    if (sub.scopeTab === "bots" || sub.scopeTab === "general") {
      setBots(true);
      setBotId(sub.scopeTab === "general" ? "general" : sub.botId || "@all");
      return;
    }
    setBots(false);
    if (sub.scopeTab !== "core" || activeRoot !== "core") setTopTab("overview");
    if (sub.scopeTab === "plugins") {
      const targetPlugin = sub.pluginId || "";
      if (targetPlugin) {
        setActiveRoot(targetPlugin);
      }
    } else {
      setActiveRoot("core");
      if (sub.coreId && sub.coreId !== "__philosophy__") setSelectedCoreId(sub.coreId);
    }
    if (sub.scopeTab === "plugins" && sub.pluginItem) setSelectedPluginItem(sub.pluginItem);
  }, [navRequest]);

  // Fetch full markdown content on demand (with cache)
  const fetchEntryBody = useCallback(
    async (entryId: string): Promise<string> => {
      const meta = coreEntries.find(e => e.id === entryId);
      if (typeof meta?.content === "string" && meta.content.trim().length > 0) {
        return meta.content;
      }
      const cached = coreBodyCacheRef.current.get(entryId);
      if (cached !== undefined) return cached;
      const res = await window.dashbear.getGuidanceRaw({ category: "entry", entryId });
      const body = res?.entry?.content || meta?.summary || "暂无正文内容。";
      coreBodyCacheRef.current.set(entryId, body);
      return body;
    },
    [coreEntries],
  );

  // Sync currently selected entry body
  useEffect(() => {
    if (bots || activeRoot !== "core" || !coreData || !selectedCoreId) return;
    const targetId = selectedCoreId === "__philosophy__" ? BUILTIN_PHILOSOPHY_ID : selectedCoreId;
    const meta = coreEntries.find(e => e.id === targetId);
    if (typeof meta?.content === "string" && meta.content.trim().length > 0) {
      setCoreEntryBody(meta.content);
      setCoreEntryLoading(false);
      return;
    }
    if (targetId === BUILTIN_PHILOSOPHY_ID && coreData.philosophy) {
      setCoreEntryBody(coreData.philosophy);
      setCoreEntryLoading(false);
      return;
    }
    const cached = coreBodyCacheRef.current.get(targetId);
    if (cached !== undefined) {
      setCoreEntryBody(cached);
      setCoreEntryLoading(false);
      return;
    }

    let alive = true;
    setCoreEntryLoading(true);
    void fetchEntryBody(targetId)
      .then(body => {
        if (alive) setCoreEntryBody(body);
      })
      .catch(err => {
        if (alive) {
          setCoreEntryBody(
            meta?.summary || `读取正文失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      })
      .finally(() => {
        if (alive) setCoreEntryLoading(false);
      });
    return () => { alive = false; };
  }, [bots, activeRoot, coreData, coreEntries, selectedCoreId, fetchEntryBody]);

  // Mutations
  const handleSaveEntry = async (payload: GuidanceSaveEntryInput): Promise<GuidanceEntryView | null> => {
    try {
      const res = await window.dashbear.saveGuidanceEntry(payload);
      coreBodyCacheRef.current.clear();
      const savedEntry: GuidanceEntryView | null = res?.entry ?? null;
      if (savedEntry) {
        coreBodyCacheRef.current.set(savedEntry.id, savedEntry.content ?? payload.content);
      }
      await loadCore();
      onToast(payload.entryId ? "已保存指导条目修改" : "已创建新指导条目");
      return savedEntry;
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  };

  const handleResetEntry = async (entryId: string) => {
    try {
      await window.dashbear.resetGuidanceEntry(entryId);
      coreBodyCacheRef.current.delete(entryId);
      await loadCore();
      onToast("已恢复为出厂默认版");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  };

  const handleSaveCategory = async (payload: GuidanceSaveCategoryInput) => {
    await window.dashbear.saveGuidanceCategory(payload);
    await loadCore();
    onToast(payload.categoryId ? "已更新分类信息" : "已创建新分类");
  };

  const handleSaveInstructions = async (nextItems: GuidanceInstructionRule[]) => {
    try {
      const res = await window.dashbear.manageGuidanceInstructions({
        action: "save",
        items: nextItems,
      });
      if (res && Array.isArray(res.items)) {
        setInstructions(res.items);
        setInstructionsError("");
      }
      await loadCore();
      onToast("已保存 L3 行为红线（AI 下次开局 100% 直达）");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  };

  const handleResetInstructions = async () => {
    try {
      const res = await window.dashbear.manageGuidanceInstructions({ action: "reset" });
      if (res && Array.isArray(res.items)) {
        setInstructions(res.items);
        setInstructionsError("");
      }
      await loadCore();
      onToast("已恢复出厂默认行为红线");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  };

  const handleUpsertL4Rule = async (rule: CustomL4RuleInput) => {
    try {
      const res = await window.dashbear.manageL4Rules({ action: "upsert", rule });
      if (res && Array.isArray(res.rules)) {
        setL4Rules(res.rules);
        setL4Error("");
      }
      onToast(rule.id ? "已更新 L4 动作即时提示" : "已新增 L4 动作即时提示");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  };

  const handleDeleteL4Rule = async (ruleId: string) => {
    try {
      const res = await window.dashbear.manageL4Rules({ action: "delete", ruleId });
      if (res && Array.isArray(res.rules)) {
        setL4Rules(res.rules);
      }
      onToast("已删除 L4 动作即时提示");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  };

  const updatePluginSnapshot = (id: string, snapshots: typeof pluginSnapshots | null | undefined) => {
    const next = snapshots?.filter(s => s.pluginId === id);
    if (next?.length) plugin.replace(next);
    else plugin.reload();
  };

  const handleSavePluginEntry = async (pluginId: string, payload: PluginGuidanceSavePayload) => {
    const result = await window.dashbear.savePluginGuidanceEntry({ pluginId, payload });
    updatePluginSnapshot(pluginId, result.snapshots);
    onToast("已保存插件指导覆写（嵌入与独立模式同步生效）");
  };

  const handleResetPluginEntry = async (
    pluginId: string,
    payload: { entryId?: string; isBootstrapPhilosophy?: boolean },
  ) => {
    const result = await window.dashbear.resetPluginGuidanceEntry({ pluginId, payload });
    updatePluginSnapshot(pluginId, result.snapshots);
    onToast("已恢复插件出厂默认指导");
  };

  // Quick-Teach handlers
  const resolvePersonalCategoryId = useCallback(() => {
    return (
      coreCategories.find(c => c.id === GENERAL_CAT_ID)?.id ??
      coreCategories.find(isPersonalCategory)?.id ??
      coreCategories[0]?.id ??
      GENERAL_CAT_ID
    );
  }, [coreCategories]);

  const resolveWorkflowCategoryId = useCallback(() => {
    return (
      coreCategories.find(isWorkflowCategory)?.id ??
      coreCategories[0]?.id ??
      WORKFLOW_CAT_ID
    );
  }, [coreCategories]);

  const handleQuickSavePersonal = async (input: { title: string; content: string }) => {
    const catId = resolvePersonalCategoryId();
    const { summary, triggers } = autoExtractSummaryAndTriggers(input.title, input.content);
    const saved = await handleSaveEntry({
      categoryId: catId,
      slug: ensureValidSlug(input.title, input.title, "exp"),
      title: input.title,
      summary,
      content: input.content.startsWith("#") ? input.content : `# ${input.title}\n\n${input.content}\n`,
      triggers,
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
    });
    if (saved) {
      setSelectedCoreId(saved.id);
      setTopTab("personal");
    }
  };

  const handleQuickAddL3 = async (text: string) => {
    const created: GuidanceInstructionRule = {
      id: `l3_custom_${Date.now().toString(36)}`,
      text,
      builtin: false,
      enabled: true,
    };
    await handleSaveInstructions([...effectiveInstructions, created]);
  };

  const handleLaunchPlaybookFromQuickTeach = (title: string, idea: string) => {
    const draft = createQuickPlaybookDraft(resolveWorkflowCategoryId(), title, idea);
    setActiveRoot("core");
    setTopTab("playbooks");
    setExternalDraft(draft);
    setExternalDraftSeq(seq => seq + 1);
  };

  const handleImportMarkdown = async () => {
    try {
      const res = await window.dashbear.importGuidanceMarkdown();
      if (!res || res.canceled || typeof res.content !== "string") return;
      const draft = createImportedDraft(
        res.fileName || "imported.md",
        res.content,
        resolvePersonalCategoryId(),
      );
      setTopTab("personal");
      setExternalDraft(draft);
      setExternalDraftSeq(seq => seq + 1);
      onToast(`已导入 ${res.fileName || "Markdown 文件"}，检查元数据后保存即可`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const handleInspectRaw = async () => {
    try {
      const res = await window.dashbear.getGuidanceRaw({ category: "bootstrap" });
      setRawOutput(JSON.stringify(res, null, 2));
      setRawOpen(true);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const activePluginSnap = useMemo(
    () =>
      activeRoot === "core"
        ? null
        : pluginSnapshots.find(s => s.pluginId === activeRoot) ?? null,
    [activeRoot, pluginSnapshots],
  );

  function chooseBot(id: string) {
    if (bots && id === botId) return;
    setBots(true);
    setBotId(id);
    onNavChange?.({ scopeTab: "bots", botId: id }, "push");
  }

  const handleSwitchRoot = (rootId: string) => {
    if (!bots && activeRoot === rootId) return;
    setBots(false);
    setTopTab("overview");
    if (rootId === "core") {
      setActiveRoot("core");
      onNavChange?.({ scopeTab: "core", coreId: selectedCoreId }, "push");
      return;
    }
    setActiveRoot(rootId);
    setSelectedPluginItem("__bootstrap__");
    onNavChange?.({ scopeTab: "plugins", pluginId: rootId, pluginItem: "__bootstrap__" }, "push");
  };

  // Cross-tab navigation & promotion shortcuts
  const handleJumpToEntry = (entryId: string, openEditor = false) => {
    setExternalDraft(null);
    setActiveRoot("core");
    const targetTab = resolveTabForEntry(entryId);
    setTopTab(targetTab);
    setSelectedCoreId(entryId);
    onNavChange?.({ scopeTab: "core", coreId: entryId }, "push");
    if (openEditor) {
      setStartInEditSeq(seq => seq + 1);
    }
  };

  const handleJumpToPluginTab = (tab: "usage" | "playbooks" | "personal", itemId?: string) => {
    setTopTab(tab);
    if (itemId) setSelectedPluginItem(itemId);
  };

  const handleInspectRawPlugin = () => {
    if (!activePluginSnap) return;
    setRawOutput(JSON.stringify(activePluginSnap, null, 2));
    setRawOpen(true);
  };

  const openQuickTeach = (preset?: QuickTeachPreset | null) => {
    setQuickTeachPreset(preset ?? null);
    setQuickTeachOpen(true);
  };

  const handlePromoteToL3 = (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => {
    openQuickTeach({
      intent: "l3",
      title: entry.title,
      content: entry.summary ? `${entry.title}：${entry.summary}` : entry.title,
    });
  };

  const handleBindToL4 = (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => {
    openQuickTeach({
      intent: "l4",
      title: `先读《${entry.title}》`,
      content: entry.summary || `执行该动作前，请优先读取并遵守《${entry.title}》中的约束。`,
      bindEntryId: entry.id,
      trigger: "create_run",
    });
  };

  const rolePicker = (
    <div className="db-g-root-bar" data-testid="guidance-root-bar">
      {roleData.pending}
      <RoleList roles={bots ? roles : roles.filter(role => role.id !== "general")}
        selected={selectedId} choose={bots ? chooseBot : handleSwitchRoot}
        configuring directory={!!sidebar} mode={bots ? "bots" : "standards"} />
    </div>
  );

  const tabs: [TopViewTab, string][] = [
    ["overview", "四层指导全景"],
    ["usage", activePluginSnap ? "规范与领域指南" : "DashBear 规范"],
    ["playbooks", "Playbook 剧本"],
    ["personal", "我的经验"],
    ["trace", "AI 学习轨迹"],
  ];

  return (
    <div className="db-page-fixed db-guidance-shell" data-testid="view-guidance">
      <header className="db-g-hero-banner">
        <div className="db-g-hero-title-row">
          <h1>AI 指导中心</h1>
          {openMemory && <button type="button" className="db-btn db-btn-ghost"
            onClick={() => openMemory(topicId)}>记忆提示词</button>}
          <div className="db-center-modes" role="group" aria-label="定制范围">
            <button type="button" data-testid="guidance-bots" aria-pressed={bots} onClick={() => chooseBot(botId)}>
              <BotIcon size={16} />Bot 定制
            </button>
            <button type="button" data-testid="guidance-standards" aria-pressed={!bots} onClick={() => handleSwitchRoot(activeRoot)}>
              <BookOpenIcon size={15} />工作规范定制
            </button>
          </div>
        </div>
        {!bots && <div className="db-g-hero-actions">
          <button type="button" className="db-btn db-btn-ghost" data-testid="guidance-help-btn"
            title="使用指南" onClick={() => setHelpDrawerOpen(true)}>
            <span className="db-g-help-icon" aria-hidden="true">?</span>使用指南
          </button>
          {activeRoot === "core" && <button
            type="button"
            className="db-btn db-btn-primary"
            data-testid="guidance-quick-teach-btn"
            onClick={() => openQuickTeach(null)}
          >
            + 教 AI 一条规矩
          </button>}
        </div>}
      </header>

      {/* 两种布局共用一份角色、选中状态和请求。 */}
      {sidebar ? createPortal(rolePicker, sidebar) : rolePicker}
      {bots && activeRole && <RoleRoot key={botId} role={activeRole} shared={botId === "@all"}
        topics={topics} topicId={topicId} chooseTopic={chooseTopic} />}
      {bots && roleData.value && !activeRole && <p role="status">未找到该角色，请选择其他 Bot。</p>}
      {!bots && <div className="db-standards-caption">
        <strong>{activeRoot === "core" ? "DashBear 主干" : activeRole?.source || activeRoot}</strong>
        <span>管理启动指导、按需读取的规范与经验，以及事件触发规则。查看实际读取情况，请打开「AI 学习轨迹」。</span>
      </div>}
      {pluginRoot && !activePluginSnap && (plugin.pending || <p>未读取到当前插件的指导树。请检查插件是否已加载。</p>)}
      {!bots && (activeRoot === "core" || activePluginSnap) && <>
      <div className="db-toolbar db-g-topbar">
        <div className="db-g-top-seg" role="group" aria-label="AI 指导中心视图">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={topTab === id}
              className={topTab === id ? "is-active" : ""}
              data-testid={`guidance-tab-${id}`} onClick={() => setTopTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="db-toolbar-group">
          <button
            type="button"
            className="db-btn db-btn-ghost"
            onClick={() => (activePluginSnap ? handleInspectRawPlugin() : void handleInspectRaw())}
          >
            {activePluginSnap ? "插件原始快照" : "原始 Bootstrap"}
          </button>
        </div>
      </div>

      {/* Tab 1: 四层指导全景 (Core Tree OR Plugin Symmetric Tree) */}
      {topTab === "overview" && (
        <div className="db-g-full-pane" data-testid="guidance-overview-pane">
          {activePluginSnap ? (
            <PluginArchitectureOverview
              key={activeRoot}
              snapshot={activePluginSnap}
              pluginVersion={activeRole?.pluginVersion}
              onJumpToPluginTab={handleJumpToPluginTab}
            />
          ) : (
            <ArchitectureOverview
              mode="overview"
              onAddExperience={() => openQuickTeach({ intent: "personal" })}
              coreData={coreData}
              coreCategories={coreCategories}
              coreEntries={coreEntries}
              instructions={effectiveInstructions}
              instructionsLoading={instructionsLoading}
              instructionsError={instructionsError}
              l4Rules={l4Rules}
              l4Loading={l4Loading}
              l4Error={l4Error}
              fetchEntryBody={fetchEntryBody}
              onSaveInstructions={handleSaveInstructions}
              onResetInstructions={handleResetInstructions}
              onUpsertL4Rule={handleUpsertL4Rule}
              onDeleteL4Rule={handleDeleteL4Rule}
              onJumpToEntry={handleJumpToEntry}
              onPromoteToL3={handlePromoteToL3}
              onBindToL4={handleBindToL4}
            />
          )}
        </div>
      )}

      {/* Tab 2: DashBear 规范 (Core) OR 规范与领域指南 (Plugin) */}
      {topTab === "usage" && (
        <div className="db-g-full-pane">
          {activePluginSnap ? (
            <PluginStandardsView
              key={activeRoot}
              snapshot={activePluginSnap}
              selectedItem={selectedPluginItem}
              onSelectItem={setSelectedPluginItem}
              onSavePluginEntry={handleSavePluginEntry}
              onResetPluginEntry={handleResetPluginEntry}
              onToast={onToast}
            />
          ) : (
            <UsageStandardsView
              coreData={coreData}
              coreCategories={coreCategories}
              coreEntries={coreEntries}
              selectedEntryId={selectedCoreId}
              onSelectEntryId={id => {
                setSelectedCoreId(id);
                onNavChange?.({ scopeTab: "core", coreId: id }, "push");
              }}
              entryBody={coreEntryBody}
              entryLoading={coreEntryLoading}
              instructions={effectiveInstructions}
              instructionsLoading={instructionsLoading}
              instructionsError={instructionsError}
              l4Rules={l4Rules}
              externalDraft={externalDraft}
              externalDraftSeq={externalDraftSeq}
              startInEditSeq={startInEditSeq}
              onClearExternalDraft={() => setExternalDraft(null)}
              onLaunchDraft={draft => {
                setExternalDraft(draft);
                setExternalDraftSeq(seq => seq + 1);
              }}
              onSaveEntry={handleSaveEntry}
              onResetEntry={handleResetEntry}
              onSaveInstructions={handleSaveInstructions}
              onResetInstructions={handleResetInstructions}
              onPromoteToL3={handlePromoteToL3}
              onBindToL4={handleBindToL4}
              onToast={onToast}
            />
          )}
        </div>
      )}

      {/* Tab 3: Playbook 剧本 (Pure Core OR Pure Active Plugin) */}
      {topTab === "playbooks" && (
        <div className="db-g-full-pane">
          <PlaybookLibraryView
            coreCategories={coreCategories}
            coreEntries={coreEntries}
            selectedEntryId={selectedCoreId}
            onSelectEntryId={id => {
              setSelectedCoreId(id);
              onNavChange?.({ scopeTab: "core", coreId: id }, "push");
            }}
            entryBody={coreEntryBody}
            entryLoading={coreEntryLoading}
            l4Rules={l4Rules}
            externalDraft={externalDraft}
            externalDraftSeq={externalDraftSeq}
            startInEditSeq={startInEditSeq}
            onClearExternalDraft={() => setExternalDraft(null)}
            onLaunchDraft={draft => {
              setExternalDraft(draft);
              setExternalDraftSeq(seq => seq + 1);
            }}
            onSaveEntry={handleSaveEntry}
            onResetEntry={handleResetEntry}
            pluginSnapshots={pluginSnapshots}
            activeScope={activePluginSnap ? "plugins" : "core"}
            activePluginId={pluginRoot}
            selectedPluginItem={selectedPluginItem}
            onSelectPluginItem={setSelectedPluginItem}
            onSavePluginEntry={handleSavePluginEntry}
            onResetPluginEntry={handleResetPluginEntry}
            onPromoteToL3={handlePromoteToL3}
            onBindToL4={handleBindToL4}
            onToast={onToast}
          />
        </div>
      )}

      {/* Tab 4: 我的经验 (Pure Core OR Pure Active Plugin) */}
      {topTab === "personal" && (
        <div className="db-g-full-pane">
          <PersonalExperienceView
            coreCategories={coreCategories}
            coreEntries={coreEntries}
            selectedEntryId={selectedCoreId}
            onSelectEntryId={id => {
              setSelectedCoreId(id);
              onNavChange?.({ scopeTab: "core", coreId: id }, "push");
            }}
            entryBody={coreEntryBody}
            entryLoading={coreEntryLoading}
            l4Rules={l4Rules}
            externalDraft={externalDraft}
            externalDraftSeq={externalDraftSeq}
            startInEditSeq={startInEditSeq}
            onClearExternalDraft={() => setExternalDraft(null)}
            onLaunchDraft={draft => {
              setExternalDraft(draft);
              setExternalDraftSeq(seq => seq + 1);
            }}
            onQuickSavePersonal={handleQuickSavePersonal}
            onOpenQuickTeach={() => openQuickTeach({ intent: "l3" })}
            onImportMarkdown={handleImportMarkdown}
            onOpenCategoryModal={cat => {
              setEditingCategory(cat ?? null);
              setCatModalOpen(true);
            }}
            onSaveEntry={handleSaveEntry}
            onResetEntry={handleResetEntry}
            activeScope={activePluginSnap ? "plugins" : "core"}
            pluginSnapshots={pluginSnapshots}
            activePluginId={pluginRoot}
            onSavePluginEntry={handleSavePluginEntry}
            onResetPluginEntry={handleResetPluginEntry}
            onPromoteToL3={handlePromoteToL3}
            onBindToL4={handleBindToL4}
            onToast={onToast}
          />
        </div>
      )}

      {/* Tab 5: AI 学习轨迹 */}
      {topTab === "trace" && (
        <div className="db-g-full-pane">
          {activePluginSnap ? (
            <div className="db-g-plugin-trace-note">
              <div className="db-g-plugin-trace-card">
                <span className="db-g-badge is-plugin">插件独立通道</span>
                <h3>{activePluginSnap.pluginTitle} · AI 调用与学习说明</h3>
                <p>
                  插件采用与主干彻底分离的独立入口{" "}
                  <code>{activePluginSnap.bootstrapTool}</code>，调用日志不与主干{" "}
                  <code>guidance_queries</code> 混记。当前按课题隔离的实时学习轨迹记录的是「DashBear 主干」的读取情况。
                </p>
                <div className="db-g-plugin-trace-actions">
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    onClick={() => handleSwitchRoot("core")}
                  >
                    切回「DashBear 主干」查看按课题学习轨迹
                  </button>
                  <button
                    type="button"
                    className="db-btn"
                    onClick={() => setTopTab("overview")}
                  >
                    返回「{activePluginSnap.pluginTitle}」四层全景图
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <GuidanceFlowView
              active={topTab === "trace"}
              coreData={coreData}
              coreCategories={coreCategories}
              coreEntries={coreEntries}
              instructions={effectiveInstructions}
              l4Rules={l4Rules}
              onJumpToEntry={handleJumpToEntry}
            />
          )}
        </div>
      )}

      </>}

      {/* Quick-Teach Drawer/Modal ("+ 教 AI 一条规矩") */}
      <QuickTeachModal
        open={quickTeachOpen}
        preset={quickTeachPreset}
        entries={coreEntries}
        onClose={() => {
          setQuickTeachOpen(false);
          setQuickTeachPreset(null);
        }}
        onSavePersonal={handleQuickSavePersonal}
        onAddL3Rule={handleQuickAddL3}
        onAddL4Rule={handleUpsertL4Rule}
        onLaunchPlaybookEditor={handleLaunchPlaybookFromQuickTeach}
      />

      {/* Coaching Guide Help Drawer ("? 调教指南") */}
      <CoachingGuideDrawer
        open={helpDrawerOpen}
        onClose={() => setHelpDrawerOpen(false)}
        onOpenQuickTeach={() => openQuickTeach(null)}
        onInspectRawBootstrap={() => void handleInspectRaw()}
      />

      {/* Category Create / Rename Modal */}
      <CategoryFormModal
        open={catModalOpen}
        editingCategory={editingCategory}
        onClose={() => setCatModalOpen(false)}
        onSubmit={handleSaveCategory}
      />

      {/* Raw Bootstrap Inspector Modal */}
      {rawOpen && (
        <div className="db-modal-backdrop" onClick={() => setRawOpen(false)}>
          <div className="db-modal" style={{ width: 760, maxWidth: "92vw" }} onClick={e => e.stopPropagation()}>
            <div className="db-g-modal-head">
              <h3>research_get_guidance(category="bootstrap") 原始返回</h3>
              <button type="button" className="db-btn db-btn-ghost" onClick={() => setRawOpen(false)}>
                关闭
              </button>
            </div>
            <pre className="db-code-block" style={{ maxHeight: "66vh" }}>{rawOutput}</pre>
          </div>
        </div>
      )}
    </div>
  );
};
