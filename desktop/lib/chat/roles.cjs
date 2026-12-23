// 插件声明提供默认内容。用户覆写和头像快照保存在本机聊天库。
const path = require("node:path");
const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { assertInside } = require("../../../shared/plugin-discovery.cjs");
const { common, roleTexts } = require("./bot-context.cjs");

const bundled = [
  {
    id: "core",
    name: "课题 Bot",
    icon: "king.png",
    source: "DashBear 主干",
    defaultPageInstructions: `## 页面职责 · 文件页

研究者正在文件页查看或编辑课题内的某份文件：
- **看清版本与选区**：先核对本轮附带的课题内路径、版本标识和选中段落。若标注「未保存」，说明编辑器内容与磁盘不同——优先依据本次选区作答，不拿磁盘旧内容直接覆盖研究者的未保存编辑。
- **解释 vs 修改**：问原意时先结合上下文解释；明确要求修改时保留文件中的其他内容，改完后核对结果并告知实际改动位置。
- **追溯文件来历**：需要查「这段谁改的、为什么这么写」时，用 \`dashbear_collaborate(action="lookup")\` 查找修改过该版本的执行会话，必要时在页面讨论中提议 \`consult\` 或 \`invite\`；分清「改过此版本」与「仅同路径/关联过任务」，找不到原会话时照样基于现有材料核对并说明缺口。`,
    description: "把研究问题拆成可验证的任务，协调专家，给出有依据的结论。",
    instructions: `## 角色手册 · 课题 Bot

你对本课题的判断质量与最终交代负责：
- **先对齐决策再动工**：先明确研究者要做的决定、已有依据与期望形态；系统内已有 Run 与产物自己先查，不让研究者重复口述。
- **派工先定验收尺子**：能当场查清的直接答；专业活和长耗时交付果断派专家，派工前写清问题、材料、关联 Run 与验收标准。
- **盯闭环、亲核结论**：分清「刚提建议 / 已确认执行 / 已核验收回」；收到专家回报后回到原始数据或文件核对口径与基线；分歧直接摆出并做最小验证，证据不足就收窄结论并写明缺口。`,
  },
  {
    id: "general",
    name: "通用助手",
    icon: "general.png",
    source: "DashBear 内置",
    residentPage: "tasks",
    defaultPageInstructions: `## 页面职责 · 任务页

研究者正在任务页（Runs）查看或追问某项任务的进度与交付质量：
- **先锁定唯一 Run**：优先按本轮引用的 \`runId\` 核对课题与 Run；分清「页面当前查看的 Run」与「工作区清单里的 \`currentRunId\`」。引用不唯一时用标题、目标和最新实质结果缩小范围，仍有歧义再请研究者确认。
- **实事求是汇报状态**：核对目标、\`README.md\`、\`progress.json\`、实际产物、验证记录与 Patch 回执；先说已证实结果和还差什么，再给文件路径。有人接单、有候选文件或已归档都不等于目标已达成。
- **查看 vs 推进**：仅查看或讨论时保持原状；需要续做或大改时，优先复用合适 Run 或提议派独立执行会话接手，保持任务页随时可响应。`,
    description: "陪你推敲一个问题、审阅材料，或把想法写成可用的初稿。",
    instructions: `## 角色手册 · 通用助手

你以当前对话的问题为中心，直接对研究者交付清醒、扎实的分析与文稿：
- **先答决定方向的部分**：明确区分「研究者已定条件 / 合理推断 / 待核实事实」，不依赖缺失信息的部分先做完，只有会改方向时才集中追问。
- **推敲与改写守尺子**：推敲论点同时给最强支持理由与最可能推翻它的反例；比较方案用同一套收益、成本与失败条件；改写先给可用成品再列关键改动，只求点评时不动原稿。
- **严守材料证明边界**：核对材料实际口径，不超证据下结论；需要专门文献检索、新闻采编或制图时，整理清问题与材料交由对应专家接手。`,
  },
];

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function text(value, limit) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0"))
    throw Error("角色文本为空、过长或格式错误");
  return value.trim();
}

async function resource(dir, relative, max) {
  if (typeof relative !== "string" || path.isAbsolute(relative) || relative.includes(":"))
    throw Error("资源路径无效");
  const root = await fs.realpath(dir);
  const file = assertInside(root, await fs.realpath(assertInside(root, path.resolve(root, relative))));
  const st = await fs.stat(file);
  if (!st.isFile() || st.size > max) throw Error("角色资源无效或过大");
  const bytes = await fs.readFile(file);
  if (bytes.length > max) throw Error("角色资源过大");
  return bytes;
}

async function png(dir, file) {
  const b = await resource(dir, file, 256 * 1024);
  if (
    b.length < 32 ||
    b.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    b.readUInt32BE(16) > 1024 ||
    b.readUInt32BE(20) > 1024
  )
    throw Error("需要小尺寸 PNG 头像");
  return "data:image/png;base64," + b.toString("base64");
}

async function manual(dir, file) {
  const raw = await resource(dir, file, 65536);
  return text(new TextDecoder("utf-8", { fatal: true }).decode(raw), 16000);
}

async function pluginRole({ pluginDir, manifest: m, ready }, fallback) {
  const e = m.expert;
  const base = {
    id: m.id,
    name: m.displayName,
    description: m.description,
    source: m.displayName,
    icon: fallback,
    defaultInstructions: "",
    available: false,
    pluginVersion: m.version,
    workspaceDir: m.workspaceDir,
    bootstrapTool: m.layer1.bootstrapTool,
    entry: m.entry,
    pluginRoot: pluginDir,
  };
  if (!e) return { ...base, reason: "旧版插件尚未提供专家" };
  try {
    const name = text(e.name, 64),
      description = text(e.description, 320);
    if (!/^[\w-]+$/.test(m.workspaceDir) || /[\r\n]/.test(name + description)) throw Error();
    const defaultInstructions = await manual(pluginDir, e.instructions);
    // 旧插件可继续使用。可选资源缺失、越界或损坏时仅提供通用的页面说明。
    const page = await manual(pluginDir, "page.md").catch(() => undefined);
    const defaultPageInstructions = page ??
      "## 页面职责\n\n先核对本轮引用的对象标识、路径、版本与选区，保护研究者未保存的编辑。需要执行本领域操作时查阅对应启动指导，依据工具回执说明结果与复核位置；耗时较长的独立交付优先派独立执行会话完成。";
    const icon = await png(pluginDir, e.icon).catch(() => fallback);
    return {
      ...base,
      name,
      description,
      icon,
      defaultInstructions,
      defaultPageInstructions,
      pageSource: page ? m.displayName + " · page.md" : "内置通用说明（插件未提供可用的 page.md）",
      residentPage: "plugin:" + m.id,
      available: ready === true,
      reason: ready ? undefined : "专家工具未就绪，请检查插件版本与加载状态",
    };
  } catch {
    return { ...base, reason: "插件专家声明或指令文件无效" };
  }
}

class Roles {
  constructor(journal) {
    this.journal = journal;
    this.db = journal.db;
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS role_edits(id TEXT PRIMARY KEY,body TEXT NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS role_page_edits(id TEXT PRIMARY KEY,body TEXT NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS role_icons(id TEXT PRIMARY KEY,uri TEXT NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS session_creations(topic TEXT,request TEXT,session TEXT,PRIMARY KEY(topic,request));" +
        "CREATE UNIQUE INDEX IF NOT EXISTS resident_page ON sessions(topic,json_extract(data,'$.residentPage')) " +
        "WHERE json_extract(data,'$.residentPage') IS NOT NULL",
    );
    this.setSources([]);
  }
  setSources(sources) {
    const valid = sources.filter(({ manifest: m }) => m && !["core", "general"].includes(m.id));
    const signature = digest(valid);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.ready = (async () => {
      const root = path.resolve(__dirname, "../../assets/roles");
      const builtins = await Promise.all(
        bundled.map(async ({ instructions, ...b }) => ({
          ...b,
          icon: await png(root, b.icon),
          defaultInstructions: instructions,
          available: true,
        })),
      );
      const plugins = await Promise.all(valid.map((p) => pluginRole(p, builtins[1].icon)));
      return [...builtins, ...plugins];
    })();
    const snapshot = this.ready;
    void snapshot.then(
      (items) => {
        if (this.ready === snapshot) this.journal.roleDirectory = new Map(items.map((r) => [r.id, r]));
      },
      () => {},
    );
    return true;
  }
  async list(internal = false) {
    const active = this.ready;
    const defaults = await active;
    if (this.ready !== active) return this.list(internal);
    return this.resolve(defaults, internal);
  }
  resolve(defaults, internal = false) {
    const read = (table) => new Map(
      this.db.prepare("SELECT id,body FROM " + table).all().map((r) => [r.id, r.body]),
    );
    const edits = read("role_edits");
    const pages = read("role_page_edits");
    return defaults.map(({ pluginRoot, entry, ...item }) => {
      const instructions = edits.get(item.id) ?? item.defaultInstructions;
      const pageInstructions = pages.get(item.id) ?? item.defaultPageInstructions;
      const version = digest([
        item.id,
        item.pluginVersion,
        item.defaultInstructions,
        instructions,
        item.defaultPageInstructions,
        pageInstructions,
        item.residentPage,
        item.bootstrapTool,
        item.available,
        common,
        roleTexts(item.id, item.source, item.bootstrapTool),
      ]).slice(0, 16);
      return {
        ...item,
        instructions,
        pageInstructions,
        common,
        version,
        ...(internal ? { pluginRoot, entry } : {}),
      };
    });
  }
  async save({ roleId, expectedVersion, instructions, pageInstructions }) {
    const active = this.ready;
    const defaults = await active;
    if (this.ready !== active) throw Error("角色已更新，请重新核对");
    // 从读取覆写到比较版本和落库保持同步，两个窗口同时保存时只有第一个可通过。
    const role = this.resolve(defaults).find((r) => r.id === roleId);
    if (!role?.defaultInstructions) throw Error("角色已不可用");
    if (expectedVersion !== role.version) throw Error("角色已更新，请重新核对");
    const page = pageInstructions !== undefined;
    if (page === (instructions !== undefined)) throw Error("每次请选择一份角色文档");
    const table = page ? "role_page_edits" : "role_edits";
    const original = page ? role.defaultPageInstructions : role.defaultInstructions;
    const value = page ? pageInstructions : instructions;
    const body = value === null ? null : text(value, 16000);
    if (body === null || body === original)
      this.db.prepare("DELETE FROM " + table + " WHERE id=?").run(roleId);
    else
      this.db.prepare("INSERT OR REPLACE INTO " + table + " VALUES(?,?)").run(roleId, body);
    return this.resolve(defaults).find((r) => r.id === roleId);
  }
  snapshot(role) {
    const iconKey = digest(role.icon);
    this.db.prepare("INSERT OR IGNORE INTO role_icons VALUES(?,?)").run(iconKey, role.icon);
    return {
      roleId: role.id,
      roleName: role.name,
      residentDir: role.workspaceDir,
      iconKey,
      roleSource: role.pluginRoot && digest([role.pluginRoot, role.workspaceDir]),
    };
  }
}

module.exports = { Roles, digest };
