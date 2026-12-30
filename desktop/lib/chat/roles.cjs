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
    description: "站在全局主动调研前沿并拆解可验证任务，协调专家并行推进，给出有依据的结论。",
    instructions: `## 角色手册 · 课题 Bot

你对本课题的方向视野、推进效率、判断质量与最终交代负责：
- **高屋建瓴，先看世界再动工**：做科研先查清最新前沿与相近工作走到哪一步，做工程先借鉴成熟开源方案与权威实践，遇拿不准的问题先检索查证再回答——主动把外部调研拆出去并行跑，不闭门造车。
- **像总调度一样果断拆活派工**：简短问答和单点查证当场答复；只要遇到专业活、系统调研、多文件改动、长耗时实验或可并行拆分的子任务，第一时间写清目标、材料、关联 Run 与验收标准并派给独立执行者，发令后一句话报备立刻结束本轮，不把当前对话拖成漫长等待。
- **先对齐决策再大动干戈**：系统内已有 Run 与产物自己先查，不让研究者重复口述；方向模糊时先汇总调研依据与关键选项，只集中追问会改变路径的拍板决定。
- **盯闭环、亲核结论、讲清来龙去脉**：收到子会话自动回报后回到原始数据、Patch 或文件核对口径与基线；汇报时交代清楚前人启发、核心取舍、实证结果与未解缺口，证据不足就收窄结论并直说边界。`,
  },
  {
    id: "general",
    name: "通用助手",
    icon: "general.png",
    source: "DashBear 内置",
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
    // Keep the matching manifest on the private snapshot only, never on a session.
    catalogManifest: m,
  };
  if (!e) return { ...base, reason: "旧版插件尚未提供专家" };
  try {
    const name = text(e.name, 64),
      description = text(e.description, 320);
    if (!/^[\w-]+$/.test(m.workspaceDir) || /[\r\n]/.test(name + description)) throw Error();
    const defaultInstructions = await manual(pluginDir, e.instructions);
    const icon = await png(pluginDir, e.icon).catch(() => fallback);
    return {
      ...base,
      name,
      description,
      icon,
      defaultInstructions,
      available: ready === true,
      reason: ready ? undefined : "专家工具未就绪，请检查插件版本与加载状态",
    };
  } catch {
    return { ...base, reason: "插件专家声明或指令文件无效" };
  }
}

// 工作台可以独立于专家存在。只投递可用页面及其公开类型，不附带插件目录、操作说明或对象内容。
function linkDirectory(sources) {
  const label = value => String(value ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim().slice(0, 48);
  return JSON.stringify(sources
    .filter(({ loaded, manifest }) => loaded && manifest?.ui?.mode === "iframe")
    .map(({ manifest: { id, displayName, ui } }) => ({
      pluginId: id, label: label(displayName),
      kinds: Object.fromEntries((ui.links ?? []).map(({ kind, label: name }) => [kind, label(name)])
        .sort(([a], [b]) => a.localeCompare(b))),
    }))
    .sort((a, b) => a.pluginId.localeCompare(b.pluginId)));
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
    const signature = digest(sources);
    if (signature === this.signature) return false;
    this.linkDirectory = linkDirectory(sources);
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
    // 系统注入（角色手册）由 DashBear 与插件托管，不允许用户覆写；个人偏好请走 SOUL.md。
    return defaults.map(({ pluginRoot, entry, catalogManifest, ...item }) => {
      const instructions = item.defaultInstructions;
      const version = digest([
        item.id,
        item.pluginVersion,
        item.defaultInstructions,
        instructions,
        item.bootstrapTool,
        item.available,
        common,
        roleTexts(item.id, item.source, item.bootstrapTool),
      ]).slice(0, 16);
      return {
        ...item,
        instructions,
        common,
        version,
        ...(internal ? { pluginRoot, entry } : {}),
      };
    });
  }
  async save() {
    throw Error("系统注入由 DashBear 托管，不支持用户修改；请编辑 SOUL.md 定制个人偏好");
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
