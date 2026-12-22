# research_get_run_progress

读取一个 Run 的当前进展报告。每个 Run 创建时自动生成初始报告；未归档（`active`）Run 的进展由 Agent 持续更新，归档后冻结为最终报告。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | string | 是 | 要读取进展报告的 Run。 |

## 输出

返回 `progress`：

- `runId`、`topicId`；
- `claims`：当前在该 Run 上声明了负责范围的调用方列表（`id`、`callerId`、`callerKind`、`scope`、`claimedAt`）；
- `summary`：当前进展摘要；
- `completed`：已完成事项；
- `inProgress`：正在处理的事项；
- `nextSteps`：下一步；
- `decisions`：关键决策；
- `evidence`：证据路径和说明；
- `artifacts`：候选或已生成产物；
- `version`、更新者和更新时间。

## 从原引用找到可读文件

接手归档任务时，`progress.evidence` 和 `progress.artifacts` 仍是登记时的原文。另读顶层 `references` 的同名数组，按相同下标一一对应。只在 `status=available` 时使用 `currentPath` 打开本地文件。以下节选展示第 3 版报告随任务迁移后的返回值。

```json
{
  "progress": {
    "version": 3,
    "artifacts": [{"path":"runs/explore/A/artifacts/r.md"}],
    "evidence": [{"path":"tmp/pdfs/a.pdf"},{"path":"literature:K1"}]
  },
  "references": {
    "artifacts": [{"kind":"run","status":"available","relativePath":"artifacts/r.md","currentPath":"/work/runs/archive/adopted/A/artifacts/r.md"}],
    "evidence": [{"kind":"run","status":"cleaned","relativePath":"tmp/pdfs/a.pdf"},{"kind":"literature","status":"source"}]
  }
}
```

| 状态 | 可以据此判断什么 |
|---|---|
| `available` | 核查时能以只读方式打开普通文件。Run 的 `relativePath` 相对当前 Run，文献文件相对课题。 |
| `source` | 来源标识为文献条目、DOI 或 HTTP(S) URL，仅识别格式，未联网、未查库。 |
| `missing` | 归属明确，当前缺失。旧清单只记录删除某个目录时，不能断言其中具体文件曾被清理。 |
| `cleaned` | 当前缺失，同一操作的清单摘要匹配，且有该文件的删除记录，或归档前存在记录及所属目录的删除记录。大小写不同的直接子项须有清理前核实的 `cleanupPath`，旧档缺少对应证据时不猜测。 |
| `inaccessible` | 路径含联接、符号链接、非普通文件或读取失败。 |
| `unresolved` | 归属或格式无法确认，包括越界、其他 Run、缺少对应迁移记录的旧根。 |

`kind` 为 `run`、`literature`、`doi`、`url` 或 `unknown`。仅按同课题同 Run 的当前登记目录和对应完成迁移的原根映射，支持绝对路径、课题相对路径和标准 Run 子目录下的相对文件。进展的 `evidence[].path` 和 `artifacts[].path` 优先识别来源标识。单个文件名按字段完整值在当前 Run 根目录核实，可含空格或无扩展名，如 `实验 条件.md`、`LICENSE`。未命中的无扩展名裸名称保留 `unresolved`。摘要和备注不参与解析。不会按同名目录猜测或尝试打开历史位置。长期引用格式见[更新进展](research_update_run_progress.md)。

## 行为

- 返回指定 Run 的报告；
- 报告是当前快照，不替代 Run README、证据文件或最终产物；
- Run 被归档后进展报告冻结并仍可读取。解析不更改快照、版本或文件。显式拉起属于写操作，仍沿用恢复时的版本和路径更新规则。

现址只说明读取时的文件可用性，不能证明内容未变或结论已验证。
