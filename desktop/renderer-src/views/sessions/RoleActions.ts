import { createContext } from "react";
import type { ChatArtifact, ChatRun, ChatSelection, ChatSession } from "../../chat-types.js";

export type NewChat = {
  parentSessionId?: string;
  title?: string;
  selection?: Partial<ChatSelection>;
  roleId?: string;
  task?: string;
  requestId?: string;
  runId?: string;
  artifactRefs?: string[];
  inputs?: string[];
};

export const RoleActions = createContext<{
  create: (input: NewChat) => void;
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

export type RunChoice = {
  runs: (ChatRun & { requestId?: string })[];
  currentRunId?: string | undefined;
  artifacts: ChatArtifact[];
  currentArtifactKey?: string | undefined;
};

export function chooseRuns(
  runs: RunChoice["runs"],
  current?: string,
  artifacts: ChatArtifact[] = [],
  currentArtifactKey?: string,
): RunChoice {
  const activeRun = runs.filter((r) => !r.unavailable);
  const activeArt = artifacts.filter((a) => a.status === "active");
  return {
    runs,
    currentRunId: (activeRun.find((r) => r.id === current) || activeRun[0])?.id,
    artifacts,
    currentArtifactKey: (activeArt.find((a) => a.id === currentArtifactKey) || activeArt[0])?.id,
  };
}

type Workspace = Pick<
  ChatSession,
  | "runIds"
  | "runId"
  | "linkedRunId"
  | "currentRunId"
  | "linkedRuns"
  | "artifactRefs"
  | "currentArtifactKey"
  | "linkedArtifacts"
  | "residentDir"
>;

export function sessionRuns(session: Workspace) {
  const legacy = session.runId || session.linkedRunId;
  const runIds = session.runIds ?? (legacy ? [legacy] : []);
  const details = new Map(session.linkedRuns?.map((r) => [r.id, r]));
  const runs = runIds.map((id) => details.get(id) || { id, title: id });

  const artDetails = new Map(session.linkedArtifacts?.map((a) => [a.id, a]));
  const artIds = session.artifactRefs ?? session.linkedArtifacts?.map((a) => a.id) ?? [];
  const artifacts: ChatArtifact[] = artIds.map((id) => {
    const existing = artDetails.get(id);
    if (existing) return existing;
    const [pluginId = "", kind = "item", ...rest] = id.split(":");
    const key = rest.join(":") || id;
    return { id, pluginId, kind, key, title: key, status: "active" };
  });

  return chooseRuns(runs, session.currentRunId || legacy, artifacts, session.currentArtifactKey);
}

export function workspaceLabel(session: Workspace) {
  const { runs, currentRunId, artifacts, currentArtifactKey } = sessionRuns(session);
  const currentArt = artifacts.find((a) => a.id === currentArtifactKey);
  const current = runs.find((r) => r.id === currentRunId);
  return [
    currentArt && `产物工作区 · ${currentArt.title}`,
    ...artifacts.filter((a) => a.status === "active" && a !== currentArt).map((a) => `产物 · ${a.title}`),
    current && "通用任务 · " + current.title,
    ...runs.filter((run) => !run.unavailable && run !== current).map((run) => "关联 · " + run.title),
    session.residentDir && session.residentDir + "/",
    "会话目录",
  ]
    .filter(Boolean)
    .join(" · ");
}
