# dashbear topic create

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear topic create --help` 核对选项。

## 用途

把一个现有工作区登记为一个正式科研课题。

这个操作做的是：

- 在内核数据库中创建 Topic 记录；
- 记录标题、目标、工作区真实路径、创建者和版本；
- 在工作区写入 `.dashbear/topic-auth.json` 课题授权记录；
- 立即执行一次工作区只读同步：自动发现并导入 `runs/` 下已存在的带合法 `run.json` 的任务，包括保留在旧位置的记录（不改写任何工作区文件）；
- 写入审计和幂等记录。

它不会：

- 自动创建文件夹；
- 初始化 Git；
- 移动或改写业务文件；
- 创建 Task、Evidence 或 Artifact。

## 先准备文件夹

`workspaceRoot` 必须是已经存在的绝对目录。建议为每个课题准备独立目录，不要直接使用覆盖多个不相关项目的宽泛目录。

```powershell
New-Item -ItemType Directory -Force -Path "D:\Research\my-topic"
```

可以选择任意位置的已有目录。其他已连接到同一内核的客户端可以直接打开该课题。

以下目录不能使用：

```text
my-topic                         # 相对路径
D:\Research\missing # 不存在
```

## 输入

```json
{
  "title": "我的研究课题",
  "goal": "验证科研内核的课题管理能力",
  "workspaceRoot": "D:\\Research\\my-topic",
  "preferences": {
    "language": "zh-CN",
    "defaultOutput": "markdown"
  },
  "idempotencyKey": "my-topic-create-001"
}
```

| 字段 | 必填 | 结构 |
|---|---|---|
| `title` | 否 | 0–120 字符；省略或留空时取工作区文件夹名 |
| `goal` | 否 | 0–4000 字符；省略或留空表示尚未写明 |
| `workspaceRoot` | 是 | 现有目录的绝对路径，1–2048 字符 |
| `preferences` | 否 | JSON object，默认 `{}` |
| `reuseExisting` | 否 | 传 `true` 可打开同一真实目录下已有的活跃课题。默认遇到重复登记时报冲突 |
| `idempotencyKey` | 是 | 8–200 字符，同一调用方和工具内唯一 |

`title` 与 `goal` 都可以省略或留空：名称留空时内核用工作区文件夹名兜底，目标留空时课题记录的 `goal` 为空字符串，之后可用 `research_update_topic` 补充。

`idempotencyKey` 可以用 UUID：

```powershell
[guid]::NewGuid().ToString()
```

同一次逻辑创建使用同一个键。重试时返回同一课题的当前版本。原课题已删除或目录已改绑时，旧键失效，请使用新键。

## CLI 示例

把输入对象保存为 topic.json，执行 `dashbear topic create --input topic.json --json`。

## 输出

```json
{
  "traceId": "uuid",
  "reused": false,
  "topic": {
    "id": "top_<uuid>",
    "title": "我的研究课题",
    "goal": "验证科研内核的课题管理能力",
    "workspaceRoot": "D:\\Research\\my-topic",
    "status": "active",
    "version": 1,
    "owner": {
      "id": "local-agent",
      "kind": "external-agent"
    },
    "preferences": {
      "language": "zh-CN",
      "defaultOutput": "markdown"
    },
    "createdAt": "ISO-8601",
    "updatedAt": "ISO-8601"
  }
}
```

创建后保存 `topic.id`、`topic.version` 和 `traceId`。

幂等重试和打开已有课题时，`reused` 为 `true`。内核保留已有标题、目标、偏好和版本，核对并按需补签工作区认证文件。需要清空目标时请显式调用 `dashbear topic update`。

## 内部流程

1. 校验输入；
2. 从 Bearer token 获取调用方；
3. 核对绝对路径和真实目录。
4. 开启 `BEGIN IMMEDIATE` 事务，检查幂等键和当前活跃绑定。
5. 新建或复用课题，为新请求写入审计与幂等记录。
6. 核对 `.dashbear/topic-auth.json`，对已撤销、旧 ID、路径不一致或损坏的记录重新签发。文件写入失败会回滚本次数据库变更。
7. 提交事务，返回课题。

## 常见错误

| 错误 | 原因 |
|---|---|
| `TOPIC_WORKSPACE_INVALID` | 不是绝对路径、目录不存在或不是目录 |
| `TOPIC_WORKSPACE_CONFLICT` | 同一目录已经绑定另一个 active 课题 |
| `IDEMPOTENCY_CONFLICT` | 同一幂等键被用于不同输入，或原绑定已失效 |
| `VALIDATION_ERROR` | 标题、目标或偏好结构无效 |
| `AUTH_REQUIRED` | Codex 未取得 Bearer token |
