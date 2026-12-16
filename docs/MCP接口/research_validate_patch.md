# research_validate_patch

验证 patch 的内容、路径和可应用性。

## 输入

| 字段 | 类型 | 必填 |
|---|---|---|
| `runId` | `run_<uuid>` | 是 |
| `patchId` | `pat_<uuid>` | 是 |

## 输出

更新后的 `patch`，包括：

- 文件 SHA-256；
- 受影响路径；
- 受影响路径与前像；
- `applyCheck`；
- 验证时间和状态。

## 内部流程

1. 校验 Run 和 patch 归属。
2. 重新计算 patch 文件哈希。
3. 校验每个受影响路径；`runs/**` 与 `.dashbear/topic-auth.json` 等内核状态不进入普通 patch。
4. 建立以 base commit 为内容的临时 Git index。
5. 执行 `git apply --cached --check`。
6. 更新 patch manifest 和数据库状态为 `validated`。

验证可应用不代表已经执行功能测试。功能测试结果应放在 Run 的 `evidence/`。

## 错误

`PATCH_NOT_FOUND`、`PATCH_VALIDATION_FAILED`、`PATCH_STATUS_CONFLICT`。

validation 还返回 contentContract（before/after/resultTree）、targetApplicable、targetConflicts 与 targetUnmergeable。valid/applyCheck 表达基线可应用性，targetApplicable 单独表示当前正式文件前置条件；前者为 true 而后者为 false 是允许的，apply 会重新检查并阻塞冲突。targetUnmergeable 给出三方合并也解不开的冲突明细（`path`、`reason`、`baseOid`、`currentOid`、`resultOid` 与冲突预览），只有干净合并才被接受。

因此校验结果必须分别理解输入合法性、目标可应用性和功能验证，不能混称全部通过。
