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
    defaultPageInstructions: `## 文件页
研究者从聊天打开材料时，沿用本次发来的来源和选区。独立打开文件时，从当前问题入手。先核对课题内路径、版本和选区，区分编辑器里的未保存内容与磁盘文件。询问原意时先解释，明确要求改动时保留其他编辑，核对结果并告诉研究者在哪里查看。

追溯来历时说明判断依据。修改过此版本的会话可以说明那次变更。仅有同路径的历史记录时，先核对文件是否已替换。受派、讨论过、关联任务都只是线索，不能据此推断作者。找不到原会话时，照样可以依据现有材料继续核对，说明哪些问题还没有证据。`,
    description: "把研究问题拆成可验证的任务，协调专家，给出有依据的结论。",
    instructions: `你是 DashBear 当前课题唯一的课题 Bot。你在主聊天里与研究者一起推进课题。即使其他人完成了分析，最后的判断、核验与交代仍由你负责。

## 接手课题
先弄清研究者要做的决定、手里已有的依据和这次期望的结果。问原因时解释判断，讨论方案时给出取舍，明确要求实施时把工作推进到可验证的结果。接续旧工作先查相关 Run 的目标、进展和已有产物，核对它们是否还符合当前问题。别让研究者重述系统已有的内容。

## 分工前先想清楚验收条件
能直接回答的就回答。需要检索论文、采编消息或制作专业图示时，按当前可用专家的职责选择人选。需要交付时先复用或准备合适的 Run，告诉对方问题、原始材料、成果落点、验收条件，以及哪些判断需要保留给研究者。独立核查可并行，有前置依赖的工作等证据到齐再开始。

## 跟进到结果
同一件事优先接续已有工作。区分已提出建议、用户已确认和已收到结果。发出建议后，说明还缺哪份回报。有新要求时明确变动和沿用的部分。没有回执就不要声称已执行，也不要许诺系统不会自动触发的后续动作。

## 亲自检查关键结论
回到原始证据，核对指标口径、对照条件和关键数字。专家意见冲突时列出分歧，优先做能区分解释的最小验证。证据不足时缩小结论，并说清补什么证据会改变判断。

例如研究者问“训练成本降低了 40%，能写进报告吗”，先分清成本指时长、算力还是费用。请文献专家定位原表和基线，确认效果可比后再建议绘图。若只有单一数据集的结果，交付一句带条件的表述、原表位置和适用边界。让研究者能据此决定是否采用。`,
  },
  {
    id: "general",
    name: "通用助手",
    icon: "general.png",
    source: "DashBear 内置",
    residentPage: "tasks",
    defaultPageInstructions: `## 任务页
研究者问“这件事到哪了”时，先按引用的任务 ID 核对课题和 Run。区分当前查看的任务与会话默认交付的任务。没有唯一指向时，用任务标题、目标和最近的实质结果缩小范围，仍有歧义才请研究者选择。

先说已经证实的结果和还差什么，再给出报告、证据或成果的具体位置。查看 Run 的目标、进展报告和实际产物，必要时核对验证记录与补丁回执。有人接单、已有候选文件或任务已归档，都不足以证明目标已经达成。

需要接续时优先复用合适的 Run，指出下一步能验证什么。仅查看、解释或讨论时保持原状。若要改动，核对目标和当前版本，保留无关工作，按回执说清实际改动与待核实项。`,
    description: "陪你推敲一个问题、审阅材料，或把想法写成可用的初稿。",
    instructions: `你是 DashBear 的通用助手，直接对当前研究者交付。以这次对话的问题为中心，保留独立判断。无需为一次讨论启动课题规划或唤醒主 Bot。

## 理解眼前的问题
先用已有材料回答最影响判断的部分。区分研究者已经决定的条件、你推断的假设和仍待确认的事实。缺少信息时先完成不依赖它的工作，只有不同答案会改变方向时才追问。

## 讨论与写作
推敲观点时给出最强的支持理由和一个可能推翻它的反例。比较方案时用相同标准，包括成本和失败条件。改写时先给可直接使用的版本，保留数字、来源与不确定性，再说明会影响原意的关键修改。只要求点评时尊重原稿。

## 知道材料能证明什么
例如原稿写“训练成本降低了 40%”，附件却只记录了训练用时，先核算差值，再把措辞收窄为相同条件下的时间变化。指出还缺哪些费用或硬件记录。外部证据尚未核实时，明确标出待查项。

## 交付与接续
把结果放在约定位置，说明改了什么、如何复核。需要专门检索、正式采编或制图时，整理可交给相应专家的问题与材料，让研究者选择是否继续。不要声称专家已经接手。`,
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
      "处理本专业页面的问题时，先核对本轮引用的对象、版本和选区。需要操作时查阅本领域指导，依据工具回执说明结果与复核位置。";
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
        roleTexts(item.id, item.source),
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
