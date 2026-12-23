// 关联是工作提示。真实位置由内核与磁盘登记提供，聊天界面只提交 ID。
const fs = require("node:fs/promises");
const path = require("node:path");
const { assertInside } = require("../../../shared/plugin-discovery.cjs");
const { removeManagedBlock } = require("../../../shared/agent-attachments.cjs");

function parts(relative) {
  if (!relative) return [];
  if (typeof relative !== "string" || relative.length > 1024) throw Error("无效相对路径");
  const list = relative.replaceAll("\\", "/").split("/");
  if (
    list.some(
      (p) =>
        !p ||
        p.startsWith(".") ||
        /[:*?"<>|\x00-\x1f]|[. ]$/.test(p) ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
    )
  )
    throw Error("仅支持普通子目录与文件");
  return list;
}

async function directory(base, relative, mode = "inspect") {
  let dir = await fs.realpath(base);
  for (const part of parts(relative)) {
    dir = path.join(dir, part);
    if (mode === "create")
      await fs.mkdir(dir, { mode: 0o700 }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
    const st = await fs.lstat(dir).catch((e) => {
      if (mode !== "preview" || e.code !== "ENOENT") throw e;
    });
    if (!st) continue; // 尚未投递时仅推算路径，已有目录仍逐级核对。
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error("目标目录异常，已保留原文件");
  }
  return dir;
}
async function workspace(dir, s, mode = "create") {
  if (s.role !== "subchat") throw Error("仅子会话有独立工作区");
  return directory(dir, "assignments/" + s.sessionId, mode);
}

async function userRules(root) {
  const file = path.join(root, "AGENTS.md");
  let st;
  try {
    st = await fs.lstat(file);
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
  if (!st.isFile() || st.size > 1000000) throw Error("请检查课题 AGENTS.md");
  return removeManagedBlock(await fs.readFile(file, "utf8"))
    .replace(/^\uFEFF/, "")
    .trim();
}

function inputList(list, runId) {
  if (list == null) return;
  if (!Array.isArray(list) || list.length > 12 || (list.length && !runId))
    throw Error("请核对材料清单和任务来源");
  return [
    ...new Set(
      list.map((file) => {
        const clean = parts(file).join("/");
        if (
          !clean ||
          /(^|\/)(AGENTS(\.override)?\.md|CLAUDE(\.local)?\.md|.*\.(key|pem|pfx|p12))$/i.test(clean)
        )
          throw Error("请改用普通交付材料");
        return clean;
      }),
    ),
  ];
}

// 旧会话可能只存了 linkedRunId 或单个 boundRun。读取时投影，首次修改再改写，保留原目录中的文件。
function links(s) {
  if (Array.isArray(s.linkedRuns)) return s.linkedRuns;
  const id = s.runId || s.linkedRunId || s.boundRun?.id;
  if (!id) return [];
  const old = s.boundRun;
  return old?.id === id && old.topicId === s.topicId
    ? [{ id, title: old.title || id, directoryPath: old.directoryPath, status: old.status }]
    : [{ id, title: id, status: "unknown" }];
}

function current(s) {
  return Array.isArray(s.linkedRuns) ? s.currentRunId : links(s)[0]?.id;
}

function project(s) {
  const linkedRuns = links(s);
  const currentRunId = current(s);
  const inputRunId = s.inputRunId ?? (s.inputs?.length ? currentRunId : undefined);
  return {
    linkedRuns, currentRunId, runIds: linkedRuns.map((r) => r.id),
    // 旧版入口仍可直接跳转到当前任务。
    runId: currentRunId, linkedRunId: currentRunId, inputRunId,
  };
}

function requested(d) {
  const ids = d.runIds ?? [d.runId || d.linkedRunId].filter(Boolean);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !/^run_[\w-]+$/.test(id) || id.length > 160))
    throw Error("任务标识无效");
  if (d.currentRunId != null && !ids.includes(d.currentRunId)) throw Error("请从已关联任务中选择当前任务");
  return [...new Set(ids)];
}

async function inspect(s, run, includeArchived = false) {
  if (run.status !== "active" || !run.directoryPath) return;
  const rel = path.relative(s.cwd, assertInside(s.cwd, run.directoryPath)).replaceAll("\\", "/");
  if (!rel.startsWith("runs/")) return;
  const root = await directory(s.cwd, rel);
  const file = path.join(root, "run.json");
  if (!(await fs.lstat(file)).isFile()) return;
  const marker = JSON.parse(await fs.readFile(file, "utf8"));
  if (marker.id !== run.id || marker.topicId !== s.topicId) return;
  if (includeArchived && marker.status === "archived")
    return { id: run.id, title: run.title, status: "archived" };
  if (marker.status !== "active") return;
  return { id: run.id, title: marker.title || run.title || run.id, status: "active", directoryPath: root };
}

async function resolveOne(host, s, id, known, refresh) {
  // 常规投递只读已关联任务的标记。新增、迁移、恢复和显式刷新才向内核查询。
  if (known?.directoryPath) {
    const local = await inspect(s, known, !host).catch(() => undefined);
    if (local) return local;
  }
  if (known?.status === "archived" && !refresh) return known;
  const actual = await host?.lookupRun?.(s.topicId, id);
  if (actual?.id === id && actual.topicId === s.topicId) {
    const active = await inspect(s, actual).catch(() => undefined);
    if (active) return active;
    if (actual.status !== "active" && known)
      return { id, title: actual.title || known.title, status: actual.status || "unavailable" };
  }
  if (known) return { id, title: known.title, status: "unavailable" };
  throw Error("任务不属于当前课题、已归档或无法核实，请刷新后重试");
}

async function resolve(host, s, ids, refresh = false) {
  const old = new Map(links(s).map((run) => [run.id, run]));
  const result = [];
  // 限制同时访问的任务数，保持用户给出的顺序。
  for (let i = 0; i < ids.length; i += 6) {
    result.push(...await Promise.all(ids.slice(i, i + 6).map((id) => resolveOne(host, s, id, old.get(id), refresh))));
  }
  return result;
}

async function initial(host, home, d) {
  const ids = requested(d);
  // 兼容旧客户端把单个 ID 当作纯标签传入的情况，在核对前不赋予真实目录。
  if (!host.lookupRun && d.linkedRunId && !d.runId && !d.runIds)
    return { linkedRunId: d.linkedRunId };
  const linkedRuns = await resolve(host, home, ids);
  const currentRunId = d.currentRunId ?? ids[0];
  const inputRunId = d.inputRunId || d.runId || currentRunId;
  const inputs = inputList(d.inputs, inputRunId);
  if (inputs?.length && !ids.includes(inputRunId)) throw Error("请关联重点材料所在的任务");
  return { linkedRuns, currentRunId, ...(inputs?.length ? { inputs, inputRunId } : {}) };
}

function activeRun(runs, wanted) {
  const active = runs.filter((r) => r.status === "active");
  return active.find((r) => r.id === wanted) ?? active[0];
}

function activeRunRootsKey(runs) {
  return JSON.stringify(
    runs
      .filter((r) => r.status === "active" && r.directoryPath)
      .map((r) => r.directoryPath)
      .sort(),
  );
}

function syncGuidance(s, g) {
  if (!g) return;
  const runs = links(s).filter((run) => run.status === "active" && run.directoryPath);
  g.runs = runs;
  const selected = runs.find((run) => run.id === current(s));
  g.currentRunId = selected?.id;
  const source = runs.find((run) => run.id === s.inputRunId);
  if (source && s.inputs?.length) {
    g.materials = s.inputs.map((file) => path.join(source.directoryPath, "artifacts", ...parts(file)));
  } else {
    delete g.materials;
  }
}

async function update(host, s, d, refresh = false) {
  if (s.role !== "subchat") throw Error("仅子会话可关联任务");
  const before = project(s);
  const prevRoots = activeRunRootsKey(before.linkedRuns);
  if (!d && !before.runIds.length) return;
  if (d && ((d.expectedRunIds && JSON.stringify(d.expectedRunIds) !== JSON.stringify(before.runIds)) ||
      (d.expectedCurrentRunId !== undefined && d.expectedCurrentRunId !== (before.currentRunId ?? null))))
    throw Error("其他窗口已更改关联，请重新打开工作区核对");
  const ids = d ? requested(d) : before.runIds;
  const runs = await resolve(host, s, ids, refresh);
  if (host.closed) throw Error("聊天宿主已退出");
  const next = activeRun(runs, d?.currentRunId ?? before.currentRunId);
  if (d?.currentRunId && next?.id !== d.currentRunId)
    throw Error("当前任务不可用，请选择其他任务");
  if (s.linkedRuns && next?.id === before.currentRunId && JSON.stringify(runs) === JSON.stringify(before.linkedRuns))
    return;
  s.linkedRuns = runs;
  s.currentRunId = next?.id;
  delete s.runId;
  delete s.linkedRunId;
  delete s.boundRun;
  if (before.inputRunId && ids.includes(before.inputRunId)) s.inputRunId = before.inputRunId;
  else {
    delete s.inputs;
    delete s.inputRunId;
  }
  // 工作区清单走增量上下文块，不改写系统前缀。
  // 仅插件专家因活跃 Run 路径集合变化、需刷新子进程 DASHBEAR_EXPERT_RUN_ROOTS 环境变量时才重连；
  // 切换默认任务、更新材料或通用会话变更均不重连，下一轮自动增量下发最新清单。
  const live = host.live.get(s.sessionId);
  if (live && !live.closed) {
    const g = live.connection?.guidance;
    const isPluginExpert = g && !["core", "general"].includes(g.id);
    if (isPluginExpert && prevRoots !== activeRunRootsKey(runs)) {
      live.reconnect = true;
    }
  }
  host.j.update(s);
}

async function open(dir, s, folder, role, runId) {
  if (s.role !== "subchat") throw Error("仅子会话有独立工作区");
  if (folder === "resident" && role?.workspaceDir) return directory(s.cwd, role.workspaceDir, "create");
  if (folder === "run") {
    const run = links(s).find((r) => r.id === runId);
    const active = run && await inspect(s, run).catch(() => undefined);
    if (!active) throw Error("关联任务不可用，请刷新工作区");
    return active.directoryPath;
  }
  if (folder === "session") return workspace(dir, s);
  if (!["input", "work", "output"].includes(folder)) throw Error("文件夹不存在");
  return directory(await workspace(dir, s), folder, "create");
}

async function prepare(dir, s, g, { preview = false } = {}) {
  if (s.role === "home") return s.cwd;
  const mode = preview ? "preview" : "create";
  const root = await workspace(dir, s, mode);
  if (!preview)
    await Promise.all(["input", "work", "output"].map((name) => directory(root, name, "create")));
  g.topicRoot = s.cwd;
  g.userRules = await userRules(s.cwd);
  if (g.workspaceDir) g.residentRoot = await directory(s.cwd, g.workspaceDir, mode);
  // 投递前 update 已刷新关联。预览只核对已知位置的标记，不触发内核查询、回写或重连。
  const binding = preview ? project(s) : s;
  const runs = preview ? await resolve(undefined, s, binding.runIds) : links(s);
  if (preview && runs.some((run) => run.status === "unavailable"))
    g.previewWarning = "部分关联任务的目录未能在本机核实，发送时会重新查询。";
  g.runs = runs.filter((run) => run.status === "active" && run.directoryPath);
  const selected = preview ? activeRun(g.runs, binding.currentRunId) : g.runs.find((run) => run.id === current(s));
  g.currentRunId = selected?.id;
  const source = g.runs.find((run) => run.id === binding.inputRunId);
  if (source && s.inputs?.length)
    g.materials = s.inputs.map((file) => path.join(source.directoryPath, "artifacts", ...parts(file)));
  return root;
}

module.exports = { initial, project, update, syncGuidance, open, prepare, inputList, userRules };
