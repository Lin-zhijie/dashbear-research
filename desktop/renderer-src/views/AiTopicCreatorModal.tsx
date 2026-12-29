import { isImeKey } from "../ime.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChatAttachment,
  ChatFrame,
  ChatMessage,
  ChatSelection,
  ChatSession,
  ChatSnapshot,
  TopicCreatedFrame,
  TopicCreatorContext,
  TopicCreatorFolderMode,
} from "../chat-types.js";
import type { DirectoryInspection } from "../types.js";
import {
  describeFolderSummary,
  friendlyCreatorToolName,
  inferFolderMode,
  previewTargetPath,
  readRememberedParentDir,
  rememberParentDir,
  type CreationIntent,
  type FolderModeInference,
} from "../ai-topic-create.js";
import { BotIcon, ChevronDownIcon, CloseIcon, FileTextIcon, FolderIcon, WrenchIcon } from "../icons.js";
import { renderMarkdown } from "../markdown.js";
import { ToolIcon } from "./ToolIcon.js";
import { ModelPickerPopover, prefetchModelPicker } from "./sessions/ModelPicker.js";
import { PermissionPicker } from "./sessions/PermissionPicker.js";
import { effortLabel } from "./sessions/modelChoices.js";
import { providers } from "./sessions/logic.js";
import "./workbench.css";
import "./sessions/chat.css";
import "./ai-topic-creator.css";

const chat = window.dashbear.chat;

export interface AiTopicCreatorModalProps {
  open: boolean;
  minimized: boolean;
  categoryId: string;
  onClose: () => void;
  onMinimize: () => void;
  onRestore: () => void;
  onOpenExistingTopic: (topicId: string) => void;
  onTopicReady: (frame: TopicCreatedFrame, opts: { autoEnter: boolean }) => void;
  onEnterTopic: (frame: TopicCreatedFrame) => void;
  onToast: (message: string, isError?: boolean) => void;
}

function applyFrame(prev: ChatSnapshot | undefined, frame: ChatFrame): ChatSnapshot | undefined {
  if (frame.type === "snapshot") {
    return {
      session: frame.session,
      messages: frame.historyUnchanged && prev ? prev.messages : frame.messages,
      usage: frame.usage,
      draft: frame.draft,
      earlier: frame.earlier,
      pendingAnchor: frame.pendingAnchor,
    };
  }
  if (!prev) return prev;
  if (frame.type === "updated") {
    return { ...prev, session: frame.session, usage: frame.usage, draft: frame.draft };
  }
  if (frame.type === "appended") {
    if (prev.messages.some((m) => m.id === frame.message.id)) return prev;
    return { ...prev, messages: [...prev.messages, frame.message] };
  }
  if (frame.type === "replacement") {
    const idx = prev.messages.findIndex((m) => m.id === frame.message.id);
    if (idx < 0) return { ...prev, messages: [...prev.messages, frame.message] };
    const next = prev.messages.slice();
    next[idx] = frame.message;
    return { ...prev, messages: next };
  }
  return prev;
}

function RequestCard({
  message,
  disabled,
  onRespond,
}: {
  message: ChatMessage;
  disabled: boolean;
  onRespond: (input: { requestId: string; optionId?: string; answers?: Record<string, string[]> }) => Promise<void>;
}) {
  const req = message.request;
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [submitting, setSubmitting] = useState(false);
  if (!req || req.state !== "pending") return null;

  async function pickOption(optionId: string) {
    if (submitting || disabled) return;
    setSubmitting(true);
    try {
      await onRespond({ requestId: req!.requestId, optionId });
    } finally {
      setSubmitting(false);
    }
  }

  async function submitQuestions() {
    if (submitting || disabled || !req?.questions?.length) return;
    setSubmitting(true);
    try {
      await onRespond({ requestId: req.requestId, answers });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="ai-tc-request" role="region" aria-label="AI 请求确认">
      <strong>{req.title || "需要你的确认"}</strong>
      {req.questions?.length ? (
        <>
          {req.questions.map((q) => (
            <div key={q.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span>{q.text}</span>
              <div className="ai-tc-request-actions">
                {q.options.map((opt) => {
                  const current = answers[q.id] || [];
                  const active = current.includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      className={`db-btn ${active ? "db-btn-primary" : ""}`}
                      disabled={submitting || disabled}
                      onClick={() => {
                        setAnswers((prev) => {
                          const list = prev[q.id] || [];
                          const next = q.multiple
                            ? active
                              ? list.filter((x) => x !== opt)
                              : [...list, opt]
                            : [opt];
                          return { ...prev, [q.id]: next };
                        });
                      }}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <div className="ai-tc-request-actions">
            <button
              type="button"
              className="db-btn db-btn-primary"
              disabled={submitting || disabled || req.questions.some((q) => !(answers[q.id]?.length))}
              onClick={() => void submitQuestions()}
            >
              提交回答
            </button>
          </div>
        </>
      ) : (
        <div className="ai-tc-request-actions">
          {req.options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`db-btn ${opt.id === "allow" || opt.id === "accept" ? "db-btn-primary" : ""}`}
              disabled={submitting || disabled}
              onClick={() => void pickOption(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export const AiTopicCreatorModal: React.FC<AiTopicCreatorModalProps> = ({
  open,
  minimized,
  categoryId,
  onClose,
  onMinimize,
  onRestore,
  onOpenExistingTopic,
  onTopicReady,
  onEnterTopic,
  onToast,
}) => {
  const active = open || minimized;
  const [session, setSession] = useState<ChatSession | null>(null);
  const [snapshot, setSnapshot] = useState<ChatSnapshot | undefined>(undefined);
  const [initializing, setInitializing] = useState(false);
  const [initError, setInitError] = useState("");
  const [text, setText] = useState("");
  const [files, setFiles] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelLabelOverride, setModelLabelOverride] = useState("");
  const [pickingFolder, setPickingFolder] = useState(false);
  const [folderPath, setFolderPath] = useState("");
  const [folderMode, setFolderMode] = useState<TopicCreatorFolderMode>("unset");
  const [subfolderName, setSubfolderName] = useState("");
  const [inspection, setInspection] = useState<DirectoryInspection | undefined>(undefined);
  const [modeInference, setModeInference] = useState<FolderModeInference | undefined>(undefined);
  const [createdEvent, setCreatedEvent] = useState<TopicCreatedFrame | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [rememberedDir, setRememberedDir] = useState(() => readRememberedParentDir());

  const openRef = useRef(open);
  openRef.current = open;
  const minimizedRef = useRef(minimized);
  minimizedRef.current = minimized;
  const bodyRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<ChatSession | null>(null);
  sessionRef.current = session;
  const createdRef = useRef<TopicCreatedFrame | null>(null);
  createdRef.current = createdEvent;
  const transitionTimerRef = useRef<number | undefined>(undefined);

  const liveSession = snapshot?.session ?? session;
  const messages = snapshot?.messages ?? [];
  const isBusy = liveSession?.status === "replying" || liveSession?.status === "needs_you";
  const isLocked = Boolean(createdEvent?.promoted);

  const buildContext = useCallback(
    (overrides?: Partial<{
      folderPath: string;
      folderMode: TopicCreatorFolderMode;
      subfolderName: string;
      inspection: DirectoryInspection | undefined;
    }>): TopicCreatorContext => {
      const nextPath = overrides && "folderPath" in overrides ? overrides.folderPath || "" : folderPath;
      const nextMode = overrides && "folderMode" in overrides ? overrides.folderMode || "unset" : folderMode;
      const nextSub = overrides && "subfolderName" in overrides ? overrides.subfolderName || "" : subfolderName;
      const nextIns = overrides && "inspection" in overrides ? overrides.inspection : inspection;
      return {
        folderPath: nextPath || undefined,
        folderMode: nextPath ? (nextMode === "unset" ? "current" : nextMode) : "unset",
        subfolderName: nextMode === "child" && nextSub.trim() ? nextSub.trim() : undefined,
        categoryId: categoryId || undefined,
        devModeBase: nextIns?.devModeBase || (window.dashbear.developmentRoot ? `${window.dashbear.developmentRoot}\\topics` : undefined),
        inspection: nextIns,
      };
    },
    [folderPath, folderMode, subfolderName, inspection, categoryId],
  );

  // 打开时创建轻量暂存会话（零 CLI 启动，仅 SQLite 建表记录）
  useEffect(() => {
    if (!active) {
      window.clearTimeout(transitionTimerRef.current);
      setSession(null);
      setSnapshot(undefined);
      setInitError("");
      setText("");
      setFiles([]);
      setUploading(false);
      setDragging(false);
      setModelMenuOpen(false);
      setModelLabelOverride("");
      setFolderPath("");
      setFolderMode("unset");
      setSubfolderName("");
      setInspection(undefined);
      setModeInference(undefined);
      setCreatedEvent(null);
      setTransitioning(false);
      return;
    }
    if (sessionRef.current || initializing) return;
    let alive = true;
    setInitializing(true);
    setInitError("");
    setRememberedDir(readRememberedParentDir());
    void chat
      .openTopicCreator({ creatorContext: buildContext() })
      .then((created) => {
        if (!alive) return;
        setSession(created);
      })
      .catch((err) => {
        if (!alive) return;
        setInitError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setInitializing(false);
      });
    return () => {
      alive = false;
    };
  }, [active]);

  // 订阅暂存会话（晋升为正式课题后自动跟随同一 sessionId），并独立监听 topicCreated 事件
  useEffect(() => {
    if (!active || !session) return;
    const unsubFrames = chat.subscribe(
      { topicId: session.topicId, sessionId: session.sessionId },
      (frame) => {
        setSnapshot((prev) => applyFrame(prev, frame));
      },
      (err) => setInitError(err),
    );
    const unsubCreated = chat.onTopicCreated((frame) => {
      if (frame.sessionId !== session.sessionId) return;
      setCreatedEvent(frame);
      if (frame.promoted && openRef.current && !minimizedRef.current) {
        setTransitioning(true);
        window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = window.setTimeout(() => {
          onTopicReady(frame, { autoEnter: true });
        }, 420);
      } else {
        onTopicReady(frame, { autoEnter: false });
      }
    });
    return () => {
      unsubFrames();
      unsubCreated();
    };
  }, [active, session?.sessionId]);

  // 自动滚动至最新消息
  useEffect(() => {
    if (!open || minimized) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, messages.at(-1)?.text, open, minimized]);

  // 打开或恢复时聚焦输入框
  useEffect(() => {
    if (open && !minimized && !transitioning) {
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    }
  }, [open, minimized, transitioning]);

  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const configChainRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (modelMenuOpen && (!liveSession || isBusy || isLocked)) setModelMenuOpen(false);
  }, [modelMenuOpen, liveSession, isBusy, isLocked]);

  // Esc 快捷键：最小化或关闭建课题弹窗（模型浮层打开时由 ModelPickerPopover 捕获处理）
  useEffect(() => {
    if (!open || minimized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e) || e.key !== "Escape") return;
      if (modelMenuOpen) {
        setModelMenuOpen(false);
        return;
      }
      if (isBusy) onMinimize();
      else void handleRequestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, minimized, modelMenuOpen, isBusy]);

  const syncContextToHost = useCallback(
    async (ctx: TopicCreatorContext) => {
      const current = sessionRef.current;
      if (!current || createdRef.current?.promoted) return;
      try {
        const updated = await chat.updateTopicCreatorContext({
          topicId: current.topicId,
          sessionId: current.sessionId,
          creatorContext: ctx,
        });
        setSession(updated);
      } catch {}
    },
    [],
  );

  // 子目录名称输入防抖同步
  useEffect(() => {
    if (!session || folderMode !== "child" || isLocked) return;
    const timer = window.setTimeout(() => {
      void syncContextToHost(buildContext());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [subfolderName, folderMode, session?.sessionId, isLocked]);

  async function applyPickedFolder(picked: string, intent?: CreationIntent) {
    setFolderPath(picked);
    let ins: DirectoryInspection | undefined;
    try {
      ins = await window.dashbear.inspectDirectory(picked);
    } catch {
      ins = undefined;
    }
    setInspection(ins);
    const inferred = ins
      ? inferFolderMode(ins, intent)
      : {
          mode: intent === "scratch" ? ("child" as const) : ("current" as const),
          reason:
            intent === "scratch"
              ? "将在此文件夹下新建子文件夹作为课题，也可一键切为「设为当前文件夹」。"
              : "将把当前文件夹设为课题，也可一键切为「在此文件夹下新建」。",
          tone: "neutral" as const,
        };
    setFolderMode(inferred.mode);
    setModeInference(inferred);
    if (inferred.mode === "child" && !ins?.outsideDevBase) {
      rememberParentDir(picked);
      setRememberedDir(picked);
    }
    const nextCtx = buildContext({
      folderPath: picked,
      folderMode: inferred.mode,
      inspection: ins,
    });
    await syncContextToHost(nextCtx);
    textareaRef.current?.focus();
  }

  async function handlePickFolder(intent?: CreationIntent) {
    if (pickingFolder || isLocked) return;
    setPickingFolder(true);
    try {
      const title =
        intent === "scratch"
          ? "选择存放新课题的上级文件夹"
          : intent === "existing"
            ? "选择要设为课题的已有文件夹"
            : "选择已有文件夹或新建课题的上级文件夹";
      const picked = await window.dashbear.chooseRoot(title);
      if (picked) await applyPickedFolder(picked, intent);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPickingFolder(false);
    }
  }

  async function handleChangeFolderMode(nextMode: "current" | "child") {
    if (isLocked || !folderPath) return;
    setFolderMode(nextMode);
    if (nextMode === "child" && !inspection?.outsideDevBase) {
      rememberParentDir(folderPath);
      setRememberedDir(folderPath);
    }
    setModeInference({
      mode: nextMode,
      reason:
        nextMode === "current"
          ? "将直接把所选文件夹本身登记为课题（不套子目录）。"
          : "将在此文件夹下新建独立子文件夹作为课题。",
      tone: "info",
    });
    await syncContextToHost(buildContext({ folderMode: nextMode }));
  }

  async function handleClearFolder() {
    if (isLocked) return;
    setFolderPath("");
    setFolderMode("unset");
    setSubfolderName("");
    setInspection(undefined);
    setModeInference(undefined);
    await syncContextToHost(
      buildContext({ folderPath: "", folderMode: "unset", subfolderName: "", inspection: undefined }),
    );
  }

  async function handleConfigureModel(
    selection: Partial<ChatSelection>,
    _group?: string,
    label?: string,
  ): Promise<boolean> {
    const current = liveSession;
    if (!current || isLocked) return false;
    const run = configChainRef.current
      .catch(() => {})
      .then(async () => {
        const updated = await chat.setOption({
          topicId: current.topicId,
          sessionId: current.sessionId,
          ...selection,
          handoff: true,
        });
        setSession(updated);
        setSnapshot((prev) => (prev ? { ...prev, session: updated } : prev));
        if (label) setModelLabelOverride(label);
        else if (selection.model) setModelLabelOverride(selection.model);
        else if ("model" in selection && !selection.model) setModelLabelOverride("");
      });
    configChainRef.current = run;
    try {
      await run;
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
      return false;
    }
  }

  function formatBytes(size: number) {
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function handleAttachFiles(incoming: File[]) {
    const current = liveSession;
    if (!current || uploading || sending || isLocked || !incoming.length) return;
    if (files.length + incoming.length > 8) {
      onToast("单次最多上传 8 个附件", true);
      return;
    }
    if (incoming.some((f) => !f.size || f.size > 16 * 1024 * 1024)) {
      onToast("单个附件需非空且不超过 16 MiB", true);
      return;
    }
    setUploading(true);
    try {
      const uploaded: ChatAttachment[] = [];
      for (const f of incoming) {
        const name = f.name?.trim() || `attachment-${Date.now()}.bin`;
        const saved = await chat.uploadAttachment({
          topicId: current.topicId,
          sessionId: current.sessionId,
          name,
          mime: f.type || "application/octet-stream",
          bytes: new Uint8Array(await f.arrayBuffer()),
        });
        uploaded.push(saved);
      }
      setFiles((prev) => [...prev, ...uploaded]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleRemoveFile(id: string) {
    const current = liveSession;
    if (!current || sending || isLocked) return;
    setFiles((prev) => prev.filter((f) => f.id !== id));
    try {
      await chat.removeAttachment({
        topicId: current.topicId,
        sessionId: current.sessionId,
        id,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function handleSend() {
    const current = liveSession;
    const body = text.trim();
    const attached = files;
    if (!current || (!body && !attached.length) || uploading || sending || isBusy || isLocked) return;
    setSending(true);
    setModelMenuOpen(false);
    try {
      // 发送前确保最新目录设定已同步到宿主
      await syncContextToHost(buildContext());
      const opId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `tc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setText("");
      setFiles([]);
      await chat.sendMessage({
        topicId: current.topicId,
        sessionId: current.sessionId,
        text: body,
        attachmentIds: attached.length ? attached.map((f) => f.id) : undefined,
        clientOperationId: opId,
      });
    } catch (err) {
      setText(body);
      setFiles(attached);
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSending(false);
    }
  }

  async function handleStop() {
    const current = liveSession;
    if (!current?.activeTurnId) return;
    try {
      await chat.stopTurn({
        topicId: current.topicId,
        sessionId: current.sessionId,
        turnId: current.activeTurnId,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function handleRespond(input: {
    requestId: string;
    optionId?: string;
    answers?: Record<string, string[]>;
  }) {
    const current = liveSession;
    if (!current) return;
    try {
      await chat.respond({
        topicId: current.topicId,
        sessionId: current.sessionId,
        ...input,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function handleRequestClose() {
    if (isBusy) {
      onMinimize();
      return;
    }
    const current = sessionRef.current;
    if (current && !createdRef.current?.promoted) {
      await chat.discardTopicCreator({ topicId: current.topicId, sessionId: current.sessionId }).catch(() => {});
    }
    onClose();
  }

  const targetPreview = useMemo(
    () => previewTargetPath(folderPath, folderMode, subfolderName),
    [folderPath, folderMode, subfolderName],
  );

  const modelButtonText = useMemo(() => {
    if (!liveSession) return "选择模型";
    const base = modelLabelOverride || liveSession.model || `${providers[liveSession.provider]} · 默认模型`;
    return liveSession.effort ? `${base} · ${effortLabel(liveSession.effort)}` : base;
  }, [liveSession?.provider, liveSession?.model, liveSession?.effort, modelLabelOverride]);

  if (!active) return null;

  // ===== 最小化后台浮窗胶囊 =====
  if (minimized) {
    const ready = createdEvent?.promoted;
    const needsAttention = liveSession?.status === "needs_you";
    return (
      <div
        className={`ai-tc-capsule ${ready ? "is-ready" : ""}`}
        data-testid="ai-topic-creator-capsule"
        role="status"
      >
        <span className={`ai-tc-dot ${ready ? "is-done" : needsAttention ? "is-warn" : ""}`} />
        <span className="ai-tc-capsule-label">
          {ready
            ? `课题「${createdEvent!.topic.title}」已建好`
            : needsAttention
              ? "AI 建课题需要你确认"
              : isBusy
                ? "AI 正在后台创建课题…"
                : "AI 建课题已暂停"}
        </span>
        {ready ? (
          <button
            type="button"
            className="db-btn db-btn-primary"
            style={{ height: 26, padding: "0 10px", fontSize: 12 }}
            onClick={() => onEnterTopic(createdEvent!)}
          >
            进入主 Bot →
          </button>
        ) : (
          <button
            type="button"
            className="db-btn"
            style={{ height: 26, padding: "0 10px", fontSize: 12 }}
            onClick={onRestore}
          >
            展开对话
          </button>
        )}
        <button
          type="button"
          className="db-btn db-btn-ghost"
          style={{ height: 26, width: 26, padding: 0 }}
          aria-label={ready ? "关闭提示" : "取消并关闭"}
          title={ready ? "关闭提示" : "关闭"}
          onClick={() => {
            if (ready) onClose();
            else void handleRequestClose();
          }}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    );
  }

  return (
    <div
      className={`ai-tc-backdrop ${transitioning ? "is-transitioning" : ""}`}
      onClick={() => {
        if (isBusy) onMinimize();
        else void handleRequestClose();
      }}
    >
      <div
        className={`ai-tc-dialog ${transitioning ? "is-transitioning" : ""} ${dragging ? "is-dragging" : ""}`}
        data-testid="ai-topic-creator-modal"
        role="dialog"
        aria-modal="true"
        aria-label="AI 帮忙新建课题"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (isLocked || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (isLocked) return;
          const dropped = Array.from(e.dataTransfer.files || []);
          if (dropped.length) void handleAttachFiles(dropped);
        }}
      >
        {/* Header */}
        <div className="ai-tc-header">
          <div className="ai-tc-title-group">
            <span className="ai-tc-title-icon">
              <BotIcon size={17} />
            </span>
            <div className="ai-tc-title-text">
              <h3>AI 帮忙新建课题</h3>
              <span className="ai-tc-subtitle">
                {createdEvent?.promoted ? (
                  <>
                    <span className="ai-tc-dot is-done" />
                    已创建「{createdEvent.topic.title}」，即将切入主 Bot…
                  </>
                ) : liveSession?.status === "needs_you" ? (
                  <>
                    <span className="ai-tc-dot is-warn" />
                    等待你的确认
                  </>
                ) : isBusy ? (
                  <>
                    <span className="ai-tc-dot" />
                    AI 正在后台准备课题，建好后直接成为本课题主 Bot
                  </>
                ) : (
                  "说一句话，AI 在后台建好课题并直接成为它的主 Bot"
                )}
              </span>
            </div>
          </div>
          <div className="ai-tc-header-actions">
            {isBusy && !createdEvent?.promoted && (
              <button
                type="button"
                className="db-btn"
                data-testid="ai-topic-creator-minimize"
                onClick={onMinimize}
                title="收起为右下角浮窗，你可以继续浏览其他课题"
              >
                后台继续
              </button>
            )}
            <button
              type="button"
              className="db-btn db-btn-ghost"
              aria-label="关闭窗口"
              onClick={() => void handleRequestClose()}
            >
              <CloseIcon size={15} />
            </button>
          </div>
        </div>

        {/* Workspace Folder Target Strip */}
        <div className="ai-tc-folder-bar" data-testid="ai-topic-creator-folder-bar">
          <div className="ai-tc-folder-row">
            <button
              type="button"
              className="ai-tc-folder-pick"
              data-testid="ai-topic-creator-pick-folder"
              disabled={pickingFolder || isLocked}
              title={folderPath || "点击选择已有课题文件夹或存放新课题的上级文件夹"}
              onClick={() => void handlePickFolder()}
            >
              <FolderIcon size={14} />
              <span className={`ai-tc-folder-path ${folderPath ? "" : "ai-tc-folder-placeholder"}`}>
                {pickingFolder
                  ? "正在选择文件夹…"
                  : folderPath || "选择文件夹（可选：把已有文件夹设为课题，或作为新建课题的上级目录）"}
              </span>
            </button>

            {folderPath && !isLocked && (
              <button
                type="button"
                className="db-btn db-btn-ghost"
                style={{ height: 30, padding: "0 8px", fontSize: 12 }}
                aria-label="清除已选目录"
                title="清除已选目录"
                onClick={() => void handleClearFolder()}
              >
                清除
              </button>
            )}

            {folderPath && (
              <div className="ai-tc-mode-seg" role="group" aria-label="文件夹归属方式">
                <button
                  type="button"
                  data-testid="ai-topic-mode-current"
                  aria-pressed={folderMode === "current"}
                  disabled={isLocked || Boolean(inspection?.outsideDevBase)}
                  title="把所选文件夹本身登记为课题（适合已有代码、论文或资料的项目目录）"
                  onClick={() => void handleChangeFolderMode("current")}
                >
                  设为当前文件夹
                </button>
                <button
                  type="button"
                  data-testid="ai-topic-mode-child"
                  aria-pressed={folderMode === "child"}
                  disabled={isLocked}
                  title="在所选文件夹下新建一个子文件夹作为课题（适合从无到有新建课题）"
                  onClick={() => void handleChangeFolderMode("child")}
                >
                  在此文件夹下新建
                </button>
              </div>
            )}
          </div>

          {!folderPath && rememberedDir && !isLocked && (
            <div className="ai-tc-folder-subrow">
              <span>常用上级目录：</span>
              <button
                type="button"
                className="ai-tc-quick-dir"
                onClick={() => void applyPickedFolder(rememberedDir, "scratch")}
                title={`使用 ${rememberedDir} 作为新建课题的上级目录`}
              >
                <FolderIcon size={12} />
                {rememberedDir}
              </button>
            </div>
          )}

          {folderPath && folderMode === "child" && (
            <div className="ai-tc-folder-subrow">
              <input
                type="text"
                className="ai-tc-subfolder-input"
                data-testid="ai-topic-creator-subfolder"
                value={subfolderName}
                disabled={isLocked}
                maxLength={120}
                placeholder="子文件夹名（留空由 AI 命名）"
                onChange={(e) => setSubfolderName(e.target.value)}
              />
              {targetPreview && (
                <span className="ai-tc-target-preview" title={targetPreview}>
                  <span>目标路径：</span>
                  <code>{targetPreview}</code>
                </span>
              )}
            </div>
          )}

          {folderPath && (inspection || modeInference) && (
            <div className={`ai-tc-folder-hint ${modeInference?.tone === "warn" ? "is-warn" : ""}`}>
              <span>
                {inspection ? `${describeFolderSummary(inspection)} · ` : ""}
                {modeInference?.reason || (folderMode === "current" ? "将直接把此文件夹设为课题。" : "")}
              </span>
              {inspection?.existingTopic && (
                <button
                  type="button"
                  className="db-btn"
                  style={{ height: 24, padding: "0 9px", fontSize: 11.5, flexShrink: 0 }}
                  onClick={() => {
                    void handleRequestClose();
                    onOpenExistingTopic(inspection.existingTopic!.id);
                  }}
                >
                  直接打开原课题
                </button>
              )}
              {inspection?.outsideDevBase && inspection.devModeBase && (
                <button
                  type="button"
                  className="db-btn"
                  style={{ height: 24, padding: "0 9px", fontSize: 11.5, flexShrink: 0 }}
                  onClick={() => void applyPickedFolder(inspection.devModeBase!, "scratch")}
                >
                  切到测试课题目录
                </button>
              )}
            </div>
          )}
        </div>

        {/* Created / Transition Banner */}
        {createdEvent && (
          <div className={`ai-tc-banner ${createdEvent.promoted ? "" : "is-info"}`} data-testid="ai-topic-creator-banner">
            <span>
              {createdEvent.promoted
                ? `✓ 课题「${createdEvent.topic.title}」已建好，当前对话已无缝升级为课题主 Bot`
                : `该目录已是现有课题「${createdEvent.topic.title}」（原有主聊天历史已完整保留）`}
            </span>
            <button
              type="button"
              className="db-btn db-btn-primary"
              style={{ height: 26, padding: "0 10px", fontSize: 12, flexShrink: 0 }}
              onClick={() => {
                window.clearTimeout(transitionTimerRef.current);
                onEnterTopic(createdEvent);
              }}
            >
              {createdEvent.promoted ? "立即进入工作台 →" : "打开原课题 →"}
            </button>
          </div>
        )}

        {/* Conversation Body */}
        <div className="ai-tc-body" ref={bodyRef}>
          {initError && (
            <div className="ai-tc-msg is-error" role="alert">
              {initError}
            </div>
          )}

          {!messages.length ? (
            <div className="ai-tc-welcome">
              <h4>你想开展什么课题？</h4>
              <p>
                直接说说你的研究主题或目标（无需专门说「帮我建课题」），也可以上传或拖入参考资料。我会在后台建好课题、写好 README 并把资料归入目录，随即成为本课题的主 Bot。
              </p>
              <div className="ai-tc-starter-grid">
                <button
                  type="button"
                  className="ai-tc-starter-card"
                  data-testid="ai-topic-starter-scratch"
                  onClick={() => void handlePickFolder("scratch")}
                >
                  <strong>
                    <FolderIcon size={14} /> 从无到有新建课题
                  </strong>
                  <span>选择上级文件夹，AI 在下面新建课题子目录、写好 README 并整理结构，上传资料也会一并归入。</span>
                </button>
                <button
                  type="button"
                  className="ai-tc-starter-card"
                  data-testid="ai-topic-starter-existing"
                  onClick={() => void handlePickFolder("existing")}
                >
                  <strong>
                    <FolderIcon size={14} /> 把已有文件夹设为课题
                  </strong>
                  <span>选择电脑中已有的项目或资料文件夹，直接把该文件夹本身设为课题，AI 读取现状后继续推进。</span>
                </button>
              </div>
              <span className="ai-tc-example">
                例如直接输入：「做多模态 Agent 评测基准，先把实验目录和初步方案搭起来」
              </span>
            </div>
          ) : (
            messages.map((m) => {
              if (m.type === "thinking") return null;
              if (m.type === "user") {
                return (
                  <div key={m.id} className="ai-tc-msg is-user">
                    {!!m.attachments?.length && (
                      <div className="ai-tc-msg-files">
                        {m.attachments.map((f) => (
                          <span key={f.id} className="ai-tc-file-chip" title={f.name}>
                            <FileTextIcon size={12} />
                            <span>{f.name}</span>
                          </span>
                        ))}
                      </div>
                    )}
                    {m.text}
                  </div>
                );
              }
              if (m.type === "assistant") {
                return (
                  <div key={m.id} className="ai-tc-msg is-assistant">
                    <div
                      className="db-prose"
                      dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text || "", { passive: true }) }}
                    />
                  </div>
                );
              }
              if (m.type === "tool" && m.tool) {
                const statusLabel =
                  m.tool.status === "running"
                    ? "执行中…"
                    : m.tool.status === "completed"
                      ? "已完成"
                      : m.tool.status === "failed"
                        ? "失败"
                        : "";
                return (
                  <div key={m.id} className="ai-tc-tool">
                    <WrenchIcon size={13} />
                    <span className="ai-tc-tool-name">{friendlyCreatorToolName(m.tool.name)}</span>
                    {m.tool.input && <span className="ai-tc-tool-detail">{m.tool.input}</span>}
                    {statusLabel && (
                      <span
                        className={`ai-tc-tool-status ${
                          m.tool.status === "completed"
                            ? "is-done"
                            : m.tool.status === "failed"
                              ? "is-fail"
                              : ""
                        }`}
                      >
                        {statusLabel}
                      </span>
                    )}
                  </div>
                );
              }
              if (m.type === "request") {
                return <RequestCard key={m.id} message={m} disabled={isLocked} onRespond={handleRespond} />;
              }
              if (m.type === "error") {
                return (
                  <div key={m.id} className="ai-tc-msg is-error" role="alert">
                    {m.text}
                  </div>
                );
              }
              return (
                <div key={m.id} className="ai-tc-msg is-notice">
                  {m.text}
                </div>
              );
            })
          )}
        </div>

        {/* Composer Footer */}
        <div className="ai-tc-footer" ref={footerRef}>
          <ModelPickerPopover
            open={modelMenuOpen && !!liveSession}
            anchorRef={modelTriggerRef}
            onClose={() => setModelMenuOpen(false)}
            session={liveSession ?? undefined}
            workspaceRoot={folderPath || undefined}
            configure={handleConfigureModel}
            className="ai-tc-model-popover bc"
            testId="ai-topic-creator-model-picker"
            ariaLabel="选择模型和推理强度"
          />

          <div className="ai-tc-composer">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              data-testid="ai-topic-creator-file-input"
              onChange={(e) => {
                const selected = Array.from(e.target.files || []);
                if (selected.length) void handleAttachFiles(selected);
              }}
            />

            {files.length > 0 && (
              <div className="ai-tc-files" data-testid="ai-topic-creator-files">
                {files.map((f) => (
                  <span key={f.id} className="ai-tc-file-chip" title={`${f.name} (${formatBytes(f.size)})`}>
                    <FileTextIcon size={12} />
                    <span>{f.name}</span>
                    <small>{formatBytes(f.size)}</small>
                    <button
                      type="button"
                      aria-label={`移除附件 ${f.name}`}
                      disabled={sending || isLocked}
                      onClick={() => void handleRemoveFile(f.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              className="ai-tc-textarea"
              data-testid="ai-topic-creator-input"
              rows={2}
              value={text}
              disabled={!liveSession || isLocked}
              placeholder={
                folderPath
                  ? folderMode === "child"
                    ? "说说你想研究什么（可直接拖入/上传参考资料，Enter 发送）…"
                    : "说说这个已有文件夹的研究目标或整理要求（Enter 发送）…"
                  : "直接说说你想建什么课题，可上传参考资料或在上方选文件夹（Enter 发送）…"
              }
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData?.files || []);
                if (pasted.length) {
                  e.preventDefault();
                  void handleAttachFiles(pasted);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !isImeKey(e)) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />

            <div className="ai-tc-toolbar">
              <div className="ai-tc-toolbar-left bc">
                <button
                  type="button"
                  className="ai-tc-attach-btn"
                  data-testid="ai-topic-creator-attach"
                  disabled={!liveSession || uploading || isBusy || isLocked}
                  title="上传参考资料、文档或图片（建好课题后 AI 会自动纳入课题文件夹）"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileTextIcon size={13} />
                  <span>{uploading ? "上传中…" : "上传文件"}</span>
                </button>

                <button
                  ref={modelTriggerRef}
                  type="button"
                  className="ai-tc-model-btn"
                  data-testid="ai-topic-creator-model-trigger"
                  aria-expanded={modelMenuOpen}
                  aria-haspopup="dialog"
                  disabled={!liveSession || isBusy || isLocked}
                  onMouseEnter={() => {
                    if (liveSession) prefetchModelPicker(liveSession, folderPath || undefined);
                  }}
                  onClick={() => setModelMenuOpen((v) => !v)}
                  title="选择用于创建课题并担任主 Bot 的模型"
                >
                  {liveSession && <ToolIcon kind={liveSession.provider} />}
                  <span>{modelButtonText}</span>
                  <ChevronDownIcon size={12} />
                </button>

                {liveSession && (
                  <PermissionPicker
                    provider={liveSession.provider}
                    value={liveSession.permission}
                    disabled={isLocked}
                    onOpen={() => setModelMenuOpen(false)}
                    onChange={(permission) => void handleConfigureModel({ permission })}
                  />
                )}
              </div>

              <div className="ai-tc-toolbar-right">
                {isBusy ? (
                  <>
                    <button
                      type="button"
                      className="db-btn"
                      onClick={() => void handleStop()}
                    >
                      停止
                    </button>
                    <button
                      type="button"
                      className="db-btn db-btn-primary"
                      onClick={onMinimize}
                    >
                      后台继续
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="db-btn db-btn-primary"
                    data-testid="ai-topic-creator-send"
                    disabled={!liveSession || (!text.trim() && !files.length) || uploading || sending || isLocked}
                    onClick={() => void handleSend()}
                  >
                    {sending ? "发送中…" : messages.length ? "发送" : "开始建课题"}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
