const { createHash } = require("node:crypto");
const path = require("node:path");
const os = require("node:os");

const hash = (fields) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const mismatch = () => Error("课题 Bot 的原线程、工作目录或账号不匹配。已保留草稿，请核对 Codex 连接。");

// 只有课题 Bot 投递前的准备步骤可以恢复。连接探测、旁问、分支和子会话不持有此对象。
function homeBinding(host, live, s, bot) {
  const matches = (current) => s.role === "home"
    ? current.homeChatId === s.sessionId
    : s.role === "parallel" && s.roleId === "core" && current.homeChatId !== s.sessionId;
  if (s.provider !== "codex" || !matches(bot)) return;
  const { nativeId, generation, sessionId, topicId } = s;
  return {
    previous: s.codexBinding,
    pending: s.needsMemory,
    check(id = nativeId) {
      if (
        host.closed ||
        live.closed ||
        live !== host.live.get(sessionId) ||
        s.generation !== generation ||
        s.nativeId !== nativeId ||
        s.status !== "idle" ||
        s.archived ||
        s.provider !== "codex" ||
        !matches(host.j.bot(topicId))
      )
        throw mismatch();
      if (
        id &&
        host.j.db
          .prepare("SELECT 1 FROM sessions WHERE id<>? AND json_extract(data,'$.nativeId')=? LIMIT 1")
          .get(sessionId, id)
      )
        throw mismatch();
    },
  };
}

// 不保存账号、服务地址或本机目录原文。只用于原线程失效后防止跨配置复制对话。
function routeKey(s, spec, config = {}) {
  const env = spec.env || {};
  const args = spec.args || [];
  const model = args.indexOf("--model");
  const provider = config.model_provider;
  return hash([
    // 保持旧绑定语义，独立运行目录不会改变日常登录来源。
    path.resolve(spec.codexProfile?.sourceHome || env.CODEX_HOME || path.join(os.homedir(), ".codex")),
    env.OPENAI_BASE_URL || "",
    config.openai_base_url,
    provider,
    config.model_providers?.[provider]?.base_url,
    model < 0 ? args : args.slice(0, model),
  ]);
}

async function accountKey(rpc) {
  try {
    const { userId, account } = await rpc.call("account/read", { refreshToken: false }, 2500);
    const owner = userId || account?.email || account?.accountId;
    if (owner) return hash([owner, account?.accountId]);
    if (account === null) return null;
    if (account?.type === "apiKey") return hash([account.type]);
  } catch {
    return undefined;
  }
}

function verify(thread, id, cwd, provider) {
  if (
    !thread?.id ||
    typeof thread.id !== "string" ||
    (id && thread.id !== id) ||
    !thread.cwd ||
    !path.isAbsolute(thread.cwd) ||
    path.relative(path.toNamespacedPath(cwd), path.toNamespacedPath(thread.cwd)) ||
    (thread.originator && thread.originator !== "dashbear") ||
    (provider && thread.modelProvider !== provider)
  )
    throw mismatch();
}

// -32600 也可能是请求格式、权限或参数错误。只认本次 resume 的完整线程 ID。
function reason(error, id) {
  if (error?.code !== -32600 || !id || typeof error.message !== "string") return;
  const archived = "session " + id + " is archived";
  if (error.message === archived || error.message.startsWith(archived + ".")) return "archived";
  if (error.message === "no rollout found for thread id " + id) return "missing";
}

const ACTIVE_WRITER_RE = /already has an active writer/i;

function activeWriterError() {
  return Error(
    "Codex 原生线程正被本机其他 Codex 客户端或后台进程占用（already has an active writer）。请关闭占用该线程的 Codex 窗口后点击「核对并重试」，或输入 /clear 另起新上下文继续。",
  );
}

async function callResumeWithWriterRetry(resume) {
  try {
    return await resume();
  } catch (error) {
    if (!ACTIVE_WRITER_RE.test(String(error?.message || ""))) throw error;
    await new Promise((r) => setTimeout(r, 600));
    try {
      return await resume();
    } catch (retryError) {
      if (ACTIVE_WRITER_RE.test(String(retryError?.message || ""))) throw activeWriterError();
      throw retryError;
    }
  }
}

async function connectHome({ home, rpc, route, id, cwd, start, resume }) {
  const safeResume = () => callResumeWithWriterRetry(resume);
  if (!home) return { out: await (id ? safeResume() : start()) };
  const old = home.previous;
  const firstAccount = !old || home.pending ? accountKey(rpc) : undefined;
  let out, recovery, account;
  try {
    out = await (id ? safeResume() : start());
  } catch (error) {
    recovery = reason(error, id);
    if (!recovery) throw error;
    home.check();
    account = await (firstAccount || accountKey(rpc));
    if (!route || account === undefined || (old && (old.route !== route || old.account !== account)))
      throw mismatch();
    const threadId = id;
    let record,
      missing = false;
    try {
      record = await rpc.call("thread/read", { threadId, includeTurns: false });
    } catch (e) {
      // 二次只读确认。超时、登录失败和不支持该调用都不能作为历史丢失的证据。
      if (recovery !== "missing" || e?.code !== -32600 || e.message !== "thread not loaded: " + id)
        throw Error("暂时无法核实课题 Bot 的原线程。草稿已保留，请稍后重试。");
      missing = true;
    }
    home.check();
    if (recovery === "archived") {
      verify(record?.thread, id, cwd, old?.provider);
      try {
        const restored = await rpc.call("thread/unarchive", { threadId });
        verify(restored?.thread, id, cwd, record.thread.modelProvider);
        home.check();
        out = await resume();
        verify(out?.thread, id, cwd, record.thread.modelProvider);
      } catch (cause) {
        throw Error("课题 Bot 的原线程恢复失败。草稿已保留，请核对 Codex 连接后重试。", { cause });
      }
    } else {
      if (!missing || !old?.provider) throw Error("无法确认原线程的归属。已保留历史和草稿，请核对原 Codex 配置。");
      out = await start();
      verify(out?.thread, undefined, cwd, old.provider);
      if (out.thread.id === id) throw mismatch();
    }
  }
  // 宿主可能在重建后、首轮完成前中断。再次交付本地摘录前复核连接。
  if (home.pending && !recovery) {
    const current = await firstAccount;
    if (!old || current === undefined || current !== old.account || old.route !== route) throw mismatch();
    verify(out.thread, id, cwd, old.provider);
  }
  // 首次绑定或迁移旧会话时记住来源，不在每次重连时额外查询账号。
  if (!old && !recovery) account = await firstAccount;
  // 临时读不到账号时，正常消息照常发送。下次成功连接再记录完整来源。
  const binding =
    old || (route && account !== undefined && { route, account, provider: out.thread.modelProvider });
  return { out, binding, recovery };
}
module.exports = { homeBinding, routeKey, connectHome };
