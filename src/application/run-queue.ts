import { isUnlandedPatchStatus, type PatchRecord, type RunQueue, type RunRecord } from "../domain/run.js";

/**
 * 队列判定的唯一真值：队列由 patch 是否落地、最后活动时间与归档状态得出，
 * AI 不声明任何队列状态。这里只做分类，不引入任何新状态，也不构成任何操作的前置条件。
 *
 * 没有「待决策」：需要用户回答的问题直接在对话里问，不在 Run 上留状态；
 * 进展报告只有描述性事实，没有状态字段，因此不参与队列判定。
 */

/** 存在未应用 patch（已创建、已校验或已回退）即为未落地；后像漂移不改变落地状态。 */
export function hasUnlandedPatch(patches: readonly Pick<PatchRecord, "status">[]): boolean {
  return patches.some(patch => isUnlandedPatchStatus(patch.status));
}

/**
 * 队列分类：
 * - 已归档 Run 直接是 archived：归档是纯迁移，不再核对 manifest 完整性；
 * - 挂起只是标记，优先于未落地呈现；
 * - 有未应用 patch 的 Run 是未落地；没有未应用 patch 的 Run 进入活跃池。
 */
export function classifyRunQueue(
  run: RunRecord,
  patches: readonly Pick<PatchRecord, "status">[],
): RunQueue {
  if (run.status === "archived") return "archived";
  if (run.suspendedAt !== undefined) return "suspended";
  if (hasUnlandedPatch(patches)) return "unlanded";
  return "active";
}

/** 只有未落地会被挂起；活跃池的 Run 由自动归档回收，不挂起。 */
export function isSuspendableQueue(queue: RunQueue): boolean {
  return queue === "unlanded";
}

/** 只有活跃池的 Run 会被自动归档：没有未应用 patch。 */
export function isAutoArchivableQueue(queue: RunQueue): boolean {
  return queue === "active";
}
