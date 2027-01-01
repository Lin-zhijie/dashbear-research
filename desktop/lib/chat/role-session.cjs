const { digest } = require("./roles.cjs");
const { composeInstructions, previewDetails, systemPrefixVersion, soulInfo } = require("./bot-context.cjs");
const { readSouls, saveSoul } = require("./soul.cjs");
const assignment = require("./assignment.cjs");
const { receiver, topicBot } = require("./residents.cjs");

function key(s) {
  return topicBot(s) ? "core" : s.roleId || "general";
}
async function selected(host, s) {
  const roles = await host.roles.list(true);
  const role = roles.find((r) => r.id === key(s));
  if (!role?.available || (!topicBot(s) && role.id === "core"))
    throw Error(role?.reason || "原角色已停用，请恢复对应插件。历史仍可查看。");
  checkSource(s, role);
  role.linkDirectory = host.roles.linkDirectory;
  if (!receiver(s)) return role;
  const experts = roles
    .filter((r) => r.available && (r.pluginRoot || r.id === "general"))
    .map(({ id, name, description }) => ({ id, name, description }));
  return { ...role, experts };
}

function checkSource(s, role) {
  if (s.roleSource && s.roleSource !== digest([role.pluginRoot, role.workspaceDir]))
    throw Error("插件来源或工作目录已改变，请核对后另开会话");
}

// 只接受主进程核对过的课题目录。预览可以读取已有会话，不能创建会话或写入工作区。
async function configure(host, op, d, cwd) {
  const { roleId, topicId, sessionId, provider } = d;
  if (typeof roleId !== "string" || !roleId) throw Error("请选择角色");
  if (topicId !== undefined && (typeof topicId !== "string" || !topicId.trim() || !cwd))
    throw Error("请核对课题登记");
  const root = topicId === undefined ? undefined : cwd;
  let role = roleId === "core" ? "home" : "subchat";
  let session;
  if (op === "previewRole" && sessionId !== undefined) {
    if (!root || typeof sessionId !== "string" || !sessionId) throw Error("请核对课题和会话");
    session = host.j.session({ topicId, sessionId });
    if (roleId === "core" && session.role === "parallel") role = session.role;
    if (session.cwd !== root || session.role !== role || key(session) !== roleId)
      throw Error("课题目录或角色与会话不匹配");
  }
  const identity = session ?? { role, roleId };
  if (d.residentPage !== undefined) throw Error("页面身份已停用，请选择角色或原会话");
  const guidance = await selected(host, identity);
  if (op === "saveSoul") return saveSoul(host.dir, root, roleId, d);
  if (op === "readSouls") {
    const files = await readSouls(host.dir, root, roleId, d.sharedOnly === true);
    return { ...files, merged: soulInfo(files).body };
  }
  if (!["codex", "claude", "other"].includes(provider)) throw Error("请选择预览客户端");
  // 系统注入页只读取系统段落。偏好单独管理，文件损坏也不影响查看手册。
  if (d.systemOnly !== true) guidance.souls = await readSouls(host.dir, root, roleId);
  if (receiver(identity) && typeof host.routingSnapshot === "function") {
    guidance.routing = await host.routingSnapshot();
  }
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
  const view = {
    role, roleId, residentPage: session?.residentPage,
    topicId, provider, cwd: sessionRoot ?? (role === "home" ? root : undefined), guidance,
  };
  const result = composeInstructions(view);
  if (warning) result.warning = warning;
  return d.detailed === true ? { ...result, ...previewDetails(view) } : result.text;
}

function existing(j, topic, request, d) {
  if (d?.residentPage !== undefined) throw Error("新建会话不能指定常驻身份");
  if (request !== undefined) {
    if (typeof request !== "string" || !request.trim() || request.length > 160) throw Error("无效请求标识");
    const old = j.db
      .prepare("SELECT session FROM session_creations WHERE topic=? AND request=?")
      .get(topic, request);
    if (old) {
      const s = j.session({ topicId: topic, sessionId: old.session });
      if (d && ((d.parallel === true) !== (s.role === "parallel") || d.parentSessionId !== s.parentSessionId || (d.assignment != null) !== !!s.assignment))
        throw Error("请求与原派工来源不匹配");
      return j.public(s);
    }
  }
}

function checkAssignment(j, home, d, roles) {
  if (typeof d.assignment !== "string" || d.assignment.length > 64000 || !d.assignment.trim() ||
      typeof d.parentSessionId !== "string") throw Error("请核对任务来源和内容");
  const source = j.session({ topicId: home.topicId, sessionId: d.parentSessionId });
  const current = roles.find((item) => item.id === key(source));
  if (!receiver(source) || source.archived || source.cwd !== home.cwd || !current?.available)
    throw Error("请从本课题的 Bot 发起派工");
  checkSource(source, current);
  // 建议卡确认后允许用户修改任务、材料与角色。核对原建议归属，不相信窗口传入的身份。
  const card = d.requestId && j.db.prepare("SELECT session,data FROM messages WHERE id=?").get(d.requestId);
  if (card) {
    const m = JSON.parse(card.data);
    if (card.session !== source.sessionId || m.type !== "notice" || m.inherited || !m.expertProposal)
      throw Error("委派建议与来源会话不匹配");
  } else if (!topicBot(source)) {
    // 课题 Bot 也可从消息菜单手工派工。
    throw Error("请核对原会话的委派建议");
  }
}

function create(host, home, d, fields, roles, binding) {
  const j = host.j, topic = home.topicId, request = d.requestId;
  // 同号请求等待目录解析时，另一窗口可能已经完成了创建。
  const found = existing(j, topic, request, d);
  if (found) return found;
  const id = d.roleId ?? "general",
    role = roles.find((r) => r.id === id);
  const parallel = d.parallel === true;
  if (!role?.available) throw Error(role?.reason || "请选择可用的角色");
  if ((id === "core") !== parallel) throw Error("请通过新建副课题 Bot 打开独立对话");
  if (parallel && (d.parentSessionId || d.assignment != null || d.reportToParent || d.autoSend ||
      binding?.linkedRuns?.length || binding?.linkedRunId || binding?.linkedArtifacts?.length))
    throw Error("副课题 Bot 不能作为派工或绑定工作区的执行者");
  if (d.assignment != null && !d.internalDispatch) checkAssignment(j, home, d, roles);
  return j.transaction(() => {
    const child = j.create(topic, home.cwd, fields.title, {
      ...fields,
      ...host.roles.snapshot(role),
      ...(parallel ? {} : binding),
    }, parallel ? "parallel" : "subchat");
    if (d.assignment) {
      child.assignment = d.assignment;
      child.proposalId = request;
      child.draft.text = d.assignment;
    }
    if (typeof d.dispatchKey === "string" && d.dispatchKey.trim()) {
      child.dispatchKey = d.dispatchKey.trim();
    }
    if (request)
      j.db.prepare("INSERT INTO session_creations VALUES(?,?,?)").run(topic, request, child.sessionId);
    j.update(child);
    return j.public(child);
  });
}

// 给适配器一个连接视图。cwd、插件路径和动态回调绝不进入可序列化的消息投影。
async function connection(host, s, live) {
  if (s.topicCreator) {
    if (live && !live.closed && !live.reconnect) {
      const guidance = live.connection.guidance;
      guidance.souls = await readSouls(host.dir, undefined, "core").catch(() => guidance.souls);
      return live.connection;
    }
    await live?.close();
    const [roles, souls] = await Promise.all([
      host.roles.list(true).catch(() => []),
      readSouls(host.dir, undefined, "core").catch(() => undefined),
    ]);
    const core = roles.find((r) => r.id === "core");
    const g = {
      ...(core || {}),
      id: "topic-creator",
      version: core?.version || "1",
      roleVersion: core?.version || "1",
      ...(souls ? { souls } : {}),
    };
    const output = Object.create(s);
    Object.assign(output, { cwd: s.cwd, guidance: g });
    g.systemVersion = systemPrefixVersion(output);
    g.version = g.systemVersion;
    const generation = s.generation + 1;
    const valid = () =>
      !host.closed &&
      s.generation === generation &&
      host.live.get(s.sessionId)?.connection === output &&
      !host.live.get(s.sessionId)?.closed;
    output.onCreateTopic = async (validated) => {
      if (!valid() || s.status === "idle" || !s.turnId) throw Error("当前轮次已结束，无法执行建课题操作");
      return host.executeCreateTopic(s, validated);
    };
    return output;
  }
  const signature = host.roles.signature;
  const g = await selected(host, s);
  // 从课题根读取偏好，不能用子会话的私有 cwd。轮内只使用原快照。
  // SOUL.md 与系统规则热更新一律走 Append-Only 增量上下文块，不导致活连接断线或破坏 KV 缓存前缀。
  const [souls, routing] = await Promise.all([
    readSouls(host.dir, s.cwd, g.id),
    receiver(s) && typeof host.routingSnapshot === "function" ? host.routingSnapshot() : Promise.resolve(undefined),
  ]);
  g.souls = souls;
  if (routing !== undefined) g.routing = routing;
  g.roleVersion = g.version;
  if (signature !== host.roles.signature || host.closed) throw Error("插件或聊天宿主已变化，请重试");
  if (live && !live.closed && !live.reconnect && !s.pendingPrefixRefresh) {
    const current = live.connection.guidance;
    const preserved = {
      topicRoot: current.topicRoot,
      residentRoot: current.residentRoot,
      userRules: s.role === "subchat" ? await assignment.userRules(s.cwd).catch(() => current.userRules) : undefined,
    };
    Object.assign(current, g, preserved);
    if (s.role === "subchat") assignment.syncGuidance(s, current);
    current.systemVersion = systemPrefixVersion(live.connection);
    current.version = current.systemVersion;
    return live.connection;
  }
  await live?.close();
  const root = await assignment.prepare(host.dir, s, g);
  const cwd = await assignment.resumeDirectory(host.dir, s, root);
  if (signature !== host.roles.signature || host.closed) throw Error("插件或聊天宿主已变化，请重试");
  const output = Object.create(s);
  Object.assign(output, { cwd, guidance: g });
  g.systemVersion = systemPrefixVersion(output);
  g.version = g.systemVersion;
  // Live 构造时递增一次。旧连接即使保有同一会话对象也不能借下一次连接继续协作。
  const generation = s.generation + 1;
  const valid = () => !host.closed && s.generation === generation &&
    host.live.get(s.sessionId)?.connection === output && !host.live.get(s.sessionId)?.closed;
  if (host.openPane && !s.residentPage && (topicBot(s) || s.role === "subchat")) {
    output.onOpenPane = (href, signal) => {
      const live = host.live.get(s.sessionId);
      const messageId = live?.paneOrigin, turn = s.turnId;
      const current = () => valid() && !s.archived && !live.redirecting && s.status !== "idle" &&
        turn && turn === s.turnId && messageId && live.paneOrigin === messageId && !host.isConsultation(s);
      if (!current()) throw Error("只有当前用户发起的对话轮次能打开右栏。");
      return host.openPane({ topicId: s.topicId, sessionId: s.sessionId, messageId, href }, signal, current);
    };
  }
  if (!receiver(s)) return output;
  const checkTurn = () => {
    // 热连接在插件/角色目录同步后会被复用以保住 KV 缓存，因此不再比对连接创建时的静态 roles.signature；
    // 活连接身份由 valid() 保障，专家可用性由同步更新的 g.experts 实时校验。
    if (!valid() || s.status === "idle" || !s.turnId || host.isConsultation?.(s))
      throw Error("当前轮次不能发起协作");
  };
  output.onPageCollaboration = async (request) => {
    checkTurn();
    const turn = s.turnId;
    const result = await host.pageCollaboration(s, request);
    checkTurn();
    if (s.turnId !== turn) throw Error("原协作轮次已结束");
    return result;
  };
  output.onReviewWorkerApproval = async (input) => {
    checkTurn();
    return host.reviewWorkerApproval(s, input);
  };
  output.onAnswerWorkerQuestion = async (input) => {
    checkTurn();
    return host.answerWorkerQuestion(s, input);
  };
  output.onSteerWorker = async (input) => {
    checkTurn();
    return host.steerWorker(s, input);
  };
  output.onAskUser = async (input) => {
    checkTurn();
    return host.askUserDecision(s, input);
  };
  output.onProposeExpert = ({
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
  }) => {
    checkTurn();
    if (
      !g.experts.some((r) => r.id === roleId) ||
      typeof task !== "string" ||
      !task.trim() ||
      task.length > 64000
    )
      throw Error("会话或目标专家不可用");
    if (runId !== undefined && (typeof runId !== "string" || !/^run_[\da-f-]{36}$/i.test(runId)))
      throw Error("无效任务");
    const normalizedArtifactRefs = [
      ...(typeof artifactRef === "string" && artifactRef.trim() ? [artifactRef.trim()] : []),
      ...(Array.isArray(artifactRefs)
        ? artifactRefs.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
        : []),
    ];
    const uniqueArtifactRefs = [...new Set(normalizedArtifactRefs)];
    const cleanIdempotencyKey =
      typeof idempotencyKey === "string" && idempotencyKey.trim() ? idempotencyKey.trim() : undefined;
    const expertProposal = {
      roleId,
      task: task.trim(),
      runId,
      ...(uniqueArtifactRefs.length ? { artifactRefs: uniqueArtifactRefs } : {}),
      ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
      inputs: assignment.inputList(inputs, runId),
    };
    if (output.proposalTurn !== s.turnId) {
      output.proposalTurn = s.turnId;
      output.proposals = new Set();
    }
    const hash = digest(expertProposal);
    if (output.proposals.has(hash)) return;
    output.proposals.add(hash);
    if (host.policy?.dispatch?.autoStart === true && typeof host.dispatchWorker === "function") {
      return host
        .dispatchWorker(s, {
          roleId,
          title,
          task: task.trim(),
          runId,
          ...(uniqueArtifactRefs.length ? { artifactRefs: uniqueArtifactRefs } : {}),
          inputs,
          tier,
          provider,
          model,
          effort,
          ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
        })
        .then((dispatched) => ({
          dispatched,
          reused: Boolean(dispatched?.reused),
        }));
    }
    host.j.message(s, {
      type: "notice",
      text: "建议交给" + g.experts.find((r) => r.id === roleId).name + "，等待确认",
      expertProposal,
    });
  };
  return output;
}

async function sync(host, { revision, sources, force }) {
  if (revision < host.roleRevision) throw Error("插件列表已变化，请重试");
  host.roleRevision = revision;
  if (force) host.roles.signature = undefined;
  if (!host.roles.setSources(sources) && !force) return;
  try {
    require("./role-tools.cjs").clearLoadedPlugins?.();
  } catch {}
  const roles = await host.roles.list(true);
  const experts = roles
    .filter((r) => r.available && (r.pluginRoot || r.id === "general"))
    .map(({ id, name, description }) => ({ id, name, description }));
  for (const live of [...host.live.values()]) {
    const g = live.connection?.guidance;
    if (!g || (g.id === "general" && !receiver(live.s))) continue;
    const active = roles.find((r) => r.id === g.id);
    if (g.id === "core" || g.id === "general") {
      // 无论当前是否正在回复，实时刷新可委派专家目录，避免热连接在插件刷新后误拒派工或派向已卸载插件。
      g.experts = experts;
      if (!live.active()) {
        // 系统规则文本与专家目录变化均不强杀连接，同步内存快照后下一轮自动走热注入，保住 KV 缓存前缀。
        if (active) {
          g.instructions = active.instructions;
          g.common = active.common;
          g.roleVersion = active.version;
          g.systemVersion = systemPrefixVersion(live.connection);
          g.version = g.systemVersion;
        }
      }
    } else if (
      !active ||
      g.pluginRoot !== active.pluginRoot ||
      g.workspaceDir !== active.workspaceDir
    ) {
      const reason = "专家已停用或目录已变化，已停止当前连接。";
      if (live.active()) {
        await live.close("plugin_changed", { reason });
      } else {
        await live.close("stopped");
      }
    } else if (!active.available || g.pluginVersion !== active.pluginVersion) {
      // 插件仍在目录中但正重构建/版本升级：绝不强杀正在执行任务的专家，标记下轮重连切到新版。
      if (live.active()) {
        live.reconnect = true;
      } else {
        await live.close("stopped");
      }
    } else if (!live.active()) {
      g.instructions = active.instructions;
      g.common = active.common;
      g.roleVersion = active.version;
      g.systemVersion = systemPrefixVersion(live.connection);
      g.version = g.systemVersion;
      if (receiver(live.s)) g.experts = experts;
    }
  }
}

module.exports = { configure, connection, create, existing, key, selected, sync };
