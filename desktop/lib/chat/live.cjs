// 一个会话至多拥有一条活连接。请求回调只留在相应连接中，磁盘只保存展示信息。
const { acceptAgyThread, parseAgyTextError } = require("./agy-recovery.cjs");
const { clearDeliveredContext } = require("./bot-context.cjs");
const { randomUUID } = require("node:crypto");
const dispatch = require("./dispatch.cjs");
const { timeout } = require("./transport.cjs");
const { clean, publicTool, statusOf } = require("./tool-activity.cjs");
function validParent(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && clean(value) === value
    ? value
    : undefined;
}
function conflict(old, value) {
  return value != null && (!validParent(value) || (!!old && old !== value));
}
class Live {
  constructor(host, s, connection = s) {
    this.host = host;
    this.s = s;
    this.j = host.j;
    this.requests = new Map();
    this.items = new Map();
    s.generation++;
    this.connection = connection;
    // 旧版离线回放可直接提供 Journal 实体，不能给可序列化的实体挂回调。
    this.adapter = host.factory(
      connection,
      host.dir,
      (event) => this.event(event),
      (request) => this.ask(request),
    );
  }
  start(text, files, delegated = false, sentMemory = false, sentHandoff = false, carryover = null) {
    this.redirecting = false;
    this.sentMemory = sentMemory;
    this.sentHandoff = sentHandoff;
    this.carryover = Array.isArray(carryover) && carryover.length ? carryover : null;
    this.items.clear();
    this.startedAt = Date.now();
    this.turnDurationMs = undefined;
    this.delegated = delegated;
    this.blocked = false;
    delete this.s.canSteer;
    this.lastAnswer = null;
    delete this.s.checkpoint;
    this.last = null;
    const s = this.s,
      turn = s.turnId;
    const suffix = require("./message-format.cjs").fileSuffix(files);
    // 从这里到外部调用之间仍有不可消除的中断窗口。回执只说明进入调用区间。
    const result = this.j.delivery(s, "stored", "dispatching");
    this.adapter.send(text + suffix, files).then(
      () => {
        if (this.closed || this.redirecting || turn !== s.turnId) return;
        this.finish();
      },
      (error) => {
        if (this.closed || this.redirecting || turn !== s.turnId) return;
        this.fail(error);
      },
    );
    return result;
  }
  active() {
    return !this.closed && this.s.status !== "idle";
  }
  elapsedMs() {
    if (Number.isFinite(this.turnDurationMs) && this.turnDurationMs >= 0) return this.turnDurationMs;
    return Number.isFinite(this.startedAt) ? Math.max(0, Date.now() - this.startedAt) : undefined;
  }
  finish() {
    if (this.closed || this.redirecting) return;
    this.flush();
    // Antigravity 有时用普通文本块发送服务错误，随后仍以 end_turn 收尾。
    // 只识别最后一个独立单行诊断块，不匹配回答中引用的错误示例或多行解释。
    if (this.s.provider === "agy" && this.last) {
      const agyError = parseAgyTextError(this.lastAnswer?.text);
      if (agyError) {
        return this.fail(Object.assign(Error(agyError.message), { code: agyError.code }), this.lastAnswer);
      }
    }
    if (this.requests.size) require("./outbox.cjs").hold(this.s, "请求过期，请确认后继续");
    this.expire();
    const s = this.s;
    this.j.transaction(() => {
      // 与轮次收尾一起提交。主轮结束不能证明子代理或工具成功。
      for (const m of this.items.values()) {
        if (m.agent?.status === "running")
          this.j.message(s, { agent: { ...m.agent, status: "unknown" } }, m);
        if (m.tool?.status === "running")
          this.j.message(s, { tool: { ...m.tool, status: "unknown" } }, m);
      }
      if (this.delegated && ![...this.items.values()].some((m) => m.agent))
        this.j.message(s, {
          type: "notice",
          text: "本轮未收到客户端的子 Agent 执行记录，无法确认是否实际委派。",
        });
      delete s.canSteer;
      if (s.steerOp) {
        require("./outbox.cjs").hold(s, "插话结果未知，请先核对");
        this.j.delivery(s, "dispatching", "unknown", "steerOp");
      }
      s.status = "idle";
      delete s.lastTurnFailed;
      delete s.approvalEscalated;
      const summary = dispatch.finish(this.host, s, this.lastAnswer);
      const managedWorker = Boolean(s.parentSessionId && s.reportToParent && !s.userOwned);
      if (managedWorker) {
        // 派工子会话完工向父 Bot 自动回报，不给子会话自身制造“未读”骚扰。
        s.unread = 0;
        s.workerState = "settled";
        delete s.interruptedByRestart;
        delete s.pluginUpdateRequired;
        s.reportedAt = Date.now();
      } else if (!summary?.quiet) {
        s.unread++;
      }
      // 仅成功结束的轮次带原生检查点。
      if (s.nativeId) delete s.seed;
      // 重建后若先执行了压缩等命令，下一次普通发送仍应核对连接并补齐摘录。
      if (this.sentMemory) delete s.needsMemory;
      else if (s.needsMemory) this.reconnect = true;
      // 跨 Agent 交接首轮完成后，释放旧线路回退句柄，后续纯走新线路原生历史。
      if (this.sentHandoff) {
        delete s.pendingHandoff;
        delete s.previousRoute;
      }
      // 落盘本轮增量注入回执（仅在回合真正成功后推进，中断或失败则下次自动重发）。
      if (this.adapter?.pendingMemory) {
        this.host.memory?.acknowledge(s, this.adapter.pendingMemory);
        delete this.adapter.pendingMemory;
      }
      if (this.adapter?.pendingSoulKey !== undefined) {
        s.deliveredSoulKey = this.adapter.pendingSoulKey;
        delete this.adapter.pendingSoulKey;
      }
      if (this.adapter?.pendingPolicyKey !== undefined) {
        s.deliveredPolicyKey = this.adapter.pendingPolicyKey;
        delete this.adapter.pendingPolicyKey;
      }
      if (this.adapter?.pendingExpertsHash !== undefined) {
        s.deliveredExpertsHash = this.adapter.pendingExpertsHash;
        delete this.adapter.pendingExpertsHash;
      }
      if (this.adapter?.pendingLinksHash !== undefined) {
        s.deliveredLinksHash = this.adapter.pendingLinksHash;
        delete this.adapter.pendingLinksHash;
      }
      if (this.adapter?.pendingLabelsHash !== undefined) {
        s.deliveredLabelsHash = this.adapter.pendingLabelsHash;
        delete this.adapter.pendingLabelsHash;
      }
      if (this.adapter?.pendingManifestHash !== undefined) {
        s.deliveredManifestHash = this.adapter.pendingManifestHash;
        delete this.adapter.pendingManifestHash;
      }
      if (this.adapter?.pendingSystemVersion) {
        s.deliveredSystemVersion = this.adapter.pendingSystemVersion;
        if (this.adapter.prefixWrittenVersion === this.adapter.pendingSystemVersion) {
          s.nativePrefixVersion = this.adapter.pendingSystemVersion;
          delete s.pendingPrefixRefresh;
        }
        delete this.adapter.pendingSystemVersion;
      } else if (
        (this.adapter?.codex || s.provider === "claude") &&
        !s.nativePrefixVersion &&
        this.connection?.guidance?.systemVersion
      ) {
        s.nativePrefixVersion = this.connection.guidance.systemVersion;
        s.deliveredSystemVersion = this.connection.guidance.systemVersion;
      }
      const turnDurationMs = this.elapsedMs() ?? 0;
      this.carryover = null;
      if (this.lastAnswer)
        this.lastAnswer = this.j.message(s, {
          settled: true, checkpoint: s.checkpoint, turnDurationMs,
          ...(summary?.dispatch ? { dispatch: summary.dispatch } : {}),
        }, this.lastAnswer);
      // 代答或代审未完成时，原回报卡也移到外层，方便用户定位。
      this.j.delivery(s, "dispatching", "completed", "deliveryOp", turnDurationMs,
        summary?.promoteRequest ? { dispatch: summary.dispatch } : undefined);
      this.host.memory?.completed(s, this.memoryCandidate, this.lastAnswer);
    });
    // 若此会话是主 Bot 派出的异步执行子会话，完成后自动向父会话发回执并唤醒核验。
    if (s.parentSessionId && s.reportToParent && !s.userOwned) {
      void this.host.notifyParentCompletion?.(s, { ok: true, text: this.lastAnswer?.text || "" });
    }
    // 若此会话是上级 Bot 且刚结束一轮审阅却未代放某些高危子会话审批，立刻将对方转为待研究者确认。
    this.host.releaseUnsettledApprovals?.(s);
    // 若此会话是由 AI 建课题晋升而来的主 Bot，本轮收尾后刷新为正式课题工作区与课题 Bot 前缀。
    this.host.onTurnSettled?.(s, this);
    // 空闲释放 CLI，下次凭原生 ID 恢复。无身份时不声称已保存远端上下文。
    this.host.advance(s);
    this.timer = setTimeout(() => this.close(), 15 * 60 * 1000);
    this.timer.unref?.();
  }
  fail(error, previous) {
    if (this.closed || this.redirecting) return;
    this.flush();
    const text = clean(error?.message) || "连接失败，请核对后再发送";
    const turnDurationMs = this.elapsedMs();
    this.j.message(this.s, { type: "error", text, ...(Number.isFinite(turnDurationMs) ? { turnDurationMs } : {}) }, previous);
    if (previous && previous === this.lastAnswer) this.lastAnswer = null;
    const cause = require("./service.cjs").reason(error, this.s.provider);
    const finalCause = this.blocked && cause === "disconnect" ? "quota" : cause;
    void this.close(finalCause, { fromError: true, turnDurationMs }).then(() => {
      if (this.s.parentSessionId && this.s.reportToParent && !this.s.userOwned) {
        void this.host.notifyParentCompletion?.(this.s, { ok: false, error: text });
      }
    });
  }
  ask({ id, ...body }) {
    if (this.redirecting || !this.active()) return Promise.reject(Error("请求已过期"));
    this.flush();
    this.last = null;
    // 只使用当前轮直接收到的执行者 ID。请求可早于活动摘要，先建立同轮锚点。
    let agentMessage;
    if (body.agentID) {
      if (typeof body.agentID !== "string" || body.agentID.length > 256)
        return Promise.reject(Error("无效执行者标识"));
      const key = "agent:" + body.agentID;
      if (!this.items.has(key)) this.event({ type: "agent", id: body.agentID, status: "running" });
      agentMessage = this.items.get(key);
      if (agentMessage?.agent?.stopping || ["completed", "failed"].includes(agentMessage?.agent?.status))
        return Promise.reject(Error("子任务已结束"));
    }
    if ([...this.requests.values()].some((entry) => id != null && entry.id === id))
      return Promise.reject(Error("重复请求"));
    const request = {
      ...body,
      agentMessageId: agentMessage?.id,
      agentName: agentMessage?.agent.name,
      title: clean(body.title),
      requestId: randomUUID(),
      state: "pending",
    };
    const message = this.j.message(this.s, { type: "request", text: request.title, request });
    if (agentMessage) {
      const agent = { ...agentMessage.agent, requestId: request.requestId };
      this.items.set("agent:" + agent.id, this.j.message(this.s, { agent }, agentMessage));
    }
    // 仅原生任务问答可以交给发起人。插件表单、密钥与任意权限选项不能冒充任务问题。
    const question = request.kind === "question" && request.taskQuestion === true &&
      request.questions?.length > 0 && request.questions.length <= 32 && !request.options?.length;
    const shouldEscalate =
      ((request.kind === "approval" && !request.questions) || question) &&
      Boolean(this.s.role === "subchat" && !this.s.residentPage && this.s.parentSessionId &&
        this.s.reportToParent && !this.s.userOwned) &&
      this.host.policy?.dispatch?.botApproval !== false;
    this.s.status = "needs_you";
    this.s.pendingCount = this.requests.size + 1;
    const promise = new Promise((resolve, reject) =>
      this.requests.set(request.requestId, { id, resolve, reject, message, reviewing: shouldEscalate }),
    );
    this.syncReview();
    this.j.update(this.s);
    if (shouldEscalate) {
      void this.host.escalateWorkerApproval?.(this.s, request);
    }
    return promise;
  }
  syncReview() {
    if (this.requests.size && [...this.requests.values()].every((entry) => entry.reviewing))
      this.s.approvalEscalated = true;
    else delete this.s.approvalEscalated;
  }
  releaseReview(requestId) {
    const entry = this.requests.get(requestId);
    if (!entry?.reviewing) return;
    entry.reviewing = false;
    this.syncReview();
    this.j.update(this.s);
  }
  async stopAgent(input) {
    const key = "agent:" + input.agentID;
    const message = this.items.get(key);
    const a = message?.agent;
    if (
      !this.active() ||
      this.s.turnId !== input.turnId ||
      !a?.canStop ||
      !this.adapter.stopAgent ||
      a.status !== "running" ||
      a.stopping ||
      a.taskId !== input.taskId ||
      a.runId !== input.runId
    )
      throw Error("子任务已结束或身份不匹配");
    // 仅撤销该执行者的未决请求；停止回执不是结束事件，继续等原生终态。
    this.items.set(key, this.j.message(this.s, { agent: { ...a, stopping: true } }, message));
    const result = this.adapter.stopAgent(input);
    this.event({ type: "agentEnded", agentID: a.id });
    return result;
  }
  answer(input) {
    const entry = this.requests.get(input.requestId);
    if (!this.active() || !entry) throw Error("该请求已失效，请刷新当前会话");
    const req = entry.message.request;
    if (req.questions) {
      if (!input.answers || Object.keys(input.answers).some((id) => !req.questions.some((q) => q.id === id)))
        throw Error("请核对问题答案");
      for (const q of req.questions) {
        const values = input.answers?.[q.id];
        if (
          !Array.isArray(values) ||
          !values.length ||
          (!q.multiple && values.length > 1) ||
          new Set(values).size !== values.length ||
          values.some(
            (v) =>
              typeof v !== "string" ||
              !v.trim() ||
              v.length > 8000 ||
              (q.options.length && !q.options.includes(v)),
          )
        )
          throw Error("请核对问题答案");
      }
    } else if (!req.options.some((o) => o.id === input.optionId)) throw Error("选项已失效");
    this.settle(entry, input);
  }
  settle(entry, input) {
    const { message, resolve, reject } = entry;
    const decision = message.request.options?.find((o) => o.id === input?.optionId)?.label;
    const request = { ...message.request, decision, state: input ? "answered" : "expired" };
    this.requests.delete(request.requestId);
    this.s.pendingCount = this.requests.size;
    this.j.message(this.s, { request }, message);
    if (input) resolve(input);
    else reject(Error("请求已失效"));
    this.syncReview();
    if (!this.requests.size) this.s.status = "replying";
    this.j.update(this.s);
  }
  expire() {
    for (const entry of this.requests.values()) this.settle(entry);
  }
  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.pending) return;
    const { key, text, phase } = this.pending;
    this.pending = null;
    this.lastAnswer = this.j.message(
      this.s,
      { type: "assistant", text, settled: false, ...(phase ? { phase } : {}) },
      this.items.get(key),
    );
    this.items.set(key, this.lastAnswer);
  }
  event(e) {
    if (this.closed) return;
    const s = this.s;
    if (e.type === "disconnect") return this.fail(e.error);
    if (e.type === "limit" && e.limit) {
      this.blocked = e.limit.blocked;
      s.serviceLimit = e.limit;
      this.j.update(s);
      return;
    }
    if (e.type === "goal") {
      if (!e.goal) delete s.goal;
      else if (
        typeof e.goal.objective === "string" &&
        typeof e.goal.status === "string" &&
        Number.isFinite(e.goal.updatedAt)
      ) {
        s.goal = {
          objective: clean(e.goal.objective),
          status: clean(e.goal.status),
          updatedAt: e.goal.updatedAt,
        };
      } else return;
      this.j.update(s);
      return;
    }
    if ((this.redirecting || !this.active()) && e.type !== "native" && e.type !== "prefixSync") return;
    if (e.type === "agentEnded") {
      // 同一个任务重新运行时，旧记录保留原审批链接，新实例另起一条。
      if (e.replaced) {
        const key = "agent:" + e.agentID;
        const old = this.items.get(key);
        if (old?.agent?.status === "running")
          this.j.message(s, { agent: { ...old.agent, status: "unknown", canStop: false } }, old);
        this.items.delete(key);
      }
      for (const entry of this.requests.values())
        if (entry.message.request.agentID === e.agentID) this.settle(entry);
      return;
    }
    if (e.type === "steerable" || (!s.canSteer && e.type === "text" && this.adapter.canSteer?.())) {
      s.canSteer = true;
      this.j.update(s);
      if (e.type === "steerable") return;
    }
    if (e.type === "checkpoint") {
      if (e.id) s.checkpoint = e.id;
      if (Number.isFinite(e.durationMs) && e.durationMs >= 0) this.turnDurationMs = e.durationMs;
      return;
    }
    if (e.type === "native") {
      if (
        s.parentSessionId &&
        e.id === this.j.session({ topicId: s.topicId, sessionId: s.parentSessionId }).nativeId
      )
        throw Error("子会话不能复用父会话");
      this.j.transaction(() => {
        if (this.connection.repairFrom) acceptAgyThread(this.j, s, this.connection, e.id);
        if (s.nativeId && s.nativeId !== e.id) delete s.deliveredMemory;
        s.nativeFork = e.fork;
        s.nativeId = e.id;
        if (e.nativeTools !== undefined) s.nativeTools = e.nativeTools;
        if (e.binding) s.codexBinding = e.binding;
        if (e.recovery === "missing") {
          // 首轮确认完成前保留接续意图，宿主中途退出时也不会丢失。
          s.needsMemory = true;
          s.usage = null;
          delete s.goal;
          delete s.checkpoint;
          clearDeliveredContext(s);
          delete s.pendingPrefixRefresh;
          this.j.message(s, { type: "notice", text: "原 Codex 线程已找不到。课题 Bot 将在新线程接续，历史仍可在此查阅。" });
        } else if (e.recovery === "archived") {
          this.j.message(s, { type: "notice", text: "课题 Bot 已自动恢复原 Codex 会话。" });
        }
        this.j.update(s);
      });
      return;
    }
    if (e.type === "prefixSync") {
      if (typeof e.version === "string" && e.version) {
        s.nativePrefixVersion = e.version;
        s.deliveredSystemVersion = e.version;
        delete s.pendingPrefixRefresh;
        this.j.update(s);
      }
      return;
    }
    if (e.type === "usage") {
      if (Number.isFinite(e.used) && e.used >= 0) {
        const limit = Number.isFinite(e.limit) && e.limit > 0 ? e.limit : null;
        s.usage = { used: e.used, limit, ratio: limit ? e.used / limit : null, estimated: !!e.estimated };
        this.j.update(s);
      }
      return;
    }
    if (e.type === "text") {
      if (!e.delta && !e.final) return;
      const key = "text:" + (e.key || this.last || randomUUID());
      if (!e.key && !this.last) this.last = key.slice(5);
      if (this.pending?.key !== key) this.flush();
      this.pending = {
        key,
        phase: ["commentary", "partial_answer", "final_answer"].includes(e.phase) ? e.phase : this.pending?.phase,
        text: e.final ?? (this.pending?.text ?? this.items.get(key)?.text ?? "") + e.delta,
      };
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 60);
      return;
    }
    this.flush();
    this.last = null;
    if (e.type === "media") {
      require("./playback.cjs").recordMedia(this.j, s, e);
    } else if (e.type === "agent" && typeof e.id === "string" && e.id && e.id.length <= 256) {
      // items 在每轮开始时清空，交错的工具、正文和子代理不共用键。
      const key = "agent:" + e.id,
        old = this.items.get(key),
        previous = old?.agent;
      const entries = [...(previous?.entries || [])],
        full = clean(e.detail, Infinity),
        detail = full.slice(0, 2000);
      if (detail && e.chunk && previous?.chunk && entries.at(-1)?.length + detail.length <= 2000)
        entries[entries.length - 1] = clean(entries.at(-1) + detail);
      else if (detail && (e.chunk || detail !== entries.at(-1))) entries.push(detail);
      const status = [
        "failed",
        "errored",
        "stopped",
        "notFound",
        "cancelled",
        "interrupted",
        "aborted",
      ].includes(e.status)
        ? "failed"
        : e.status === "completed"
          ? "completed"
          : ["failed", "completed"].includes(previous?.status)
            ? previous.status
            : ["running", "pendingInit", "in_progress", "created", "working"].includes(e.status)
              ? "running"
              : e.status
                ? "unknown"
                : previous?.status || "running";
      const agent = {
        id: e.id,
        requestId: previous?.requestId,
        taskId: e.taskId ?? previous?.taskId,
        runId: e.runId ?? previous?.runId,
        canStop: e.canStop ?? previous?.canStop,
        stopping: e.runId && e.runId !== previous?.runId ? false : previous?.stopping,
        // 原始关系只接受有界、未改写的标识。冲突保留为未确认，不以迟到帧覆盖。
        recorded: true,
        parentTaskId: previous?.parentTaskId || validParent(e.parentTaskId),
        parent: previous?.parent || validParent(e.parent),
        direct: previous?.direct || e.direct || undefined,
        parentConflict:
          previous?.parentConflict ||
          !!((previous?.direct && e.parent) || (previous?.parent && e.direct)) ||
          conflict(previous?.parentTaskId, e.parentTaskId) ||
          conflict(previous?.parent, e.parent) ||
          undefined,
        chunk: !!e.chunk,
        name: clean(e.name || previous?.name || "子代理"),
        status,
        entries: entries.slice(-40),
        omitted: (previous?.omitted || 0) + Math.max(0, entries.length - 40),
      };
      const text = [agent.name, agent.id, ...agent.entries].join("\n");
      this.items.set(
        key,
        this.j.message(s, { type: "agent", text, agent }, old, { text: full, chunk: !!e.chunk }),
      );
    } else if (e.type === "withdraw") {
      for (const entry of this.requests.values())
        if (
          entry.id === e.id &&
          (e.agentID === undefined || (entry.message.request.agentID ?? null) === e.agentID)
        )
          this.settle(entry);
    } else if (e.type === "tool") {
      if (typeof e.id !== "string" || !e.id) return;
      const key = "tool:" + e.id,
        old = this.items.get(key);
      const status = statusOf(e);
      // 客户端可能补发开始或重复结束帧。终态不退回执行中，原生耗时优先（含 0）。
      if (old && old.tool.status !== "running" && status === "running") return;
      // 原生回调与结束通知可能分开提供结果和耗时。空的补帧不能冲掉已收到的失败回执。
      const previous = old?.tool;
      const timingOnly = previous && ["failed", "cancelled", "declined"].includes(previous.status) && !e.detail && !e.diff &&
        !e.error && e.exitCode == null && (status === "completed" || status === "unknown");
      const tool = publicTool({ ...previous, ...e, status: timingOnly ? previous.status : status });
      if (tool.outputState === "empty" && (tool.detail || tool.diff || tool.error)) delete tool.outputState;
      if (tool.durationMs === undefined && old?.tool.status === "running" && status !== "running")
        tool.durationMs = Math.max(0, Date.now() - old.createdAt);
      if (old && JSON.stringify(old.tool) === JSON.stringify(tool)) return;
      this.items.set(key, this.j.message(s, { type: "tool", text: tool.name, tool }, old));
      if (e.outputs?.length && tool.status === "completed" && old?.tool.status !== "completed") {
        // 索引失败不能改变工具回执，也不能把迟到事件归给下一轮。
        const turnId = s.turnId;
        void Promise.resolve().then(() => {
          if (!this.host.closed && s.turnId === turnId) return this.host.pages.recordOutputs(s, e.outputs);
        }).catch(() => console.warn("未能登记本轮文件变更，保留原工具回执。"));
      }
    } else if (e.type === "thinking" && !this.items.has("thinking")) {
      // 只保留活动信号，不持久化私有思考内容。
      this.items.set("thinking", this.j.message(s, { type: "thinking", text: "推理活动" }));
    } else if (e.type === "compacted") {
      s.usage = null;
      // 压缩后重置 SOUL.md 回执，保证下一轮自动重新注入最新偏好；
      // 若底层系统前缀落后于最新版（此前做过热补丁），趁压缩窗口安排下次重连替换底层。
      clearDeliveredContext(s);
      delete this.adapter.pendingMemory;
      if (!this.adapter?.codex && s.provider !== "claude") {
        delete s.deliveredSystemVersion;
        delete s.nativePrefixVersion;
      }
      const currentSysVer = this.connection?.guidance?.systemVersion;
      if (
        currentSysVer &&
        s.nativePrefixVersion !== currentSysVer &&
        (s.provider === "codex" || s.provider === "claude")
      ) {
        s.pendingPrefixRefresh = true;
        this.reconnect = true;
      }
      this.j.update(s);
      this.j.message(s, { type: "notice", text: clean(e.text || "上下文压缩") });
    } else if (e.type === "notice") {
      if (/压缩/.test(e.text)) {
        s.usage = null;
        delete s.deliveredSoulKey;
        delete s.deliveredPolicyKey;
        this.j.update(s);
      }
      this.j.message(s, { type: "notice", text: clean(e.text) });
    }
  }
  async interruptForSteer(opts = {}) {
    if (this.closed) return false;
    this.redirecting = true;
    clearTimeout(this.timer);
    this.flush();
    this.expire();
    const s = this.s;
    const extraPatch = opts.mergedIntoNext ? { mergedIntoNext: true } : undefined;
    const turnDurationMs = this.elapsedMs();
    this.j.transaction(() => {
      for (const m of this.items.values()) {
        if (m.agent?.status === "running")
          this.j.message(s, { agent: { ...m.agent, status: "cancelled" } }, m);
        if (m.tool?.status === "running")
          this.j.message(s, { tool: { ...m.tool, status: "cancelled" } }, m);
      }
      this.j.expire(s);
      if (this.lastAnswer && Number.isFinite(turnDurationMs))
        this.j.message(s, { turnDurationMs }, this.lastAnswer);
      // 主动发新消息打断上一轮，绝不标成 unknown（发送未确认），改标 superseded。
      dispatch.interrupt(this.j, s, this.host);
      this.j.interrupt(s, "superseded", extraPatch, turnDurationMs);
      delete s.approvalEscalated;
    });
    this.host.releaseUnsettledApprovals?.(s);
    let attemptedCancel = false;
    if (typeof this.adapter.interruptTurn === "function") {
      attemptedCancel = true;
      try {
        const reused = await this.adapter.interruptTurn();
        if (reused && !this.closed) {
          // 直到 start 安装新轮次，旧连接的尾包都不能进入主对话。
          this.items.clear();
          this.last = null;
          this.lastAnswer = null;
          return true;
        }
      } catch {}
    }
    // 已尝试过取消则不再重复 cancel() 白等；且后台异步释放旧进程，不阻塞新连接立即启动。
    const closing = this.close("stopped", {
      silent: true,
      keepOutbox: true,
      skipCancel: attemptedCancel,
      detached: true,
      turnDurationMs,
    });
    void closing;
    return false;
  }
  close(recovery = "disconnect", opts = {}) {
    if (this.closed) return this.closing;
    this.closed = true;
    const silent = Boolean(opts?.silent);
    const keepOutbox = Boolean(opts?.keepOutbox);
    const skipCancel = Boolean(opts?.skipCancel);
    const detached = Boolean(opts?.detached);
    clearTimeout(this.timer);
    this.flush();
    this.expire();
    const s = this.s;
    if (detached && this.host.live.get(s.sessionId) === this) {
      this.host.live.delete(s.sessionId);
    }
    if (s.status !== "idle") {
      const turnDurationMs = Number.isFinite(opts?.turnDurationMs) ? opts.turnDurationMs : this.elapsedMs();
      if (!keepOutbox) require("./outbox.cjs").hold(s, "本轮中断，确认后继续");
      this.j.expire(s);
      if (!opts?.fromError && this.lastAnswer && Number.isFinite(turnDurationMs))
        this.j.message(s, { turnDurationMs }, this.lastAnswer);
      dispatch.interrupt(this.j, s);
      const hadStored = this.j.interrupt(s, "unknown", undefined, turnDurationMs);
      if (!silent && !hadStored)
        this.j.message(s, {
          type: "notice",
          recovery,
          ...(Number.isFinite(turnDurationMs) ? { turnDurationMs } : {}),
          ...(recovery === "invalid_request" && s.pendingHandoff?.recovery === "agy" ? { repairFailed: true } : {}),
          text:
            (recovery === "plugin_changed" && opts?.reason) ||
            {
              stopped: "本轮已停止。已执行的操作不会撤销。",
              plugin_changed: "专家已停用或版本已变化，已停止当前连接。",
              output: "本轮已达输出或请求上限，请缩小范围后继续。",
              invalid_request: s.pendingHandoff?.recovery === "agy"
                ? "重建上下文后请求仍被拒绝。请检查本轮输入和附件，或稍后再试。未自动重发。"
                : "模型服务拒绝了请求。下次发送时将用原模型重建上下文，保留本地历史。请核对已完成的操作。",
              billing: "原服务报告计费异常，请先在原客户端核对。未切换账户或线路。",
              quota: "服务用量受限。请核对可用额度后再继续。",
              context: this.adapter?.pendingMemory && this.adapter?.memoryDelivery?.current?.text
                ? "上下文已满，本轮课题记忆未确认送达。请先压缩上下文。若仍超出窗口，请换用更大窗口、手动精简记忆或暂时停用注入。"
                : "上下文已满。请先压缩上下文，或从已完成的回复分支。",
              auth: s.provider === "mcode"
                ? "请在「设置 → Agent 管理」中核对 MiniMax 独立账号。登录后可继续本会话。"
                : "当前登录或权限不可用。请先在原客户端核对授权。",
            }[recovery] || "连接已结束，请核对上一轮结果，未自动重发。",
        });
      delete s.approvalEscalated;
      const shouldNotifyPluginChanged =
        !silent &&
        recovery === "plugin_changed" &&
        Boolean(s.parentSessionId && s.reportToParent && !s.userOwned);
      if (!silent) {
        s.status = "idle";
        const fromError = Boolean(opts?.fromError);
        const managedWorker = Boolean(s.parentSessionId && s.reportToParent && !s.userOwned);
        if (managedWorker) {
          s.unread = 0;
          s.workerState = recovery === "stopped" ? "settled" : "failed";
          // API/运行期错误收束到父 Bot 自主处理（换线重派/归档），绝不标记为重启中断泄露到用户层。
          if (!fromError && (recovery === "disconnect" || recovery === "plugin_changed"))
            s.interruptedByRestart = true;
          else delete s.interruptedByRestart;
          s.reportedAt = Date.now();
        } else {
          if (recovery !== "stopped") {
            s.unread++;
            s.lastTurnFailed = true;
          }
          if (!fromError && (s.role === "home" || s.role === "parallel") && recovery === "disconnect" && !hadStored) {
            s.interruptedByRestart = true;
          } else {
            delete s.interruptedByRestart;
          }
        }
        this.j.update(s);
      }
      if (!silent && !opts?.fromError && !shouldNotifyPluginChanged) dispatch.abandon(this.j, s);
      if (shouldNotifyPluginChanged) {
        this.notifyPluginChangedError = opts?.reason || "专家已停用或版本已变化，已停止当前连接。";
      }
    }
    this.host.releaseUnsettledApprovals?.(s);
    if (!silent) this.host.onTurnSettled?.(s, this);
    this.closing = (async () => {
      if (!skipCancel && this.adapter.active)
        await timeout(
          Promise.resolve().then(() => this.adapter.cancel()),
          1500,
        ).catch(() => {});
      await this.adapter.close();
    })().finally(() => {
      this.host.closingLives?.delete(this.closing);
      if (this.host.live.get(s.sessionId) === this) this.host.live.delete(s.sessionId);
      if (this.notifyPluginChangedError) {
        const errText = this.notifyPluginChangedError;
        delete this.notifyPluginChangedError;
        void this.host.notifyParentCompletion?.(s, { ok: false, error: errText });
      }
    });
    this.host.closingLives?.add(this.closing);
    return this.closing;
  }
}
module.exports = { Live, clean };
