import type { ChatMessage, ChatSession } from "./chat-types.js";

/** 页面只报告当前对象，收件人、课题和发送动作由工作台决定。 */
export interface PageContext {
  key: string;
  title: string;
  path?: string;
  revision?: string;
  /** 只含当前视图内的定位，不能用选文或摘要代替。 */
  location?: string;
  selection?: string;
  detail?: string;
  dirty?: boolean;
  runId?: string;
}
export interface PageChatProps {
  description?: string | undefined;
  scenarios?: readonly string[] | undefined;
  topicTitle?: string;
  roleId?: string;
  workspaceRoot?: string;
  label?: string;
  topicId: string;
  pageId: string;
  context: PageContext;
  originSessionId?: string;
  visible: boolean;
  onOpenSession: (id: string) => void;
  onResult: () => void;
}
export type PageAction = Pick<PageChatProps, "topicId" | "pageId" | "context" | "originSessionId"> & {
  action: "read" | "new" | "resume" | "send" | "queue" | "switch" | "invite" | "remove" | "consult" | "dispatch"
    | "cancelQueue" | "sendNext" | "dismiss";
  discussionId?: string;
  version?: number;
  before?: PageCursor;
  targetId?: string;
  messageId?: string;
  text?: string;
  clientOperationId?: string;
};
export type PageCursor = { body?: string; activity?: string };
export type PageMember = ChatSession & { provenance?: string };
export type PageMessage = ChatMessage & {
  readSeq?: number;
  order?: number;
  activityTruncated?: boolean;
  pageSource?: string;
  sessionId: string;
  author: string;
  proposal?: { action: "invite" | "consult"; targetId: string; question?: string };
  assignedId?: string;
};
export interface PageState {
  needsReview?: string;
  earlier?: PageCursor;
  hasEarlier?: boolean;
  queued?: {sessionId: string; id: string; body: string; once: boolean}[];
  discussionId?: string;
  version: number;
  activeId?: string;
  defaultName: string;
  members: PageMember[];
  observers?: PageMember[];
  candidates: PageMember[];
  messages: PageMessage[];
  related: { discussionId: string; title: string; updatedAt: number }[];
  homeId?: string;
}
