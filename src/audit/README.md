# 可观察性

| 资产 | 用途 |
|---|---|
| [trace.ts](trace.ts) | 每次工具调用的输入、输出、步骤、耗时和错误轨迹。 |
| [wire-trace.ts](wire-trace.ts) | MCP HTTP JSON-RPC 请求、响应、状态和耗时。 |
| [jsonl-retention.ts](jsonl-retention.ts) | 以跨进程短锁追加 JSONL，按需压缩为最近 100 条，并对 Windows 占用错误做有界重试。 |
