import { z } from "zod";

/** 原引用继续使用 path，沿用镜像、同步与追加协议。解析事实仅在读取时生成。 */
export const referenceResolutionSchema = z.object({
  kind: z.enum(["run", "literature", "doi", "url", "unknown"]),
  status: z.enum(["available", "missing", "inaccessible", "unresolved", "cleaned", "source"]),
  relativePath: z.string().optional(),
  currentPath: z.string().optional(),
});
export type ReferenceResolution = z.infer<typeof referenceResolutionSchema>;

export const temporaryReferencesSchema = z.object({
  hint: z.string(),
  items: z.array(z.object({
    field: z.enum(["evidence", "artifacts"]),
    index: z.number().int().nonnegative(),
    path: z.string(),
    relativePath: z.string(),
    cleanupPath: z.string().optional().describe("拼写不同时，归档前核实的 tmp 直接子项，对应删除记录而非可打开地址"),
  })),
});
export type TemporaryReferences = z.infer<typeof temporaryReferencesSchema>;

export interface RunProgressReference {
  path: string;
  note?: string | undefined;
}

/** 多 Agent 协作的可见性事实：谁在同一个 Run 里做哪一块；不构成任何前置条件。 */
export interface RunClaimRecord {
  id: string;
  runId: string;
  topicId: string;
  callerId: string;
  callerKind: string;
  scope: string;
  claimedAt: string;
}

/**
 * 一个 Run 的当前进展报告；更新时递增版本，归档后冻结。
 *
 * 只有描述性事实：做了什么、在做什么、下一步、关键决策、证据与产物。
 * 没有「进展状态」也没有「阻塞标记」——需要用户回答的问题直接在对话里问，
 * 不落在 Run 上，因此不存在 AI 打了标记却忘记取消的情况。
 */
export interface RunProgressRecord {
  id: string;
  runId: string;
  topicId: string;
  summary: string;
  completed: string[];
  inProgress: string[];
  nextSteps: string[];
  decisions: string[];
  evidence: RunProgressReference[];
  artifacts: RunProgressReference[];
  /** 当前在该 Run 上声明了工作范围的调用方；由进展服务附加。 */
  claims?: RunClaimRecord[];
  version: number;
  createdBy: string;
  createdByKind: string;
  updatedBy: string;
  updatedByKind: string;
  createdAt: string;
  updatedAt: string;
}
