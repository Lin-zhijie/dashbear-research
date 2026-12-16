/**
 * 第四层：改动分类与正式化路径的即时引导（创建 / 拉起 Run 时返回）。
 *
 * 内核不再维护路径权限分级：没有"哪些路径必须走 patch"的清单，
 * Run 类型、是否建 Run、是否建 worktree 都由 Agent 按改动本身判断。
 * 这里只把判断依据、默认路径（patch 优先）与小改动的省事走法递到手边，
 * 纯建议、不构成门禁，也不改变任何工具的可用性。
 */
export interface WorkflowGuidance {
  runTypeChoice: {
    hint: string;
    daily: string;
  };
  patchFirst: {
    hint: string;
    exceptions: string[];
  };
  lightPatch: {
    hint: string;
    createPatch: {
      tool: "research_create_patch";
      arguments: Record<string, unknown>;
    };
  };
  dailyReport: string;
}

export function buildWorkflowGuidance(
  run: { id: string; version: number; runType: string },
): WorkflowGuidance {
  return {
    runTypeChoice: {
      hint:
        "Run 类型由你判断，内核不按路径给权限或流程：改一句措辞、修一个测试断言、调一个参数、补一段文档这类小改动不要新建 Run——直接复用当天的 daily，把它记成那个 daily 的一个 patch。需要独立目标、验收与长期状态的改动建 change；比较路线、做实验、分析失败建 explore。",
      daily:
        "一个 daily 承载当天全部小改动：每个语义一个 patch，标题写清作用；同一 daily 里叠加很多 patch 是常规做法，不必为每个 patch 新建 Run。",
    },
    patchFirst: {
      hint:
        "所有修改优先走 patch：research_create_patch → research_validate_patch → research_apply_patch。patch 是改动可复核、可回退的依据，也是归档时唯一的正式证据；只有下一条列出的例外才直接改工作区。",
      exceptions: [
        "数据库迁移文件：执行后无法回退，直接改并在 Run 里写清影响与回滚方式",
        "依赖锁文件与构建产物：由工具生成，不手工进 patch",
        "大规模目录搬迁或数据重排：用 Git diff、搬迁清单与路径映射交付",
        "runs/**/tmp/** 等临时内容：随用随清，不作正式证据",
      ],
    },
    lightPatch: {
      hint:
        "小改动不必新建 worktree：直接在正式工作区改，再用 research_create_patch(source=\"official-dirty\") 以当前 HEAD（或显式 baseCommit）为基线生成 patch，校验后应用。只有需要干净基线隔离验证的较大改动，才用 research_prepare_run_workspace 建独享 worktree。",
      createPatch: {
        tool: "research_create_patch",
        arguments: {
          runId: run.id,
          expectedVersion: run.version,
          title: "<一句话说明这处改动>",
          source: "official-dirty",
          validateAfterCreate: true,
        },
      },
    },
    dailyReport:
      "daily 同样要写 README：新增 patch 时在「## 报告索引」补一行（patch 标题 + 一句作用），收口时写清这一天总共改了什么；不要让 daily 变成没有报告的 patch 堆。",
  };
}
