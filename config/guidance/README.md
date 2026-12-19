# 内置科研经验种子目录

本目录存放 DashBear 主干的内置科研经验种子，由 `manifest.json` 统一驱动启动同步。

## 目录结构

| 路径 | 分类 | 用途 |
|---|---|---|
| [manifest.json](manifest.json) | 同步清单 | 声明内置分类、条目元数据、选读摘要、触发条件与 `workflowKey` 映射。 |
| [work-philosophy.md](work-philosophy.md) | `dashbear_usage` | DashBear 核心行动总纲（精简高频版，`bootstrap.philosophy` 的默认正文）。 |
| [usage/narrative-reporting.md](usage/narrative-reporting.md) | `dashbear_usage` | Run 自由叙事汇报指南（含 GOOD vs BAD 对照与反模式）。 |
| [usage/quality-standards.md](usage/quality-standards.md) | `dashbear_usage` | 产物解释质量与防敷衍标准（5 项硬自查 + 三版本对照）。 |
| [usage/patch-and-worktree.md](usage/patch-and-worktree.md) | `dashbear_usage` | Patch、H/B/F 基线、worktree 隔离、叠加/逆序回退与原生 Git 细则。 |
| [usage/lifecycle-and-handoff.md](usage/lifecycle-and-handoff.md) | `dashbear_usage` | Run 生命周期、队列治理、可逆归档、跨端同步与整课题交接细则。 |
| [workflows/research-resume.md](workflows/research-resume.md) | `workflow` | Playbook：接手续做与长期研究改向。 |
| [workflows/research-ideation.md](workflows/research-ideation.md) | `workflow` | Playbook：科研构思、想法核验与新颖性查重。 |
| [workflows/experiment-study.md](workflows/experiment-study.md) | `workflow` | Playbook：实验设计、对照消融与数据分析。 |
| [workflows/architecture-plan.md](workflows/architecture-plan.md) | `workflow` | Playbook：方案规划、路线对比与架构设计。 |
| [workflows/code-change.md](workflows/code-change.md) | `workflow` | Playbook：工程代码与配置正式改动交付。 |

## 两大内置主干分类

1. **`gcat_dashbear_usage`（`dashbear_usage` — DashBear 使用与产出规范，priority 110）**：领域无关，负责教 Agent 如何高效使用 DashBear 内核并把 Run 汇报与研究产物写扎实。
2. **`gcat_workflow`（`workflow` — 任务流程 Playbook，priority 105）**：面向具体任务场景的无状态软剧本，提供适用与例外、分步推进约束、工具/落盘位置及交付前自查 3 问。

## 同步与用户覆写语义

- 内核启动时读取 `manifest.json`，幂等创建缺失的内置分类，并同步各内置条目的出厂种子；
- 用户可在桌面端「科研经验」工作台自由编辑、停用/启用或覆写任意内置条目（覆写后标记为 `builtin-override`，后续启动不会覆盖用户的自定义版本），并支持随时与出厂版对比或一键恢复默认；
- Agent 对正式经验库保持只读，只能通过 `research_get_guidance` 按需检索与读取。
