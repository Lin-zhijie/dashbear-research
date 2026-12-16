# dashbear topic update

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear topic update --help` 核对选项。

## 用途

更新课题元数据。当前允许修改 `title`、`goal` 和 `preferences`。

不能修改 `workspaceRoot`、`status`、`owner` 或 `version`。更换工作区或归档课题需要未来独立接口。

## 输入

```json
{
  "topicId": "top_<uuid>",
  "expectedVersion": 1,
  "patch": {
    "title": "更新后的标题",
    "goal": "更新后的目标",
    "preferences": {
      "language": "en"
    }
  }
}
```

`patch` 至少包含一个字段。省略 `goal` 时保留原目标，传 `{"goal": ""}` 或纯空白字符串可清空目标。目标去除首尾空白后最多 4000 字符。

## 在 Codex 中调用

先读取：

```text
调用 research_get_topic，读取 topicId = top_...
```

再使用返回的 `topic.version`：

```text
dashbear topic update --topic-id T --expected-version 1 --input changes.json --json
```

## 输出

```json
{
  "traceId": "uuid",
  "topic": {
    "...": "更新后的 Topic 权威结构"
  }
}
```

更新成功后 `version` 加一。

## 内部流程

1. 校验输入；
2. 开启事务；
3. 读取已登记课题；
4. 检查 `status = active`；
5. 比较 `expectedVersion`；
6. 更新允许字段；
7. 版本加一；
8. 写入审计；
9. 提交并返回新 Topic。

## 并发语义

两个 Agent 同时读取版本 1 时，第一个更新成功后版本变为 2；第二个如果仍提交 1，会收到 `TOPIC_VERSION_CONFLICT`，必须重新读取后再决定是否修改。
