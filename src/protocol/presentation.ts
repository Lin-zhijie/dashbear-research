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
  const run = pick(item.run, "id topicId title runType goal version status favorite keepOpen lastActivityAt");
  const row = { run, ...pick(item, "queue nextAction attentionReasons directoryMissing") };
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
    // 保留操作映射，另给出与 CLI 帮助同源的完整命令名（含 handoff 的两个方向）。
    return { ...data, access: {
      ...(channel === "internal" ? { channel } : { endpoint: "/mcp" }),
      cli: cliOperations, commands: [...commands.keys()], help: "dashbear --help",
      hint: "可调用的工具以本次连接提供的清单为准。首次使用主干 CLI 或版本切换后，先用 dashbear --help --json 核对完整命令和用途。需要参数时用 dashbear schema <命令> --json。命令缺失时先核对版本。专业操作请查相应插件的启动指导。",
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
    "id topicId runType title goal status keepOpen version categories tags parentRunId deliveryKey directoryPath relativeDirectory candidateStatus candidatePath baseCommit acceptance nonGoals disposition");
  if (data.summary) {
    out.summary = pick(data.summary, "queue nextAction attentionReasons patches workspace signals directoryMissing acceptanceHistory");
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
