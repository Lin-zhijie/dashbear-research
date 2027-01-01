const path = require("node:path");
const { readCatalogJson, catalogCommands, catalogFileHashes } = require("../cli-catalog.cjs");
const { catalogTools } = require("./internal-tools.cjs");
const { collaborationTools, openPane } = require("./role-tools.cjs");
const { linkGuidance, interactiveGuidance } = require("./bot-context.cjs");

const labels = {
  dashbear_propose_expert: "派发新任务",
  dashbear_ask_user: "向研究者提问",
  dashbear_review_worker_approval: "代审执行请求",
  dashbear_answer_worker_question: "回答执行者提问",
  dashbear_steer_worker: "续派与管理任务",
  dashbear_collaborate: "查找与协作",
};

function platform() {
  return [
    {
      name: "dashbear-html", title: "交互组件与 HTML 预览",
      description: "在正文中嵌入交互内容，或打开单文件原型。",
      text: interactiveGuidance, origin: "共同引导 · 交互内容",
    },
    {
      name: "link.href", title: "双向右栏链接",
      description: "给出可直达材料的链接，接收提问时的阅读位置。",
      text: linkGuidance, origin: "共同引导 · 工作台链接",
    },
    ...tools([structuredClone(openPane)]),
  ];
}

// Copy only declarative fields. The preview has no access to dispatch or credentials.
function tools(definitions) {
  const names = new Set();
  return definitions.map(({ name, title, description, inputSchema, condition }) => {
    if (typeof name !== "string" || !name.trim() || names.has(name) ||
        (title !== undefined && typeof title !== "string") || typeof description !== "string" ||
        (condition !== undefined && typeof condition !== "string") || inputSchema?.type !== "object")
      throw Error("工具定义无效或重复");
    names.add(name);
    return {
      name, title: title || (Object.hasOwn(labels, name) ? labels[name] : name), description,
      inputSchema, ...(condition && { condition }),
    };
  });
}

function commands(data, executable) {
  return catalogCommands(data, executable).map(({ command, title, description, flags }) => ({
    name: executable + " " + command, title: title || command, description,
    flags: flags.map(({ name, description, type, required, requiredWhen }) => ({
      name, type, required,
      description: typeof requiredWhen === "string" && requiredWhen.trim()
        ? description + "（" + requiredWhen + "时必填）" : description,
    })),
  }));
}

async function expertData({ id, pluginRoot, pluginVersion, catalogManifest }, root) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) throw Error("插件标识无效");
  let data, bundled = false;
  try {
    data = await readCatalogJson(pluginRoot, "dist/cli/expert.json");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    data = await readCatalogJson(root, "dist/cli/experts/" + id + ".json");
    bundled = true;
  }
  if (data.schemaVersion !== 1 || data.pluginId !== id || data.pluginVersion !== pluginVersion)
    throw Error("专家目录与本次挂载不匹配");
  if (bundled || data.files !== undefined) {
    const { entry, cli } = catalogManifest;
    const required = ["dashbear-plugin.json", entry, ...(cli ? [cli.catalog] : [])];
    if (!required.every(key => Object.hasOwn(data.files, path.posix.normalize(key.replaceAll("\\", "/")))))
      throw Error("缺少构建摘要");
    const actual = await catalogFileHashes(pluginRoot, Object.keys(data.files));
    if (Object.keys(actual).some(key => actual[key] !== data.files[key]))
      throw Error("专家目录与挂载构建不同");
  }
  return data;
}

// The external CLI and MCP surfaces may be wider. Only the bootstrap name is
// guaranteed by expertOperations() without an expert-specific declaration.
async function expertCatalog(role, root) {
  const { id, catalogManifest: { layer1, cli } } = role;
  const bootstrap = layer1.bootstrapTool.split("(")[0].trim();
  const declared = name => layer1.tools.includes(name) && !/^(research_|dashbear_)/.test(name);
  let data;
  try {
    data = await expertData(role, root);
  } catch {
    return {
      tools: bootstrap && declared(bootstrap) ? [{
        name: bootstrap, title: layer1.title, description: layer1.coverage,
        text: layer1.bootstrapTool, origin: "插件清单 · 启动入口",
      }] : [],
      notices: ["未找到与当前插件匹配的专家目录。仅列清单中可确认的启动入口，其余工具、参数和命令请在专家会话中核对。"],
    };
  }
  const result = { notices: [] };
  try {
    const entries = tools(data.tools);
    if (!entries.some(t => t.name === bootstrap) || entries.some(t => !declared(t.name)))
      throw Error("专家工具与清单不匹配");
    result.tools = entries;
  } catch {
    result.notices.push("专家工具声明无效或与插件清单不符，未列出本域工具。");
  }
  if (cli) {
    try {
      if (cli.executable !== "dashbear-" + id || !data.commands?.length) throw Error("缺少专家命令");
      result.commands = commands(data, cli.executable);
    } catch {
      result.notices.push("未能核对专家命令，请在专家会话中查看配套帮助。");
    }
  }
  return result;
}

// This is a preview of configured roles. It never opens a session or falls back
// to internal.catalog()'s network lookup when the desktop bundle is incomplete.
async function capabilityCatalog({ roles }, { roleId }, root = path.resolve(__dirname, "../../..")) {
  const snapshot = roles.ready;
  const role = roleId === "@all" ? undefined : (await snapshot).find(r => r.id === roleId);
  if (roleId !== "@all" && !role?.available)
    return { groups: [], notices: [role?.reason || "该角色已停用或移除，请重新选择。"] };

  // All seats share these three sources. Only the selected seat can add to them.
  const [core, cli, expert] = await Promise.all([
    readCatalogJson(root, "dist/cli/agent-tools.json").then(catalogTools).then(tools).catch(() => null),
    readCatalogJson(root, "dist/cli/catalog.json").then(data => commands(data, "dashbear")).catch(() => null),
    role?.catalogManifest ? expertCatalog(role, root) : null,
  ]);
  if (snapshot !== roles.ready)
    return { groups: [], notices: ["插件列表已变化，请重新选择角色。"] };

  const groups = [], notices = expert?.notices ?? [];
  const add = (type, heading, source, items) => {
    if (items?.length) groups.push({ type, heading, source, items });
  };
  add("平台内置", "共同能力", "所有 Bot", platform());
  if (roleId === "core")
    add("平台内置", "会话协作", "课题 Bot 专属", tools(structuredClone(collaborationTools())));
  // Preserve legacy navigation keys. The UI labels this group 工作台工具.
  if (expert) add("MCP", role.source + "入口", role.name + "专属", expert.tools);
  add("MCP", "主干工具", "所有 Bot", core);
  if (expert) add("CLI", role.source + "命令", role.name + "专属", expert.commands);
  add("CLI", "主干命令", "所有 Bot", cli);
  if (!core) notices.push("随附的主干工具目录缺失或无效，未列出主干工具。");
  if (!cli?.length) notices.push("随附的主干命令目录缺失或无效，未列出主干命令。");
  return { groups, notices };
}

module.exports = { capabilityCatalog };
