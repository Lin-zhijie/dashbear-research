import React, { useRef, useState } from "react";
import type { ChatArtifact, ChatBot, ChatSelection, ChatSession, ChatRun } from "../../chat-types.js";
import { RoleDialog, RoleList, useRead } from "../RoleUI.js";
import { ModelPickerPopover } from "./ModelPicker.js";
import { useLocalAgents } from "../localAgents.js";
import { providers, scopeOf } from "./logic.js";
import { RunPicker } from "./RunPicker.js";
import { confirmedFiles, sessionRuns, type NewChat, type RunChoice } from "./RoleActions.js";

const chat = window.dashbear.chat;
function useRunChoice(topicId: string, initial: ChatSession | NewChat) {
  // 未修改时跟随宿主摘要。开始编辑后保留选择和原始版本，避免迟到的刷新覆盖草稿。
  const [edit, setEdit] = useState<{ baseline: RunChoice; choice: RunChoice }>();
  const baseline = edit?.baseline ?? sessionRuns(initial);
  const choice = edit?.choice ?? baseline;
  function change(next: RunChoice) {
    const unchanged =
      baseline.currentRunId === next.currentRunId &&
      baseline.runs.length === next.runs.length &&
      baseline.runs.every((r, i) => next.runs[i]?.id === r.id) &&
      baseline.currentArtifactKey === next.currentArtifactKey &&
      baseline.artifacts.length === next.artifacts.length &&
      baseline.artifacts.every((a, i) => next.artifacts[i]?.id === a.id);
    setEdit(unchanged ? undefined : { choice: next, baseline });
  }
  async function resolve() {
    let { runs, currentRunId, artifacts, currentArtifactKey } = choice;
    const draft = runs.find((r) => r.requestId);
    if (draft?.requestId) {
      const run = await chat.prepareRun({ topicId, title: draft.title.trim(), requestId: draft.requestId });
      runs = runs
        .map((r) => (r === draft ? run : r))
        .filter((item, index, all) => all.findIndex((r) => item.id === r.id) === index);
      if (currentRunId === draft.id) currentRunId = run.id;
      // 创建会话或保存关联失败时保留已建立的任务，重试无需再准备。
      change({ runs, currentRunId, artifacts, currentArtifactKey });
    }
    return {
      runIds: runs.map((r) => r.id),
      ...(currentRunId && { currentRunId }),
      artifactRefs: artifacts.map((a) => a.id),
      ...(currentArtifactKey && { currentArtifactKey }),
    };
  }
  return {
    baseline,
    choice,
    change,
    resolve,
    dirty: !!edit,
    incomplete: choice.runs.some((r) => r.requestId && !r.title.trim()),
  };
}

function WorkspaceNote({ residentDir }: { residentDir?: string | undefined }) {
  return (
    <small>
      每个会话有自己的目录。
      {residentDir && (
        <>
          专家直接读写课题的 <bdi>{residentDir}/</bdi>，长期资料保留在这里。
        </>
      )}
      修改其他目录时，助手可自行使用 Patch，需隔离验证时可用 Worktree。
    </small>
  );
}

export function CreateChild({
  bot,
  home,
  input,
  close,
  created,
}: {
  bot: ChatBot;
  home: ChatSession;
  input: NewChat;
  close: () => void;
  created: (s: ChatSession) => void;
}) {
  const { topicId } = home;
  const catalog = useRead(() => chat.listRoles({ topicId }), topicId);
  const delegation = input.task !== undefined;
  const roles = (catalog.value || []).flatMap((role) =>
    role.id !== "core" ? [role] : delegation ? [] : [{ ...role, name: "副课题 Bot" }],
  );
  const [roleId, select] = useState(input.roleId || "general");
  const role = roles.find((r) => r.id === roleId);
  const [assignment, edit] = useState(input.task || "");
  const { ids, pending } = useLocalAgents();
  const [preferred, configure] = useState<ChatSelection>(() => ({
    provider: bot.provider,
    model: bot.model,
    effort: bot.effort,
    ...input.selection,
  }));
  const selection: ChatSelection = ids.includes(preferred.provider) || !ids[0] ? preferred : { provider: ids[0] };
  const [picker, show] = useState(false);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const selectionRuns = useRunChoice(topicId, input);
  const [checked, check] = useState<string[]>([]);
  const [requestId] = useState(() => input.requestId || crypto.randomUUID());
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const parallel = !delegation && roleId === "core";
  // 首轮列表仍在检测时，副课题 Bot 可先交给宿主单独核验当前选择。
  const checkingSelection = parallel && pending && !ids.length && !!selection.provider;
  const hasSelection = ids.length > 0 || checkingSelection;
  const [title, setTitle] = useState(input.title || "副课题 Bot");
  async function create() {
    if (!role?.available || busy || !hasSelection) return;
    lock(true);
    fail("");
    try {
      const runs = parallel ? { runIds: [] } : await selectionRuns.resolve();
      const result = await chat.createSession({
        ...selection,
        topicId,
        requestId,
        roleId,
        ...(parallel ? { parallel: true, title: title.trim() } : { ...runs, ...confirmedFiles(input, runs.runIds, checked) }),
        ...(delegation
          ? { assignment: assignment.trim(), parentSessionId: input.parentSessionId ?? bot.homeChatId, autoSend: true, reportToParent: true }
          : {}),
      });
      created(result);
    } catch (e) {
      fail(String(e));
      lock(false);
    }
  }
  return (
    <RoleDialog title={delegation ? "确认派工内容" : parallel ? "新建副课题 Bot" : "新建子会话"} close={close} busy={busy}>
      {catalog.pending}
      <fieldset disabled={busy}>
        <RoleList
          roles={roles}
          selected={roleId}
          choose={(id) => {
            if (roleId !== id) {
              check([]);
              select(id);
            }
          }}
        />
        {parallel ? (
          <label>
            对话名称
            <input maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
            <small>与主聊天共享角色、偏好和获准共享的课题记忆。历史、草稿、模型和派工回报各自独立。</small>
          </label>
        ) : role && <small>{role.description}</small>}
        {catalog.value && !role && <p role="alert">原身份已不可用，请核对插件或重新选择。</p>}
        {assignment.length > 64000 && <p role="alert">请将任务精简到 64000 字以内。</p>}
        {delegation && (
          <label>
            给助手的任务
            <textarea rows={4} maxLength={64000} value={assignment} onChange={(e) => edit(e.target.value)} />
            <small>确认后立即在后台启动子会话，完成后自动回报发起对话。</small>
          </label>
        )}
        <button
          type="button"
          ref={modelTriggerRef}
          className="db-btn"
          aria-expanded={picker}
          aria-haspopup="dialog"
          onClick={() => show((v) => !v)}
        >
          {hasSelection ? (
            <>{providers[selection.provider]} · {selection.model || "默认模型"} {selection.effort} · {checkingSelection ? "正在检测…" : "选择助手和模型"}</>
          ) : pending ? "正在检测本机 CLI…" : "未发现本机 CLI"}
        </button>
        <ModelPickerPopover
          open={picker}
          anchorRef={modelTriggerRef}
          onClose={() => show(false)}
          session={{ ...home, ...selection }}
          className="bc-popup"
          ariaLabel="选择模型和智能体"
          configure={(next) => {
            configure({ ...selection, ...next });
          }}
        />
        {!parallel && <WorkspaceNote residentDir={role?.workspaceDir} />}
        {!parallel && <RunPicker
          topicId={topicId}
          value={selectionRuns.choice}
          change={(next) => {
            if (!next.runs.some((r) => r.id === input.runId)) check([]);
            selectionRuns.change(next);
          }}
        />}
        {input.runId &&
          selectionRuns.choice.runs.some((r) => r.id === input.runId) &&
          !!input.inputs?.length && (
            <fieldset className="db-role-materials">
              <legend>重点材料 · 已选 {checked.length} 项</legend>
              <small>勾选后引用原任务 {input.runId} 的 artifacts/ 下的文件，助手可直接读取原件。</small>
              {input.inputs.map((file) => (
                <label key={file}>
                  <input
                    type="checkbox"
                    checked={checked.includes(file)}
                    onChange={(e) => {
                      const add = e.currentTarget.checked;
                      check((old) => (add ? [...old, file] : old.filter((item) => item !== file)));
                    }}
                  />
                  <bdi>{file}</bdi>
                </label>
              ))}
            </fieldset>
          )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="db-btn" disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className="db-btn db-btn-primary"
          data-testid="create-child-session"
          disabled={
            !hasSelection || !role?.available ||
            busy ||
            (parallel ? !title.trim() : selectionRuns.incomplete) ||
            (delegation && (!assignment.trim() || assignment.length > 64000))
          }
          onClick={() => void create()}
        >
          {delegation ? "确认派工" : parallel ? "创建副课题 Bot" : "创建会话"}
        </button>
      </footer>
    </RoleDialog>
  );
}

export function WorkspaceDialog({
  session,
  close,
  openRun,
  saved,
}: {
  session: ChatSession;
  close: () => void;
  openRun: (id: string) => void;
  saved: (session: ChatSession) => void;
}) {
  const scope = scopeOf(session);
  const refresh = useRead(() => chat.refreshSessionRuns(scope), JSON.stringify(scope));
  const latest = refresh.value && refresh.value.seq > session.seq ? refresh.value : session;
  const { baseline, choice, change, resolve, incomplete, dirty } = useRunChoice(session.topicId, latest);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  function dismiss() {
    if (dirty && !window.confirm("放弃尚未保存的任务关联修改？")) return false;
    close();
    return true;
  }
  async function operate(action: () => Promise<void>) {
    if (busy) return;
    lock(true);
    fail("");
    try {
      await action();
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
  function open(folder: "session" | "resident" | "run" | "artifact", runId?: string, artifactKey?: string) {
    void operate(() =>
      chat.openOutput({ ...scope, folder, ...(runId && { runId }), ...(artifactKey && { artifactKey }) }),
    );
  }
  function actions(run: ChatRun) {
    if (run.unavailable) return null;
    return (
      <>
        {baseline.runs.some((r) => r.id === run.id) && (
          <button title={run.directoryPath || run.title} onClick={() => open("run", run.id)}>
            目录 ↗
          </button>
        )}
        <button onClick={() => dismiss() && openRun(run.id)}>任务 ↗</button>
      </>
    );
  }
  function artifactActions(art: ChatArtifact) {
    if (art.status !== "active" || !baseline.artifacts.some((a) => a.id === art.id)) return null;
    return (
      <button title={art.relativeDir || art.directoryPath || art.title} onClick={() => open("artifact", undefined, art.id)}>
        目录 ↗
      </button>
    );
  }
  async function save() {
    const bound = await resolve();
    const updated = await chat.setSessionRuns({
      ...scope,
      ...bound,
      expectedRunIds: baseline.runs.map((r) => r.id),
      expectedCurrentRunId: baseline.currentRunId ?? null,
      expectedArtifactRefs: baseline.artifacts.map((a) => a.id),
      expectedCurrentArtifactKey: baseline.currentArtifactKey ?? null,
    });
    saved(updated);
    close();
  }
  return (
    <RoleDialog title="会话工作区" close={dismiss} busy={busy}>
      <fieldset disabled={busy}>
        <strong>
          {session.roleName} · {session.title}
        </strong>
        <div className="db-role-line">
          <button className="db-btn" onClick={() => open("session")}>
            会话目录 ↗
          </button>
          {session.residentDir && (
            <button className="db-btn" title={session.residentDir} onClick={() => open("resident")}>
              常驻目录 · {session.residentDir}/ ↗
            </button>
          )}
        </div>
        <WorkspaceNote residentDir={session.residentDir} />
        {!!session.inputs?.length && (
          <details>
            <summary>
              派工材料 · {session.inputRunId} · {session.inputs.length} 项
            </summary>
            <pre>{session.inputs.join("\n")}</pre>
          </details>
        )}
        {refresh.error && refresh.pending}
        <RunPicker
          topicId={session.topicId}
          value={choice}
          change={change}
          actions={actions}
          artifactActions={artifactActions}
        />
        {session.status !== "idle" && <small>当前轮次沿用原工作区，修改从下一轮生效。</small>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="db-btn" disabled={busy} onClick={close}>
          {dirty ? "取消" : "关闭"}
        </button>
        <button
          className="db-btn db-btn-primary"
          data-testid="save-session-runs"
          disabled={!dirty || busy || incomplete}
          onClick={() => void operate(save)}
        >
          保存关联
        </button>
      </footer>
    </RoleDialog>
  );
}
