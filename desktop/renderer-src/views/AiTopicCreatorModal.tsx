import { isImeKey } from "../ime.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ChatAttachment,
  ChatFrame,
  ChatMessage,
  ChatSelection,
  ChatSession,
  ChatSnapshot,
  TopicCreatedFrame,
} from "../chat-types.js";
import {
  friendlyCreatorToolName,
  previewTargetPath,
  selectCreatorTarget,
  type CreatorTarget,
  type SelectionIssue,
} from "../ai-topic-create.js";
import {
  ArrowLeftIcon, BotIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, FileTextIcon, FolderIcon, PlusIcon, WrenchIcon,
} from "../icons.js";
import { renderMarkdown } from "../markdown.js";
import { ToolIcon } from "./ToolIcon.js";
import { ModelPickerPopover, prefetchModelPicker } from "./sessions/ModelPicker.js";
import { PermissionPicker } from "./sessions/PermissionPicker.js";
import { effortLabel } from "./sessions/modelChoices.js";
import { useLocalAgents } from "./localAgents.js";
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
      ...(frame.earlier !== undefined ? { earlier: frame.earlier } : {}),
      ...(frame.pendingAnchor !== undefined ? { pendingAnchor: frame.pendingAnchor } : {}),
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

type Draft = { target: CreatorTarget; session: ChatSession };

export function AiTopicCreatorModal(props: AiTopicCreatorModalProps) {
  return props.open || props.minimized ? <CreatorFlow {...props} /> : null;
}

function CreatorFlow(props: AiTopicCreatorModalProps) {
  const [draft, setDraft] = useState<Draft>();
  return draft
    ? <CreatorChat {...props} draft={draft} onBack={() => setDraft(undefined)} />
    : <CreatorStart {...props} onStart={setDraft} />;
}

function CreatorStart({
  categoryId, onClose, onOpenExistingTopic, onStart,
}: AiTopicCreatorModalProps & { onStart: (draft: Draft) => void }) {
  const [pending, setPending] = useState<CreatorTarget["folderMode"]>();
  const [issue, setIssue] = useState<SelectionIssue>();
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const escape = (e: KeyboardEvent) => {
      if (!isImeKey(e) && e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", escape);
    return () => {
      alive.current = false;
      window.removeEventListener("keydown", escape);
    };
  }, [onClose]);

  async function choose(mode: CreatorTarget["folderMode"]) {
    if (pending) return;
    setIssue(undefined);
    setPending(mode);
    try {
      const picked = await window.dashbear.chooseRoot(
        mode === "current" ? "选择已有项目文件夹" : "选择新项目的存放位置",
      );
      if (!alive.current || !picked) return;
      const inspection = await window.dashbear.inspectDirectory(picked, mode);
      if (!alive.current) return;
      const selection = selectCreatorTarget(mode, picked, inspection, categoryId);
      if ("error" in selection) {
        setIssue(selection);
        return;
      }
      const { target } = selection;
      const session = await chat.openTopicCreator({ creatorContext: target });
      if (!alive.current) {
        await chat.discardTopicCreator({ topicId: session.topicId, sessionId: session.sessionId });
        return;
      }
      onStart({ target, session });
    } catch (err) {
      if (alive.current) setIssue({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (alive.current) setPending(undefined);
    }
  }

  return (
    <div className="ai-tc-backdrop" onClick={onClose}>
      <div
        className="ai-tc-dialog ai-tc-start"
        data-testid="ai-topic-creator-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-tc-start-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ai-tc-header">
          <div className="ai-tc-title-group">
            <span className="ai-tc-title-icon"><BotIcon size={17} /></span>
            <div className="ai-tc-title-text"><h3 id="ai-tc-start-title">AI 建课题</h3></div>
          </div>
          <button type="button" className="db-btn db-btn-ghost" aria-label="关闭窗口" onClick={onClose}>
            <CloseIcon size={15} />
          </button>
        </div>
        <div className="ai-tc-options" aria-busy={!!pending}>
          <button
            type="button"
            className="ai-tc-option"
            data-testid="ai-topic-starter-existing"
            autoFocus
            disabled={!!pending}
            onClick={() => void choose("current")}
          >
            <FolderIcon size={20} />
            <span>
              <strong>把已有项目设为课题</strong>
              <span>选择项目文件夹，直接在原目录中继续工作。</span>
            </span>
            <ChevronRightIcon size={15} />
          </button>
          <button
            type="button"
            className="ai-tc-option"
            data-testid="ai-topic-starter-scratch"
            disabled={!!pending}
            onClick={() => void choose("child")}
          >
            <PlusIcon size={20} />
            <span>
              <strong>从零新建课题</strong>
              <span>选择存放位置，创建课题时才会在里面新建文件夹。</span>
            </span>
            <ChevronRightIcon size={15} />
          </button>
          {issue && (
            <div className="ai-tc-issue" role="alert">
              <span>{issue.error}</span>
              {issue.existingTopic && (
                <button
                  className="db-btn" type="button"
                  onClick={() => {
                    onClose();
                    onOpenExistingTopic(issue.existingTopic!.id);
                  }}
                >
                  打开原课题
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function CreatorChat({
  open, minimized, onClose, onMinimize, onRestore, onTopicReady, onEnterTopic, onToast, draft, onBack,
}: AiTopicCreatorModalProps & { draft: Draft; onBack: () => void }) {
  const { folderMode, folderPath } = draft.target;
  const [session, setSession] = useState(draft.session);
  const [snapshot, setSnapshot] = useState<ChatSnapshot | undefined>(undefined);
  const [initError, setInitError] = useState("");
  const [text, setText] = useState("");
  const [files, setFiles] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelLabelOverride, setModelLabelOverride] = useState("");
  const [subfolderName, setSubfolderName] = useState("");
  const [createdEvent, setCreatedEvent] = useState<TopicCreatedFrame | null>(null);
  const [transitioning, setTransitioning] = useState(false);

  const openRef = useRef(open);
  openRef.current = open;
  const minimizedRef = useRef(minimized);
  minimizedRef.current = minimized;
  const bodyRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const createdRef = useRef<TopicCreatedFrame | null>(null);
  createdRef.current = createdEvent;
  const transitionTimerRef = useRef<number | undefined>(undefined);

  const liveSession = snapshot?.session ?? session;
  const { ids, pending: detecting } = useLocalAgents();
  const discovered = ids.includes(liveSession.provider);
  const messages = snapshot?.messages ?? [];
  const isBusy = liveSession.status === "replying" || liveSession.status === "needs_you";
  const isLocked = Boolean(createdEvent);

  // 订阅暂存会话（晋升为正式课题后自动跟随同一 sessionId），并独立监听 topicCreated 事件
  useEffect(() => {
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
      window.clearTimeout(transitionTimerRef.current);
      unsubFrames();
      unsubCreated();
    };
  }, [session.sessionId]);

  // 自动滚动至最新消息
  useEffect(() => {
    if (!open || minimized) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, messages.at(-1)?.text, open, minimized]);

  // 打开或恢复时聚焦输入框
  useEffect(() => {
    if (open && !minimized && !transitioning) {
      textareaRef.current?.focus();
    }
  }, [open, minimized, transitioning]);

  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const configChainRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (modelMenuOpen && (isBusy || isLocked)) setModelMenuOpen(false);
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
  }, [open, minimized, modelMenuOpen, isBusy, sending]);

  async function handleConfigureModel(
    selection: Partial<ChatSelection>,
    _group?: string,
    label?: string,
  ): Promise<boolean> {
    const current = liveSession;
    if (isLocked) return false;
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
    if (uploading || sending || isLocked || !incoming.length) return;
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
    if (sending || isLocked) return;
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
    if ((!body && !attached.length) || uploading || sending || isBusy || isLocked) return;
    setSending(true);
    setModelMenuOpen(false);
    try {
      if (folderMode === "child") {
        await chat.updateTopicCreatorContext({
          topicId: current.topicId,
          sessionId: current.sessionId,
          creatorContext: { ...draft.target, subfolderName: subfolderName.trim() },
        });
      }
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
        ...(attached.length ? { attachmentIds: attached.map((f) => f.id) } : {}),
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
    if (!current.activeTurnId) return;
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

  async function handleRequestClose(close = onClose) {
    if (isBusy || sending) {
      onMinimize();
      return;
    }
    if (!createdRef.current?.promoted) {
      await chat.discardTopicCreator({ topicId: session.topicId, sessionId: session.sessionId }).catch(() => {});
    }
    close();
  }

  const targetPreview = previewTargetPath(folderPath, subfolderName);
  const modelButtonText = useMemo(() => {
    const base = modelLabelOverride || liveSession.model || `${providers[liveSession.provider]} · 默认模型`;
    return liveSession.effort ? `${base} · ${effortLabel(liveSession.effort)}` : base;
  }, [liveSession.provider, liveSession.model, liveSession.effort, modelLabelOverride]);


  // ===== 最小化后台浮窗胶囊 =====
  if (minimized) {
    const ready = createdEvent?.promoted;
    const needsAttention = liveSession.status === "needs_you";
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
        aria-label="AI 建课题"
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
              <h3>{folderMode === "current" ? "把已有项目设为课题" : "从零新建课题"}</h3>
              <span className="ai-tc-subtitle">
                {createdEvent?.promoted ? (
                  <>
                    <span className="ai-tc-dot is-done" />
                    已创建「{createdEvent.topic.title}」，即将切入主 Bot…
                  </>
                ) : liveSession.status === "needs_you" ? (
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
                  "建好课题后，可以在主对话中继续交流。"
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

        <div className="ai-tc-folder-bar" data-testid="ai-topic-creator-folder-bar">
          <div className="ai-tc-folder-row">
            <FolderIcon size={14} />
            <span>{folderMode === "current" ? "项目文件夹" : "存放位置"}</span>
            <code className="ai-tc-folder-path" title={folderPath}>{folderPath}</code>
            {!messages.length && !files.length && !text && !uploading && !isBusy && !sending && !createdEvent && (
              <button
                type="button"
                className="db-btn db-btn-ghost"
                onClick={() => void handleRequestClose(onBack)}
              >
                <ArrowLeftIcon size={13} /> 返回
              </button>
            )}
          </div>
          {folderMode === "child" && !createdEvent && (
            <div className="ai-tc-folder-row">
              <input
                type="text"
                className="ai-tc-subfolder-input"
                data-testid="ai-topic-creator-subfolder"
                aria-label="新文件夹名"
                value={subfolderName}
                disabled={isBusy || sending}
                maxLength={120}
                placeholder="新文件夹名（留空由 AI 命名）"
                onChange={(e) => setSubfolderName(e.target.value)}
              />
              <span className="ai-tc-target-preview" title={targetPreview}>
                <span>预计路径</span>
                <code>{targetPreview}</code>
              </span>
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
              {folderMode === "current" ? (
                <>
                  <h4>想在这个项目上继续做什么？</h4>
                  <p>{draft.target.inspection?.looksLikeTopicsParent
                    ? "这个文件夹下已有其他课题。本次会将所选文件夹本身设为课题，请确认选中了项目目录。"
                    : "说说研究目标或下一步计划。AI 会结合项目中已有的文件，在原目录中建立课题。"}</p>
                </>
              ) : (
                <>
                  <h4>你想研究什么？</h4>
                  <p>说说你的想法，也可以拖入参考资料。AI 会在创建课题时新建独立文件夹，整理好资料。</p>
                </>
              )}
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
            open={modelMenuOpen}
            anchorRef={modelTriggerRef}
            onClose={() => setModelMenuOpen(false)}
            session={liveSession}
            workspaceRoot={folderPath}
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
              disabled={isLocked}
              placeholder={
                folderMode === "child"
                  ? "描述研究主题或目标，按 Enter 发送…"
                  : "描述项目现状或下一步计划，按 Enter 发送…"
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
                  disabled={uploading || isBusy || isLocked}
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
                  disabled={isBusy || isLocked}
                  onMouseEnter={() => {
                    prefetchModelPicker(liveSession, folderPath);
                  }}
                  onClick={() => setModelMenuOpen((v) => !v)}
                  title="选择用于创建课题并担任主 Bot 的模型"
                >
                  {discovered && <ToolIcon kind={liveSession.provider} />}
                  <span>{discovered ? modelButtonText : detecting ? "正在检测本机 CLI…" : ids.length ? "请选择本机 Agent" : "未发现本机 CLI"}</span>
                  <ChevronDownIcon size={12} />
                </button>

                {discovered && <PermissionPicker
                  provider={liveSession.provider}
                  {...(liveSession.permission ? { value: liveSession.permission } : {})}
                  disabled={isLocked}
                  onOpen={() => setModelMenuOpen(false)}
                  onChange={(permission) => void handleConfigureModel({ permission })}
                />}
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
                    disabled={(!text.trim() && !files.length) || uploading || sending || isLocked}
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
}
