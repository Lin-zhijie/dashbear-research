export type HandoffStatus = "pending" | "claimed";

export interface HandoffState {
  currentState: string;
  completed: string[];
  decisions: string[];
  openQuestions: string[];
  failedRoutes: string[];
  evidence: Array<{ path: string; note?: string | undefined }>;
  artifacts: Array<{ path: string; note?: string | undefined }>;
  nextChecks: string[];
  risks: string[];
}

export interface TopicHandoffRecord {
  id: string;
  topicId: string;
  status: HandoffStatus;
  summary: string;
  state: HandoffState;
  targetRole?: string;
  createdBy: string;
  createdByKind: string;
  claimedBy?: string;
  claimedByKind?: string;
  claimedAt?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
