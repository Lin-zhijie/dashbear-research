import { createContext } from "react";
import type { ChatRun, ChatSelection, ChatSession } from "../../chat-types.js";

export type NewChat = {
  selection?: Partial<ChatSelection>;
  roleId?: string;
  task?: string;
  requestId?: string;
  runId?: string;
  inputs?: string[];
};

export const RoleActions = createContext<{
  create: (input: NewChat) => void;
  inspect: (turnId: string) => void;
  bringBack: (text: string) => void;
  home: boolean;
  open: (id: string) => void;
} | null>(null);

// 选择材料只标明要关注的文件。切换当前任务不改变来源，解除原任务关联则丢弃选择。
export function confirmedFiles(input: NewChat, runIds: string[], checked: string[]) {
  const inputRunId = input.runId;
  const selected =
    inputRunId && runIds.includes(inputRunId)
      ? input.inputs?.filter((file) => checked.includes(file))
      : undefined;
  return inputRunId && selected?.length ? { inputRunId, inputs: selected } : {};
}

export type RunChoice = { runs: (ChatRun & { requestId?: string })[]; currentRunId?: string | undefined };

export function chooseRuns(runs: RunChoice["runs"], current?: string): RunChoice {
  const active = runs.filter((r) => r.status === "active");
  return { runs, currentRunId: (active.find((r) => r.id === current) || active[0])?.id };
}

type Workspace = Pick<
  ChatSession,
  "runIds" | "runId" | "linkedRunId" | "currentRunId" | "linkedRuns" | "residentDir"
>;

export function sessionRuns(session: Workspace) {
  const legacy = session.runId || session.linkedRunId;
  const runIds = session.runIds ?? (legacy ? [legacy] : []);
  const details = new Map(session.linkedRuns?.map((r) => [r.id, r]));
  const runs = runIds.map((id) => details.get(id) || { id, title: id, status: "active" });
  return chooseRuns(runs, session.currentRunId || legacy);
}

export function workspaceLabel(session: Workspace) {
  const { runs, currentRunId } = sessionRuns(session);
  const current = runs.find((r) => r.id === currentRunId);
  return [
    current && "当前任务 · " + current.title,
    ...runs.filter((run) => run.status === "active" && run !== current).map((run) => "关联 · " + run.title),
    session.residentDir && session.residentDir + "/",
    "会话目录",
  ]
    .filter(Boolean)
    .join(" · ");
}
