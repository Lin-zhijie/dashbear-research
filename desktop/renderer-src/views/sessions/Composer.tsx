import { isImeKey } from "../../ime.js";
import { NoteEditor, noteLabel, type NoteEdit } from "./Notes.js";
import { Batch, useReading } from "../../annotations/Annotations.js";
import { composeMessage, extractClipboardImages, noteImageDisplayName } from "../../annotations/model.js";
import type { ChatNote } from "../../chat-types.js";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon, FolderIcon } from "../../icons.js";
import type {
  ChatAttachment,
  BranchOffer,
  QueueAction,
  ChatOptions,
  ChatSelection,
  ChatSnapshot,
} from "../../chat-types.js";
import { ToolIcon } from "../ToolIcon.js";
import { useLocalAgents } from "../localAgents.js";
import { ModelPickerPopover, prefetchModelPicker } from "./ModelPicker.js";
import { PermissionPicker } from "./PermissionPicker.js";
import { effortLabel, reroutes } from "./modelChoices.js";
import { builtin, deliveryError, matches, providers, scopeOf, usageInfo } from "./logic.js";
import type { Insert } from "./MessageActions.js";
import { acceptedInput, dispatchOnly } from "./DispatchWait.js";
import { Aside, Queue, ReportQueue, Mentions } from "./DraftTools.js";
import { ServiceControls, modeLabel } from "./ServiceControls.js";
import { FileChip, isImageAttachment, type OptimisticSend } from "./Timeline.js";
import type { RunningSendMode } from "../../chat-types.js";
import { writingDraft } from "./draftHandoff.js";
import type { PageContext } from "../../page-chat-types.js";
import { currentPaneLocation } from "./PaneLocation.js";
import { subscribeSessionPane } from "./session-pane-bus.js";
import { materialReference } from "../page-chat/sidebar.js";
import { useDictation } from "./useDictation.js";
import { RevealHistoryContext } from "./SessionSurface.js";
import { suggestionKey, useSuggestion } from "./useSuggestion.js";
import { suggestionHint, SuggestionStrip } from "./SuggestionStrip.js";

const chat = window.dashbear.chat;
type Menu = "mention" | "model" | "effort" | "slash" | "context" | "";
type Props = {
  snapshot: ChatSnapshot;
  insertion?: Insert;
  offline: boolean;
  material?: PageContext;
  onOptimistic?: (entry: OptimisticSend | undefined) => void;
  branch: (id: string, slash: boolean) => void;
  path: string;
  workspaceRoot: string;
  fail: (e: unknown) => void;
  select: (id: string) => Promise<void>;
  create: (s: Partial<ChatSelection>) => Promise<void>;
};
export function Composer({ snapshot, path, workspaceRoot, fail, select, create, insertion, branch, offline, material, onOptimistic }: Props) {
  const s = snapshot.session,
    scope = scopeOf(s),
    idle = !offline && s.status === "idle";
  const reading = useReading();
  const main = s.role === "home" && reading.topic === s.topicId;
  const included = main ? reading.notes.filter(note => note.included) : [];
  const [menu, display] = useState<Menu>(""),
    [index, focus] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const picking = menu === "model" || menu === "effort";
  const [options, setOptions] = useState<ChatOptions>(),
    [discoveryFailed, setDiscoveryFailed] = useState(false);
  const [text, setText] = useState(snapshot.draft.text),
    [files, setFiles] = useState<ChatAttachment[]>(() =>
      snapshot.draft.attachmentIds.map(
        (id, i) =>
          snapshot.draft.files?.find((f) => f.id === id) || {
            id,
            name: "附件 " + (i + 1),
            mime: "",
            size: 0,
          },
      ),
    );
  const [locked, lock] = useState(false),
    [drag, highlight] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null),
    root = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLInputElement>(null),
    alive = useRef(true);
  const [notes, setNotes] = useState(snapshot.draft.notes),
    [editing, editNote] = useState<NoteEdit>();
  const refocusAfterNote = useRef(false);
  useEffect(() => {
    if (!main) return;
    reading.registerComposer(true);
    return () => reading.registerComposer(false);
  }, [main, reading.registerComposer]);
  useLayoutEffect(() => {
    if (!main) return;
    if (!reading.takeComposerFocus()) return;
    const el = input.current;
    if (!el || !el.isConnected || el.readOnly) return;
    if (document.querySelector("dialog:modal")) return;
    el.focus({ preventScroll: true });
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [main, reading.composerFocusSeq, reading.takeComposerFocus]);
  useLayoutEffect(() => {
    if (editing || !refocusAfterNote.current) return;
    refocusAfterNote.current = false;
    const el = input.current;
    if (!el || !el.isConnected || el.readOnly) return;
    if (document.querySelector("dialog:modal")) return;
    el.focus({ preventScroll: true });
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [editing]);
  const [quote, cite] = useState(snapshot.draft.quote);
  const [failed, recover] = useState(snapshot.draft.clientOperationId);
  const attempted = useRef<{ id: string; position: string | undefined } | null>(null);
  const [error, warn] = useState("");
  const [runningSendMode, setRunningSendMode] = useState<RunningSendMode>("queue");
  const revealHistory = React.useContext(RevealHistoryContext);
  const box = snapshot.draft.outbox;
  const handoff = !offline && dispatchOnly(s, box);
  const acceptedMessage = acceptedInput(box);
  const runningAction = !handoff && !acceptedMessage && runningSendMode === "steer" ? "steer" : "add";
  const voice = useDictation({
    scope, input, text,
    onStart: () => {
      display("");
      revealHistory?.();
    },
    canSend: !offline && !locked && !failed && !(main && reading.pending),
    apply: value => {
      recall.current.index = 0;
      update(value);
    },
    prepare: () => ({ position: currentPaneLocation(scope), included }),
    submit: intent => {
      if (busy || offline || failed || pending || editing || (main && reading.pending) ||
          intent.included.length !== included.length || included.some((note, i) => note !== intent.included[i]))
        return fail("会话或勾选的批注已变化，听写稿已保留，请核对后发送。");
      if (text.trimStart().startsWith("/")) return fail("听写稿包含命令，请核对后手动发送。");
      if (idle) void send(text, false, undefined, intent);
      else void dispatch(runningAction, undefined, undefined, undefined, intent);
    },
  });
  const busy = locked || voice.active;
  useEffect(() => {
    let active = true;
    void chat
      .getModelPolicy()
      .then((pol) => {
        if (active) setRunningSendMode(pol?.dispatch?.runningSendMode === "steer" ? "steer" : "queue");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [s.sessionId]);
  async function toggleRunningSendMode() {
    const next: RunningSendMode = runningSendMode === "queue" ? "steer" : "queue";
    setRunningSendMode(next);
    try {
      const current = await chat.getModelPolicy();
      await chat.saveModelPolicy({
        ...current,
        dispatch: { ...current.dispatch, runningSendMode: next },
      });
    } catch {}
  }
  const recall = useRef({ index: 0, original: "" });
  const latest = useRef({ text, files, quote, notes, clientOperationId: failed }),
    timer = useRef<number | undefined>(undefined),
    ticket = useRef(0);
  const usage = usageInfo(snapshot.usage);
  const models = options?.models || [],
    chosen = models.find((m) => m.id === s.model);
  const commands = matches(text, options?.commands || builtin);
  // 回到后台聊天时只恢复标签，不为展示标题启动 CLI；可选项始终取宿主当前目录。
  const modelLabelKey = (selection: ChatSelection) => JSON.stringify([
    "chat.modelLabel",
    s.topicId,
    s.sessionId,
    selection.provider,
    selection.model,
  ]);
  const labelKey = modelLabelKey(s);
  useEffect(() => {
    if (chosen) sessionStorage.setItem(labelKey, chosen.label);
  }, [labelKey, chosen]);
  const { ids: localAgents, pending: detecting } = useLocalAgents();
  const discovered = localAgents.includes(s.provider);
  const unavailable = detecting ? "正在检测本机 CLI…" : localAgents.length ? "请选择本机 Agent" : "未发现本机 CLI";
  const label = chosen?.label || sessionStorage.getItem(labelKey) || s.model || providers[s.provider] + " · 默认模型";
  // 只在主动打开选项时探测，切换服务后丢弃旧目录的迟到结果。
  async function discover(refresh = false) {
    const n = ++ticket.current;
    setDiscoveryFailed(false);
    try {
      const result = await chat.getOptions({ ...scope, refresh });
      if (n === ticket.current) setOptions(result);
    } catch (e) {
      if (n === ticket.current) {
        setOptions(undefined);
        setDiscoveryFailed(true);
        fail(e);
      }
    }
  }
  function open(next: Menu) {
    display(next);
    focus(0);
    // 原生服务可能在上次选择后变更能力，不能沿用当时的计划模式列表。
    if (next === "context" && s.workMode) {
      setOptions(undefined);
      void discover(true);
      return;
    }
    if (
      (["slash", "context"].includes(next) && (!options || options.error)) ||
      (next === "slash" && s.nativeId)
    )
      void discover();
  }
  function close() {
    display("");
    input.current?.focus();
  }
  async function clearMode() {
    if (
      !s.workMode ||
      !window.confirm(
        "清除当前会话的工作模式选择？下次发送将使用客户端默认行为，可能执行操作。原有权限不变，不会自动发送或恢复队列。",
      )
    )
      return;
    lock(true);
    try {
      await chat.setOption({ ...scope, clearWorkMode: s.workMode });
      ticket.current++;
      setOptions(undefined);
      close();
    } catch (e) {
      fail(e);
    } finally {
      lock(false);
    }
  }
  const configChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const popupRef = useRef<HTMLDivElement>(null);
  const modeTriggerRef = useRef<HTMLButtonElement>(null);
  const ringTriggerRef = useRef<HTMLButtonElement>(null);
  async function configure(
    next: Partial<ChatSelection> & { approvePending?: boolean },
    _group?: string,
    modelLabel?: string,
    opts?: { keepOpen?: boolean },
  ): Promise<boolean> {
    const reroute = reroutes(s, next);
    const keepOpen = Boolean(opts?.keepOpen);
    if (!keepOpen) {
      lock(true);
      close();
    }
    const run = configChainRef.current
      .catch(() => {})
      .then(async () => {
        await chat.setOption({ ...scope, ...next, handoff: true });
        if (reroute) {
          ticket.current++;
          setOptions(undefined);
        }
        if (modelLabel) sessionStorage.setItem(modelLabelKey({ ...s, ...next }), modelLabel);
      });
    configChainRef.current = run;
    try {
      await run;
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      if (!keepOpen) lock(false);
    }
  }
  // 输入时合并写入，切走和发送前立即提交。宿主返回的旧草稿不得覆盖正在输入的内容。
  async function save() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const current = latest.current;
    const done = writingDraft(scope);
    try {
      await chat.saveDraft({
        ...scope,
        quote: current.quote,
        notes: current.notes,
        clientOperationId: current.clientOperationId,
        text: current.text,
        attachmentIds: current.files.map((f) => f.id),
      });
    } finally { done(); }
  }
  // 编辑和撤销只改当前会话的草稿。先保存新版本，成功后才回收旧标记副本。
  function changeNote(index: number, next?: ChatNote) {
    const items = [...(latest.current.notes || [])];
    const [old] = items.splice(index, 1, ...(next ? [next] : []));
    latest.current.notes = items.length ? items : undefined;
    setNotes(latest.current.notes);
    refocusAfterNote.current = true;
    editNote(undefined);
    void save()
      .then(() => {
        if (old?.kind === "image") return chat.removeAttachment({ ...scope, id: old.marked.id });
      })
      .catch(fail);
    input.current?.focus();
  }
  function update(value: string, attachments = latest.current.files) {
    latest.current = { ...latest.current, text: value, files: attachments };
    setText(value);
    setFiles(attachments);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save().catch(fail), 250);
  }
  useLayoutEffect(() => subscribeSessionPane(request => {
    if (request.kind !== "quote-preview" || request.topicId !== s.topicId || request.sessionId !== s.sessionId ||
        busy || failed || !input.current || !request.text || request.text.length > 2000) return;
    request.accepted();
    const quoted = "交互预览中的选择\n" + request.text.split("\n").map(line => "> " + line).join("\n");
    update([latest.current.text, quoted].filter(Boolean).join("\n"));
    input.current.focus({ preventScroll: true });
  }), [s.topicId, s.sessionId, busy, failed]);
  async function referenceMaterial() {
    if (!material || busy || failed) return;
    lock(true);
    try {
      if (material.path) await window.dashbear.validateLinkFile(scope.topicId, material.path);
      if (!alive.current) return;
      update([latest.current.text, materialReference(material)].filter(Boolean).join("\n"));
      input.current?.focus();
    } catch {
      if (alive.current) fail("材料已失效或无法读取，请重新选择。");
    } finally {
      lock(false);
    }
  }
  const cursorKey = "chat.cursor." + scope.sessionId;
  useLayoutEffect(() => {
    const el = input.current!;
    const pos = Number(sessionStorage.getItem(cursorKey) ?? text.length);
    el.setSelectionRange(pos, pos);
    return () => {
      sessionStorage.setItem(cursorKey, String(el.selectionStart));
    };
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ticket.current++;
      if (timer.current !== undefined) void save().catch(fail);
    };
  }, []);
  // 模型浮层的外部点击与 Esc 由统一组件 ModelPickerPopover 接管；此处只负责其余浮层（@ / 上下文）。
  useEffect(() => {
    if (!menu || picking) return;
    const outside = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (popupRef.current?.contains(target)) return;
      if (
        menu === "context" &&
        (modeTriggerRef.current?.contains(target) || ringTriggerRef.current?.contains(target))
      ) {
        return;
      }
      display("");
    };
    const onBlur = () => display("");
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu, picking]);
  useEffect(() => {
    if (!insertion) return;
    if (insertion.service) return open("context");
    if (busy || failed) return fail("请先处理当前投递");
    if (insertion.append === "/compact" && latest.current.notes?.length)
      return fail("请先处理批注，压缩命令不会携带批注");
    if (insertion.note) {
      if ((notes?.length || 0) >= 8) return fail("一次最多添加 8 条批注");
      if (
        insertion.note.target.kind === "image" &&
        files.length + (notes?.filter((n) => n.kind === "image").length || 0) >= 24
      )
        return fail("标记图和其他附件合计最多 24 个");
      display("");
      editNote(insertion.note);
      return;
    }
    latest.current.quote = insertion.quote || quote;
    cite(latest.current.quote);
    update(insertion.append ? [text, insertion.append].filter(Boolean).join("\n") : text);
    input.current?.focus();
  }, [insertion]);
  useLayoutEffect(() => {
    const el = input.current!;
    const area = el.closest<HTMLElement>(".bc-composer-area");
    // 测量前临时锁住输入区外层高度，防止 height="auto" 瞬间塌陷导致上方对话滚动区被浏览器截断 scrollTop。
    const prevHeight = area ? area.offsetHeight : 0;
    if (area && prevHeight) area.style.minHeight = prevHeight + "px";
    el.style.height = "auto";
    el.style.height = Math.min(144, el.scrollHeight) + "px";
    if (area) area.style.minHeight = "";
  }, [text]);
  useLayoutEffect(() => {
    if (menu === "slash")
      root.current?.querySelector(".bc-popup [aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [index, menu]);
  async function attach(incoming: File[]) {
    if (failed || busy || !incoming.length) return;
    const emptyFile = incoming.find((f) => !f.size);
    if (emptyFile) return fail(`「${emptyFile.name}」是空文件，无法作为附件`);
    lock(true);
    display("");
    fail("");
    const done = writingDraft(scope);
    try {
      for (const f of incoming) {
        const file = await chat.uploadAttachment({
          ...scope,
          name: f.name,
          mime: f.type,
          bytes: new Uint8Array(await f.arrayBuffer()),
        });
        const next = [...latest.current.files, file];
        if (alive.current) update(latest.current.text, next);
        else {
          latest.current.files = next;
          await save();
        }
      }
    } catch (e) {
      fail(e);
    } finally {
      done();
      lock(false);
    }
  }
  async function remove(id: string) {
    if (notes?.some((n) => n.kind === "image" && !n.messageId && n.source.id === id))
      return fail("请先撤销这张图片的批注，再移除原图");
    if (failed || busy) return;
    update(
      text,
      files.filter((f) => f.id !== id),
    );
    try {
      await save();
      await chat.removeAttachment({ ...scope, id });
    } catch (e) {
      fail(e);
    }
  }
  // 进程在本机提交后退出时，下一条草稿可能已经改变。恢复只取原用户行。
  const pending =
    s.deliveryOp && s.status === "idle"
      ? snapshot.messages.find((m) => m.clientOperationId === s.deliveryOp && m.delivery === "stored")
      : undefined;
  // 断线时 IPC 可能先拒绝，宿主却已提交。原行接管投递状态后只解除同号锁，
  // 未入库的失败仍保留。只读恢复宿主的后来草稿，绝不回写旧内容或触发重发。
  useEffect(() => {
    if (
      !failed ||
      offline ||
      busy ||
      latest.current.clientOperationId !== failed ||
      timer.current !== undefined
    )
      return;
    const row = snapshot.messages.find((m) => m.type === "user" && m.clientOperationId === failed);
    const draft = snapshot.draft;
    if (!row?.delivery || draft.clientOperationId === failed) return;
    const restored = draft.attachmentIds.map(
      (id, i) =>
        draft.files?.find((f) => f.id === id) ?? {
          id,
          name: "附件 " + (i + 1),
          mime: "",
          size: 0,
        },
    );
    latest.current = {
      text: draft.text,
      files: restored,
      quote: draft.quote,
      notes: draft.notes,
      clientOperationId: draft.clientOperationId,
    };
    recover(draft.clientOperationId);
    warn("");
    setText(draft.text);
    setFiles(restored);
    cite(draft.quote);
    setNotes(draft.notes);
  }, [failed, offline, busy, snapshot]);
  async function resolveStored(dismiss: boolean) {
    if (!pending?.clientOperationId || busy || !idle) return;
    // 中断后重试沿用原消息。现有列表可能已经包含其他批注，不用它替换待投递内容。
    const matching = !!pending.reading && pending.reading === composeMessage("", included);
    if (matching && reading.shelf.get().pending) return;
    let accepted = false;
    if (matching && !dismiss) reading.shelf.start();
    lock(true);
    try {
      const request = { ...scope, clientOperationId: pending.clientOperationId };
      const receipt = await chat.getReceipt(request);
      if (receipt?.delivery !== "stored" || receipt.messageId !== pending.id)
        throw Error("原消息状态已改变，未重发");
      if (dismiss) await chat.dismissDelivery(request);
      else {
        const result = await chat.sendMessage({
          ...request,
          text: pending.text,
          paneLocation: pending.paneLocation,
          confirmedReading: pending.reading,
          quote: pending.quote,
          notes: pending.notes,
          attachmentIds: pending.attachments?.map((f) => f.id),
        });
        accepted = result.delivery === "dispatching" || result.delivery === "completed";
      }
    } catch (e) {
      fail(e);
    } finally {
      if (matching && !dismiss) reading.shelf.finish(accepted ? included : []);
      lock(false);
    }
  }
  const canSteer = !!s.canSteer && s.status === "replying" && !offline;
  const [aside, setAside] = useState<{
    offer: BranchOffer;
    question: string;
    command?: string;
    id: string;
  }>();
  function clearInput() {
    latest.current = {
      text: "",
      files: [],
      clientOperationId: undefined,
      quote: undefined,
      notes: undefined,
    };
    setNotes(undefined);
    setText("");
    setFiles([]);
    cite(undefined);
    display("");
  }
  // 新消息只从当前草稿生成。队列内操作一律带版本，过期页面不得按行号误投。
  async function dispatch(action: QueueAction | "steer", id?: string, to?: number, replacement?: string,
    intent?: { position: string | undefined }) {
    if (busy || offline || failed) return false;
    const fromDraft = !id && (action === "add" || action === "steer");
    if (fromDraft && notes?.length) {
      fail("会话标图批注只能随普通消息发送，未加入队列或插话");
      return false;
    }
    const withReading = fromDraft && included.length > 0 && !text.trimStart().startsWith("/");
    if (withReading && reading.pending) return false;
    const sendingReading = withReading ? reading.shelf.get().notes.filter((n) => n.included) : undefined;
    if (withReading && !sendingReading?.length) return false;
    const readingImageJobs = sendingReading
      ? sendingReading.flatMap((note, noteIndex) =>
          (note.images ?? []).map((img, imageIndex) => ({
            name: noteImageDisplayName(noteIndex, imageIndex, img),
            mime: img.mime || "image/png",
            bytes: Uint8Array.from(img.bytes),
          })),
        )
      : [];
    const confirmedReading = sendingReading ? composeMessage("", sendingReading) : undefined;
    lock(true);
    if (sendingReading) reading.shelf.start();
    const clientOperationId = crypto.randomUUID();
    const location = fromDraft ? (intent ? intent.position : currentPaneLocation(scope)) : undefined;
    const optimisticSteer = action === "steer" && fromDraft;
    const snapText = text;
    const snapFiles = files;
    const snapQuote = quote;
    const uploadedReadingFiles: ChatAttachment[] = [];
    let accepted = false;
    try {
      if (readingImageJobs.length > 0) {
        for (const item of readingImageJobs) {
          const uploaded = await chat.uploadAttachment({
            ...scope,
            name: item.name,
            mime: item.mime,
            bytes: item.bytes,
          });
          uploadedReadingFiles.push(uploaded);
        }
      }
      const sendFiles = uploadedReadingFiles.length ? [...snapFiles, ...uploadedReadingFiles] : snapFiles;
      if (optimisticSteer) {
        onOptimistic?.({
          clientOperationId,
          text: snapText,
          attachments: sendFiles,
          quote: snapQuote,
          reading: confirmedReading,
        });
        clearInput();
      } else if (fromDraft) {
        await save();
      }
      const data = {
        ...scope,
        clientOperationId,
        turnId: s.activeTurnId,
        version: box?.version ?? (0 as const),
        id,
        to,
        ...(fromDraft
          ? {
              text: snapText,
              paneLocation: location,
              quote: snapQuote,
              attachmentIds: sendFiles.map((f) => f.id),
              ...(confirmedReading !== undefined ? { confirmedReading } : {}),
            }
          : { text: replacement }),
      };
      const receipt =
        action === "steer"
          ? await chat.steerMessage({
              ...data,
              ...(id && acceptedMessage?.clientOperationId === id ? { forceInterrupt: true } : { fallbackInterrupt: true }),
            })
          : await chat.queueMessage({ ...data, action, ...(action === "add" && handoff ? { waitingForDispatch: true } : {}) });
      accepted = true;
      if (fromDraft && !optimisticSteer) clearInput();
      if (receipt.delivery === "unknown") fail("插话结果未知，请核对原轮，未重发");
      return true;
    } catch (e) {
      // IPC 回包可能在提交后丢失，查本次号；绝不通过新号自动补发。
      if (fromDraft) {
        try {
          const receipt = await chat.getReceipt({ ...scope, clientOperationId });
          if (receipt) {
            accepted = true;
            clearInput();
          } else {
            for (const extra of uploadedReadingFiles) {
              void chat.removeAttachment({ ...scope, id: extra.id }).catch(() => {});
            }
            if (optimisticSteer && alive.current) {
              onOptimistic?.(undefined);
              latest.current = { ...latest.current, text: snapText, files: snapFiles, quote: snapQuote };
              setText(snapText);
              setFiles(snapFiles);
              cite(snapQuote);
            }
          }
        } catch {
          for (const extra of uploadedReadingFiles) {
            void chat.removeAttachment({ ...scope, id: extra.id }).catch(() => {});
          }
          if (optimisticSteer) onOptimistic?.(undefined);
          fail("连接中断，请先重新读取并核对队列");
          return false;
        }
      }
      fail(e);
      return false;
    } finally {
      if (sendingReading) reading.shelf.finish(accepted ? sendingReading : []);
      lock(false);
    }
  }
  async function prepareAside(command?: string) {
    if (!idle || failed || pending || busy) return fail("请等待当前轮结束并处理投递");
    if (command && notes?.length) return fail("旁问不能携带批注");
    if (command && (files.length || quote)) return fail("旁问命令不携带附件或引用");
    const last = [...snapshot.messages].reverse().find((m) => m.type === "assistant" && !m.inherited);
    if (!last || last.settled === false) return fail("请先等待一条完整回答");
    try {
      const offer = await chat.getBranchOffer({ ...scope, messageId: last.id });
      if (offer.mode === "unsupported") return fail(offer.reason);
      display("");
      const source = command && /^\/[^\s/]*$/.test(text) ? text : command;
      setAside({
        offer,
        question: command?.trim().slice(4).trim() || "",
        command: source,
        id: crypto.randomUUID(),
      });
    } catch (e) {
      fail(e);
    }
  }
  async function openAside(question: string) {
    if (!aside) return;
    try {
      await save();
      const result = await chat.branchSession({
        ...scope,
        messageId: aside.offer.anchor,
        clientOperationId: aside.id,
        mode: "public",
        aside: true,
        command: aside.command,
        question,
        slash: !!aside.command,
      });
      if (aside.command) clearInput();
      setAside(undefined);
      if (alive.current) await select(result.sessionId);
      if (result.firstFailed) fail("旁问首发未确认，请在旁问会话核对草稿和记录");
    } catch (e) {
      fail(e);
    }
  }
  async function send(value = text, afterStop = false, resumeOpts?: { recovery?: string },
    intent?: { position: string | undefined }) {
    if (editing) return;
    if (!discovered && !detecting) return fail(unavailable + "，请点击模型按钮重新检测或选择。");
    const isResume = !!resumeOpts;
    const withReading = !isResume && included.length > 0 && !value.trimStart().startsWith("/");
    if (!isResume && notes?.length && value.trimStart().startsWith("/")) return fail("批注只能随普通消息发送");
    if (!isResume && /^\/btw(?:\s|$)/.test(value.trim())) return prepareAside(value);
    if (!isResume && value.trim() === "/delegate") return fail("请在 /delegate 后写明子 Agent 的任务");
    if (pending) return fail("请先处理尚未投递的消息");
    if (box && idle && !failed) return fail("请先处理待发队列，输入框中的草稿已保留");
    if ((!idle && !afterStop) || busy || (!isResume && !value.trim() && !files.length && !notes?.length && !withReading)) return;
    if (withReading && reading.pending) return;
    const sendingReading = withReading ? reading.shelf.get().notes.filter(n => n.included) : undefined;
    if (withReading && !sendingReading?.length) return;
    if (!isResume && value.trim() === "/new") {
      if (files.length || quote) return fail("新会话不会继承附件或引用");
      if (value === text) update("");
      await create({});
      return;
    }
    if (!isResume && value.trim() === "/fork") {
      if (files.length || quote) return fail("分支命令不携带附件或引用");
      const last = snapshot.messages
        .slice()
        .reverse()
        .find((m) => m.type === "assistant" && m.settled !== false);
      if (!last) return fail("尚无可分支的回复");
      try {
        update("/fork");
        await save();
        if (alive.current) branch(last.id, true);
      } catch (e) {
        fail(e);
      }
      return;
    }
    const readingImageJobs = sendingReading
      ? sendingReading.flatMap((note, noteIndex) =>
          (note.images ?? []).map((img, imageIndex) => ({
            name: noteImageDisplayName(noteIndex, imageIndex, img),
            mime: img.mime || "image/png",
            bytes: Uint8Array.from(img.bytes),
          })),
        )
      : [];
    lock(true);
    display("");
    const clientOperationId = isResume ? crypto.randomUUID() : failed || crypto.randomUUID();
    let accepted = false;
    if (sendingReading) reading.shelf.start();
    const snapFiles = isResume ? [] : files;
    const snapQuote = isResume ? undefined : quote;
    const snapNotes = isResume ? undefined : notes;
    const confirmedReading = sendingReading ? composeMessage("", sendingReading) : undefined;
    const isLocalSlash = !isResume && /^\s*\//.test(value);
    const location = !isResume && !isLocalSlash
      ? attempted.current?.id === clientOperationId ? attempted.current.position : intent ? intent.position : currentPaneLocation(scope)
      : undefined;
    attempted.current = { id: clientOperationId, position: location };
    const uploadedReadingFiles: ChatAttachment[] = [];
    try {
      await configChainRef.current.catch(() => {});
      if (!isResume) {
        latest.current.clientOperationId = clientOperationId;
        latest.current.text = value;
      }
      const receipt = !isResume && failed ? await chat.getReceipt({ ...scope, clientOperationId }) : null;
      if (receipt?.delivery === "unknown") throw Error("投递结果未知，请先核对服务记录，未重发");
      if (receipt?.delivery === "dismissed") throw Error("该消息已放弃，未重发");
      if (!isResume && !receipt && readingImageJobs.length > 0) {
        for (const item of readingImageJobs) {
          const uploaded = await chat.uploadAttachment({
            ...scope,
            name: item.name,
            mime: item.mime,
            bytes: item.bytes,
          });
          uploadedReadingFiles.push(uploaded);
        }
      }
      const sendFiles = uploadedReadingFiles.length ? [...snapFiles, ...uploadedReadingFiles] : snapFiles;
      // 乐观上屏：无感续跑仅切入思考态、不冒出假用户气泡；常规消息立即清空输入框并上屏气泡。
      if (isResume) {
        onOptimistic?.({
          clientOperationId,
          text: "",
          attachments: [],
          resume: true,
        });
      } else if (!isLocalSlash && !receipt) {
        onOptimistic?.({
          clientOperationId,
          text: value,
          attachments: sendFiles,
          quote: snapQuote,
          notes: snapNotes,
          reading: confirmedReading,
        });
        latest.current = {
          text: "",
          files: [],
          quote: undefined,
          clientOperationId: undefined,
          notes: undefined,
        };
        setNotes(undefined);
        setText("");
        setFiles([]);
        cite(undefined);
      } else {
        setText(value);
      }
      const result =
        receipt && receipt.delivery !== "stored"
          ? receipt
          : await chat.sendMessage({
              ...scope,
              text: isResume ? "" : value,
              paneLocation: location,
              ...(isResume ? { resume: resumeOpts } : {}),
              confirmedReading,
              attachmentIds: sendFiles.map((f) => f.id),
              clientOperationId,
              quote: snapQuote,
              notes: snapNotes,
            });
      accepted = (!receipt || receipt.delivery === "stored") &&
        (result.delivery === "dispatching" || result.delivery === "completed");
      if (!isResume) {
        recover(undefined);
        cite(undefined);
        recall.current.index = 0;
        if (!alive.current) return;
        latest.current = {
          text: "",
          files: [],
          quote: undefined,
          clientOperationId: undefined,
          notes: undefined,
        };
        setNotes(undefined);
        setText("");
        setFiles([]);
      } else if (!alive.current) {
        return;
      }
      if (result.sessionId !== s.sessionId) {
        onOptimistic?.(undefined);
        await select(result.sessionId);
      } else if (result.action === "/help") {
        update("/");
        open("slash");
      } else if (result.action === "/context") open("context");
      else if (result.action === "/model") open("model");
      else if (result.action === "/effort") open("effort");
    } catch (e) {
      onOptimistic?.(undefined);
      for (const extra of uploadedReadingFiles) {
        void chat.removeAttachment({ ...scope, id: extra.id }).catch(() => {});
      }
      if (isResume) {
        fail(e);
      } else {
        if (!isLocalSlash && alive.current) {
          latest.current = {
            text: value,
            files: snapFiles,
            quote: snapQuote,
            notes: snapNotes,
            clientOperationId,
          };
          setText(value);
          setFiles(snapFiles);
          cite(snapQuote);
          setNotes(snapNotes);
        }
        recover(clientOperationId);
        warn(String(e));
      }
    } finally {
      if (sendingReading) reading.shelf.finish(accepted ? sendingReading : []);
      lock(false);
      input.current?.focus();
    }
  }
  async function editFailed(dismiss: boolean) {
    lock(true);
    try {
      const receipt = await chat.getReceipt({ ...scope, clientOperationId: failed! });
      if (receipt)
        fail(
          receipt.delivery === "unknown"
            ? "投递结果未知，请核对服务记录，未重发"
            : "该消息已有本机记录，未重复投递",
        );
      latest.current.clientOperationId = undefined;
      recover(undefined);
      if (dismiss || receipt) {
        latest.current.quote = undefined;
        latest.current.notes = undefined;
        setNotes(undefined);
        cite(undefined);
        update("", []);
      }
      await save();
    } catch (e) {
      fail(e);
    } finally {
      lock(false);
      input.current?.focus();
    }
  }
  function insert(name: string) {
    if (name === "/btw") {
      void prepareAside("/btw");
      return;
    }
    update(name === "/delegate" ? name + " " : name);
    close();
  }
  function navigate(e: React.KeyboardEvent, count: number, choose: (i: number) => void) {
    if (isImeKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (!count) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      let next = (index + step + count) % count;
      if (menu === "slash" && commands[next]?.name === "/compact" && compactDisabled)
        next = (next + step + count) % count;
      focus(next);
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      choose(index % count);
    }
  }
  const compactDisabled =
    !s.nativeId || !(options?.supportsCompact ?? ["codex", "claude"].includes(s.provider));
  const exactUsage = usage.label + (usage.high && !compactDisabled ? " · 建议使用 /compact" : "");
  const changeable = idle && !busy && !failed && !pending && !box;
  const [composing, setComposing] = useState(false);
  const suggestion = useSuggestion(snapshot, input, (changeable || (handoff && !busy && !failed)) && !composing && !menu && !editing && !aside &&
    !drag && !text && !files.length && !quote && !notes?.length && !included.length && !(main && reading.pending));
  const hint = suggestionHint(suggestion);
  function acceptSuggestion() {
    const el = input.current;
    if (!el || !suggestion.current || el.value || latest.current.text || el.readOnly) return;
    recall.current.index = 0;
    update(suggestion.current.text);
    el.focus({ preventScroll: true });
  }
  const permissionChangeable = !busy && !failed && !offline;
  useEffect(() => {
    if (picking && !changeable) display("");
  }, [picking, changeable]);
  return (
    <div
      className="bc-compose"
      ref={root}
      onKeyDown={(e) => {
        if (!menu || picking || e.key !== "Escape" || isImeKey(e)) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      {editing && (
        <NoteEditor
          edit={editing}
          notes={notes || []}
          scope={scope}
          onPasteImages={(pasted) => attach(pasted)}
          close={() => editNote(undefined)}
          save={(n) => changeNote(editing.index ?? notes?.length ?? 0, n)}
        />
      )}
      {aside && (
        <Aside
          offer={aside.offer}
          session={s}
          question={aside.question}
          close={() => setAside(undefined)}
          open={openAside}
        />
      )}
      {material && material.key !== "@page" && (
        <div className="db-right-recipient">
          <button
            type="button"
            className="db-right-recipient-chip"
            disabled={busy || !!failed}
            title={materialReference(material)}
            onClick={() => void referenceMaterial()}
          >
            <span>＋ 引用当前材料 · {material.title}</span>
          </button>
        </div>
      )}
      {main && <Batch state={reading} />}
      <ReportQueue key={s.sessionId} items={s.reportQueue} needsYou={s.status === "needs_you"} />
      <Queue
        scope={scope}
        text={text}
        box={box}
        legacyLocked={busy || !!failed || !!quote || !!files.length || !!notes?.length || !!included.length}
        locked={busy || offline || !!failed || !!pending}
        change={(value) => {
          update(value);
          input.current?.focus();
        }}
        running={!idle && !offline}
        canSteer={canSteer}
        needsYou={s.status === "needs_you"}
        fail={fail}
        dispatch={dispatch}
      />
      {pending && (
        <div className="bc-delivery" role="alert">
          <span title={pending.text}>已保存，尚未投递</span>
          <button disabled={!idle || busy} onClick={() => void resolveStored(false)}>
            重试原消息
          </button>
          <button disabled={!idle || busy} onClick={() => void resolveStored(true)}>
            放弃投递
          </button>
        </div>
      )}
      {failed && !pending && (
        <div className="bc-delivery" role="alert">
          <span title={error}>{deliveryError(error)}</span>
          <button disabled={!idle || busy} onClick={() => void send()}>
            核对并重试
          </button>
          <button disabled={busy} onClick={() => void editFailed(false)}>
            编辑
          </button>
          <button disabled={busy} onClick={() => void editFailed(true)}>
            放弃
          </button>
        </div>
      )}
      <ModelPickerPopover
        open={picking}
        anchorRef={trigger}
        onClose={() => display("")}
        session={s}
        workspaceRoot={workspaceRoot}
        configure={configure}
        focusEffort={menu === "effort"}
        className="bc-popup"
        id="chat-picker"
        ariaLabel="选择模型和智能体"
      />
      {menu && !picking && (
        <div
          ref={popupRef}
          className="bc-popup"
          id="chat-picker"
          role={menu === "slash" ? "listbox" : undefined}
          data-menu={menu}
        >
          {menu === "mention" && (
            <Mentions
              session={s}
              scope={scope}
              fail={fail}
              insert={(value) => {
                update(text.slice(0, -1) + value + " ");
                close();
              }}
            />
          )}
          {menu === "slash" && (
            <>
              {!commands.length && <p>没有匹配的命令</p>}
              {commands.map((c, i) => (
                <button
                  role="option"
                  id={"opt-" + i}
                  key={c.name}
                  disabled={c.name === "/compact" && compactDisabled}
                  aria-selected={i === index}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insert(c.name)}
                >
                  <b>{c.name}</b>
                  <small>{c.description}</small>
                </button>
              ))}
            </>
          )}
          {menu === "context" && (
            <>
              <p>上下文占用 · {exactUsage}</p>
              {s.role === "subchat" && <p>工作区 · {path}</p>}
              <ServiceControls
                session={s}
                options={options}
                changeable={changeable}
                canClear={idle && !busy && !s.deliveryOp && (!box || !!box.paused)}
                clearMode={clearMode}
                refreshModes={() => discover(true)}
                discoveryFailed={discoveryFailed}
                offline={offline}
                configure={configure}
                fail={fail}
              />
            </>
          )}
        </div>
      )}
      <div
        className="bc-box"
        data-drag={drag}
        onDragOver={(e) => {
          e.preventDefault();
          highlight(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) highlight(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          highlight(false);
          void attach(Array.from(e.dataTransfer.files));
        }}
      >
        {notes?.length ? (
          <div className="bc-notes">
            <small>
              随普通消息发送至 {s.title} · {notes.length} 条批注
            </small>
            {notes.map((n, i) => (
              <div className="bc-note-row" key={i}>
                {n.kind === "image" && <FileChip scope={scope} file={n.marked} />}
                <button
                  className="bc-note-edit"
                  aria-label={"编辑批注 " + (i + 1)}
                  disabled={busy || !!failed}
                  title={noteLabel(n) + "\n" + n.comment}
                  onClick={() => editNote({ target: n, index: i })}
                >
                  <span>{noteLabel(n)}</span>
                  <b>{n.comment}</b>
                </button>
                <button
                  disabled={busy || !!failed}
                  aria-label={"撤销批注 " + (i + 1)}
                  onClick={() => changeNote(i)}
                >
                  撤销
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {quote && (
          <div className="bc-quote">
            <b>回复 · {s.title}</b>
            <span title={quote.text}>{quote.text}</span>
            <button
              disabled={busy || !!failed}
              aria-label="取消引用"
              onClick={() => {
                cite(undefined);
                latest.current.quote = undefined;
                update(text);
              }}
            >
              ×
            </button>
          </div>
        )}
        {!!files.length && (
          <div className="bc-tray">
            {(() => {
              const imageFiles = files.filter(isImageAttachment);
              return files.map((file) => (
                <FileChip
                  key={file.id}
                  scope={scope}
                  file={file}
                  gallery={isImageAttachment(file) ? imageFiles : undefined}
                  compact
                  remove={() => void remove(file.id)}
                  annotate={
                    busy || failed
                      ? undefined
                      : () => {
                          if (
                            (notes?.length || 0) >= 8 ||
                            files.length + (notes?.filter((n) => n.kind === "image").length || 0) >= 8
                          )
                            return fail("批注和附图已达单次上限");
                          editNote({ target: { kind: "image", source: file, x: -1, y: -1 } });
                        }
                  }
                />
              ));
            })()}
          </div>
        )}
        <SuggestionStrip suggestion={suggestion} />
        <textarea
          ref={input}
          role="combobox"
          aria-expanded={menu === "slash"}
          aria-controls={menu === "slash" ? "chat-picker" : undefined}
          aria-activedescendant={menu === "slash" ? "opt-" + index : undefined}
          rows={2}
          maxLength={1000000}
          readOnly={busy}
          aria-label="发送消息"
          placeholder={suggestion.current ? "" : "输入消息，@ 引用资料，/ 查看命令"}
          aria-description={hint}
          title={hint}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          value={text}
          onChange={(e) => {
            const value = e.target.value;
            if (failed) {
              latest.current.clientOperationId = undefined;
              recover(undefined);
              warn("");
            }
            recall.current.index = 0;
            update(value);
            if (/^\/[^\s/]*$/.test(value)) {
              if (menu !== "slash") open("slash");
              else focus(0);
            } else if (/(?:^|\s)@$/.test(value)) open("mention");
            else display("");
          }}
          onPaste={(e) => {
            const pastedFiles = e.clipboardData.files.length
              ? Array.from(e.clipboardData.files)
              : extractClipboardImages(e.clipboardData);
            if (pastedFiles.length) {
              e.preventDefault();
              if (failed) {
                latest.current.clientOperationId = undefined;
                recover(undefined);
                warn("");
              }
              const mixed = e.clipboardData.getData("text/plain"),
                el = e.currentTarget;
              if (mixed && !busy)
                update(text.slice(0, el.selectionStart) + mixed + text.slice(el.selectionEnd));
              void attach(pastedFiles);
            }
          }}
          onKeyDown={(e) => {
            // 输入框内 Ctrl/Cmd+A 始终仅全选输入文本，绝不误选整页。
            if (!isImeKey(e) && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") {
              e.preventDefault();
              e.currentTarget.select();
              return;
            }
            if (isImeKey(e) || e.shiftKey || failed || busy) return;
            if (suggestion.current && suggestionKey(e, acceptSuggestion, suggestion.dismiss, suggestion.move)) return;
            const hasContent = !!(text.trim() || files.length || included.length);
            if (e.key === "Enter" && !idle && !menu) {
              e.preventDefault();
              if (!hasContent && notes?.length) {
                fail("会话标图批注只能随普通消息发送，请等待当前轮结束后按 Enter 发送");
                return;
              }
              // Ctrl/Cmd + Enter：立即引导发出（输入有内容发输入，输入为空则直接引导队首！）
              if (e.ctrlKey || e.metaKey) {
                if (acceptedMessage && hasContent)
                  return fail("上一条消息正在等待主 Bot。可点击该消息下方的「立即打断」，或按 Enter 续发。");
                if (hasContent) {
                  void dispatch("steer");
                } else if (box?.items?.length) {
                  void dispatch("steer", box.items[0]!.clientOperationId);
                }
                return;
              }
              if (hasContent) {
                void dispatch(runningAction);
              }
              return;
            }
            if (!menu && e.key === "Escape" && !idle) {
              e.preventDefault();
              const turn = s.activeTurnId;
              if (turn && !offline) void chat.stopTurn({ ...scope, turnId: turn }).catch(fail);
              return;
            }
            const el = e.currentTarget,
              up = e.key === "ArrowUp";
            if (
              !menu &&
              el.selectionStart === el.selectionEnd &&
              ((up && el.selectionStart === 0) ||
                (e.key === "ArrowDown" && el.selectionEnd === text.length && recall.current.index))
            ) {
              const prompts = snapshot.messages.filter((m) => m.type === "user" && m.text && !m.synthetic).reverse();
              const cursor = recall.current;
              if (!cursor.index) cursor.original = text;
              cursor.index = Math.max(0, Math.min(prompts.length, cursor.index + (up ? 1 : -1)));
              e.preventDefault();
              update(prompts[cursor.index - 1]?.text ?? cursor.original);
              requestAnimationFrame(() => {
                if (up) el.setSelectionRange(0, 0);
              });
              return;
            }
            if (menu === "slash" && commands.length) {
              navigate(e, commands.length, (i) => {
                const c = commands[i]!;
                if (c.name === "/compact" && compactDisabled) return;
                if (
                  e.key === "Enter" &&
                  idle &&
                  c.source === "builtin" &&
                  c.name !== "/delegate" &&
                  (c.name !== "/clear" || text === c.name)
                )
                  void send(c.name);
                else insert(c.name);
              });
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              void send();
            }
          }}
        />
        {voice.notice}
        <div className="bc-tools">
          {voice.controls || <>
          <input
            hidden
            type="file"
            multiple
            ref={picker}
            onChange={(e) => {
              void attach(Array.from(e.target.files || []));
              e.target.value = "";
            }}
          />
          <button
            className="bc-plus"
            title="非图片仅发送本机路径，图片按 CLI 能力发送"
            aria-label="添加附件"
            disabled={busy || !!failed}
            onClick={() => picker.current?.click()}
          >
            +
          </button>
          {discovered && <PermissionPicker
            provider={s.provider}
            value={s.permission}
            disabled={!permissionChangeable}
            onOpen={() => display("")}
            onChange={(permission) =>
              void configure({
                permission,
                ...(s.status === "needs_you" &&
                (permission === "autoReview" || permission === "fullAccess")
                  ? { approvePending: true }
                  : {}),
              })
            }
          />}
          <button
            className="bc-model"
            ref={trigger}
            aria-label="选择模型"
            aria-expanded={picking}
            aria-haspopup="dialog"
            aria-controls={picking ? "chat-picker" : undefined}
            title={!discovered ? unavailable : [providers[s.provider], s.model ? label : "默认模型", s.effort && effortLabel(s.effort)].filter(Boolean).join(" · ")}
            disabled={!changeable}
            onMouseEnter={() => prefetchModelPicker(s, workspaceRoot)}
            onClick={() => open(picking ? "" : "model")}
          >
            {discovered && <ToolIcon kind={s.provider} />}
            <span>{discovered ? label : unavailable}</span>
            {discovered && s.effort && <small>{effortLabel(s.effort)}</small>}
            <ChevronDownIcon />
          </button>
          {s.workMode && (
            <button
              ref={modeTriggerRef}
              className="bc-mode-pill"
              title="查看或切换当前工作模式"
              onClick={() => open(menu === "context" ? "" : "context")}
            >
              {modeLabel(s.workMode)}
            </button>
          )}
          <span className="bc-tools-spacer" />
          {(usage.ratio != null || s.serviceLimit?.blocked) && (
            <button
              ref={ringTriggerRef}
              className="bc-ring"
              aria-label={"上下文占用 " + exactUsage}
              title={exactUsage + "（点击查看上下文与服务状态）"}
              data-high={usage.high}
              onClick={() => open(menu === "context" ? "" : "context")}
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" strokeWidth="2.4">
                <circle cx="10" cy="10" r="8" stroke="var(--line)" />
                <circle
                  cx="10"
                  cy="10"
                  r="8"
                  stroke="currentColor"
                  pathLength="1"
                  strokeDasharray={(usage.ratio || 0) + " 1"}
                  transform="rotate(-90 10 10)"
                />
              </svg>
              {usage.ratio != null && <span>{usage.percent}</span>}
            </button>
          )}
          {voice.microphone(busy || !!failed || !!pending || !!editing)}
          {(() => {
            const running = !idle && !offline;
            const hasDraft = !!(text.trim() || files.length || notes?.length || included.length);
            // 内部交接时，正文有针对这条消息的打断操作，避免把停止整轮误当作优先处理。
            const showStop = running && !hasDraft && !handoff && !acceptedMessage;
            const turn = s.activeTurnId;
            const lastMsg = snapshot.messages[snapshot.messages.length - 1];
            const canContinue =
              changeable &&
              !hasDraft &&
              !(main && reading.pending) &&
              lastMsg?.type === "notice" &&
              (!!lastMsg.recovery || /连接已结束|连接中断/.test(lastMsg.text || ""));
            if (showStop) {
              return (
                <button
                  type="button"
                  className="bc-send is-stop"
                  aria-label="停止生成"
                  title="停止生成 · Esc"
                  disabled={!turn}
                  onClick={() => turn && void chat.stopTurn({ ...scope, turnId: turn }).catch(fail)}
                >
                  <svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
                    <rect x="2" y="2" width="10" height="10" rx="2.2" />
                  </svg>
                </button>
              );
            }
            if (canContinue) {
              return (
                <button
                  type="button"
                  className="bc-send is-continue"
                  aria-label="继续生成"
                  title="无感继续上一轮（从中断位置续跑）"
                  onClick={() => void send("", false, { recovery: lastMsg?.recovery })}
                >
                  <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <path d="M4.5 3.1a.7.7 0 0 1 1.06-.6l7.5 4.9a.7.7 0 0 1 0 1.2l-7.5 4.9a.7.7 0 0 1-1.06-.6V3.1Z" />
                  </svg>
                </button>
              );
            }
            if (running && hasDraft && !handoff) {
              const isSteer = runningAction === "steer";
              return (
                <button
                  type="button"
                  className={`bc-send ${isSteer ? "is-steer" : "is-queue"}`}
                  aria-label={isSteer ? "立即引导发送" : "加入待发队列"}
                  title={
                    acceptedMessage ? "Enter 排在上一条消息之后发送" : isSteer
                      ? "Enter 立即引导发送 · Ctrl+Enter 立即引导"
                      : "Enter 加入待发队列 · Ctrl+Enter 立即引导发出"
                  }
                  disabled={busy || !!failed || !!pending}
                  onClick={() => void dispatch(isSteer ? "steer" : "add")}
                >
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 20 20"
                    fill="none"
                    strokeWidth="2.1"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M10 16.5V3.5M4.5 9l5.5-5.5L15.5 9" />
                  </svg>
                </button>
              );
            }
            return (
              <button
                className="bc-send"
                aria-label="发送"
                title="Enter 发送，Shift + Enter 换行"
                disabled={(!changeable && !handoff) || busy || !!failed || (main && reading.pending) || !hasDraft}
                onClick={() => handoff ? void dispatch("add") : void send()}
              >
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 20 20"
                  fill="none"
                  strokeWidth="2.1"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M10 16.5V3.5M4.5 9l5.5-5.5L15.5 9" />
                </svg>
              </button>
            );
          })()}
          </>}
        </div>
      </div>
      <div className="bc-status-bar" data-dictating={voice.active || undefined}>
        {s.serviceLimit?.blocked && (
          <button className="bc-status-pill is-warn" onClick={() => open(menu === "context" ? "" : "context")}>
            限额受限 · 点击核对
          </button>
        )}
        {usage.high && !compactDisabled && (
          <button className="bc-status-pill is-warn" onClick={() => insert("/compact")}>
            上下文占用偏高 · 建议 /compact
          </button>
        )}
        {handoff || acceptedMessage ? (
          <span className="bc-status-pill">Enter：{handoff ? "发送" : "排队续发"}</span>
        ) : (
          <button
            type="button"
            className="bc-status-pill bc-mode-toggle"
            title="点击切换生成中按 Enter 的默认行为（排队续发 / 立即引导）"
            onClick={() => void toggleRunningSendMode()}
          >
            Enter：{runningSendMode === "steer" ? "立即引导" : "排队续发"}
          </button>
        )}
        <small className="bc-status-hint">
          {acceptedMessage
            ? text.trim() || files.length || included.length || notes?.length ? "上一条消息将优先处理" : "Ctrl+Enter 打断核验并处理上一条"
            : "Ctrl+Enter 立即引导 · Esc 停止"}
        </small>
      </div>
    </div>
  );
}
