# dashbear run archive

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run archive --help` 核对选项。

归档 Run：纯迁移——移动目录、生成资产清单、清理临时内容。归档不做交付、不产生提交，也不因内容不成立而拒绝。任何调用方都可以执行归档，不要求特定身份。

## 输入

| 字段 | 类型 | 必填 | 默认值 |
|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | |
| `expectedVersion` | integer | 否 | 当前版本 | 省略或与当前版本不一致时都按当前版本执行；不一致记录在 `ignoredExpectedVersion` 与 `warnings`，不阻塞归档 |
| `category` | enum | 是 | |
| `summary` | string | 否 | `""` | 归档摘要，可留空 |
| `dryRun` | boolean | 否 | `false` |

归档类别：

- `adopted`：有效并采纳；
- `lessons`：失败、未采纳或负向参考；
- `daily`：没有形成正式成果的日常动作。

## 输出

归档路径、类别、是否执行 dry-run、资产清单、`tmpCleaned`、`deletedEphemeral`、操作 ID、体检清单和归档事实。`deletedEphemeral` 中 `type` 为 `symlink` 的条目只表示摘除了链接本身，其指向的目标内容保持不动；这类条目带 `target` 字段记录链接指向的路径。

另有五个如实记录归档事实的字段：

- `warnings`：本次归档中出现的缺失、顺延与忽略事实的说明数组；
- `readmePending`：Run README 或一级资产索引未完成的条目；完整时省略；
- `alreadyArchived`：Run 此前已归档，本次调用未重复移动目录；
- `ignoredExpectedVersion`：传入的 `expectedVersion` 与当前版本不一致时的两个版本号；
- `renamedFrom`：归档目标已存在、因此顺延编号时的原目标路径。

另有两个如实记录 patch 状态的字段：

- `unlandedPatches`：归档时仍未落地的 patch，每条含 `id`、`title` 与 `status`（`created`、`validated` 或 `reversed`）；未落地不阻塞归档，状态逐条写入 manifest；
- `driftedPatches`：已落地但后像已被后续修改覆盖的 patch ID 列表；只是体检事实，不改变落地状态，代价是该 patch 从此不能再回退。

## 内部规则

- 任何调用方都可以归档，不要求特定身份；
- 归档不需要先读版本号：省略 `expectedVersion` 时内核使用当前版本；
- Run 不再有中间关闭状态，归档直接将 `active` Run 迁移为 `archived` 并冻结进展报告；
- `dryRun=true` 只预览，不产生任何副作用：不刷新父级索引、不移动目录、不产生提交、不释放 worktree；
- 归档可逆：用 `research_resume_run` 拉起即可把目录移回工作区并换成本日期的新编号；
- 每次归档都会写入内核运行日志（`run.archived`），与管理台首页的内核日志同一条流；
- 归档是纯迁移：移动目录、生成清单、清理临时内容。归档不做交付、不产生提交，也不因交付冲突、验证失败或未提交而拒绝；
- 归档时若仍留着候选 worktree，内核先保存完整保全快照再释放，不留下无人清理的工作区；
- 归档不会替 Run 提交它在正式工作区里的散落改动：要让成果进入正式历史，由用户或 Agent 用原生 `git commit` 提交；
- 处置不再是阻塞项，由归档类别直接确定处置；
- 体检清单提示哪些事实还不齐，但不阻止归档；
- 未应用的 patch 不阻塞归档，其状态逐条写入 manifest 的 `patches`，并以 `unlandedPatches` 返回；
- 后像漂移的 patch 不阻塞归档，以 `driftedPatches` 返回；漂移只作为体检事实，不改变落地状态；
- 归档不设前置门禁：Run 自身 README 或 `## 一级资产` 不完整时仍然归档，缺失条目写入 `readmePending`、`warnings` 与 manifest；
- 归档前刷新父级索引；父级索引由内核维护，不因不完整而阻塞归档；
- 归档目标已存在时顺延编号（`<原名>-2`、`-3`…），不返回冲突；
- Run 已归档时返回现有归档结果并标记 `alreadyArchived`，不重复移动目录；
- 传入的 `expectedVersion` 与当前版本不一致时按当前版本归档，并记录 `ignoredExpectedVersion`；
- Run 进展报告缺失或归档期间并发变化时不阻塞归档，只在 `warnings` 中说明未冻结进展报告；
- Run 的 `tmp/` 内容自动删除（子项清空后连目录一起删除）；删除按 `lstat` 逐项处理：联接与符号链接只删链接本身，不进入其指向的目标；
- 生成 `manifest.json`，包含保留文件哈希、`deletedEphemeral` 清理清单、归档前的处置 `dispositionBefore`、每个 patch 的应用状态 `patches`、未落地清单 `unlandedPatches` 与漂移清单 `driftedPatches`；
- 修复 Run README 的一级资产区以登记 `manifest.json` 并移除已清理的 `tmp/` 链接；README 修复后的最终内容再次纳入 manifest，避免归档即漂移；
- 写入 `run_archive_operations` 操作日志，状态依次为 intent、moving、manifested、completed 或 failed；
- 移动到 `runs/archive/<category>/`；
- 数据库更新失败时尝试把目录移回。

## 限制

归档是文件移动和清理操作。建议先使用 `dryRun=true` 查看目标和清单。

## 错误

`RUN_NOT_FOUND`、`ARCHIVE_CONFLICT`（顺延 200 次后目标仍被占用）、`RUN_RELEASE_CONFLICT`。

归档不再返回 `README_REQUIRED`、`RUN_VERSION_CONFLICT` 与 `RUN_STATUS_CONFLICT`：这三类此前的前置检查现在都转为 `warnings`、`readmePending`、`ignoredExpectedVersion` 与 `alreadyArchived`。

`ARCHIVE_DELIVERY_BLOCKED` 已从内核删除：归档不再有交付阶段，因此也不存在交付失败导致拒绝归档的路径。
