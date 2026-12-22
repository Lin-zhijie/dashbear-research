import { NoteEditor, noteLabel, type NoteEdit } from "./Notes.js";
import { Batch, ReviewReading, useReading } from "../../annotations/Annotations.js";
import { composeMessage, type Note } from "../../annotations/model.js";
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
import { ModelPicker } from "./ModelPicker.js";
import { effortLabel, reroutes } from "./modelChoices.js";
import { builtin, matches, providers, scopeOf, usageInfo } from "./logic.js";
import type { Insert } from "./MessageActions.js";
import { Aside, Queue, Mentions } from "./DraftTools.js";
import { ServiceControls, modeLabel } from "./ServiceControls.js";
import { FileChip } from "./Timeline.js";
import { writingDraft } from "./draftHandoff.js";
import type { PageContext } from "../../page-chat-types.js";
import { materialReference } from "../page-chat/sidebar.js";

const chat = window.dashbear.chat;
type Menu = "mention" | "model" | "effort" | "slash" | "context" | "";
type Props = {
  snapshot: ChatSnapshot;
  insertion?: Insert;
  offline: boolean;
  material?: PageContext;
  branch: (id: string, slash: boolean) => void;
  path: string;
  fail: (e: unknown) => void;
  select: (id: string) => Promise<void>;
  create: (s: Partial<ChatSelection>) => Promise<void>;
};
export function Composer({ snapshot, path, fail, select, create, insertion, branch, offline, material }: Props) {
  const s = snapshot.session,
    scope = scopeOf(s),
    idle = !offline && s.status === "idle";
  const reading = useReading();
  const main = s.role === "home" && reading.topic === s.topicId;
  const included = main ? reading.notes.filter(note => note.included) : [];
  const [review, setReview] = useState<Note[] | { id: string; reading: string; text: string }>();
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
  const [busy, lock] = useState(false),
    [drag, highlight] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null),
    root = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLInputElement>(null),
    alive = useRef(true);
  const [notes, setNotes] = useState(snapshot.draft.notes),
    [editing, editNote] = useState<NoteEdit>();
  const [quote, cite] = useState(snapshot.draft.quote);
  const [failed, recover] = useState(snapshot.draft.clientOperationId);
  const [error, warn] = useState("");
  const recall = useRef({ index: 0, original: "" });
  const latest = useRef({ text, files, quote, notes, clientOperationId: failed }),
    timer = useRef<number | undefined>(undefined),
    ticket = useRef(0);
  const usage = usageInfo(snapshot.usage);
  const models = options?.models || [],
    chosen = models.find((m) => m.id === s.model && m.profileId === s.profileId);
  const commands = matches(text, options?.commands || builtin);
  // 回到后台聊天时只恢复标签，不为展示标题启动 CLI；可选项始终取宿主当前目录。
  const labelKey = JSON.stringify([
    "chat.modelLabel",
    s.topicId,
    s.sessionId,
    s.provider,
    s.profileId,
    s.model,
  ]);
  useEffect(() => {
    if (chosen) sessionStorage.setItem(labelKey, chosen.label);
  }, [labelKey, chosen]);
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
      (["model", "effort", "slash", "context"].includes(next) && !options) ||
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
  async function configure(next: Partial<ChatSelection>, group?: string) {
    const reroute = reroutes(s, next);
    const fork = !!(s.nativeId || s.source) && reroute;
    if (
      reroute &&
      (fork || next.profileId || quote || notes?.length || files.length > 0 || text.trim()) &&
      !window.confirm(
        "将切换到 " +
          (group || providers[next.provider || s.provider]) +
          "。" +
          (fork
            ? "要打开独立子会话吗？历史和草稿留在当前会话。"
            : "后续消息和附件会发给该服务。确认切换吗？"),
      )
    )
      return;
    lock(true);
    close();
    try {
      if (fork) await create({ provider: s.provider, ...next });
      else {
        await chat.setOption({ ...scope, ...next, confirmRoute: true });
        ticket.current++;
        if (reroute) setOptions(undefined);
        if (Object.hasOwn(next, "model")) void discover();
      }
    } catch (e) {
      fail(e);
    } finally {
      lock(false);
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
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) || e.target === input.current) display("");
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      alive.current = false;
      ticket.current++;
      document.removeEventListener("pointerdown", outside);
      if (timer.current !== undefined) void save().catch(fail);
    };
  }, []);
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
        files.length + (notes?.filter((n) => n.kind === "image").length || 0) >= 8
      )
        return fail("标记图和其他附件合计最多 8 个");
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
    el.style.height = "auto";
    el.style.height = Math.min(144, el.scrollHeight) + "px";
  }, [text]);
  useLayoutEffect(() => {
    if (menu === "slash")
      root.current?.querySelector(".bc-popup [aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [index, menu]);
  async function attach(incoming: File[]) {
    if (failed || busy || !incoming.length) return;
    if (
      files.length + incoming.length + (notes?.filter((n) => n.kind === "image").length || 0) > 8 ||
      incoming.some((f) => f.size > 16 * 1024 * 1024 || !f.size)
    )
      return fail("最多 8 个非空附件，每个不超过 16 MiB");
    lock(true);
    display("");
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
  async function resolveStored(dismiss: boolean, reviewedId?: string) {
    if (!pending?.clientOperationId || busy || !idle) return;
    if (reviewedId && reviewedId !== pending.id) return fail("原消息已变化，请重新核对");
    if (!dismiss && pending.reading && !reviewedId) {
      setReview({ id: pending.id, reading: pending.reading, text: pending.text });
      return;
    }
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
  const box = snapshot.draft.outbox;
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
  async function dispatch(action: QueueAction | "steer", id?: string, to?: number, replacement?: string) {
    if (busy || offline || failed) return false;
    const fromDraft = !id && (action === "add" || action === "steer");
    if (fromDraft && (notes?.length || included.length)) {
      fail("批注只能随普通消息发送，未加入队列或插话");
      return false;
    }
    lock(true);
    const clientOperationId = crypto.randomUUID();
    const done = writingDraft(scope);
    try {
      if (fromDraft) await save();
      const data = {
        ...scope,
        clientOperationId,
        turnId: s.activeTurnId,
        version: box?.version ?? (0 as const),
        id,
        to,
        ...(fromDraft ? { text, quote, attachmentIds: files.map((f) => f.id) } : { text: replacement }),
      };
      const receipt =
        action === "steer" ? await chat.steerMessage(data) : await chat.queueMessage({ ...data, action });
      if (fromDraft) clearInput();
      if (receipt.delivery === "unknown") fail("插话结果未知，请核对原轮，未重发");
      return true;
    } catch (e) {
      // IPC 回包可能在提交后丢失，查本次号；绝不通过新号自动补发。
      if (fromDraft) {
        try {
          const receipt = await chat.getReceipt({ ...scope, clientOperationId });
          if (receipt) clearInput();
        } catch {
          fail("连接中断，请先重新读取并核对队列");
          return false;
        }
      }
      fail(e);
      return false;
    } finally {
      done();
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
  async function send(value = text, afterStop = false, approved?: Note[]) {
    if (editing) return;
    const withReading = included.length > 0 && !value.trimStart().startsWith("/");
    if (notes?.length && value.trimStart().startsWith("/")) return fail("批注只能随普通消息发送");
    if (/^\/btw(?:\s|$)/.test(value.trim())) return prepareAside(value);
    if (value.trim() === "/delegate") return fail("请在 /delegate 后写明子 Agent 的任务");
    if (pending) return fail("请先处理尚未投递的消息");
    if (box && idle && !failed) return fail("请先处理待发队列，输入框中的草稿已保留");
    if ((!idle && !afterStop) || busy || (!value.trim() && !files.length && !notes?.length && !withReading)) return;
    if (approved) {
      const current = reading.shelf.get();
      if (current.pending) return;
      const checked = current.notes.filter(n => n.included);
      if (!withReading || approved.length !== checked.length || approved.some((n, i) => n !== checked[i]))
        return fail("待发批注已变化，请重新核对");
    }
    if (withReading && !approved) {
      if (!reading.pending) setReview(included);
      return;
    }
    if (value.trim() === "/new") {
      if (files.length || quote) return fail("新会话不会继承附件或引用");
      if (value === text) update("");
      await create({});
      return;
    }
    if (value.trim() === "/fork") {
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
    lock(true);
    display("");
    const clientOperationId = failed || crypto.randomUUID();
    let accepted = false;
    if (approved) reading.shelf.start();
    const done = writingDraft(scope);
    try {
      latest.current.clientOperationId = clientOperationId;
      latest.current.text = value;
      setText(value);
      const receipt = failed ? await chat.getReceipt({ ...scope, clientOperationId }) : null;
      if (!receipt) await save();
      if (receipt?.delivery === "unknown") throw Error("投递结果未知，请先核对服务记录，未重发");
      if (receipt?.delivery === "dismissed") throw Error("该消息已放弃，未重发");
      const result =
        receipt && receipt.delivery !== "stored"
          ? receipt
          : await chat.sendMessage({
              ...scope,
              text: value,
              confirmedReading: approved ? composeMessage("", approved) : undefined,
              attachmentIds: files.map((f) => f.id),
              clientOperationId,
              quote,
              notes,
            });
      accepted = (!receipt || receipt.delivery === "stored") &&
        (result.delivery === "dispatching" || result.delivery === "completed");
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
      if (result.sessionId !== s.sessionId) await select(result.sessionId);
      else if (result.action === "/help") {
        update("/");
        open("slash");
      } else if (result.action === "/context") open("context");
      else if (result.action === "/model") open("model");
      else if (result.action === "/effort") open("effort");
    } catch (e) {
      recover(clientOperationId);
      warn(String(e));
    } finally {
      done();
      if (approved) reading.shelf.finish(accepted ? approved : []);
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
    if (e.nativeEvent.isComposing) return;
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
  useEffect(() => {
    if (picking && !changeable) display("");
  }, [picking, changeable]);
  return (
    <div
      className="bc-compose"
      ref={root}
      onKeyDown={(e) => {
        if (!menu || e.key !== "Escape" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (picking) {
          display("");
          trigger.current?.focus();
        } else close();
      }}
    >
      {editing && (
        <NoteEditor
          edit={editing}
          notes={notes || []}
          scope={scope}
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
      {material && <div className="db-right-recipient">
        <span title={s.title}>给 {s.title} · {s.role === "home" ? "主聊天" : "子会话"}</span>
        {material.key !== "@page" && <button disabled={busy || !!failed} title={materialReference(material)}
          onClick={() => void referenceMaterial()}>引用当前材料</button>}
      </div>}
      {main && <Batch state={reading} />}
      {review && main && (
        <ReviewReading
          content={Array.isArray(review) ? review : review.reading}
          title={s.title}
          text={Array.isArray(review) ? text : review.text}
          cancel={() => setReview(undefined)}
          confirm={() => {
            setReview(undefined);
            if (Array.isArray(review)) void send(text, false, review);
            else void resolveStored(false, review.id);
          }}
        />
      )}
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
        ready={!notes?.length && !included.length && (!!text.trim() || !!files.length)}
        canSteer={canSteer}
        needsYou={s.status === "needs_you"}
        fail={fail}
        dispatch={dispatch}
        interrupt={async () => {
          if (notes?.length || included.length) return fail("批注只能随普通消息发送");
          const turn = s.activeTurnId;
          if (!turn || !window.confirm("停止当前轮并发送输入框中的文字？这不会撤销已执行的操作。")) return;
          lock(true);
          try {
            await chat.stopTurn({ ...scope, turnId: turn });
            if (alive.current) await send(text, true);
          } catch (e) {
            fail(e);
          } finally {
            lock(false);
          }
        }}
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
          <span title={error}>{error || "上次投递未确认"}</span>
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
      {menu && (
        <div
          className="bc-popup"
          id="chat-picker"
          role={picking ? "dialog" : menu === "slash" ? "listbox" : undefined}
          aria-label={picking ? "选择模型和智能体" : undefined}
          data-menu={picking ? "model" : menu}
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
          {picking && (
            <ModelPicker
              session={s}
              options={options}
              failed={discoveryFailed}
              configure={configure}
              refresh={() => void discover(true)}
              close={close}
              focusEffort={menu === "effort"}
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
            <small>非图片仅传路径 · 图片按服务能力发送</small>
            {files.map((file) => (
              <FileChip
                key={file.id}
                scope={scope}
                file={file}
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
            ))}
          </div>
        )}
        <textarea
          ref={input}
          role="combobox"
          aria-expanded={menu === "slash"}
          aria-controls={menu === "slash" ? "chat-picker" : undefined}
          aria-activedescendant={menu === "slash" ? "opt-" + index : undefined}
          rows={2}
          maxLength={1000000}
          readOnly={busy || !!failed}
          aria-label="发送消息"
          placeholder="输入消息，@ 引用资料，/ 查看命令"
          value={text}
          onChange={(e) => {
            const value = e.target.value;
            recall.current.index = 0;
            update(value);
            if (/^\/[^\s/]*$/.test(value)) {
              if (menu !== "slash") open("slash");
              else focus(0);
            } else if (/(?:^|\s)@$/.test(value)) open("mention");
            else display("");
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              const mixed = e.clipboardData.getData("text/plain"),
                el = e.currentTarget;
              if (mixed && !busy && !failed)
                update(text.slice(0, el.selectionStart) + mixed + text.slice(el.selectionEnd));
              void attach(Array.from(e.clipboardData.files));
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.shiftKey || failed || busy) return;
            if (e.key === "Enter" && !idle && !menu && (e.ctrlKey || e.altKey)) {
              e.preventDefault();
              if (e.altKey) {
                if (!canSteer) return fail("当前连接未确认插话能力");
                if (window.confirm("插入当前轮？")) void dispatch("steer");
              } else void dispatch("add");
              return;
            }
            if (!menu && e.key === "Escape" && !idle) {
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
              const prompts = snapshot.messages.filter((m) => m.type === "user" && m.text).reverse();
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
        <div className="bc-tools">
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
          <button
            className="bc-model"
            ref={trigger}
            aria-label="选择模型"
            aria-expanded={picking}
            aria-haspopup="dialog"
            aria-controls={picking ? "chat-picker" : undefined}
            title={[providers[s.provider], s.model ? label : "默认模型", s.effort && effortLabel(s.effort)].filter(Boolean).join(" · ")}
            disabled={!changeable}
            onClick={() => open(picking ? "" : "model")}
          >
            <ToolIcon kind={s.provider} />
            <span>{label}</span>
            {s.effort && <small>{effortLabel(s.effort)}</small>}
            <ChevronDownIcon />
          </button>
          {s.provider === "codex" && (
            <select
              aria-label="权限模式"
              title="Codex 工作区权限"
              value={s.permission || "default"}
              disabled={!changeable}
              onChange={(e) => void configure({ permission: e.target.value as ChatSelection["permission"] })}
            >
              <option value="default">默认权限</option>
              <option value="readOnly">只读</option>
            </select>
          )}
          {idle && snapshot.messages.some((m) => m.type === "assistant" && !m.inherited) && (
            <button
              className="bc-aside"
              disabled={busy || !!failed || !!pending}
              title="旁问 · 另开会话，保留当前草稿（/btw）"
              onClick={() => void prepareAside()}
            >
              旁问
            </button>
          )}
          <button
            className="bc-ring"
            aria-label={"上下文占用 " + exactUsage}
            title={exactUsage}
            data-high={usage.high}
            onClick={() => open(menu === "context" ? "" : "context")}
          >
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" strokeWidth="2.5">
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
            {usage.percent}
          </button>
          <button
            className="bc-send"
            aria-label="发送"
            title="Enter 发送，Shift + Enter 换行"
            disabled={!changeable || (main && reading.pending) || (!text.trim() && !files.length && !notes?.length && !included.length)}
            onClick={() => void send()}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              strokeWidth="2"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10 17V3M4 9l6-6 6 6" />
            </svg>
          </button>
        </div>
      </div>
      <div className="bc-foot">
        <FolderIcon size={13} />
        <span title={path}>{path}</span>
        {usage.high && !compactDisabled && <button onClick={() => insert("/compact")}>建议 /compact</button>}
        <button className="bc-service-toggle" onClick={() => open(menu === "context" ? "" : "context")}>
          {s.workMode ? modeLabel(s.workMode) : "服务状态"}
          {s.serviceLimit?.blocked && " · 限额记录"}
        </button>
        <small>{s.status === "idle" ? "Shift + Enter 换行" : "可先写下条消息"}</small>
      </div>
    </div>
  );
}
