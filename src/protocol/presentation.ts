import { agentNames, cliOperations } from "./core-commands.js";
import { commands } from "../cli/commands.js";

type Data = Record<string, unknown>;
const object = (value: unknown) => value as Data;
const rows = (value: unknown) => value as Data[];
function pick(value: unknown, keys: string) {
  const source = object(value);
  return Object.fromEntries(keys.split(" ").filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}

function preview(data: Data, key: string, max: number) {
  const value = data[key];
  if (typeof value === "string" && value.length > max) {
    data[key] = value.slice(0, max) + "…";
    data[key + "Truncated"] = true;
  }
}
function runRow(item: Data) {
  const run = pick(item.run, "id topicId title runType goal version favorite createdAt lastActivityAt");
  const row = { run, ...pick(item, "nextAction attentionReasons directoryMissing") };
  preview(run, "goal", 240);
  preview(row, "nextAction", 200);
  return row;
}
function briefPatch(value: unknown) {
  const patch = pick(value, "id runId title status source baseCommit patchPath manifestPath affectedPaths appliedAt reversedAt");
  const paths = patch.affectedPaths;
  if (Array.isArray(paths) && paths.length > 12) {
    patch.affectedPaths = paths.slice(0, 12);
    patch.affectedPathCount = paths.length;
    patch.affectedPathsTruncated = true;
  }
  const validation = object(value).validation;
  if (validation) patch.validation = briefValidation(validation);
  return patch;
}
function briefValidation(value: unknown) {
  // Keep all conflict/recovery evidence, including fields introduced by later kernels.
  const { contentContract, ...facts } = object(value);
  return facts;
}

export function present(name: string, data: Data, summary: boolean, channel: "internal" | "mcp" = "mcp"): Data {
  if (name === "research_get_guidance" && data.mode === "bootstrap") {
    // 桌面会话的共同引导已包含交互格式。外部客户端只需知道如何交付给工作台。
    const delivery = channel === "mcp"
      ? " 交互原型可交付为课题内自包含的 UTF-8 .html 或 .htm 文件（最多 8 MiB），内联脚本、样式和数据。用 research_get_topic 的 file 链接交付，DashBear 桌面可离线操作，无需服务器。仅向 DashBear 结构化聊天输出时可用独立闭合的 `dashbear-html` 围栏（最多 1 MiB）内嵌并放大到右栏。外部客户端按自身能力显示。"
      : "";
    // 保留操作映射，另给出与 CLI 帮助同源的完整命令名（含 handoff 的两个方向）。
    return { ...data, access: {
      ...(channel === "internal" ? { channel } : { endpoint: "/mcp" }),
      cli: cliOperations, commands: [...commands.keys()], help: "dashbear --help", doctor: "dashbear doctor --json",
      hint: (channel === "internal"
          ? "工作台按席位直接提供工具和配套命令，无需登记外部客户端。只调用当前席位已提供的专业工具。"
          : "可调用工具以当前连接清单为准；") + "完整 CLI 命令名见 access.commands（非 access.cli）。首次使用 CLI 或版本切换后，先跑 dashbear --help --json 核对目录，需要参数查 dashbear schema <命令> --json，排障连接用 dashbear doctor --json。专业操作先查本返回体 plugins 字段中对应插件的 bootstrapTool。" + delivery,
    } };
  }
  if (name === "research_list_runs" && summary) {
    return { ...data, items: rows(data.items).map(runRow) };
  }
  const out = { ...data };
  if (Array.isArray(data.allowedActions)) {
    out.allowedActions = data.allowedActions.filter(n => agentNames.has(n));
    out.cliActions = data.allowedActions.filter(n => Object.hasOwn(cliOperations, n))
      .map(n => cliOperations[n as keyof typeof cliOperations]);
  }
  if (!summary) return out;
  if (data.run) out.run = pick(data.run,
    "id topicId runType title goal createdAt lastActivityAt favorite version categories tags parentRunId deliveryKey directoryPath relativeDirectory candidateStatus candidatePath baseCommit acceptance nonGoals");
  if (data.summary) {
    out.summary = pick(data.summary, "nextAction attentionReasons patches workspace signals directoryMissing acceptanceHistory");
  }
  if (data.readmes) out.readmes = rows(data.readmes)
    .filter(item => item.scope === "run" || item.status !== "complete")
    .map(item => pick(item, "scope path status missingAssets danglingAssets report"));
  if (data.progress) {
    out.progress = pick(data.progress, "runId version summary nextSteps claims updatedAt");
    out.progressTool = "research_get_run_progress";
  }
  if (data.workflowGuidance) {
    const workflow = object(data.workflowGuidance);
    out.workflowGuidance = {
      ...pick(workflow, "hint acceptanceReminder"),
      ...(workflow.recommendedGuidanceIds !== undefined ? { recommendedGuidanceIds: workflow.recommendedGuidanceIds } : {}),
      ...(workflow.customHints !== undefined ? { customHints: workflow.customHints } : {}),
      ...(workflow.researchReminder !== undefined ? { researchReminder: workflow.researchReminder } : {}),
      ...(workflow.splitReminder !== undefined ? { splitReminder: workflow.splitReminder } : {}),
      lightPatch: pick(workflow.lightPatch, "createPatch"),
      ...(object(data.run).runType === "daily" ? { dailyReport: workflow.dailyReport } : {}),
    };
  }
  if (data.reportingGuidance) {
    const reporting = pick(data.reportingGuidance,
      "readmePath readmeStatus progressVersion scenario writeCount narrativeFocus recommendedGuidanceIds nextRead hint updateProgressTemplate");
    reporting.reportPhases = rows(object(data.reportingGuidance).reportPhases).map(item => pick(item, "phase when"));
    out.reportingGuidance = reporting;
  }
  if (data.reuseCandidates) out.reuseCandidates = rows(data.reuseCandidates).map(candidate => {
    const brief = pick(candidate, "runId title goal runType lastActivityAt reason resume");
    preview(brief, "goal", 180);
    return brief;
  });
  if (data.patches) out.patches = rows(data.patches).map(briefPatch);
  if (data.patch) out.patch = briefPatch(data.patch);
  if (data.validation) out.validation = briefValidation(data.validation);
  return out;
}
