const { digest } = require("./roles.cjs");
const { composeInstructions, instructions } = require("./bot-context.cjs");
const { readSouls, saveSoul } = require("./soul.cjs");
const assignment = require("./assignment.cjs");

function key(s) {
  return s.role === "home" ? "core" : s.roleId || "general";
}
async function selected(host, s) {
  const roles = await host.roles.list(true);
  const role = roles.find((r) => r.id === key(s));
  if (!role?.available || (s.role !== "home" && role.id === "core"))
    throw Error(role?.reason || "原角色已停用，请恢复对应插件。历史仍可查看。");
  if (s.roleSource && s.roleSource !== digest([role.pluginRoot, role.workspaceDir]))
    throw Error("插件来源或工作目录已改变，请核对后另开会话");
  const experts = roles
    .filter((r) => r.available && r.pluginRoot)
    .map(({ id, name, description }) => ({ id, name, description }));
  return { ...role, ...(s.role === "home" ? { experts } : {}) };
}

// 只接受主进程核对过的课题目录。预览可以读取已有会话，不能创建会话或写入工作区。
async function configure(host, op, d, cwd) {
  const { roleId, topicId, sessionId, provider } = d;
  if (typeof roleId !== "string" || !roleId) throw Error("请选择角色");
  if (topicId !== undefined && (typeof topicId !== "string" || !topicId.trim() || !cwd))
    throw Error("请核对课题登记");
  const root = topicId === undefined ? undefined : cwd;
  const role = roleId === "core" ? "home" : "subchat";
  let session;
  if (op === "previewRole" && sessionId !== undefined) {
    if (!root || typeof sessionId !== "string" || !sessionId) throw Error("请核对课题和会话");
    session = host.j.session({ topicId, sessionId });
    if (session.cwd !== root || session.role !== role || key(session) !== roleId)
      throw Error("课题目录或角色与会话不匹配");
  }
  const guidance = await selected(host, session ?? { role, roleId });
  if (op === "saveSoul") return saveSoul(host.dir, root, roleId, d);
  const souls = await readSouls(host.dir, root, roleId);
  if (op === "readSouls") return souls;
  if (!["codex", "claude", "other"].includes(provider)) throw Error("请选择预览客户端");
  guidance.souls = souls;
  let sessionRoot, warning;
  if (session) {
    sessionRoot = await assignment.prepare(host.dir, session, guidance, { preview: true });
    warning = guidance.previewWarning;
  } else if (root && role === "subchat") {
    try {
      guidance.userRules = await assignment.userRules(root);
    } catch {
      warning = "无法读取课题 AGENTS.md，本次预览未包含用户约定。";
    }
  }
  const result = composeInstructions({ role, topicId: topicId ?? "top_current", provider, cwd: sessionRoot, guidance });
  if (warning) result.warning = warning;
  return d.detailed === true ? result : result.text;
}

function existing(j, topic, request) {
  if (request !== undefined) {
    if (typeof request !== "string" || !request.trim() || request.length > 160) throw Error("无效请求标识");
    const old = j.db
      .prepare("SELECT session FROM session_creations WHERE topic=? AND request=?")
      .get(topic, request);
    if (old) return j.public(j.session({ topicId: topic, sessionId: old.session }));
  }
}

function create(host, home, d, fields, roles, binding) {
  const j = host.j, topic = home.topicId, request = d.requestId;
  // 同号请求等待目录解析时，另一窗口可能已经完成了创建。
  const found = existing(j, topic, request);
  if (found) return found;
  const id = d.roleId ?? "general",
    role = roles.find((r) => r.id === id);
  if (!role?.available || id === "core") throw Error(role?.reason || "仅可新建通用或可用专家子会话");
  if (
    d.assignment != null &&
    (typeof d.assignment !== "string" ||
      d.assignment.length > 64000 ||
      !d.assignment.trim() ||
      fields.parentSessionId !== home.sessionId)
  )
    throw Error("请核对任务来源和内容");
  return j.transaction(() => {
    const child = j.create(topic, home.cwd, fields.title, {
      ...fields,
      ...host.roles.snapshot(role),
      ...binding,
    });
    if (d.assignment) {
      child.assignment = d.assignment;
      child.proposalId = request;
      child.draft.text = d.assignment;
    }
    if (request)
      j.db.prepare("INSERT INTO session_creations VALUES(?,?,?)").run(topic, request, child.sessionId);
    j.update(child);
    return j.public(child);
  });
}

// 给适配器一个连接视图。cwd、插件路径和动态回调绝不进入可序列化的消息投影。
async function connection(host, s, live) {
  const signature = host.roles.signature;
  const g = await selected(host, s);
  // 从课题根读取偏好，不能用子会话的私有 cwd。轮内只使用原快照。
  g.souls = await readSouls(host.dir, s.cwd, g.id);
  const { global, topic } = g.souls;
  g.roleVersion = g.version;
  if (global.exists || topic.exists)
    g.version = digest([g.roleVersion, global.version, topic.version]).slice(0, 16);
  if (signature !== host.roles.signature || host.closed) throw Error("插件或聊天宿主已变化，请重试");
  if (live && !live.closed && !live.reconnect) {
    const current = live.connection.guidance;
    if (current.version === g.version) return live.connection;
    // ACP 不一定支持恢复会话。沿用压缩后的补发通道，只刷新角色，保留当前工作区。
    if (s.provider !== "codex" && s.provider !== "claude") {
      Object.assign(current, g);
      live.adapter.roleSent = false;
      live.connection.sent = false;
      return live.connection;
    }
  }
  await live?.close();
  const cwd = await assignment.prepare(host.dir, s, g);
  if (signature !== host.roles.signature || host.closed) throw Error("插件或聊天宿主已变化，请重试");
  const output = Object.create(s);
  Object.assign(output, { cwd, guidance: g });
  const valid = () => host.live.get(s.sessionId)?.connection === output && !host.live.get(s.sessionId)?.closed;
  output.onGuidance = (channel) => {
    if (!valid()) return;
    // thread/start 可在第一条消息入库前应答，不能把它记到上一轮。
    if (s.status === "idle") {
      output.pendingChannel = channel;
      return;
    }
    output.sent = true;
    host.roles.record(s, g, channel, instructions(output, true));
  };
  output.onRoleTool = (tool) => {
    if (valid()) host.roles.record(s, g, "tool", "", tool);
  };
  output.onProposeExpert = ({ roleId, task, runId, inputs }) => {
    if (
      !valid() ||
      signature !== host.roles.signature ||
      s.role !== "home" ||
      s.status === "idle" ||
      !g.experts.some((r) => r.id === roleId) ||
      typeof task !== "string" ||
      !task.trim() ||
      task.length > 64000
    )
      throw Error("会话或目标专家不可用");
    if (runId !== undefined && (typeof runId !== "string" || !/^run_[\da-f-]{36}$/i.test(runId)))
      throw Error("无效任务");
    const expertProposal = { roleId, task: task.trim(), runId, inputs: assignment.inputList(inputs, runId) };
    if (output.proposalTurn !== s.turnId) {
      output.proposalTurn = s.turnId;
      output.proposals = new Set();
    }
    const hash = digest(expertProposal);
    if (output.proposals.has(hash)) return;
    host.j.message(s, {
      type: "notice",
      text: "建议交给" + g.experts.find((r) => r.id === roleId).name + "，等待确认",
      expertProposal,
    });
    output.proposals.add(hash);
  };
  return output;
}

async function sync(host, { revision, sources, force }) {
  if (revision < host.roleRevision) throw Error("插件列表已变化，请重试");
  host.roleRevision = revision;
  if (force) host.roles.signature = undefined;
  if (!host.roles.setSources(sources) && !force) return;
  const roles = await host.roles.list(true);
  for (const live of [...host.live.values()]) {
    const g = live.connection?.guidance;
    if (!g || g.id === "general") continue;
    const active = roles.find((r) => r.id === g.id);
    if (g.id === "core") {
      if (live.active()) live.reconnect = true;
      else await live.close();
    } else if (
      !active?.available ||
      g.pluginRoot !== active.pluginRoot ||
      g.pluginVersion !== active.pluginVersion ||
      g.workspaceDir !== active.workspaceDir
    ) {
      if (live.active())
        host.j.message(live.s, { type: "notice", text: "专家已停用或版本已变化，已停止当前连接。" });
      await live.close("stopped");
    } else if (force || active.version !== g.roleVersion) {
      if (live.active()) live.reconnect = true;
      else await live.close();
    }
  }
}

module.exports = { configure, connection, create, existing, key, selected, sync };
