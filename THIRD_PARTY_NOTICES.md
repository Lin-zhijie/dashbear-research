# 桌面会话的第三方许可

本文件供维护者和分发者核对课题聊天模块借鉴的来源。DashBear Research 自身许可见 [LICENSE](LICENSE)。下列声明随相关代码分发，独立安装的 CLI、模型和 SDK 各自适用其发布许可。

## 可选的本地语音组件

语音输入使用 [X-ASR 中英模型](https://huggingface.co/GilgameshWind/X-ASR-zh-en) 和 [sherpa-onnx 的离线 int8 版本](https://k2-fsa.github.io/sherpa/onnx/x-asr/index.html)。Windows x64 运行库取自 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 2.0.4 的官方 npm 包，包含 [ONNX Runtime](https://github.com/microsoft/onnxruntime)。各文件在用户选择安装时从上游取得，主程序不捆绑这些二进制文件。版本、来源和摘要见[组件清单](desktop/lib/speech/package.cjs)。

## Orca

统一模型选择器参考了同一版本的 [AgentLaunchSetupPanel.tsx](https://github.com/stablyai/orca/blob/e6b40f5e8222837334f493b1cf0c1146a14f2a91/src/renderer/src/components/agent/AgentLaunchSetupPanel.tsx) 与 [AgentLaunchSetupFooter.tsx](https://github.com/stablyai/orca/blob/e6b40f5e8222837334f493b1cf0c1146a14f2a91/src/renderer/src/components/agent/AgentLaunchSetupFooter.tsx) 中的助手预览、模型搜索和推理强度交互。

课题 Bot 的角色说明和分工规则参考了 Orca 的 [bot-preamble.ts](https://github.com/stablyai/orca/blob/e6b40f5e8222837334f493b1cf0c1146a14f2a91/src/main/bots/bot-preamble.ts) 和 [bot-session-instructions.ts](https://github.com/stablyai/orca/blob/e6b40f5e8222837334f493b1cf0c1146a14f2a91/src/main/bots/bot-session-instructions.ts)。DashBear 通过当前客户端的原生工具委派和接收回报。

来源为 [stablyai/orca](https://github.com/stablyai/orca/tree/e6b40f5e8222837334f493b1cf0c1146a14f2a91)。`desktop/lib/chat/` 参考其 `src/main/native-chat/agent-session-wire/providers/`、`bots/bot-chat-session.ts`、`codex/structured/`、`claude/structured/`、`acp/` 和 `dsh/dsh-acp-launch-spec.ts` 的会话适配、令牌统计、提问与隔离探测逻辑。DashBear 使用独立的本机存储和 Electron 桥。

`desktop/renderer-src/views/sessions/` 参考同一版本 `src/renderer/src/components/bots/` 和 `native-chat/` 的会话排序、帧投影、命令过滤、messages/actions 与 rows、引用、分支来源、视口跟随及占用提示交互。逻辑按 DashBear 的本机消息契约重写，界面使用项目自有设计令牌。

```text
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Claude Agent SDK

`@anthropic-ai/claude-agent-sdk` 是独立的 npm 依赖。具体版本见 [package.json](package.json)，许可和使用条款见安装包中的 LICENSE.md 与 README.md。Orca 的 MIT 声明仅覆盖对应上游代码。
