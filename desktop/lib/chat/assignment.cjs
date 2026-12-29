// 关联是工作提示。真实位置由内核、插件与磁盘登记提供，聊天界面只提交 ID 或产物引用。
const fs = require("node:fs/promises");
const path = require("node:path");
const { assertInside } = require("../../../shared/plugin-discovery.cjs");
const { removeManagedBlock } = require("../../../shared/agent-attachments.cjs");

const ARTIFACT_ID_SEGMENT = /^[a-z0-9][a-z0-9-]{0,47}$/;
const ARTIFACT_KEY_PATTERN = /^[\p{L}\p{N}_./-]{1,200}$/u;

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

// Claude 等 CLI 按启动时的目录字符串查找历史。只为迁移前已绑定的原会话使用旧名，
// 真实路径必须仍指向当前工作区。Codex 副本在迁移时已经用新目录恢复。
async function resumeDirectory(dir, s, root) {
  if (s.role !== "subchat" || !s.nativeId || s.provider === "codex") return root;
  const data = await fs.readFile(path.join(dir, "legacy-cwd.json"), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!data) return root;
  const { from, sessions } = JSON.parse(data);
  if (sessions?.[s.sessionId] !== s.nativeId) return root;
  const original = path.join(from, "assignments", s.sessionId);
  if (path.relative(root, await fs.realpath(original))) throw Error("原生会话的旧工作目录已改变，请检查迁移后的目录联接。");
  return original;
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

function artifactIdOf(pluginId, kind, key) {
  return `${pluginId}:${kind}:${key}`;
}

function parseArtifactRef(raw) {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 1024) throw Error("产物工作区引用无效");
    if (trimmed.startsWith("dashbear://plugin/")) {
      let parsed;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw Error("产物链接格式无效");
      }
      const segs = parsed.pathname.replace(/^\/+/, "").split("/").map((s) => decodeURIComponent(s));
      const [pluginId, kind, ...rest] = segs;
      const key = rest.join("/");
      const relPath = parsed.searchParams.get("path") || undefined;
      return normalizeArtifactRef({ pluginId, kind, key, path: relPath });
    }
    const colon = trimmed.split(":");
    if (colon.length >= 3) {
      const [pluginId, kind, ...rest] = colon;
      return normalizeArtifactRef({ pluginId, kind, key: rest.join(":") });
    }
    throw Error("产物引用请使用 dashbear://plugin/<插件>/<类型>/<标识> 或 <插件>:<类型>:<标识>");
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (typeof raw.id === "string" && !raw.pluginId && !raw.kind && !raw.key) {
      return parseArtifactRef(raw.id);
    }
    return normalizeArtifactRef(raw);
  }
  throw Error("产物工作区引用无效");
}

function normalizeArtifactRef(ref) {
  const pluginId = typeof ref?.pluginId === "string" ? ref.pluginId.trim() : "";
  const kind = typeof ref?.kind === "string" ? ref.kind.trim() : "";
  const key = typeof ref?.key === "string" ? ref.key.trim() : "";
  const relPath = typeof ref?.path === "string" && ref.path.trim() ? ref.path.trim() : undefined;
  if (!ARTIFACT_ID_SEGMENT.test(pluginId) || !ARTIFACT_ID_SEGMENT.test(kind) || !ARTIFACT_KEY_PATTERN.test(key)) {
    throw Error("产物工作区标识无效");
  }
  if (key.includes("..") || key.startsWith("/") || key.endsWith("/")) {
    throw Error("产物工作区标识无效");
  }
  return {
    id: artifactIdOf(pluginId, kind, key),
    pluginId,
    kind,
    key,
    ...(relPath ? { path: relPath } : {}),
  };
}

function requestedArtifacts(d) {
  if (!d) return undefined;
  const hasField =
    Object.hasOwn(d, "artifactRefs") ||
    Object.hasOwn(d, "artifactRef") ||
    Object.hasOwn(d, "linkedArtifacts");
  if (!hasField) return undefined;
  const rawList = Array.isArray(d.artifactRefs)
    ? d.artifactRefs
    : Array.isArray(d.linkedArtifacts)
      ? d.linkedArtifacts
      : d.artifactRef != null
        ? [d.artifactRef]
        : [];
  if (rawList.length > 6) throw Error("单个会话最多同时关联 6 个产物工作区");
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (item == null || item === "") continue;
    const norm = parseArtifactRef(item);
    if (seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  if (d.currentArtifactKey != null && d.currentArtifactKey !== "" && !seen.has(d.currentArtifactKey)) {
    throw Error("请从已关联产物中选择当前产物工作区");
  }
  return out;
}

// 旧会话可能只存了 linkedRunId 或单个 boundRun。读取时投影，首次修改再改写，保留原目录中的文件。
function links(s) {
  if (Array.isArray(s.linkedRuns)) return s.linkedRuns.map(({status, ...run}) =>
    status === "unavailable" ? {...run, unavailable:true} : run);
  const id = s.runId || s.linkedRunId || s.boundRun?.id;
  if (!id) return [];
  const old = s.boundRun;
  return old?.id === id && old.topicId === s.topicId
    ? [{ id, title: old.title || id, directoryPath: old.directoryPath }]
    : [{ id, title: id }];
}

function artifactLinks(s) {
  return Array.isArray(s.linkedArtifacts) ? s.linkedArtifacts : [];
}

function current(s) {
  return Array.isArray(s.linkedRuns) ? s.currentRunId : links(s)[0]?.id;
}

function currentArtifact(s) {
  const list = artifactLinks(s);
  if (!list.length) return undefined;
  if (s.currentArtifactKey && list.some((a) => a.id === s.currentArtifactKey && a.status === "active")) {
    return s.currentArtifactKey;
  }
  return list.find((a) => a.status === "active")?.id ?? s.currentArtifactKey;
}

function project(s) {
  const linkedRuns = links(s);
  const currentRunId = current(s);
  const linkedArtifacts = artifactLinks(s);
  const currentArtifactKey = currentArtifact(s);
  const inputRunId = s.inputRunId ?? (s.inputs?.length ? currentRunId : undefined);
  return {
    linkedRuns,
    currentRunId,
    runIds: linkedRuns.map((r) => r.id),
    linkedArtifacts,
    currentArtifactKey,
    artifactRefs: linkedArtifacts.map((a) => a.id),
    // 旧版入口仍可直接跳转到当前任务。
    runId: currentRunId,
    linkedRunId: currentRunId,
    inputRunId,
  };
}

function requested(d) {
  const ids = d.runIds ?? [d.runId || d.linkedRunId].filter(Boolean);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !/^run_[\w-]+$/.test(id) || id.length > 160))
    throw Error("任务标识无效");
  if (d.currentRunId != null && !ids.includes(d.currentRunId)) throw Error("请从已关联任务中选择当前任务");
  return [...new Set(ids)];
}

async function inspect(s, run) {
  if (!run.directoryPath) return;
  const rel = path.relative(s.cwd, assertInside(s.cwd, run.directoryPath)).replaceAll("\\", "/");
  if (!rel.startsWith("runs/")) return;
  const root = await directory(s.cwd, rel);
  const file = path.join(root, "run.json");
  if (!(await fs.lstat(file)).isFile()) return;
  const marker = JSON.parse(await fs.readFile(file, "utf8"));
  if (marker.id !== run.id || marker.topicId !== s.topicId) return;
  if (marker.relativeDirectory && marker.relativeDirectory.replaceAll("\\", "/") !== rel) return;
  return { id: run.id, title: marker.title || run.title || run.id, directoryPath: root };
}

async function inspectArtifact(s, item) {
  if (!item?.directoryPath) return;
  const rel = path.relative(s.cwd, assertInside(s.cwd, item.directoryPath)).replaceAll("\\", "/");
  if (!rel || rel.startsWith("runs/") || rel.startsWith(".")) return;
  const root = await directory(s.cwd, rel);
  const readmePath = item.readmePath || `${rel}/README.md`;
  const readmeExists = await fs
    .lstat(path.join(root, "README.md"))
    .then((st) => st.isFile())
    .catch(() => false);
  return {
    id: item.id || artifactIdOf(item.pluginId, item.kind, item.key),
    pluginId: item.pluginId,
    pluginName: item.pluginName || item.pluginId,
    kind: item.kind,
    key: item.key,
    title: item.title || item.key,
    relativeDir: rel,
    directoryPath: root,
    readmePath,
    readmeExists,
    ...(Array.isArray(item.subdirs) ? { subdirs: item.subdirs } : {}),
    status: "active",
  };
}

async function resolveOne(host, s, id, known) {
  // 预览只读本机标记。实际投递必须重新核实登记，避免已取消登记的旧目录继承写权限。
  if (!host && known?.directoryPath) {
    const local = await inspect(s, known).catch(() => undefined);
    if (local) return local;
  }
  const actual = await host?.lookupRun?.(s.topicId, id);
  if (actual?.id === id && actual.topicId === s.topicId) {
    const active = await inspect(s, actual).catch(() => undefined);
    if (active) return active;
  }
  if (known) return { id, title: known.title, unavailable: true };
  throw Error("任务不属于当前课题、已取消登记或无法核实，请刷新后重试");
}

async function resolveArtifactOne(host, s, ref, known, refresh) {
  if (known?.directoryPath && !refresh) {
    const local = await inspectArtifact(s, known).catch(() => undefined);
    if (local) return local;
  }
  const actual = await host?.lookupArtifact?.(s.topicId, ref);
  if (actual?.absoluteDir || actual?.directoryPath) {
    const active = await inspectArtifact(s, {
      ...ref,
      ...actual,
      directoryPath: actual.absoluteDir || actual.directoryPath,
      subdirs: Array.isArray(actual.subdirs)
        ? actual.subdirs.map((sub) => (typeof sub === "string" ? sub : sub.name)).filter(Boolean)
        : undefined,
    }).catch(() => undefined);
    if (active) return active;
  }
  if (known) return { ...known, status: "unavailable" };
  throw Error(`产物工作区不可用或未就绪：${ref.id}`);
}

async function resolve(host, s, ids) {
  const old = new Map(links(s).map((run) => [run.id, run]));
  const result = [];
  // 限制同时访问的任务数，保持用户给出的顺序。
  for (let i = 0; i < ids.length; i += 6) {
    result.push(...await Promise.all(ids.slice(i, i + 6).map((id) => resolveOne(host, s, id, old.get(id)))));
  }
  return result;
}

async function resolveArtifacts(host, s, refs, refresh = false) {
  const old = new Map(artifactLinks(s).map((item) => [item.id, item]));
  const result = [];
  for (let i = 0; i < refs.length; i += 6) {
    result.push(
      ...await Promise.all(refs.slice(i, i + 6).map((ref) => resolveArtifactOne(host, s, ref, old.get(ref.id), refresh))),
    );
  }
  return result;
}

async function initial(host, home, d) {
  const ids = requested(d);
  const artRefs = requestedArtifacts(d) || [];
  // 兼容旧客户端把单个 ID 当作纯标签传入的情况，在核对前不赋予真实目录。
  if (!host.lookupRun && d.linkedRunId && !d.runId && !d.runIds && !artRefs.length)
    return { linkedRunId: d.linkedRunId };
  const [linkedRuns, linkedArtifacts] = await Promise.all([
    resolve(host, home, ids),
    artRefs.length ? resolveArtifacts(host, home, artRefs) : Promise.resolve([]),
  ]);
  const currentRunId = d.currentRunId ?? ids[0];
  const currentArtifactKey = d.currentArtifactKey ?? linkedArtifacts.find((a) => a.status === "active")?.id;
  const inputRunId = d.inputRunId || d.runId || currentRunId;
  const inputs = inputList(d.inputs, inputRunId);
  if (inputs?.length && !ids.includes(inputRunId)) throw Error("请关联重点材料所在的任务");
  return {
    linkedRuns,
    currentRunId,
    ...(linkedArtifacts.length ? { linkedArtifacts, currentArtifactKey } : {}),
    ...(inputs?.length ? { inputs, inputRunId } : {}),
  };
}

function activeRun(runs, wanted) {
  const active = runs.filter((r) => !r.unavailable && r.directoryPath);
  return active.find((r) => r.id === wanted) ?? active[0];
}

function activeArtifact(items, wanted) {
  const active = items.filter((a) => a.status === "active");
  return active.find((a) => a.id === wanted) ?? active[0];
}

function activeRunRootsKey(runs) {
  return JSON.stringify(
    runs
      .filter((r) => !r.unavailable && r.directoryPath)
      .map((r) => r.directoryPath)
      .sort(),
  );
}

function activeArtifactRootsKey(items) {
  return JSON.stringify(
    items
      .filter((a) => a.status === "active" && a.directoryPath)
      .map((a) => a.directoryPath)
      .sort(),
  );
}

function syncGuidance(s, g) {
  if (!g) return;
  const runs = links(s).filter((run) => !run.unavailable && run.directoryPath);
  g.runs = runs;
  const selected = runs.find((run) => run.id === current(s));
  g.currentRunId = selected?.id;
  const artifacts = artifactLinks(s).filter((item) => item.status === "active" && item.directoryPath);
  g.artifacts = artifacts;
  const selectedArt = artifacts.find((item) => item.id === currentArtifact(s)) ?? artifacts[0];
  g.currentArtifactKey = selectedArt?.id;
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
  const prevRunRoots = activeRunRootsKey(before.linkedRuns);
  const prevArtifactRoots = activeArtifactRootsKey(before.linkedArtifacts);
  const artReq = requestedArtifacts(d);
  const hasRunEdit = Boolean(d && (d.runIds !== undefined || d.runId !== undefined || d.linkedRunId !== undefined || d.currentRunId !== undefined));
  const hasArtifactEdit = artReq !== undefined || Boolean(d && Object.hasOwn(d, "currentArtifactKey"));
  if (!d && !before.runIds.length && !before.artifactRefs.length) return;
  if (d && ((d.expectedRunIds && JSON.stringify(d.expectedRunIds) !== JSON.stringify(before.runIds)) ||
      (d.expectedCurrentRunId !== undefined && d.expectedCurrentRunId !== (before.currentRunId ?? null)) ||
      (d.expectedArtifactRefs && JSON.stringify(d.expectedArtifactRefs) !== JSON.stringify(before.artifactRefs)) ||
      (d.expectedCurrentArtifactKey !== undefined && d.expectedCurrentArtifactKey !== (before.currentArtifactKey ?? null))))
    throw Error("其他窗口已更改关联，请重新打开工作区核对");

  const ids = hasRunEdit ? requested(d) : before.runIds;
  const targetArtifactRefs = artReq !== undefined
    ? artReq
    : before.linkedArtifacts.map((a) => ({ id: a.id, pluginId: a.pluginId, kind: a.kind, key: a.key }));

  const [runs, artifacts] = await Promise.all([
    ids.length ? resolve(host, s, ids) : Promise.resolve([]),
    targetArtifactRefs.length ? resolveArtifacts(host, s, targetArtifactRefs, refresh) : Promise.resolve([]),
  ]);
  if (host.closed) throw Error("聊天宿主已退出");
  const nextRun = activeRun(runs, hasRunEdit ? (d.currentRunId ?? before.currentRunId) : before.currentRunId);
  if (d?.currentRunId && nextRun?.id !== d.currentRunId)
    throw Error("当前任务不可用，请选择其他任务");
  const wantedArtifact = hasArtifactEdit ? (d.currentArtifactKey ?? before.currentArtifactKey) : before.currentArtifactKey;
  const nextArt = activeArtifact(artifacts, wantedArtifact);
  if (d?.currentArtifactKey && nextArt?.id !== d.currentArtifactKey)
    throw Error("当前产物工作区不可用，请选择其他产物");

  const runsUnchanged =
    Boolean(s.linkedRuns) &&
    nextRun?.id === before.currentRunId &&
    JSON.stringify(runs) === JSON.stringify(before.linkedRuns);
  const artsUnchanged =
    nextArt?.id === before.currentArtifactKey &&
    JSON.stringify(artifacts) === JSON.stringify(before.linkedArtifacts);
  if (runsUnchanged && artsUnchanged) return;

  s.linkedRuns = runs;
  s.currentRunId = nextRun?.id;
  if (artifacts.length) {
    s.linkedArtifacts = artifacts;
    s.currentArtifactKey = nextArt?.id;
  } else {
    delete s.linkedArtifacts;
    delete s.currentArtifactKey;
  }
  delete s.runId;
  delete s.linkedRunId;
  delete s.boundRun;
  if (before.inputRunId && ids.includes(before.inputRunId)) s.inputRunId = before.inputRunId;
  else {
    delete s.inputs;
    delete s.inputRunId;
  }
  // 工作区清单走增量上下文块，不改写系统前缀。
  // 仅插件专家因关联 Run 或产物工作区路径集合变化、需刷新子进程环境变量时才重连；
  // 切换默认任务/产物、更新材料或通用会话变更均不重连，下一轮自动增量下发最新清单。
  const live = host.live.get(s.sessionId);
  if (live && !live.closed) {
    const g = live.connection?.guidance;
    const isPluginExpert = g && !["core", "general"].includes(g.id);
    if (
      isPluginExpert &&
      (prevRunRoots !== activeRunRootsKey(runs) || prevArtifactRoots !== activeArtifactRootsKey(artifacts))
    ) {
      live.reconnect = true;
    }
  }
  host.j.update(s);
}

async function open(dir, s, folder, role, runId, artifactKey) {
  if (s.role !== "subchat") throw Error("仅子会话有独立工作区");
  if (folder === "resident" && role?.workspaceDir) return directory(s.cwd, role.workspaceDir, "create");
  if (folder === "run") {
    const run = links(s).find((r) => r.id === runId);
    const active = run && await inspect(s, run).catch(() => undefined);
    if (!active) throw Error("关联任务不可用，请刷新工作区");
    return active.directoryPath;
  }
  if (folder === "artifact") {
    const art = artifactLinks(s).find((a) => a.id === artifactKey);
    const active = art && await inspectArtifact(s, art).catch(() => undefined);
    if (!active) throw Error("关联产物工作区不可用，请刷新工作区");
    return active.directoryPath;
  }
  if (folder === "session") return workspace(dir, s);
  if (!["input", "work", "output"].includes(folder)) throw Error("文件夹不存在");
  return directory(await workspace(dir, s), folder, "create");
}

async function prepare(dir, s, g, { preview = false } = {}) {
  if (s.role === "home" || s.role === "parallel") return s.cwd;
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
  const artifacts = preview
    ? await resolveArtifacts(
        undefined,
        s,
        binding.linkedArtifacts.map((a) => ({ id: a.id, pluginId: a.pluginId, kind: a.kind, key: a.key })),
      )
    : artifactLinks(s);
  if (preview && (runs.some((run) => run.unavailable) || artifacts.some((a) => a.status === "unavailable")))
    g.previewWarning = "部分关联任务或产物工作区的目录未能在本机核实，发送时会重新查询。";
  g.runs = runs.filter((run) => !run.unavailable && run.directoryPath);
  const selected = preview ? activeRun(g.runs, binding.currentRunId) : g.runs.find((run) => run.id === current(s));
  g.currentRunId = selected?.id;
  g.artifacts = artifacts.filter((a) => a.status === "active" && a.directoryPath);
  const selectedArt = preview
    ? activeArtifact(g.artifacts, binding.currentArtifactKey)
    : g.artifacts.find((a) => a.id === currentArtifact(s));
  g.currentArtifactKey = selectedArt?.id;
  const source = g.runs.find((run) => run.id === binding.inputRunId);
  if (source && s.inputs?.length)
    g.materials = s.inputs.map((file) => path.join(source.directoryPath, "artifacts", ...parts(file)));
  return root;
}

module.exports = {
  resumeDirectory,
  initial,
  project,
  update,
  syncGuidance,
  open,
  prepare,
  inputList,
  userRules,
  parseArtifactRef,
  requestedArtifacts,
};
