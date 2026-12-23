import type { PageAction, PageChatProps, PageMember, PageState } from "../../page-chat-types.js";
import { actionInput, Drafts } from "./state.js";

// 定位与草稿比消息保留得久。正文只保留最近几处的末页，不保留翻页历史、DOM 或订阅。
const places = new Map<string, DiscussionMemory>();
const recent = new Map<DiscussionMemory, PageState>();

export function remember(scope: string) {
  const memory = places.get(scope) ?? new DiscussionMemory();
  places.delete(scope);
  places.set(scope, memory);
  if (places.size > 80) {
    for (const [key, item] of places) {
      if (item === memory || item.pending || item.drafts.unsaved || item.operations.size) continue;
      places.delete(key);
      recent.delete(item);
      item.invalidateRead();
      break;
    }
  }
  return memory;
}

export class DiscussionMemory {
  readonly drafts = new Drafts();
  readonly operations = new Map<string, string>();
  consult?: PageMember;
  pending?: Promise<unknown>;
  private discussionId: string | undefined;
  private active: { key: string; result: Promise<PageState | undefined> } | undefined;

  get latest() { return recent.get(this); }
  get reading() { return !!this.active; }
  invalidateRead() { this.active = undefined; }

  save(data: PageState) {
    this.invalidateRead();
    this.discussionId = data.discussionId;
    recent.delete(this);
    recent.set(this, data);
    if (recent.size > 10) recent.delete(recent.keys().next().value!);
  }

  // 同一材料来回切换共用尚未完成的读。写入、新的定位或版本变化均使原响应失效。
  read(props: PageChatProps, load: (input: PageAction) => Promise<PageState>) {
    const { discussionId } = this;
    const { path, revision } = props.context;
    const key = JSON.stringify([discussionId, path, revision]);
    if (this.active?.key === key) return this.active.result;
    const input = actionInput(props, undefined, discussionId ? { action: "read", discussionId } : { action: "read" });
    const result: Promise<PageState | undefined> = load(input).then(data => {
      if (this.active?.result !== result) return;
      this.save(data);
      return data;
    }).finally(() => {
      if (this.active?.result === result) this.invalidateRead();
    });
    this.active = { key, result };
    return result;
  }
}
