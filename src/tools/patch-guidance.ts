import type { CustomL4Hint } from "../application/workflow-guidance.js";

/**
 * 第四层：patch 应用（research_apply_patch）的即时引导。
 * 纯建议、不构成门禁：成功时说明“已应用≠已提交”与回退顺序；
 * 失败时先把情绪与排查路径讲清楚，避免对着同一条 patch 盲目重复应用。
 */
export type PatchApplyState = "applied" | "failed";

export interface PatchApplyGuidance {
  state: PatchApplyState;
  hint: string;
  facts: string[];
  recoverySteps: string[];
  customHints?: CustomL4Hint[];
}

const SHARED_FACTS = [
  "patch 文件本身不要手改：SHA-256 会校验不过，正式化通道会拒绝。",
  "不要回退别人的改动：只处理本 Run 的路径；冲突事实写进进展，别沉默覆盖。",
];

export function buildApplyGuidance(
  state: PatchApplyState,
  customHints?: readonly CustomL4Hint[],
): PatchApplyGuidance {
  if (state === "applied") {
    const hints = customHints !== undefined && customHints.length > 0
      ? customHints.map(({ id, title, hint }) => ({ id, title, hint }))
      : undefined;
    return {
      state,
      hint: "patch 已应用到正式工作区，但没有提交：它只落在工作区。先跑构建与相关测试，再把结论写进进展与任务报告；要进入正式历史仍需显式提交。",
      facts: [
        "applied ≠ committed：提交是另一件事，归档也不会替你提交。",
        "同一路径上更晚落地的 patch 会让本 patch 无法再回退，回退必须按相反顺序。",
        ...SHARED_FACTS,
      ],
      recoverySteps: [],
      ...(hints === undefined ? {} : { customHints: hints }),
    };
  }
  return {
    state,
    hint: "应用失败先别慌，也别重复盲试：很可能是另一个 Run 或用户同时在改同一批文件，或者 patch 基线已经过期。先看清失败详情里的冲突路径，再决定回退重来还是调整后重新生成，最后再应用。",
    facts: [
      "失败通常反映“工作区已经变了”，不等于你的改动错了。",
      "同一失败原因连续出现两次时，先核对基线（HEAD 是否变化、是否有更晚应用的 patch），而不是再应用一遍。",
      ...SHARED_FACTS,
    ],
    recoverySteps: [
      "读失败详情里的 conflicts / conflictDetails / unmergeable 与 git status --short，分清是“官方工作区已有别人的改动”还是“patch 基线过期”。",
      "若是顺序问题：先用 research_reverse_patch 按相反顺序回退本 Run 更晚落地的 patch，再重试应用。",
      "若是内容问题：用 research_prepare_run_workspace(mode=\"isolated\", baselineMode=\"working\") 取工作区现状，调整后 research_create_patch（必要时 source=\"official-dirty\"）→ research_validate_patch → research_apply_patch。",
      "与另一个 Run 或用户改动重叠时，把冲突事实记录到进展与任务报告，再决定谁先落地。",
    ],
  };
}
