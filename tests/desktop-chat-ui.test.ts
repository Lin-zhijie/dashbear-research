/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatNavigation } from "../desktop/renderer-src/views/sessions/ChatNavigation.js";
// 工作台的排序、帧水位和展示语义不依赖 Electron 或供应商。
import { expect, it } from "vitest";
import { workerTree } from "../desktop/renderer-src/views/sessions/ChildTasks.js";
import {
  extractTurnAnchors,
  mergeTurnAnchors,
  MessageTurnRail,
  selectRailTicks,
} from "../desktop/renderer-src/views/sessions/MessageTurnRail.js";
import { applySessionActivity, listInterruptedSessions } from "../desktop/renderer-src/topic-activity.js";
import {
  project,
  turns,
  branchName,
  sortedSessions,
  displaySession,
  mergeSessions,
  filterSubchats,
  upsert,
  status,
  matches,
  usageInfo,
  scopeOf,
} from "../desktop/renderer-src/views/sessions/logic.js";
import type {
  ChatMessage,
  ChatSession,
  ChatFrame,
  ChatSnapshot,
} from "../desktop/renderer-src/chat-types.js";
const home: ChatSession = {
  role: "home",
  sessionId: "home",
  topicId: "alpha",
  title: "主聊天",
  provider: "codex",
  status: "idle",
  preview: "",
  archived: false,
  seq: 4,
  generation: 0,
  updatedAt: 10,
  unread: 0,
};
const session = (id: string, changes: Partial<ChatSession> = {}): ChatSession => ({
  ...home,
  role: "subchat",
  sessionId: id,
  ...changes,
});
const snapshot: ChatSnapshot = {
  messages: [],
  session: home,
  usage: null,
  draft: { text: "保留", attachmentIds: [] },
};
const scope = scopeOf(home);
const message: ChatMessage = { id: "msg", turnId: "turn", type: "assistant", text: "第一段", createdAt: 1 };
const added: ChatFrame = { ...scope, seq: 5, type: "appended", message };

function nav(rows?: ChatSession[], current?: string, annotations = 0) {
  const noop = () => {};
  const bot = {
    topicId: home.topicId,
    title: "课题助手",
    homeChatId: home.sessionId,
    provider: home.provider,
    selectedSessionId: "sub",
  };
  return renderToStaticMarkup(
    React.createElement(ChatNavigation, {
      ...(rows && { bot }),
      current,
      rows: rows ?? [],
      legacy: false,
      annotations,
      create: noop,
      home: noop,
      archive: noop,
      open: noop,
      fail: noop,
    }),
  );
}

it("会话栏只提供一个新建入口，保留主 Bot、折叠和搜索", () => {
  expect(nav()).not.toContain("新建子会话");
  const empty = nav([home]);
  const full = nav([home, session("sub")]);
  for (const html of [empty, full]) {
    expect(html.match(/aria-label="新建子会话"/g)).toHaveLength(1);
    expect(html).not.toContain("新建副课题 Bot");
    expect(html.replace(/<[^>]*>/g, "")).toContain("新建");
    expect(html).toContain("课题助手");
  }
  expect(full).toContain("收起子会话");
  expect(full).toContain('aria-label="搜索会话与归档"');
});

it("副 Bot 紧随主 Bot，旧专家仅在选中时显示，派工保留来源", () => {
  const parallel = session("second", { role: "parallel", roleId: "core", roleName: "课题 Bot", title: "实验记录" });
  const former = session("old", { residentPage: "plugin:probe", title: "旧材料讨论" });
  const task = session("job", { parentSessionId: "second", reportToParent: true, status: "replying" });
  const html = nav([home, parallel, former, task], "second");
  expect(html).toContain('data-role="parallel" aria-current="true"');
  expect(html).toContain("由 实验记录 派发");
  expect(html).not.toContain("历史专家对话");
  expect(html).not.toContain("旧材料讨论");
  expect(nav([home, former], "old")).toContain("旧材料讨论");
  expect(filterSubchats([home, parallel, former], "实验", new Set())).toEqual([parallel]);
});

it("一级导航仅一枚白熊，主入口和子行独立选中，归档可恢复", () => {
  const empty = nav([home], "home");
  expect(empty.match(/data-nav-module="sessions"/g)).toHaveLength(1);
  expect(empty).toContain("<img ");
  expect(empty).toContain("课题助手");
  expect(empty).toContain('aria-current="true"');
  expect(empty).not.toContain("bc-tree");
  expect(empty).not.toContain("data-pending-annotations");
  const expert = session("custom", {
    title: "复核材料", roleId: "custom", roleName: "历史专家", roleIcon: "data:image/png;base64,BBBB",
  });
  const history = nav([home, expert], expert.sessionId);
  expect(history).toContain("历史专家");
  expect(history).toContain(expert.roleIcon);
  expect(filterSubchats([expert], "历史专家", new Set())).toEqual([expert]);
  const counts = nav([home, session("sub")], "sub", 2);
  expect(counts.match(/data-pending-annotations="2"/g)).toHaveLength(1);
  expect(counts).toContain("课题助手 · 2 条待发批注");
  const many = nav([home, ...Array.from({ length: 1000 }, (_, i) => session(String(i)))], "home");
  expect(many.match(/data-role="subchat"/g)?.length).toBeLessThan(100);
  expect(many).toContain('class="bc-list-tail"');
  expect(many).not.toMatch(/显示更早会话|显示更多派工|显示更多归档/);
  const deep = nav([home, ...Array.from({ length: 1000 }, (_, i) => session(String(i)))], "999");
  expect(deep.match(/data-role="subchat"/g)?.length).toBeLessThan(100);
  expect(deep.match(/aria-current="true"/g)).toHaveLength(1);
  const full = nav(
    [
      home,
      session("sub", { status: "needs_you", title: "回复草稿" }),
      session("arch", { archived: true }),
      session("worker", { role: "worker", title: "工作会话" }),
      session("other", { topicId: "beta", title: "其他课题" }),
    ],
    "sub",
  );
  expect(full.match(/aria-current="true"/g)).toHaveLength(1);
  expect(full).toContain('data-role="subchat" aria-current="true"');
  expect(full).toContain("待确认");
  expect(full).not.toContain("恢复");
  expect(full).not.toMatch(/data-role="home"|bc-rail|工作会话|其他课题/);
});

it("身份决定位置，待决策贴在发起者旁边，派工只显示执行状态", () => {
  const litResident = session("res-lit", {
    title: "文献台助手",
    residentPage: "plugin:literature",
    roleId: "literature",
    roleName: "文献专家",
  });
  const personal = session("my-chat", { title: "论文写作构思" });
  const liveCoreWorker = session("w-core-live", {
    title: "续做 UET-BBR",
    parentSessionId: home.sessionId,
    reportToParent: true,
    assignment: "迁移验证",
    status: "replying",
  });
  const liveLitWorker = session("w-lit-live", {
    title: "精读 Attention 变体",
    parentSessionId: litResident.sessionId,
    reportToParent: true,
    assignment: "精读论文",
    status: "needs_you",
    pendingCount: 1,
  });
  const doneCoreWorker = session("w-core-done", {
    title: "归集证书与墙报",
    parentSessionId: home.sessionId,
    reportToParent: true,
    assignment: "归集",
    status: "idle",
  });
  const doneLitWorker = session("w-lit-done", {
    title: "核验参考文献",
    parentSessionId: litResident.sessionId,
    assignment: "核验出处",
    status: "idle",
  });

  const decision = session("parallel", {
    role: "parallel", title: "研究路线", status: "replying",
    pendingDecision: {
      decisionId: "choice", messageId: "msg", title: "选择路线", question: "A 还是 B？", createdAt: 5,
    },
  });
  const html = nav([
    home, litResident, personal, liveCoreWorker, liveLitWorker, doneCoreWorker, doneLitWorker, decision,
    session("reply", { title: "摘要修订", unread: 2 }),
    session("queued", { title: "整理附件", queuedCount: 1 }),
    session("failed", { title: "统计复算", reportToParent: true, workerState: "failed" }),
  ], "home");
  const text = html.replace(/<[^>]*>/g, "");
  expect(text).toMatch(/课题助手.*研究路线.*选择路线.*待决策.*我的会话.*正在推进.*最近完成/s);
  expect(text).not.toMatch(/待我处理|新回复|其他会话|执行出错|历史专家对话/);
  expect(html).toContain("查看原请求 · 精读 Attention 变体");
  expect(text.match(/研究路线/g)).toHaveLength(1);
  const personalText = text.slice(text.indexOf("我的会话"), text.indexOf("正在推进"));
  for (const name of ["论文写作构思", "摘要修订", "整理附件"]) expect(personalText).toContain(name);
  const active = text.slice(text.indexOf("正在推进"), text.indexOf("最近完成"));
  for (const name of ["统计复算", "续做 UET-BBR", "精读 Attention 变体"]) expect(active).toContain(name);
  expect(active).not.toMatch(/待决策|待确认/);
  const recent = text.slice(text.indexOf("最近完成"));
  expect(recent).toContain("归集证书与墙报");
  expect(recent).toContain("核验参考文献");
  expect(html).toContain("由 课题助手 派发");
  expect(html).toContain("由 文献专家 派发");
});

it("我的会话只按最后本人发言排序，派工的未结请求由发起的副 Bot 承接", () => {
  const rows = [
    home,
    session("old", { title: "回复很新", lastUserMessageAt: 5, updatedAt: 500, status: "replying" }),
    session("new", { title: "刚刚创建", createdAt: 15 }),
    session("recent", { title: "发言最近", lastUserMessageAt: 20, updatedAt: 20, unread: 2 }),
    session("fork", { title: "用户分支", parentSessionId: "home", lastUserMessageAt: 10, status: "needs_you" }),
    session("bot", { title: "协作助手", role: "parallel" }),
    session("work", { title: "校验图注", reportToParent: true, status: "needs_you", parentSessionId: "bot" }),
  ];
  for (const order of [rows, [...rows].reverse()]) {
    const html = nav(order, "fork");
    const text = html.replace(/<[^>]*>/g, "");
    expect(text).toMatch(/课题助手.*协作助手.*待确认.*校验图注.*我的会话.*发言最近.*刚刚创建.*用户分支.*待确认.*回复很新.*正在推进/s);
    expect(html.match(/data-activity="needs_you"/g)).toHaveLength(1);
  }
});

it("向 Bot 请示不算待处理，已回报派工的旧未读不产生新回复，空组隐藏", () => {
  const settledWithStaleUnread = session("w-stale-done", {
    title: "已回报归档清理",
    parentSessionId: home.sessionId,
    reportToParent: true,
    workerState: "settled",
    status: "idle",
    unread: 1,
  });
  const askingBotWorker = session("w-asking", {
    title: "请示代审任务",
    parentSessionId: home.sessionId,
    reportToParent: true,
    workerState: "asking_bot",
    status: "needs_you",
    pendingCount: 1,
  });
  const failedWorker = session("w-failed", {
    title: "中断异常任务",
    parentSessionId: home.sessionId,
    reportToParent: true,
    workerState: "failed",
    status: "idle",
  });
  const text = nav([home, settledWithStaleUnread, askingBotWorker, failedWorker], "home").replace(/<[^>]*>/g, "");
  expect(text).toMatch(/正在推进.*最近完成.*已回报归档清理/s);
  expect(text).toContain("中断异常任务");
  expect(text).toContain("请示中");
  expect(text).not.toMatch(/待我处理|新回复|其他会话/);
  expect(text.match(/请示代审任务/g)).toHaveLength(1);
});

it("派工显示执行角色头像，状态点和派发来源不替代头像", () => {
  const parent = session("editor", {
    residentPage: "plugin:editor", roleName: "编辑专家", roleIcon: "data:image/png;base64,AAAA",
  });
  const worker = session("checker", {
    title: "复核引文", parentSessionId: parent.sessionId, reportToParent: true,
    roleName: "核查专家", roleIcon: "data:image/png;base64,BBBB", status: "replying",
  });
  const active = nav([home, parent, worker], "home");
  expect(active).toContain("由 编辑专家 派发");
  expect(active).toContain('alt="核查专家"');
  expect(active).toContain('src="' + worker.roleIcon + '"');
  expect(active).toContain('class="bc-worker-dot" data-state="replying"');

  const done = { ...worker, status: "idle" as const, workerState: "settled" as const };
  const history = nav([home, parent, done], done.sessionId);
  expect(history).toContain('src="' + worker.roleIcon + '"');
  expect(history).not.toContain("bc-worker-dot");
  expect(nav([home, { ...done, archived: true }], "home")).not.toContain('src="' + worker.roleIcon + '"');
});

it("派工标题按短前缀分行，仍以完整标题供辅助技术读取", () => {
  const title = "复盘波次二：百万规则基座、V4 检索评估";
  const html = nav([home, session("worker", { title, reportToParent: true, status: "replying" })], "home");
  expect(html).toContain('aria-label="' + title);
  expect(html).toContain(">复盘波次二<");
  expect(html).toContain(">百万规则基座、V4 检索评估<");
  expect(nav([home, session("personal", { title })], "home")).toContain(">" + title + "<");
});

it("长 Run 和 Track 前缀移到正文下方，原题、派发人和关联产物仍可读", () => {
  const prefix = "Run 26 教材 Track 1";
  const body = "卷一（背景全景）+ 卷二（标记与反馈）";
  const title = prefix + "：" + body;
  const task = session("track", {
    title, reportToParent: true, parentSessionId: home.sessionId, status: "replying",
    linkedArtifacts: [{ id: "draft", pluginId: "writing", kind: "book", key: "book-26", title: "教材初稿", status: "draft" }],
  });
  const html = nav([home, task], "home");
  expect(html).toContain('aria-label="' + title);
  expect(html).toContain("由 课题助手 派发");
  expect(html).toContain("教材初稿");
  const text = html.replace(/<[^>]*>/g, "");
  expect(text).toContain(body);
  expect(text.indexOf(prefix)).toBeGreaterThan(text.indexOf(body));
  expect(text).toContain("book-26");
});

it("最近完成只按更新时间展示四条，选中更早的派工仍能直达", () => {
  const updated = new Map([[70, 104], [71, 103], [69, 102], [72, 101]]);
  const done = Array.from({ length: 122 }, (_, i) => session("closed-" + i, {
    title: "复核数据 #" + i, reportToParent: true, status: "idle", workerState: "settled",
    createdAt: i + 1, updatedAt: 200 + (updated.get(i) ?? 0),
  }));
  const html = nav([home, ...done], "home");
  const text = html.replace(/<[^>]*>/g, "");
  expect(text).toContain("最近完成");
  expect(text).toMatch(/全部\s*122/);
  expect(text.match(/复核数据 #\d+/g)).toEqual(["复核数据 #70", "复核数据 #71", "复核数据 #69", "复核数据 #72"]);
  const selected = nav([home, ...done], "closed-2");
  expect(selected).toContain("复核数据 #2<");
  expect(selected.match(/aria-current="true"/g)).toHaveLength(1);
  expect(selected).not.toContain("复核数据 #1<");
});

it("主聊天固定，按最近活动排序，待答不插队，归档沉底", () => {
  const rows = [
    session("old"),
    session("arch", { archived: true, updatedAt: 120 }),
    session("run", { status: "replying", updatedAt: 25 }),
    session("wait", { status: "needs_you", updatedAt: 50 }),
    session("new", { updatedAt: 90 }),
    home,
  ];
  expect(sortedSessions(rows, "home").map((x) => x.sessionId)).toEqual([
    "home",
    "new",
    "wait",
    "run",
    "old",
    "arch",
  ]);
  expect(rows.map(status)).toEqual(["空闲", "已归档", "生成中", "待处理", "空闲", "空闲"]);
});
it("子会话平铺，分支可按来源查找，消息命中包含归档，不混入主会话与工作会话", () => {
  const parent = session("parent", { title: "测试", updatedAt: 11 });
  const branch = session("branch", {
    parentSessionId: "parent",
    updatedAt: 90,
    source: {
      title: "原始结论",
      mode: "native",
      turn: 2,
      rewind: false,
      anchor: "a",
      truncated: false,
      attachments: 0,
    },
  });
  const archive = session("archive", { archived: true });
  const worker = session("worker", { role: "worker" });
  const rows = sortedSessions([home, worker, parent, branch, archive], home.sessionId);
  expect(filterSubchats(rows, "", new Set())).toEqual([branch, parent, archive]);
  expect(filterSubchats(rows, "原始", new Set(["home", "worker", "archive"]))).toEqual([branch, archive]);
  expect(filterSubchats(rows, "已归档", new Set())).toEqual([archive]);
});
it("慢列表保留已到达的较新摘要和新建会话，旧事件不覆盖返回的新版本", () => {
  const newer = { ...home, seq: 7, pendingCount: 1 };
  const fresh = session("fresh");
  expect(mergeSessions([home], [newer, fresh])).toEqual([newer, fresh]);
  expect(mergeSessions([newer], [home])).toEqual([newer]);
});
it("主聊天与分支来源使用 Bot 的显示名，旧数据和同名子会话保持原样", () => {
  const bot = {
    topicId: "alpha",
    title: "课题助手",
    homeChatId: "home",
    selectedSessionId: "home",
    provider: "codex" as const,
  };
  const branch = session("branch", {
    parentSessionId: "home",
    source: {
      title: "主聊天",
      mode: "native",
      turn: 2,
      rewind: false,
      anchor: "a",
      truncated: false,
      attachments: 0,
    },
  });
  expect(displaySession(home, bot).title).toBe("课题助手");
  expect(displaySession(branch, bot).source?.title).toBe("课题助手");
  expect(branch.source?.title).toBe("主聊天");
  expect(displaySession(session("sub"), bot).title).toBe("主聊天");
  expect(displaySession({ ...home, topicId: "other" }, bot).title).toBe("主聊天");
});
it("重命名不改变身份，迟到事件不倒退", () => {
  const rows = upsert([home], { ...home, title: "改名", seq: 8 });
  expect(upsert(rows, home)).toBe(rows);
  expect(rows.map((s) => s.title)).toEqual(["改名"]);
});
it("快照后接受连续增量，重复或跨会话帧不覆盖当前消息", () => {
  const first = project(undefined, { ...scope, ...snapshot, type: "snapshot", seq: 4 });
  const next = project(first, added);
  expect(next?.messages).toEqual([message]);
  expect(project(next, added)).toBe(next);
  expect(project(next, { ...added, seq: 6, topicId: "beta" })).toBe(next);
  expect(project(next, { ...added, seq: 6, sessionId: "else" })).toBe(next);
  expect(project(next, { ...scope, ...snapshot, seq: 4, type: "snapshot" })).toBe(next);
});
it("整条替换且保序，序号缺口与未知替换要求重拉", () => {
  const first = project(snapshot, added);
  expect(project(first, { ...added, seq: 7 })).toBeUndefined();
  expect(project(snapshot, { ...added, type: "replacement" })).toBeUndefined();
  const two = project(first, { ...added, seq: 6, message: { ...message, id: "second", text: "第二段" } });
  const three = project(two, {
    ...added,
    seq: 7,
    type: "replacement",
    message: { ...message, text: "第一段完" },
  });
  expect(three?.messages.map((x) => x.text)).toEqual(["第一段完", "第二段"]);
  expect(
    project(three, {
      ...scope,
      ...snapshot,
      session: { ...home, status: "needs_you", seq: 8 },
      seq: 8,
      type: "updated",
    })?.messages,
  ).toEqual(three?.messages);
});
it("同一审批状态替换只保留失效版本", () => {
  const request = {
    title: "是否执行",
    kind: "approval" as const,
    requestId: "r1",
    options: [],
    state: "pending" as const,
  };
  const before = project(snapshot, { ...added, message: { ...message, type: "request", request } });
  const after = project(before, {
    ...added,
    type: "replacement",
    seq: 6,
    message: { ...message, type: "request", request: { ...request, state: "expired" } },
  });
  expect(after?.messages.map((m) => m.request?.state)).toEqual(["expired"]);
  expect(after?.draft.text).toBe("保留");
});
it("斜杠只在整条输入为命令前缀时触发，支持中英文搜索", () => {
  expect(matches("/").map((x) => x.name)).toEqual(expect.arrayContaining(["/clear", "/new", "/compact", "/delegate"]));
  expect(matches("/COM")[0]?.name).toBe("/compact");
  expect(matches("/强度")[0]?.name).toBe("/effort");
  for (const text of ["", "请看 /new", "/help ", "/usr/local"]) expect(matches(text)).toEqual([]);
});
it("占用不冒充零，估算有标记，溢出时环封顶而真实分子不截断", () => {
  expect(usageInfo(null).percent).toBe("—");
  expect(usageInfo({ used: 12, limit: null, ratio: null, estimated: true }).label).toBe(
    "约 12 / 未知 tokens",
  );
  expect(usageInfo({ used: 0, limit: 200, ratio: 0, estimated: false }).percent).toBe("0%");
  expect(usageInfo({ used: 2300, limit: 2000, ratio: 1.15, estimated: false })).toMatchObject({
    high: true,
    ratio: 1,
    label: "2,300 / 2,000 tokens",
  });
});

it("轮末复制合并正文并排除工具，分支命令不与父指针混同", () => {
  const group = turns([
    message,
    { ...message, type: "tool", text: "工具" },
    { ...message, id: "last", text: "**第二段**" },
  ]);
  expect(group.get("turn")).toEqual({ first: "msg", last: "last", text: "第一段\n\n**第二段**" });
  expect(matches("/fo")[0]?.name).toBe("/fork");
  expect(session("empty", { parentSessionId: "home" }).source).toBeUndefined();
  expect(branchName.public).toContain("副本");
});

it("同名工作会话只认同题父标识，环、断链、其它课题均不形成上级链接", () => {
  const worker = (id: string, parentSessionId: string) =>
    session(id, { title: "核对", role: "worker", parentSessionId });
  const rows = workerTree(
    [
      home,
      session("other", { topicId: "beta" }),
      worker("a", "home"),
      worker("b", "a"),
      worker("c", "d"),
      worker("d", "c"),
      worker("e", "other"),
      worker("f", "missing"),
    ],
    "alpha",
  );
  expect(rows.map((w) => w.parent?.sessionId)).toEqual([
    "home",
    "a",
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(rows[1]?.root).toBe(home);
  expect(rows[1]?.depth).toBe(2);
});

it("侧边消息定位轨仅提取真实用户消息，跳过续跑与子会话自动回执并生成简洁预览", () => {
  const mk = (id: string, extra: Partial<ChatMessage>): ChatMessage => ({
    ...message,
    id,
    turnId: "t-" + id,
    ...extra,
  });
  const list: ChatMessage[] = [
    mk("u1", { type: "user", text: "## 排查 **Markdown** 代码块问题\n见 [说明](file:///a.md)" }),
    mk("a1", { type: "assistant", text: "好的" }),
    mk("r1", { type: "user", text: "继续", synthetic: "resume" }),
    mk("sub1", { type: "user", text: "【子会话自动回报】执行者「文献专家」已完成本轮执行。" }),
    mk("u2", {
      type: "user",
      text: "",
      attachments: [{ id: "f1", name: "paper.pdf", mime: "application/pdf", size: 1024 }],
    }),
    mk("u3", {
      type: "user",
      text: "",
      notes: [{ kind: "text", messageId: "a1", start: 0, text: "好的", comment: "改这里" }],
    }),
  ];
  const anchors = extractTurnAnchors(list);
  expect(anchors.map((a) => [a.id, a.index, a.label])).toEqual([
    ["u1", 1, "排查 Markdown 代码块问题 见 说明"],
    ["u2", 2, "[附件] paper.pdf"],
    ["u3", 3, "[批注 ×1]"],
  ]);

  const ref = { current: null };
  // 少于两条真实用户消息时不显示定位轨
  expect(
    renderToStaticMarkup(
      React.createElement(MessageTurnRail, { messages: list.slice(0, 2), scrollerRef: ref, bodyRef: ref }),
    ),
  ).toBe("");
  // 两条及以上时渲染对应数量的圆点按钮
  const railHtml = renderToStaticMarkup(
    React.createElement(MessageTurnRail, { messages: list, scrollerRef: ref, bodyRef: ref }),
  );
  expect(railHtml).toContain('class="bc-turn-rail"');
  expect(railHtml).toContain('data-turn-dot="u1"');
  expect(railHtml).toContain('data-turn-dot="u2"');
  expect(railHtml).toContain('data-turn-dot="u3"');
  expect(railHtml).not.toContain('data-turn-dot="r1"');
  expect(railHtml).not.toContain('data-turn-dot="sub1"');

  // 超长对话轨道均匀抽样至不超过上限，始终保留首末与当前活跃项
  const many = Array.from({ length: 45 }, (_, i) => ({
    id: "m" + (i + 1),
    index: i + 1,
    label: "问题 " + (i + 1),
  }));
  const sampled = selectRailTicks(many, ["m23"], 12);
  expect(sampled.length).toBeLessThanOrEqual(12);
  expect(sampled[0]?.id).toBe("m1");
  expect(sampled[sampled.length - 1]?.id).toBe("m45");
  expect(sampled.some((t) => t.id === "m23")).toBe(true);

  // 全量目录与当前页新增消息无重复合并
  const merged = mergeTurnAnchors(
    [
      { id: "old1", text: "第一轮历史消息", createdAt: 10 },
      { id: "u1", text: "第一页里已有", createdAt: 20 },
    ],
    list,
  );
  expect(merged.map((m) => m.id)).toEqual(["old1", "u1", "u2", "u3"]);
  expect(merged[0]?.index).toBe(1);
  expect(merged[3]?.index).toBe(4);
});

it("中断会话（含主干 Bot）在侧栏仅保留状态胶囊，恢复入口全局收口到顶栏聚合列表", () => {
  const interruptedHome: ChatSession = { ...home, interruptedByRestart: true };
  const interruptedWorker = session("w1", {
    title: "文献专家",
    parentSessionId: "home",
    reportToParent: true,
    workerState: "failed",
    interruptedByRestart: true,
  });
  const otherTopicHome: ChatSession = {
    ...home,
    topicId: "beta",
    sessionId: "home-beta",
    title: "另一课题 Bot",
    interruptedByRestart: true,
  };
  const html = nav([interruptedHome, interruptedWorker], "home");
  expect(html).toContain("已中断");
  expect(html).not.toContain("bc-resume-actions");

  // 全局跨课题中断聚合：同时收录多课题主干与派工，恢复或归档后自动消退
  let map = applySessionActivity({}, [interruptedHome, interruptedWorker, otherTopicHome]);
  expect(listInterruptedSessions(map).map((x) => x.sessionId)).toEqual(["home", "home-beta", "w1"]);
  map = applySessionActivity(map, [
    { ...interruptedHome, status: "replying", interruptedByRestart: undefined, seq: interruptedHome.seq + 1 },
    { ...interruptedWorker, archived: true, seq: interruptedWorker.seq + 1 },
  ]);
  expect(listInterruptedSessions(map).map((x) => x.sessionId)).toEqual(["home-beta"]);
});
