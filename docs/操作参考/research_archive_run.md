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

预演、实迁回执及新生成的 manifest 都包含 `acceptanceHistory`，与[单条读取](../MCP接口/research_get_run.md)的登记事实一致。体检项 `acceptance` 只说明是否登记，缺失也能归档。仅补记时会注明不算预注册。已归档任务重复调用不改写原清单。

下列字段说明本次归档事实。

- `warnings`：本次归档中出现的缺失、顺延与忽略事实的说明数组；
- `readmePending`：主报告待复核条目，完整时省略。
- `reportingGuidance` 在预演与实迁中按需给出报告事实、提示与 `nextRead`。归入 `lessons` 时提醒说明否定或未采纳依据与适用边界，实迁写入 manifest。
- `alreadyArchived`：Run 此前已归档，本次调用未重复移动目录；
- `ignoredExpectedVersion`：传入的 `expectedVersion` 与当前版本不一致时的两个版本号；
- `renamedFrom`：归档目标已存在、因此顺延编号时的原目标路径。

另有两个如实记录 patch 状态的字段：

- `unlandedPatches`：归档时仍未落地的 patch，每条含 `id`、`title` 与 `status`（`created`、`validated` 或 `reversed`）；未落地不阻塞归档，状态逐条写入 manifest；
- `driftedPatches`：已落地但后像已被后续修改覆盖的 patch ID 列表；只是体检事实，不改变落地状态，代价是该 patch 从此不能再回退。

### 进展中的临时文件

在预演和实迁回执中检查可选的 `temporaryReferences`。例如 `items` 中的 `{"field":"evidence","index":0,"path":"tmp/web/page.html","relativePath":"tmp/web/page.html"}` 表示第一个证据文件在核查时可读，归档会清理它。按 `hint` 将必要证据另存至 `evidence/` 并更新引用，或登记文献键、DOI 或 URL。内核不阻止迁移，也不自动搬存缓存。普通目录中嵌套的 `tmp` 不在清理范围。

实迁重新核查并将观察记入清单，实际删除范围见 `deletedEphemeral`。若提示中的 `cleanupPath` 为 `tmp/file`，表示原引用（例如 `TMP/FILE`）经核实对应这个直接子项。清理范围不随引用变化。归档后通过 [research_get_run_progress](../MCP接口/research_get_run_progress.md) 的 `references` 找到仍可打开的材料。冻结报告保留登记时的原路径，不能把外部来源当作可用的本地文件。

### 相对链接迁移影响

使用 `dashbear run archive --run-id <runId> --category adopted --dry-run --json` 预演。实迁时去掉 `--dry-run`，内核重新计算目标目录和影响。预演不保留目录名，两次之间若文件或占用情况变化，以实迁回执为准。

可选的 `linkImpact` 出现在回执及实迁的 `manifest.json` 中。没有发现影响或未核查项时省略。已经归档的 Run 不重复推演。

| 字段 | 含义 |
|---|---|
| `incoming` | 课题根 `README.md`、其他已登记活跃 Run 文档中指向搬迁材料的相对链接。 |
| `outgoing` | 随 Run 搬迁的文档中，原写法将失效或指向另一份材料的链接。 |
| `unchecked` | 可选。无法读取或检查的课题相对路径，提示人工复核。 |

每条记录的 `source` 和 `sourceAfter` 分别是迁移前、后的课题相对文件名。`line` 是原文行号，从 1 开始。`originalTarget` 为解析到的原目标。`suggestedTarget` 相对于 `sourceAfter` 所在目录计算，保留查询串和片段。目录重名时使用顺延后的真实目标。以下节选展示同一 Run 的两种影响。

```json
{
  "linkImpact": {
    "incoming": [{
      "source": "README.md", "sourceAfter": "README.md", "line": 8,
      "originalTarget": "runs/change/demo/README.md#结果",
      "suggestedTarget": "runs/archive/adopted/demo/README.md#结果"
    }],
    "outgoing": [{
      "source": "runs/change/demo/README.md", "sourceAfter": "runs/archive/adopted/demo/README.md", "line": 12,
      "originalTarget": "../../../docs/method.md",
      "suggestedTarget": "../../../../docs/method.md"
    }]
  }
}
```

检查使用共享阅读器可识别的 Markdown 相对链接和图片，覆盖 Run 内 `.md`、`.markdown` 文档。不会遍历已归档兄弟、临时目录、历史清单或目录联接。原本缺失的目标和本次清除的临时文件不提供迁移建议。仅检查路径，不检查锚点内容。清单按迁移前所见生成，供人工核对，不会重写引用，也不会阻止归档。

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
- 归档不设前置门禁：Run 主报告有缺口时仍然归档，缺失条目写入 `readmePending`、`warnings` 与 manifest；
- 归档前刷新父级索引；父级索引由内核维护，不因不完整而阻塞归档；
- 归档目标已存在时顺延编号（`<原名>-2`、`-3`…），不返回冲突；
- Run 已归档时返回现有归档结果并标记 `alreadyArchived`，不重复移动目录；
- 传入的 `expectedVersion` 与当前版本不一致时按当前版本归档，并记录 `ignoredExpectedVersion`；
- Run 进展报告缺失或归档期间并发变化时不阻塞归档，只在 `warnings` 中说明未冻结进展报告；
- Run 的 `tmp/` 内容自动删除（子项清空后连目录一起删除）；删除按 `lstat` 逐项处理：联接与符号链接只删链接本身，不进入其指向的目标；
- 生成 `manifest.json`，包含保留文件哈希、`deletedEphemeral` 清理清单、归档前的处置 `dispositionBefore`、每个 patch 的应用状态 `patches`、未落地清单 `unlandedPatches` 与漂移清单 `driftedPatches`；
- 归档和恢复只刷新历史主报告里由 `dashbear-run-index:start` 与 `dashbear-run-index:end` 明确圈定的受管表格。同名标题不授权改写。归档清单按最终文件重新计算。
- 写入 `run_archive_operations` 操作日志，状态依次为 intent、moving、manifested、completed 或 failed；
- 移动到 `runs/archive/<category>/`；
- 数据库更新失败时尝试把目录移回。

## 限制

归档是文件移动和清理操作。建议先使用 `dryRun=true` 查看目标和清单。

## 错误

`RUN_NOT_FOUND`、`ARCHIVE_CONFLICT`（顺延 200 次后目标仍被占用）、`RUN_RELEASE_CONFLICT`。

归档不再返回 `README_REQUIRED`、`RUN_VERSION_CONFLICT` 与 `RUN_STATUS_CONFLICT`：这三类此前的前置检查现在都转为 `warnings`、`readmePending`、`ignoredExpectedVersion` 与 `alreadyArchived`。

`ARCHIVE_DELIVERY_BLOCKED` 已从内核删除：归档不再有交付阶段，因此也不存在交付失败导致拒绝归档的路径。
