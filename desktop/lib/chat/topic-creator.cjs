// AI 帮忙新建课题的暂存会话、专用工具与原子晋升为课题主 Bot 逻辑。
// 课题尚未登记前，会话驻留在 __topic_creator__:<draftId> 暂存作用域中；
// 一旦 dashbear_create_topic 成功，在 Journal 单事务内将同一会话原位重绑为新课题的 homeChatId，
// 并在当前轮次收尾后自动切至新课题目录与正式课题 Bot 系统前缀，完整保留对话历史与上下文。
const fs = require("node:fs");
const path = require("node:path");
const { clean, publicTool } = require("./tool-activity.cjs");

const CREATOR_TOPIC_PREFIX = "__topic_creator__:";
const MAX_SEED_CHARS = 10_000;
const MAX_MSG_CHARS = 2_400;

function isCreatorTopicId(topicId) {
  return (
    typeof topicId === "string" &&
    topicId.startsWith(CREATOR_TOPIC_PREFIX) &&
    topicId.length > CREATOR_TOPIC_PREFIX.length &&
    topicId.length <= 160 &&
    !/[\\/\0\r\n]/.test(topicId)
  );
}

function stagingDir(baseDir, draftTopicId) {
  const safeId = String(draftTopicId || "draft")
    .replace(CREATOR_TOPIC_PREFIX, "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64) || "draft";
  const dir = path.join(baseDir, "topic-creator", safeId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const CREATE_TOPIC_TOOL = {
  name: "dashbear_create_topic",
  description:
    "创建并登记一个 DashBear 课题。支持直接把已有目录登记为课题（createDirectory=false），或在父目录下新建子文件夹并登记（createDirectory=true）。创建成功后，当前对话将自动升级为该新课题的唯一课题 Bot（主聊天）。",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "简洁清晰的课题名称（1 至 120 字）",
      },
      goal: {
        type: "string",
        description: "课题研究目标与范围说明（可多行，0 至 4000 字）",
      },
      workspaceRoot: {
        type: "string",
        description: "目标课题根目录的绝对路径。已有项目使用原目录，从零新建使用所选位置下的一级新目录。",
      },
      createDirectory: {
        type: "boolean",
        description: "从零新建传 true，由本工具创建新文件夹，重名时换名重试。登记已有项目传 false。",
      },
      initReadme: {
        type: "boolean",
        description: "若目标目录尚无 README.md，是否自动写入一份简洁的初始课题 README.md（默认 true，绝不覆盖已有 README.md）",
      },
      readmeContent: {
        type: "string",
        description: "可选：自定义初始 README.md 正文（仅在目标目录尚无 README.md 且 initReadme 不为 false 时写入）",
      },
    },
    required: ["title", "goal", "workspaceRoot"],
    additionalProperties: false,
  },
};

function sanitizeCreatorContext(raw) {
  if (!raw || typeof raw !== "object") return null;
  const folderPath =
    typeof raw.folderPath === "string" && raw.folderPath.trim() && raw.folderPath.length <= 2048
      ? raw.folderPath.trim()
      : "";
  const folderMode = ["current", "child", "unset"].includes(raw.folderMode)
    ? raw.folderMode
    : folderPath
      ? "current"
      : "unset";
  const subfolderName = folderMode === "child" && typeof raw.subfolderName === "string" ? raw.subfolderName.trim() : "";
  if (subfolderName) checkChildName(subfolderName);
  const categoryId =
    typeof raw.categoryId === "string" && raw.categoryId.trim() && raw.categoryId.length <= 120
      ? raw.categoryId.trim()
      : "";
  const devModeBase =
    typeof raw.devModeBase === "string" && raw.devModeBase.trim() && raw.devModeBase.length <= 2048
      ? raw.devModeBase.trim()
      : "";
  const inspection = folderMode === "current" && raw.inspection && typeof raw.inspection === "object"
    ? {
        exists: Boolean(raw.inspection.exists),
        isEmpty: Boolean(raw.inspection.isEmpty),
        fileCount: Number.isFinite(raw.inspection.fileCount) ? Number(raw.inspection.fileCount) : 0,
        dirCount: Number.isFinite(raw.inspection.dirCount) ? Number(raw.inspection.dirCount) : 0,
        hasGit: Boolean(raw.inspection.hasGit),
        hasTopicAuth: Boolean(raw.inspection.hasTopicAuth),
        looksLikeTopicsParent: Boolean(raw.inspection.looksLikeTopicsParent),
        existingTopic:
          raw.inspection.existingTopic && typeof raw.inspection.existingTopic.title === "string"
            ? {
                id: String(raw.inspection.existingTopic.id || ""),
                title: String(raw.inspection.existingTopic.title).slice(0, 120),
              }
            : undefined,
        sampleEntries: Array.isArray(raw.inspection.sampleEntries)
          ? raw.inspection.sampleEntries
              .slice(0, 10)
              .map((item) => ({
                name: String(item?.name || "").slice(0, 120),
                directory: Boolean(item?.directory),
              }))
              .filter((item) => item.name)
          : [],
      }
    : undefined;
  return {
    folderPath,
    folderMode,
    subfolderName,
    categoryId,
    devModeBase,
    ...(inspection ? { inspection } : {}),
  };
}

function checkChildName(name) {
  if (!name || name.length > 120 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) || name !== name.trim()) {
    throw Error("请填写单个有效的子文件夹名，最多 120 字，不能包含路径分隔符");
  }
}

function hasSelection(ctx) {
  return ctx?.folderMode === "current" || ctx?.folderMode === "child";
}

function creatorCwd(baseDir, topicId, ctx, cwd, previous) {
  if (hasSelection(previous) && (previous.folderMode !== ctx?.folderMode || previous.folderPath !== cwd)) {
    throw Error("本次建课题的方式和位置已确定，请返回重新选择");
  }
  if (!hasSelection(ctx)) return cwd && fs.existsSync(cwd) ? cwd : stagingDir(baseDir, topicId);
  ctx.folderPath = selectedDirectory(ctx, cwd);
  return ctx.folderPath;
}

// IPC 只为可访问的目录提供真实路径。显式选择失效时不能悄悄切到暂存目录。
function selectedDirectory(ctx, cwd) {
  if (!cwd || !path.isAbsolute(ctx.folderPath) || path.relative(cwd, ctx.folderPath) ||
      !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory() || fs.realpathSync.native(cwd) !== cwd) {
    throw Error("所选文件夹已变更或无法访问，请重新选择");
  }
  return cwd;
}

function creationTarget(session, args) {
  const ctx = session.creatorContext;
  if (!hasSelection(ctx)) return args;
  const selectedFolder = selectedDirectory(ctx, session.cwd);
  const target = path.resolve(args.workspaceRoot);
  if (ctx.folderMode === "current") {
    if (args.createDirectory || path.relative(selectedFolder, target)) {
      throw Error("已有项目只能登记所选文件夹本身，请传 createDirectory: false");
    }
    return { ...args, selectedFolder, workspaceRoot: selectedFolder };
  }
  if (!args.createDirectory || path.relative(selectedFolder, path.dirname(target)) || target === selectedFolder) {
    throw Error("从零开始只能在所选位置下新建一级子文件夹，请传 createDirectory: true");
  }
  const name = path.basename(target);
  checkChildName(name);
  if (ctx.subfolderName && name !== ctx.subfolderName) throw Error("请使用研究者指定的子文件夹名");
  return { ...args, selectedFolder, workspaceRoot: path.join(selectedFolder, name) };
}

function creatorContextBlock(ctx, updated = false) {
  const safe = ctx || { folderMode: "unset" };
  const lines = [];
  if (!updated) {
    lines.push(
      "【当前场景：AI 建课题窗口（尚未登记课题）】",
      "本窗口只展示文字和静态 Markdown。登记前 DashBear 仅提供 `dashbear_create_topic`。需要交互演示或右栏链接时，请在进入正式课题会话后使用。",
      "研究者此刻正身处 DashBear 的「AI 建课题」对话窗口，本会话尚未绑定正式课题，因此他发出的内容默认就是在交代要建什么课题——**不需要等研究者专门说“帮我建个课题”**。",
      "- 你的当前任务：结合研究者的描述、下方目录设定与本轮上传的任何附件，确定合理的课题名称、研究目标与目录结构，直接调用 `dashbear_create_topic` 创建并登记课题（不要反复追问非必要细节）。",
      "- 建课题完成后，当前对话会自动成为这个新课题的唯一课题 Bot（主聊天）。请顺手完成初始整理：写好清晰可读的课题 `README.md`、搭好合理目录结构；**若研究者本轮上传了本机附件（文档或图片），务必将其拷贝纳入新课题合适目录（如 `docs/`、`materials/`、`inputs/`）并保留原文件名**，在回复中告知落盘位置。",
      "- 已选的创建方式和位置在本次会话中固定。只有 dashbear_create_topic 成功后才可整理文件，不覆盖已有文件。",
      "",
      "当前目录配置：",
    );
  } else {
    lines.push("【建课题目录设定已更新】请以以下最新目录配置为准：");
  }
  if (safe.folderPath) {
    lines.push(`- 已选文件夹：\`${safe.folderPath}\``);
    if (safe.folderMode === "current") {
      lines.push("- 目录模式：`current`（**把当前文件夹本身设为课题** → `workspaceRoot` 必须直接等于此路径，`createDirectory: false`）");
    } else if (safe.folderMode === "child") {
      lines.push(
        safe.subfolderName
          ? `- 目录模式：\`child\`（**在此文件夹下新建子文件夹** → 目标路径 \`${path.join(safe.folderPath, safe.subfolderName)}\`，\`createDirectory: true\`）`
          : "- 目录模式：`child`（**在此文件夹下新建子文件夹** → 请根据课题主题在此文件夹下起一个简洁子目录名并传 `createDirectory: true`）",
      );
    }
  } else {
    lines.push("- 已选文件夹：（未通过按钮选择；若用户消息中已给出路径可直接使用，否则简洁引导其选择或告知路径）");
  }
  if (safe.devModeBase) {
    lines.push(`- 开发模式约束：目标课题目录必须位于 \`${safe.devModeBase}\` 之下。`);
  }
  if (safe.folderMode === "child") {
    lines.push("- 所选位置只是存放新课题的父目录。不得浏览同级项目、写入父目录或手工创建文件夹。仅由 dashbear_create_topic 新建一级子目录，成功后仅在返回的课题绝对路径内整理文件。");
  }
  if (safe.folderMode === "current" && safe.inspection) {
    const ins = safe.inspection;
    const facts = [];
    if (!ins.exists) facts.push("目录尚不存在");
    else if (ins.isEmpty) facts.push("空目录");
    else facts.push(`已有 ${ins.fileCount} 个文件、${ins.dirCount} 个子目录`);
    if (ins.hasGit) facts.push("含 Git 仓库");
    if (ins.existingTopic) facts.push(`已登记为课题「${ins.existingTopic.title}」(${ins.existingTopic.id})`);
    else if (ins.hasTopicAuth) facts.push("含 .dashbear/topic-auth.json");
    if (ins.looksLikeTopicsParent) facts.push("检测到其下已有其他 DashBear 课题目录");
    if (ins.sampleEntries?.length) {
      facts.push(
        "顶层样例：" +
          ins.sampleEntries.map((e) => (e.directory ? e.name + "/" : e.name)).join(", "),
      );
    }
    if (facts.length) lines.push(`- 目录体检事实：${facts.join("；")}`);
  }
  lines.push("【建课题上下文结束】\n");
  return lines.join("\n") + "\n";
}

function buildCreatorHandoffSeed(journal, session, meta) {
  const rows = journal.db
    .prepare(
      `SELECT rowid, data FROM messages
       WHERE session=? AND coalesce(json_extract(data,'$.inherited'),0)=0
       ORDER BY rowid ASC`,
    )
    .all(session.sessionId)
    .map((r) => {
      try {
        return JSON.parse(r.data);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  const lines = [];
  let chars = 0;
  for (const m of rows) {
    let line = "";
    if ((m.type === "user" || m.type === "assistant") && typeof m.text === "string" && m.text.trim()) {
      if (m.type === "assistant" && m.phase === "commentary") continue;
      const role = m.type === "user" ? "研究者" : "助手";
      line = `[${role}] ${clean(m.text.trim(), MAX_MSG_CHARS)}`;
    } else if (m.tool) {
      const t = publicTool(m.tool);
      const summary = [t.name, t.status && `(${t.status})`, t.input && clean(t.input, 200)]
        .filter(Boolean)
        .join(" ");
      if (summary) line = `[工具] ${summary}`;
    }
    if (!line) continue;
    if (chars + line.length + 2 > MAX_SEED_CHARS) break;
    lines.push(line);
    chars += line.length + 2;
  }

  return [
    `【课题创建对话无缝接续】本会话刚刚通过 AI 建课题助手创建了课题「${meta.title}」（topicId: ${meta.topicId}，工作区：${meta.workspaceRoot}），现已正式切换为本课题的唯一课题 Bot（主聊天），当前工作目录已对齐到课题根目录。`,
    "以下为刚才建课题阶段的对话与操作摘录，供你自然承接上下文，不要重复自我介绍或重走建课题流程：",
    ...(lines.length ? lines : ["（暂无历史摘录）"]),
    "【接续上下文结束，以下为研究者最新消息】\n",
  ].join("\n\n");
}

function validateCreateTopicArgs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw Error("工具参数必须是对象");
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(CREATE_TOPIC_TOOL.inputSchema.properties, key)) {
      throw Error(`不支持的参数字段：${key}`);
    }
  }
  const title = typeof args.title === "string" ? args.title.trim() : "";
  const goal = typeof args.goal === "string" ? args.goal.trim() : "";
  const workspaceRoot = typeof args.workspaceRoot === "string" ? args.workspaceRoot.trim() : "";
  if (!title || title.length > 120 || /[\0\r\n]/.test(title)) {
    throw Error("课题名称须为 1 至 120 字的非空单行文本");
  }
  if (goal.length > 4000 || goal.includes("\0")) {
    throw Error("研究目标长度不能超过 4000 字符");
  }
  if (!workspaceRoot || workspaceRoot.length > 2048 || /[\0\r\n]/.test(workspaceRoot) || !path.isAbsolute(workspaceRoot)) {
    throw Error("workspaceRoot 必须是合法的绝对路径");
  }
  const createDirectory = args.createDirectory === true;
  const initReadme = args.initReadme !== false;
  const readmeContent =
    typeof args.readmeContent === "string" && args.readmeContent.trim()
      ? args.readmeContent.slice(0, 32000)
      : undefined;
  return { title, goal, workspaceRoot, createDirectory, initReadme, readmeContent };
}

function promoteSessionToTopic(host, session, result) {
  const topic = result?.topic;
  if (!topic?.id || !topic.workspaceRoot) throw Error("内核未返回有效课题记录");
  const j = host.j;
  const categoryId = session.creatorContext?.categoryId || "";
  const previousTopicId = session.topicId;

  return j.transaction(() => {
    const existingBotRow = j.db.prepare("SELECT data FROM bots WHERE topic=?").get(topic.id);
    if (existingBotRow) {
      const existingBot = JSON.parse(existingBotRow.data);
      session.createdTopic = {
        id: topic.id,
        title: topic.title,
        workspaceRoot: topic.workspaceRoot,
      };
      j.save(session);
      j.frame(session, {
        type: "topicCreated",
        previousTopicId,
        topic,
        reused: true,
        promoted: false,
        categoryId,
        existingHomeChatId: existingBot.homeChatId,
      });
      return {
        promoted: false,
        reused: true,
        topic,
        existingHomeChatId: existingBot.homeChatId,
      };
    }

    j.rebindSessionTopic(session, topic.id, topic.workspaceRoot);
    session.previousCreatorTopicId = previousTopicId;
    session.role = "home";
    session.title = "主聊天";
    delete session.topicCreator;
    delete session.creatorContext;
    session.promotedFromCreator = {
      topicId: topic.id,
      title: topic.title,
      workspaceRoot: topic.workspaceRoot,
    };
    const bot = {
      topicId: topic.id,
      provider: session.provider,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
      ...(session.permission ? { permission: session.permission } : {}),
      title: "课题 Bot",
      homeChatId: session.sessionId,
      selectedSessionId: session.sessionId,
    };
    j.saveBot(bot);
    host.topicTitles.set(topic.id, topic.title);
    j.update(session);
    j.frame(session, {
      type: "topicCreated",
      previousTopicId,
      topic,
      reused: Boolean(result.reused),
      promoted: true,
      categoryId,
      homeChatId: session.sessionId,
    });
    return {
      promoted: true,
      reused: Boolean(result.reused),
      topic,
      homeChatId: session.sessionId,
    };
  });
}

function finalizePromotedCreator(host, session, live) {
  if (!session?.promotedFromCreator) return;
  const meta = session.promotedFromCreator;
  delete session.promotedFromCreator;
  delete session.previousCreatorTopicId;
  session.seed = buildCreatorHandoffSeed(host.j, session, meta);
  session.nativeId = undefined;
  delete session.codexBinding;
  delete session.nativeTools;
  delete session.checkpoint;
  delete session.deliveredSoulKey;
  delete session.deliveredPolicyKey;
  delete session.nativePrefixVersion;
  delete session.deliveredSystemVersion;
  delete session.pendingPrefixRefresh;
  host.j.save(session);
  if (live && !live.closed) {
    live.reconnect = true;
  }
}

module.exports = {
  CREATOR_TOPIC_PREFIX,
  CREATE_TOPIC_TOOL,
  isCreatorTopicId,
  stagingDir,
  sanitizeCreatorContext,
  creatorCwd,
  creationTarget,
  creatorContextBlock,
  buildCreatorHandoffSeed,
  validateCreateTopicArgs,
  promoteSessionToTopic,
  finalizePromotedCreator,
};
