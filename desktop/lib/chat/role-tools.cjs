// 每条工作台连接只提供一个 Root。原生回调和会话命令共用角色与目录，模型参数不参与身份解析。
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const { tempDir } = require("../../../packages/user-data/index.cjs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const internal = require("./internal-tools.cjs");
const { fail } = internal;
const { getConfigSummary } = require("../config.cjs");
const { receiver } = require("./residents.cjs");
const { CREATE_TOPIC_TOOL, validateCreateTopicArgs } = require("./topic-creator.cjs");
const { assertInside, discoverPlugins, loadDiscoveredPlugin } = require("../../../shared/plugin-discovery.cjs");
const openPane = {
  name: "dashbear_open_pane",
  title: "在右栏打开",
  description: "仅在研究者要求打开或定位时，在当前会话右栏打开工作台链接。普通引用只给链接。回执仅表示请求已受理，不能据此判断页面已加载或内容已读。",
  inputSchema: {
    type: "object",
    properties: {
      href: {
        type: "string", minLength: 1, maxLength: 8192,
        description: "例如 dashbear://view/reports。具体材料原样传入 research_get_topic 返回的 link.href，仅支持 view、report、file、run、plugin。",
      },
    },
    required: ["href"],
    additionalProperties: false,
  },
};

// Keep the address intact. The renderer resolves the topic, plugin catalog and object.
function paneAddress(href) {
  if (typeof href !== "string" || href.length > openPane.inputSchema.properties.href.maxLength ||
      !/^dashbear:\/\/(?:view|report|file|run|plugin)\/[^/?#]/.test(href) || /\s|\\/.test(href)) return false;
  try {
    return !/[\u0000-\u001f\u007f-\u009f]/.test(decodeURIComponent(href));
  } catch {
    return false;
  }
}

const proposal = {
  name: "dashbear_propose_expert",
  description:
    "派发一名独立执行者子会话到后台异步执行任务（默认自动直启，返回 sessionId 后可一句话报备并立刻结束本轮；完成后宿主会自动回报唤醒你核验；若研究者关闭了自动直启则提交确认卡）。专业的事必须交给专业角色：先对照「可委派角色目录」按任务领域选用对应的专业 roleId（只有对应专业角色才挂载该域插件工具与引导），general 仅用于无专业角色覆盖的通用代码/实验/综合整理，严禁乱派。支持双轴派工：代码/跨产物任务关联通用 Run（runId），单产物精修/精读/采编直接关联产物工作区（artifactRef / artifactRefs），亦可双轴并挂。",
  inputSchema: {
    type: "object",
    properties: {
      roleId: {
        type: "string",
        description:
          "当前可委派角色目录中的稳定专业 ID（凡属专业领域任务必须选对应专业角色以获得该域插件工具与引导）；仅无对应专业角色覆盖的通用代码/实验/综合整理才选 general，严禁图省事乱派 general 或错配角色",
      },
      title: { type: "string", description: "简短清晰的子会话标题（选填，便于任务看板识别）" },
      task: { type: "string", description: "交付目标、材料要求与验收标准。" },
      runId: { type: "string", description: "可选：已准备好的本课题通用 Run ID" },
      artifactRef: {
        type: "string",
        description:
          "可选：目标产物工作区引用，格式为 dashbear://plugin/<插件>/<类型>/<标识> 或 <插件>:<类型>:<标识>（单产物任务优先传入）",
      },
      artifactRefs: {
        type: "array",
        maxItems: 6,
        items: { type: "string" },
        description: "可选：多个关联产物工作区引用（最多 6 项）",
      },
      inputs: {
        type: "array",
        maxItems: 12,
        items: { type: "string" },
        description: "关联任务中需重点查看的文件，路径相对于该任务的 artifacts/。需同时指定 runId。",
      },
      tier: {
        type: "string",
        enum: ["flagship", "balanced", "fast"],
        description: "模型档位偏好（选填：flagship=复杂攻坚，balanced=常规交付，fast=快速核查/梳理）",
      },
      provider: {
        type: "string",
        enum: ["codex", "claude", "agy", "mcode", "dsh", "opencode"],
        description: "可选：按调度策略显式指定执行助手（如 codex / claude / agy / mcode / opencode / dsh）",
      },
      model: {
        type: "string",
        description: "可选：按调度策略显式指定模型 ID（留空使用对应助手/角色默认模型）",
      },
      effort: {
        type: "string",
        description: "可选：推理强度（如 low / medium / high / xhigh）",
      },
      idempotencyKey: {
        type: "string",
        description: "可选：跨轮派工幂等键（1-160 字符）。相同键若已有运行中或刚完工的子会话，将直接复用而不重复创建覆写",
      },
    },
    required: ["roleId", "task"],
    additionalProperties: false,
  },
};
const askUser = {
  name: "dashbear_ask_user",
  description:
    "向研究者推送一张「待用户决策」选项卡片，同步在侧边任务栏与课题页签提示。用于需要研究者拍板方向、做关键取舍或补充外部条件时；推送后可简短收尾并结束本轮，等待研究者点选或直接输入回复。",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "简短事项标题（1–60 字，显示在侧边任务栏与课题提示中）" },
      question: { type: "string", description: "需要研究者明确拍板的问题（1–280 字）" },
      context: { type: "string", description: "可选：简短背景或取舍依据（≤400 字）" },
      options: {
        type: "array",
        maxItems: 6,
        description: "可选：1–6 个建议选项，研究者可一键点选，也可自由输入意见",
        items: {
          type: "object",
          properties: {
            label: { type: "string", description: "选项标题（1–80 字）" },
            description: { type: "string", description: "可选：简短说明或后果（≤200 字）" },
            recommended: { type: "boolean", description: "可选：是否为推荐选项" },
          },
          required: ["label"],
          additionalProperties: false,
        },
      },
    },
    required: ["title", "question"],
    additionalProperties: false,
  },
};
const reviewApproval = {
  name: "dashbear_review_worker_approval",
  description:
    "代审你派出的子会话操作确认请求（当收到【子会话审批请求】时调用）。核对命令是否符合任务目标与安全边界：合规且非不可逆高危破坏时 decision=\"allow\" 放行；明显越界时 decision=\"deny\" 拒绝；涉及高危不可逆操作不要调用本工具，直接向研究者说明风险请其拍板。",
  inputSchema: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "子会话 sessionId" },
      requestId: { type: "string", description: "审批请求 requestId" },
      decision: { type: "string", enum: ["allow", "deny"], description: "放行 allow 或拒绝 deny" },
      reason: { type: "string", description: "简明审查理由（记录在子会话审计日志中）" },
    },
    required: ["sessionId", "requestId", "decision", "reason"],
    additionalProperties: false,
  },
};
const answerQuestion = {
  name: "dashbear_answer_worker_question",
  description: "回答你派出的执行者发来的【子会话提问】。只回答任务范围内的工作问题，每题按原 ID 提交答案，选项需原样返回。涉及授权、凭据或研究者取舍时不要推断，先请研究者决定。",
  inputSchema: {
    type: "object",
    properties: {
      sessionId: { type: "string" },
      requestId: { type: "string" },
      answers: {
        type: "array", minItems: 1, maxItems: 32,
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            values: { type: "array", minItems: 1, items: { type: "string" } },
          },
          required: ["id", "values"],
          additionalProperties: false,
        },
      },
    },
    required: ["sessionId", "requestId", "answers"],
    additionalProperties: false,
  },
};
const steerWorker = {
  name: "dashbear_steer_worker",
  description:
    "管理你派出的子会话生命周期：续派后续任务、实时插话/打断，或一键归档旧/中断子会话并自动清理其积压回报。目标空闲时传 message 直接唤醒续派（完整保留上下文与 KV 缓存，可顺带切换 runId / artifactRef）；目标运行中默认 mode=\"steer\" 优先原生轮内插话（不支持时自动打断重发），mode=\"interrupt\" 强制打断重发，mode=\"queue\" 排入末尾；传 mode=\"archive\" 可归档指定 sessionId / sessionIds 或按 scope（failed=全部出错/中断、settled=全部已完成、idle=全部空闲）批量收纳旧派工并自动清掉它们在回报队列里的过期坏回报。",
  inputSchema: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "目标子会话 sessionId（steer/interrupt/queue 必填；archive 时可单选，或改用 sessionIds / scope 批量归档）" },
      sessionIds: {
        type: "array",
        maxItems: 32,
        items: { type: "string" },
        description: "可选：仅 mode=\"archive\" 时使用，批量归档多条由你派发的子会话 ID",
      },
      scope: {
        type: "string",
        enum: ["failed", "settled", "idle"],
        description: "可选：仅 mode=\"archive\" 且未指定 sessionId/sessionIds 时使用；failed=全部出错/中断派工（默认）、settled=全部已完成派工、idle=全部空闲派工",
      },
      message: { type: "string", description: "要传达的续派任务要求、补充指令或纠偏内容（1–8000 字符；mode=\"archive\" 时可省略）" },
      mode: {
        type: "string",
        enum: ["steer", "interrupt", "queue", "archive"],
        description: "可选：steer（默认，优先轮内插话、不支持时自动打断重发）、interrupt（强制打断重发）、queue（排到当前轮末尾）、archive（收回并归档旧派工，同时清除其积压在回报队列中的旧回报）。",
      },
      runId: {
        type: "string",
        description: "可选：续派空闲子会话时，顺带关联并切换为当前落点的本课题通用 Run ID",
      },
      artifactRef: {
        type: "string",
        description: "可选：续派空闲子会话时，顺带关联并切换为当前落点的产物工作区引用",
      },
      artifactRefs: {
        type: "array",
        maxItems: 6,
        items: { type: "string" },
        description: "可选：续派空闲子会话时，顺带关联的多个产物工作区引用（最多 6 项）",
      },
    },
    additionalProperties: false,
  },
};
const collaboration = {
  name: "dashbear_collaborate",
  description:
    "跨会话查找与页面协作：action=\"lookup\" 查找本课题最近未归档的子会话清单（返回 targetId/sessionId、角色、运行状态 status、是否归当前会话管辖 ownedByMe、上下文占用率 contextUsageRatio 与关联 Run/产物，供判断复用原执行者或协作）；action=\"consult\"（私询单个事实）与 action=\"invite\"（邀请对方接话）仅在页面讨论中可用，且须研究者确认后才会发出。",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["lookup", "consult", "invite"] },
      targetId: { type: "string", description: "咨询或邀请时使用 lookup 返回的目标 ID" },
      question: { type: "string", description: "仅本次咨询的问题或邀请所需的公开说明，不能包含其他会话的私有内容" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

async function collaborate(s, args) {
  const { action, targetId, question } = args || {};
  const validText = (text, limit) =>
    typeof text === "string" && text.trim() && text.length <= limit && !text.includes("\0");
  if (!["lookup", "consult", "invite"].includes(action) ||
      Object.keys(args).some((key) => !Object.hasOwn(collaboration.inputSchema.properties, key)) ||
      (action === "lookup" ? targetId !== undefined || question !== undefined : !validText(targetId, 160)) ||
      ((action === "consult" || question !== undefined) && !validText(question, 4000)))
    return fail("请用 lookup 查找，再用返回的目标 ID 咨询或邀请。");
  try {
    const result = await s.onPageCollaboration({ action, targetId, question });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch {
    return fail("当前轮次或讨论不可用。请先核对原处的回执，勿重复发起。");
  }
}
// A session has a single dispatcher. Native tools and local
// commands use the exact same role checks and return the same receipts.
async function definitions(s, binding, signal) {
  if (s.guidance?.id === "topic-creator") {
    return s.onCreateTopic ? [CREATE_TOPIC_TOOL] : [];
  }
  const tools = await internal.catalog(binding, signal);
  if (typeof s.onOpenPane === "function") tools.push(openPane);
  tools.push(...collaborationTools(s));
  if (binding.expert) tools.push(...binding.expert.list());
  return tools;
}

// No session means the configured role preview. Actual connections require their callbacks.
function collaborationTools(s = {
  role: "home", onProposeExpert: true, onAskUser: true, onReviewWorkerApproval: true,
  onAnswerWorkerQuestion: true, onSteerWorker: true, onPageCollaboration: true,
}) {
  const tools = [];
  if (receiver(s) && s.onProposeExpert) tools.push(proposal);
  if (receiver(s) && s.onAskUser) tools.push(askUser);
  if (receiver(s) && s.onReviewWorkerApproval) tools.push(reviewApproval);
  if (receiver(s) && s.onAnswerWorkerQuestion) tools.push(answerQuestion);
  if (receiver(s) && s.onSteerWorker) tools.push(steerWorker);
  if (receiver(s) && s.onPageCollaboration) tools.push(collaboration);
  return tools;
}

async function dispatch(s, binding, params, signal) {
  const args = params.arguments ?? {};
  if (!args || typeof args !== "object" || Array.isArray(args)) return fail("工具参数应为对象。");
  if (s.guidance?.id === "topic-creator") {
    if (params.name !== CREATE_TOPIC_TOOL.name || !s.onCreateTopic) return fail("登记课题前只可使用建课题工具。");
    let validated;
    try {
      validated = validateCreateTopicArgs(args);
    } catch (err) {
      return fail(err?.message || "创建课题参数无效。");
    }
    try {
      const receipt = await s.onCreateTopic(validated);
      const t = receipt.topic;
      if (receipt.promoted) {
        return {
          content: [
            {
              type: "text",
              text:
                `课题「${t.title}」（topicId: ${t.id}，工作区：${t.workspaceRoot}）已创建并登记成功！` +
                (receipt.createdDirectory ? "已自动新建课题文件夹。" : "") +
                (receipt.createdReadme ? "已写入初始 README.md。" : "") +
                "当前对话已自动升级为该课题的唯一课题 Bot（主聊天）。若本轮研究者上传了本机附件，请顺手将其拷贝归入课题合适子目录并保留清晰文件名，随后简明汇报课题名称、目录、研究目标与落盘结果。",
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text:
              `目标目录 ${t.workspaceRoot} 已登记为现有课题「${t.title}」（topicId: ${t.id}），已完整保留该课题原有的主聊天历史，未做覆盖。请告知研究者可以直接点击进入原课题，或选择其他目录/子目录新建。`,
          },
        ],
      };
    } catch (err) {
      return fail(err?.message || "创建课题失败，请核对目标目录与权限后重试。");
    }
  }
  if (params.name === openPane.name) {
    if (typeof s.onOpenPane !== "function") return fail("当前会话无法打开右栏。");
    if (Object.keys(args).length !== 1 || !Object.hasOwn(args, "href") || !paneAddress(args.href))
      return fail("仅接受 href，请传入右栏工作台链接，例如 dashbear://view/reports。");
    try {
      const text = await s.onOpenPane(args.href, signal);
      return { content: [{ type: "text", text }] };
    } catch (error) {
      return fail(error?.message || "右栏未确认打开请求，请提供可点击的链接。");
    }
  }
  if (params.name === collaboration.name && receiver(s) && s.onPageCollaboration) return collaborate(s, args);
  if (params.name === askUser.name && receiver(s) && s.onAskUser) {
    const { title, question, context, options } = params.arguments || {};
    if (Object.keys(params.arguments || {}).some((key) => !Object.hasOwn(askUser.inputSchema.properties, key))) {
      return fail("dashbear_ask_user 仅支持 title、question、context、options 字段。");
    }
    if (typeof title !== "string" || !title.trim() || title.trim().length > 60) {
      return fail("请提供 1–60 字的简短事项标题 title。");
    }
    if (typeof question !== "string" || !question.trim() || question.trim().length > 280) {
      return fail("请提供 1–280 字的明确决策问题 question。");
    }
    if (context !== undefined && (typeof context !== "string" || context.length > 400)) {
      return fail("context 应为不超过 400 字的字符串。");
    }
    let normalizedOptions = [];
    if (options !== undefined) {
      if (!Array.isArray(options) || options.length > 6) {
        return fail("options 最多包含 6 个选项。");
      }
      for (let i = 0; i < options.length; i++) {
        const opt = options[i];
        if (!opt || typeof opt !== "object" || Array.isArray(opt)) {
          return fail("每个选项必须是对象。");
        }
        if (typeof opt.label !== "string" || !opt.label.trim() || opt.label.trim().length > 80) {
          return fail("每个选项必须提供 1–80 字的 label。");
        }
        if (opt.description !== undefined && (typeof opt.description !== "string" || opt.description.length > 200)) {
          return fail("选项 description 不得超过 200 字。");
        }
        normalizedOptions.push({
          id: "opt-" + (i + 1),
          label: opt.label.trim(),
          ...(opt.description && opt.description.trim() ? { description: opt.description.trim() } : {}),
          ...(opt.recommended === true ? { recommended: true } : {}),
        });
      }
    }
    try {
      const res = await s.onAskUser({
        title: title.trim(),
        question: question.trim(),
        ...(context && context.trim() ? { context: context.trim() } : {}),
        options: normalizedOptions,
      });
      return {
        content: [
          {
            type: "text",
            text: `已推送待决策卡片「${res.title}」（decisionId: ${res.decisionId}）。可简短收尾并结束本轮，等待研究者选择或回复。`,
          },
        ],
      };
    } catch (err) {
      return fail(err?.message || "推送待决策卡片失败，请稍后重试。");
    }
  }
  if (params.name === answerQuestion.name && receiver(s) && s.onAnswerWorkerQuestion) {
    if (Object.keys(args).some((key) => !Object.hasOwn(answerQuestion.inputSchema.properties, key)))
      return fail("只接受 sessionId、requestId 和 answers。");
    try {
      const res = await s.onAnswerWorkerQuestion(args);
      return { content: [{ type: "text", text: res.alreadySettled ? "该提问已结束。" : "答案已交回执行者。" }] };
    } catch (err) {
      return fail(err?.message || "无法回复子会话。");
    }
  }
  if (params.name === reviewApproval.name && receiver(s) && s.onReviewWorkerApproval) {
    const { sessionId, requestId, decision, reason } = params.arguments || {};
    if (
      typeof sessionId !== "string" ||
      !sessionId.trim() ||
      typeof requestId !== "string" ||
      !requestId.trim() ||
      !["allow", "deny"].includes(decision) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 500 ||
      Object.keys(params.arguments).some((key) => !Object.hasOwn(reviewApproval.inputSchema.properties, key))
    ) {
      return fail("请提供有效的 sessionId、requestId、decision（allow/deny）与审查理由。");
    }
    try {
      const res = await s.onReviewWorkerApproval({
        sessionId: sessionId.trim(),
        requestId: requestId.trim(),
        decision,
        reason: reason.trim(),
      });
      if (res?.alreadySettled) {
        return { content: [{ type: "text", text: `子会话「${res.title}」的该条审批请求已处理完毕，无需重复操作。` }] };
      }
      return {
        content: [
          {
            type: "text",
            text: `已对子会话「${res.title}」执行代审（${decision === "allow" ? "放行" : "拒绝"}），子会话已继续推进。`,
          },
        ],
      };
    } catch (err) {
      return fail(err?.message || "无法代审该子会话请求，请核对归属与状态。");
    }
  }
  if (params.name === steerWorker.name && receiver(s) && s.onSteerWorker) {
    const { sessionId, sessionIds, scope, message, mode, runId, artifactRef, artifactRefs } = params.arguments || {};
    const validOptStr = (v, max = 1024) =>
      v === undefined || (typeof v === "string" && !!v.trim() && v.length <= max && !/[\0\r\n]/.test(v));
    if (Object.keys(params.arguments).some((key) => !Object.hasOwn(steerWorker.inputSchema.properties, key))) {
      return fail("dashbear_steer_worker 仅支持声明的参数字段。");
    }
    if (mode === "archive") {
      if (
        !validOptStr(sessionId, 160) ||
        (sessionIds !== undefined &&
          (!Array.isArray(sessionIds) ||
            sessionIds.length > 32 ||
            sessionIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 160 || /[\0\r\n]/.test(id)))) ||
        (scope !== undefined && !["failed", "settled", "idle"].includes(scope)) ||
        runId !== undefined ||
        artifactRef !== undefined ||
        artifactRefs !== undefined
      ) {
        return fail("mode=\"archive\" 仅支持可选 sessionId、sessionIds（≤32）或 scope（failed / settled / idle）。");
      }
      try {
        const res = await s.onSteerWorker({
          mode: "archive",
          ...(sessionId ? { sessionId: sessionId.trim() } : {}),
          ...(Array.isArray(sessionIds) ? { sessionIds: sessionIds.map((id) => id.trim()) } : {}),
          ...(scope ? { scope } : {}),
        });
        const count = res?.archived?.length || 0;
        const purged = res?.purgedReports || 0;
        const names = (res?.archived || []).map((x) => `「${x.title}」`).join("、");
        const skipNote = res?.skipped?.length ? `；另有 ${res.skipped.length} 条因仍在运行或有待发队列未归档` : "";
        const purgeNote = purged > 0 ? `，并已自动清理 ${purged} 条积压的旧回报` : "";
        return {
          content: [
            {
              type: "text",
              text:
                count > 0
                  ? `已归档 ${count} 条旧派工子会话（${names}）${purgeNote}${skipNote}。`
                  : `当前没有符合条件的未归档子会话${purgeNote}${skipNote}。`,
            },
          ],
        };
      } catch (err) {
        return fail(err?.message || "无法归档目标子会话，请核对归属与状态。");
      }
    }
    if (
      typeof sessionId !== "string" ||
      !sessionId.trim() ||
      sessionIds !== undefined ||
      scope !== undefined ||
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 8000 ||
      message.includes("\0") ||
      (mode !== undefined && !["steer", "interrupt", "queue"].includes(mode)) ||
      (runId !== undefined && (typeof runId !== "string" || !runId.trim())) ||
      !validOptStr(artifactRef, 1024) ||
      (artifactRefs !== undefined &&
        (!Array.isArray(artifactRefs) ||
          artifactRefs.length > 6 ||
          artifactRefs.some((item) => typeof item !== "string" || !item.trim() || item.length > 1024 || /[\0\r\n]/.test(item))))
    ) {
      return fail("请提供有效的 sessionId、非空 message（≤8000 字符），mode 仅支持 steer / interrupt / queue / archive，可选 runId / artifactRef / artifactRefs 需格式有效。");
    }
    const combinedArtifactRefs = [
      ...(artifactRef ? [artifactRef.trim()] : []),
      ...(Array.isArray(artifactRefs) ? artifactRefs.map((item) => item.trim()) : []),
    ];
    try {
      const res = await s.onSteerWorker({
        sessionId: sessionId.trim(),
        message: message.trim(),
        mode: mode || "steer",
        ...(runId !== undefined ? { runId: runId.trim() } : {}),
        ...(combinedArtifactRefs.length ? { artifactRefs: combinedArtifactRefs } : {}),
      });
      const labels = {
        steered: "已实时轮内插话（未打断当前进度）",
        interrupted: "已打断当前轮并立即投递新指令",
        queued: "已排入当前轮末尾，完成后自动执行",
        sent: "目标子会话当前空闲，已直接续派唤醒（保留原上下文，完成后将自动回报）",
      };
      return {
        content: [
          {
            type: "text",
            text: `已向子会话「${res.title}」传达指令：${labels[res.delivery] || res.delivery}。`,
          },
        ],
      };
    } catch (err) {
      return fail(err?.message || "无法向目标子会话发送实时指令，请核对归属与状态。");
    }
  }
  if (params.name === proposal.name && receiver(s) && s.onProposeExpert) {
    const {
      roleId,
      title,
      task,
      runId,
      artifactRef,
      artifactRefs,
      inputs,
      tier,
      provider,
      model,
      effort,
      idempotencyKey,
    } = params.arguments || {};
    const validOptStr = (v, max = 160) =>
      v === undefined || (typeof v === "string" && !!v.trim() && v.length <= max && !/[\0\r\n]/.test(v));
    if (
      typeof roleId !== "string" ||
      typeof task !== "string" ||
      !roleId.trim() ||
      !task.trim() ||
      !validOptStr(title, 160) ||
      !validOptStr(artifactRef, 1024) ||
      (artifactRefs !== undefined &&
        (!Array.isArray(artifactRefs) ||
          artifactRefs.length > 6 ||
          artifactRefs.some((item) => typeof item !== "string" || !item.trim() || item.length > 1024 || /[\0\r\n]/.test(item)))) ||
      (tier !== undefined && !["flagship", "balanced", "fast"].includes(tier)) ||
      (provider !== undefined && !["codex", "claude", "agy", "mcode", "dsh", "opencode"].includes(provider)) ||
      !validOptStr(model, 256) ||
      !validOptStr(effort, 64) ||
      !validOptStr(idempotencyKey, 160) ||
      Object.keys(params.arguments).some((key) => !Object.hasOwn(proposal.inputSchema.properties, key))
    )
      return fail("请指定目录中的专家 ID 和具体任务。");
    if (
      (runId !== undefined && (typeof runId !== "string" || !runId.trim())) ||
      (inputs !== undefined &&
        (!Array.isArray(inputs) ||
          inputs.length > 12 ||
          (inputs.length && !runId) ||
          inputs.some(
            (file) =>
              typeof file !== "string" ||
              !file.trim() ||
              /[:\0]/.test(file) ||
              file.split(/[\\/]/).some((part) => !part || part === "." || part === ".."),
          )))
    )
      return fail("请指定已准备的任务，资料最多 12 项并使用任务成果目录内的相对文件名。");
    const combinedArtifactRefs = [
      ...(artifactRef ? [artifactRef.trim()] : []),
      ...(Array.isArray(artifactRefs) ? artifactRefs.map((item) => item.trim()) : []),
    ];
    try {
      const receipt = await s.onProposeExpert({
        roleId,
        title,
        task,
        runId,
        ...(combinedArtifactRefs.length ? { artifactRefs: combinedArtifactRefs } : {}),
        inputs,
        tier,
        provider,
        model,
        effort,
        ...(idempotencyKey ? { idempotencyKey: idempotencyKey.trim() } : {}),
      });
      if (receipt?.dispatched) {
        const d = receipt.dispatched;
        const routeNote = d.routeLabel || `${d.provider}/${d.model}`;
        const scopeBits = [
          d.runId ? `通用任务: ${d.runId}` : "",
          d.artifactLabel ? `产物工作区: ${d.artifactLabel}` : "",
        ]
          .filter(Boolean)
          .join("，");
        if (receipt.reused || d.reused) {
          return {
            content: [
              {
                type: "text",
                text:
                  `检测到同目标子会话「${d.title}」（sessionId: ${d.sessionId}，角色: ${d.roleName}，当前状态: ${d.workerState || d.status || "running"}${scopeBits ? `，${scopeBits}` : ""}），已直接复用防重（${d.reusedReason || "幂等防重"}），未重复创建新会话，避免并发覆写。如需补充要求或唤醒，请改用 dashbear_steer_worker。`,
              },
            ],
          };
        }
        return {
          content: [
            {
              type: "text",
              text:
                `已创建独立执行子会话「${d.title}」（sessionId: ${d.sessionId}，角色: ${d.roleName}，线路: ${routeNote}${scopeBits ? `，${scopeBits}` : ""}），正在后台异步启动推进（如启动异常将自动回报）。` +
                (d.fallbackReason ? `（注：${d.fallbackReason}）` : "") +
                "首次派工简短交代分工，续派只记录进展。请立刻结束本轮，等待宿主交接结果，收齐后统一汇报。",
            },
          ],
        };
      }
      return { content: [{ type: "text", text: "已提交委派建议，等待用户确认，执行者尚未接单。" }] };
    } catch (err) {
      return fail(err?.message || "无法提交委派建议，请检查专家是否可用、产物工作区是否有效以及当前轮次是否仍有效。");
    }
  }
  if (/^research_\w+$/.test(params.name))
    return internal.invoke(s, binding, params.name, args, signal);
  if (binding.expert && !/^dashbear_/.test(params.name))
    return binding.expert.invoke(params.name, args, signal, s.permission === "readOnly");
  return fail("当前会话没有此工具。");
}

const loaded = new Map();
function clearLoadedPlugins() {
  loaded.clear();
}
async function expertBinding(s) {
  const { id, pluginRoot, pluginVersion, entry, topicRoot, residentRoot, taskId, libraryMode, libraryFolder } = s.guidance;
  const unavailable = "专家已停用或版本有变，请重新核对插件和会话。";
  const workspaceRoot = fs.realpathSync(s.cwd);
  if (!path.isAbsolute(s.cwd) || path.relative(workspaceRoot, s.cwd)) throw Error("专家工作目录已变化。");
  let signature;
  async function verify() {
    const { plugins } = await getConfigSummary();
    const descriptor = discoverPlugins({ pluginPaths: plugins.paths }).plugins.find(
      (p) => p.manifest.id === id,
    );
    if (
      !descriptor?.entryExists ||
      !descriptor.manifest.expert ||
      descriptor.manifest.version !== pluginVersion ||
      !pluginRoot ||
      path.relative(pluginRoot, descriptor.pluginDir) ||
      (entry && entry !== descriptor.manifest.entry) ||
      (plugins.enabled && !plugins.enabled.includes(id)) ||
      path.relative(fs.realpathSync(s.cwd), workspaceRoot)
    )
      throw Error(unavailable);
    const root = fs.realpathSync(descriptor.pluginDir);
    assertInside(root, fs.realpathSync(descriptor.manifestPath));
    const file = assertInside(root, fs.realpathSync(descriptor.entryPath));
    const stamp = JSON.stringify([descriptor.manifest, file, fs.statSync(file).mtimeMs]);
    if ((signature && signature !== stamp) || (loaded.has(file) && loaded.get(file) !== stamp))
      throw Error("插件入口或清单已更新，请重启工作台后重新核对。");
    signature = stamp;
    return descriptor;
  }
  const descriptor = await verify();
  const plugin = await loadDiscoveredPlugin(descriptor);
  if (plugin.manifest.id !== id || plugin.manifest.version !== pluginVersion || !plugin.registerExpertTools)
    throw Error("插件未提供当前版本的专家工具。");
  loaded.set(fs.realpathSync(descriptor.entryPath), signature);
  const scope = Object.freeze({
    workspaceRoot,
    topicRoot,
    residentRoot,
    artifactRoots: Object.freeze((s.guidance.artifacts || []).map((a) => a.directoryPath).filter(Boolean)),
    taskId,
    libraryMode,
    libraryFolder,
  });
  return { verify, descriptor, expert: internal.expertOperations(plugin, descriptor, scope) };
}

// 以插件现有的 npm bin 映射为准，避免命中 PATH 上旧版全局 CLI。
// 私有包装仅对本次子进程有效，不安装命令、不修改用户配置。
function expertCommand(descriptor) {
  const name = descriptor?.manifest.cli?.executable;
  if (!name || name !== "dashbear-" + descriptor.manifest.id) return;
  const root = fs.realpathSync(descriptor.pluginDir);
  const manifest = path.join(root, "package.json");
  if (!fs.existsSync(manifest)) return;
  const pkg = JSON.parse(fs.readFileSync(assertInside(root, fs.realpathSync(manifest)), "utf8"));
  const bin = pkg.bin?.[name];
  if (typeof bin !== "string") return;
  const file = assertInside(root, fs.realpathSync(assertInside(root, path.resolve(root, bin))));
  return command(name, file, "EXPERT");
}

function command(name, file, prefix) {
  const windows = process.platform === "win32";
  const dir = fs.mkdtempSync(path.join(tempDir(), "dashbear-cli-"));
  const wrapper = path.join(dir, name + (windows ? ".cmd" : ""));
  const script = windows
    ? '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%DASHBEAR_EXPERT_NODE%" "%DASHBEAR_EXPERT_CLI%" %*\r\n'
    : '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "$DASHBEAR_EXPERT_NODE" "$DASHBEAR_EXPERT_CLI" "$@"\n';
  try {
    fs.writeFileSync(wrapper, script.replaceAll("DASHBEAR_EXPERT_", "DASHBEAR_" + prefix + "_"), {
      mode: 0o700, flag: "wx",
    });
  } catch (error) {
    fs.rmdirSync(dir);
    throw error;
  }
  return {
    configure(env) {
      const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
      env[key] = [dir, env[key]].filter(Boolean).join(path.delimiter);
      env["DASHBEAR_" + prefix + "_CLI"] = file;
      env["DASHBEAR_" + prefix + "_NODE"] = process.execPath;
    },
    close() {
      try {
        fs.unlinkSync(wrapper);
        fs.rmdirSync(dir);
      } catch {}
    },
  };
}

// One authenticated request per invocation, with no kernel credentials.
function serve(socket, api) {
  const controller = new AbortController();
  socket.once("close", () => controller.abort());
  let data = "";
  socket.setTimeout(5000, () => socket.destroy());
  socket.setEncoding("utf8");
  socket.on("data", function receive(chunk) {
    data += chunk;
    if (Buffer.byteLength(data) > 1_048_576) return socket.destroy();
    if (!data.includes("\n")) return;
    socket.off("data", receive);
    socket.setTimeout(0);
    let params;
    try { params = JSON.parse(data); } catch { return socket.destroy(); }
    api.request(params, controller.signal)
      .then(reply => socket.end(JSON.stringify(reply)))
      .catch(() => socket.destroy());
  });
}

async function pipe(api) {
  const key = randomUUID();
  const address =
    process.platform === "win32"
      ? "\\\\.\\pipe\\dashbear-" + randomUUID()
      : path.join(os.tmpdir(), "dashbear-" + randomUUID() + ".sock");
  const sockets = new Set();
  const listener = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    function authenticate() {
      const header = socket.read(key.length + 1);
      if (!header) return;
      socket.off("readable", authenticate);
      if (header.toString() !== key + "\n") return socket.destroy();
      socket.setTimeout(0);
      serve(socket, api);
      socket.resume();
    }
    socket.on("readable", authenticate);
  });
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(address, resolve);
  });
  let cli, core;
  try {
    cli = command("dashbear-tool", path.join(__dirname, "role-command.cjs"), "ROLE");
    const bundled = path.join(__dirname, "../../../dist/cli/dashbear.cjs");
    if (fs.existsSync(bundled)) core = command("dashbear", bundled, "CORE");
  } catch (error) {
    cli?.close();
    listener.close();
    throw error;
  }
  return {
    configure(env) {
      cli.configure(env);
      core?.configure(env);
      Object.assign(env, { DASHBEAR_ROLE_PIPE: address, DASHBEAR_ROLE_KEY: key });
    },
    close() {
      listener.close();
      for (const socket of sockets) socket.destroy();
      cli.close();
      core?.close();
    },
  };
}

async function roleTools(s, { localCommand = false } = {}) {
  if (s.discovery || !s.guidance) return;
  const binding = ["core", "general", "topic-creator"].includes(s.guidance.id) ? {} : await expertBinding(s);
  const cli = expertCommand(binding.descriptor);
  const lifetime = new AbortController();
  let transport, notified = false;
  const api = {
    configure(env) {
      cli?.configure(env);
      transport?.configure(env);
    },
    async request({ name, arguments: args, list, command }, signal) {
      const { turnId, generation } = s;
      const current = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
      await binding.verify?.();
      current.throwIfAborted();
      if (list === true) {
        const tools = await definitions(s, binding, AbortSignal.any([current, AbortSignal.timeout(5000)]));
        return { tools, ...(binding.coreUnavailable && { warning: binding.problem }) };
      }
      if (s.status === "idle" || s.generation !== generation || s.turnId !== turnId)
        return fail("无效请求");
      if (typeof command === "string") {
        if (s.guidance.id === "topic-creator") return { ok: false, error: "登记课题前只可使用建课题工具。" };
        return internal.command(command, args, s.permission === "readOnly", current);
      }
      if (typeof name !== "string") return fail("无效请求");
      return dispatch(s, binding, { name, arguments: args }, current);
    },
    async native() {
      const { tools } = await api.request({ list: true });
      if (binding.coreUnavailable) throw Error(binding.problem);
      return tools.map(({ name, description, title, inputSchema }) => ({
        type: "function", name, description: description || title || name, inputSchema,
      }));
    },
    async call(params, signal) {
      let result;
      try {
        if (params.namespace) throw Error("无效请求");
        result = await api.request({ name: params.tool, arguments: params.arguments }, signal);
      } catch {
        result = fail("工具不可用或调用已中断，请先核对原操作。");
      }
      signal?.throwIfAborted();
      lifetime.signal.throwIfAborted();
      const contentItems = [];
      for (const item of result.content ?? []) {
        if (item.type === "text") contentItems.push({ type: "inputText", text: item.text });
        if (item.type === "resource" && item.resource?.text) contentItems.push({ type: "inputText", text: item.resource.text });
        if (item.type === "image") contentItems.push({ type: "inputImage", imageUrl: "data:" + item.mimeType + ";base64," + item.data });
      }
      if (!contentItems.length && result.structuredContent)
        contentItems.push({ type: "inputText", text: JSON.stringify(result.structuredContent) });
      return { success: !result.isError, contentItems };
    },
    notify(emit) {
      if (!binding.coreUnavailable || notified) return;
      notified = true;
      emit({ type: "notice", text: "主干工具暂不可用，可继续讨论。请检查内核与工作台版本并重新连接。" });
    },
    close() {
      lifetime.abort();
      transport?.close();
      cli?.close();
    },
  };
  try {
    if (localCommand) transport = await pipe(api);
    return api;
  } catch (error) {
    api.close();
    throw error;
  }
}
module.exports = { roleTools, openPane, collaborationTools, collaboration, proposal, clearLoadedPlugins };
