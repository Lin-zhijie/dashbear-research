import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { postCommand } from "../protocol/operation-client.js";
import { commands, kebab, isRequired } from "./commands.js";
import { runPluginSubcommand } from "./plugin-dispatch.js";
import { auditMarkdownReport, loadTopicFacts } from "./facts-audit.js";

type Data = Record<string, unknown>;
interface Field { type?: string; description?: string; properties?: Record<string, Field>; }
interface Spec { description: string; input: Field & { required?: string[] }; output: unknown; }
declare const CLI_CATALOG: Record<string, Spec>;
declare const CLI_VERSION: string;
const argv = process.argv.slice(2);
const json = argv.includes("--json");
const print = (value: unknown) => console.log(typeof value === "string" && !json
  ? value : JSON.stringify(value, null, json ? undefined : 2));

function fail(code: number, message: string): never {
  process.exitCode = code;
  throw new Error(message);
}

function help(prefix: string) {
  const available = [...commands].filter(([command]) => !prefix || command === prefix || command.startsWith(prefix + " "));
  if (!available.length) fail(2, "未知命令，请用 dashbear --help");
  const usage = "dashbear <group> <action> [--input path|-] [--json] [--out path]  |  plugin list|<id> <args...>  |  schema <group> <action>  |  doctor";
  const entries = available.map(([command, name]) => {
    const { input, description } = CLI_CATALOG[name]!;
    const flags = Object.keys(input.properties ?? {}).filter(key => key !== "direction")
      .map(key => "--" + kebab(key) + (isRequired(command, key, input.required) ? "*" : ""));
    return { command, name, description, flags };
  });
  if (json) return print({ usage, commands: entries });
  print([usage, "带 * 的选项必填。复杂对象和数组使用 JSON。布尔值可用 --no- 前缀。", ...entries.map(item =>
    entries.length === 1 ? [item.command, item.description, item.flags.join(" ")].join("\n") :
      "  " + item.command + "  " + item.description.split(/[。；]/)[0]),
    "run reconcile 默认预演，--apply 执行修复。handoff in 默认认领。",
  ].join("\n"));
}

function put(data: Data, key: string, value: unknown) {
  if (Object.hasOwn(data, key) && !isDeepStrictEqual(data[key], value)) fail(2, "参数重复且值不同 " + key);
  data[key] = value;
}

async function readInput(file: string): Promise<Data> {
  let raw = "";
  if (file === "-") {
    process.stdin.setEncoding("utf8");
    for await (const part of process.stdin) raw += part;
  } else raw = await readFile(file, "utf8");
  const data = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (!data || typeof data !== "object" || Array.isArray(data)) fail(2, "输入必须是 JSON 对象");
  return data;
}

async function parse(command: string, spec: Spec, flags: string[]) {
  const data: Data = Object.create(null);
  const fields = spec.input.properties ?? {};
  let out: string | undefined;
  if (command.startsWith("handoff ")) put(data, "direction", command.split(" ")[1]);
  while (flags.length) {
    const flag = flags.shift()!;
    const take = () => {
      const value = flags.shift();
      if (value === undefined || value.startsWith("--")) fail(2, "缺少参数值 " + flag);
      return value;
    };
    if (flag === "--out") {
      if (out) fail(2, "请只指定一个输出文件");
      out = take();
      continue;
    }
    if (flag === "--input") {
      for (const [key, value] of Object.entries(await readInput(take()))) {
        if (!Object.hasOwn(fields, key)) fail(2, "未知输入字段 " + key);
        put(data, key, value);
      }
      continue;
    }
    if (command === "run reconcile" && flag === "--apply") {
      put(data, "dryRun", false);
      continue;
    }
    if (!flag.startsWith("--")) fail(2, "选项需要 -- 前缀 " + flag);
    const negate = flag.startsWith("--no-");
    const key = flag.slice(negate ? 5 : 2).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    if (!Object.hasOwn(fields, key)) fail(2, "未知选项 " + flag);
    const type = fields[key]!.type;
    if (type === "boolean") {
      const explicit = !negate && /^(true|false)$/.test(flags[0] ?? "");
      put(data, key, explicit ? take() === "true" : !negate);
    } else {
      if (negate) fail(2, "非布尔选项 " + flag);
      const value = take();
      put(data, key, ["array", "object", "integer", "number"].includes(type ?? "") ? JSON.parse(value) : value);
    }
  }
  for (const key of Object.keys(fields).filter(key => isRequired(command, key, spec.input.required))) {
    if (!Object.hasOwn(data, key)) fail(2, "缺少必填参数 --" + kebab(key));
  }
  return { data, out };
}

async function main() {
  process.exitCode = 2;
  if (argv[0] === "plugin") {
    process.exitCode = runPluginSubcommand(argv.slice(1), print);
    return;
  }
  if (argv[0] === "audit-report") {
    const rest = argv.slice(1);
    let filePath = "";
    let rootDir = process.cwd();
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--file" && rest[i + 1]) filePath = rest[++i]!;
      else if (rest[i] === "--root" && rest[i + 1]) rootDir = rest[++i]!;
    }
    if (!filePath) fail(2, "用法：dashbear audit-report --file <报告.md> [--root <课题目录>] [--json]");
    const md = readFileSync(path.resolve(filePath), "utf8");
    const facts = loadTopicFacts(rootDir);
    const res = auditMarkdownReport(md, facts);
    print({ file: path.resolve(filePath), hasFactsRegistry: Boolean(facts), ...res });
    process.exitCode = res.ok ? 0 : 1;
    return;
  }
  const args = argv.filter(a => a !== "--json");
  if (args[0] === "--version") { print({ version: CLI_VERSION }); return; }
  if (!args.length || args.includes("--help") || args.includes("-h")) {
    return help(args.filter(a => !a.startsWith("-")).slice(0, 2).join(" "));
  }
  const schema = args[0] === "schema";
  if (schema) args.shift();
  const doctor = args[0] === "doctor";
  const command = args.splice(0, 2).join(" ");
  const name = commands.get(command);
  if (doctor && (command !== "doctor" || args.length)) fail(2, "用法 dashbear doctor [--json]");
  if (!doctor && !name) fail(2, "未知命令，请用 dashbear --help");
  if (schema) {
    if (!name || args.length) fail(2, "用法 dashbear schema <group> <action>");
    return print({ command, name, ...CLI_CATALOG[name] });
  }
  const { data, out } = name ? await parse(command, CLI_CATALOG[name]!, args) : { data: {}, out: undefined };
  process.exitCode = 3;
  let endpoint = "workbench";
  let result: Awaited<ReturnType<typeof postCommand>>;
  if (process.env.DASHBEAR_ROLE_PIPE || process.env.DASHBEAR_ROLE_KEY) {
    if (!doctor) process.exitCode = 5;
    const workbenchRequest = require("../../shared/workbench-request.cjs");
    result = await workbenchRequest({ command, arguments: data });
  } else {
    const token = process.env.DASHBEAR_KERNEL_TOKEN;
    if (!token) fail(3, "缺少 DASHBEAR_KERNEL_TOKEN，请配置当前 Agent 的连接环境");
    const url = new URL(process.env.DASHBEAR_KERNEL_URL || "http://127.0.0.1:37621/cli");
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password ||
        !["/", "/mcp", "/cli"].includes(url.pathname) || url.search || url.hash) {
      fail(3, "DASHBEAR_KERNEL_URL 需要本机 127.0.0.1 的内核地址");
    }
    url.pathname = "/cli";
    if (!doctor) process.exitCode = 5;
    endpoint = url.href;
    result = await postCommand(url.href, token, command, data);
  }
  if (!result.ok) {
    print({ ...result, command });
    process.exitCode = 4;
    return;
  }
  const payload = result.data;
  if (doctor) {
    const names = payload.commands as string[];
    const missing = [...commands.keys()].filter(v => !names.includes(v));
    print({ ok: !missing.length, endpoint, version: CLI_VERSION, commands: names.length, missing });
    process.exitCode = missing.length ? 4 : 0;
    return;
  }
  const output = { ok: true, command, ...payload };
  if (!out) print(output);
  else {
    const important = Object.fromEntries(Object.entries(payload).filter(([k]) =>
      /^(traceId|runId|category|operationId|dryRun|acceptanceHistory|linkImpact|temporaryReferences|readmePending|warnings|workspaceReleased|receipt|.*Guidance|validation|backlog|reuseCandidates)$/.test(k)));
    const ids = Object.fromEntries(["run", "topic", "patch", "progress"].flatMap(key => {
      const item = payload[key] as Data | undefined;
      if (!item) return [];
      return [[key, { id: item.id, version: item.version, status: item.status }]];
    }));
    const summary = { command, out, ...ids, ...important };
    try { await writeFile(out, JSON.stringify(output, null, 2) + "\n", { flag: "wx", encoding: "utf8" }); }
    catch (error) {
      print({ ok: false, kernelSucceeded: true, ...summary, error: String(error) });
      return;
    }
    print({ ok: true, ...summary });
  }
  process.exitCode = 0;
}

main().then(() => {
  if (process.exitCode === 2) process.exitCode = 0;
}).catch(error => {
  const unknown = process.exitCode === 5;
  print({ ok: false, error: error instanceof Error ? error.message : String(error),
    ...(unknown ? { outcome: "unknown", hint: "先核对内核状态，不要自动重放写入。" } : {}) });
});
