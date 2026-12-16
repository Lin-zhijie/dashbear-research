# dashbear handoff in / out

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear handoff in --help` 核对选项。

记录和读取课题级工作交接。课题交接描述整个研究下一步由谁继续，不依附于某个 Run；单个 Run 的接续信息由任务进展报告承担。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `direction` | enum | 是 | `out` 创建课题交接；`in` 读取并可选认领。 |
| `topicId` | string | 是 | 交接所属课题。 |
| `summary` | string | `out` 必填 | 一句话说明课题当前交接目标。 |
| `state` | object | `out` 必填 | 课题当前阶段、完成项、决策、问题、失败路线、证据、产物、风险和下一步检查。 |
| `targetRole` | string | 否 | 目标 Agent 角色。 |
| `handoffId` | string | `in` 可选 | 省略时读取该课题最新交接。 |
| `claim` | boolean | 否 | `in` 默认 `true`；为真时原子认领。 |

## 输出

返回 `direction` 和 `handoff`。课题交接包含 `topicId`、`status`、`summary`、`state`、转出者、认领者、版本和时间。

## 行为

- `out` 创建状态为 `pending` 的不可变课题交接快照；
- 只有 active 课题可以创建新交接；
- `in` 未指定 `handoffId` 时读取该课题最新交接；
- `claim=true` 使用条件更新原子认领，重复读取自己的交班保持幂等；
- 已被其他调用方认领时返回 `HANDOFF_ALREADY_CLAIMED`；
- `claim=false` 只读，不改变状态。

## 边界

- 课题交接不修改课题或 Run 状态；
- 不自动派生子 Agent；
- 不代替课题元数据、Run 列表、经验查询或任务进展报告；
- 删除课题登记时，课题交接随课题元数据删除，工作区文件保持不变。
