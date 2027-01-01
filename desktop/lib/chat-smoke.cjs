// 只在独立 Electron 冒烟中以受控事件代替付费 CLI。真实 IPC、SQLite、请求回调和组件照常运行。
const fs = require("node:fs/promises");
const path = require("node:path");
const { intro } = require("./annotation-format.json");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// 夹具与窗口在不同进程，只在隔离目录中记录每次调用的会话身份，不写入消息内容。
const callsFile = () => path.join(process.env.DASHBEAR_USER_DATA_DIR, "fixture-sends.log");
const providers = [
  { provider: "codex", available: true },
  { provider: "claude", available: true },
];
const rejectedSessions = new Set();
function fixture(s, dir, emit, ask) {
  return {
    catalog: {},
    async prepare() {
      if (s.draft.text === "代号甲" && !rejectedSessions.has(s.sessionId)) {
        rejectedSessions.add(s.sessionId);
        throw Error("受控投递前拒收");
      }
    },
    async discover() {
      return {
        models:
          s.provider === "claude"
            ? [{ id: "claude-lab", label: "Claude Lab", efforts: ["low", "medium", "high"] }]
            : Array.from({ length: 81 }, (_, i) => ({
                id: "lab-" + i,
                label: i === 72 ? "DeepSeek V4 Pro" : i === 73 ? "DeepSeek V4 Flash" : "Research " + (i + 1),
                efforts: ["low", "medium", "high"],
              })),
      };
    },
    async send(text) {
      await fs.appendFile(callsFile(), s.role + "\n");
      if (text === "从右栏打开报告列表 · 导航回执") {
        const tools = await require("./chat/role-tools.cjs").roleTools(s);
        try {
          const result = await tools.request({ name: "dashbear_open_pane", arguments: { href: "dashbear://view/reports" } });
          if (result.isError) throw Error(result.content[0].text);
          emit({ type: "text", final: result.content[0].text });
        } finally { tools.close(); }
        return;
      }
      if (text.includes(intro)) {
        if (s.role !== "home" || !text.includes("来源：README.md") || !text.includes("> Smoke workspace") ||
            !text.includes("我的批注：核对标题") || !text.endsWith("请核对这一段资料。"))
          throw Error("跨页批注的接收人、原文、来源、评论或补充要求不符");
        emit({ type: "text", delta: "主聊天已核对阅读批注。" });
        return;
      }
      if (
        text === "请复核各批次的误差，并整理一份实验汇总表。" &&
        (s.provider !== "codex" || s.model !== "lab-73" || s.effort !== "high")
      )
        throw Error("发送模型、助手或推理强度与面板选择不一致");
      emit({ type: "native", id: "fixture-" + s.sessionId });
      emit({ type: "usage", used: 24200, limit: 128000 });
      if (text.endsWith("请核对这份报告中的实验分组。")) {
        if (s.role !== "home" || !text.includes("【右栏位置·仅定位】") || !text.includes("报告列表"))
          throw Error("悬浮会话丢失收件人或阅读位置");
        emit({ type: "text", delta: "报告中共有 **24 组实验**，按采集条件分成两批。\n\n- 第一批 12 组，用于建立基线。\n- 第二批 12 组，用于检验调整后的结果。" });
        return;
      }
      if (text.includes("核对文件 · 代号甲")) {
        const { codexTool } = require("./chat/tool-activity.cjs");
        emit({ type: "text", key: "first", phase: "commentary", delta: "我先查看当前课题的任务记录。" });
        const list = { type: "dynamicToolCall", id: "list", tool: "research_list_runs" };
        emit(codexTool({ ...list, arguments: {
          topicId: "topic_sample", limit: 5, sortBy: "activity", token: "fixture-private",
        } }, false));
        emit(codexTool({ ...list, durationMs: 17, success: false, contentItems: [
          { type: "inputText", text: JSON.stringify({ error: {
            code: "TOPIC_UNAVAILABLE", message: "无法读取该课题的任务清单，请检查课题是否可用。",
          } }) },
        ] }, true));
        emit({ type: "text", key: "plan", phase: "commentary", delta: "查询没有成功，我会核对工作区和记录文件。" });
        const commands = ["git status --short", "Get-Content README.md", "Get-Content notes.md",
          "Get-ChildItem runs", "git log -1", "git diff --stat", "Get-Content samples.csv", "git status"];
        commands.forEach((command, index) => emit(codexTool({
          id: command, type: "commandExecution", command, exitCode: index === 2 ? 1 : 0,
          durationMs: [43,197,423,432,630,462,268,235][index],
          aggregatedOutput: index === 2 ? "未找到 notes.md" : "已核对",
        }, true)));
        emit({ type: "text", key: "finding", phase: "commentary", delta: "没有找到 notes.md，我会再查两批归档记录。" });
        for (let i = 1; i <= 25; i++) {
          if (i === 21) emit({ type: "text", key: "progress", delta: "前一批记录已核对，继续检查剩下的五项。" });
          emit(codexTool({ id: "archive-" + i, type: "webSearch", query: "查找归档 " + i, durationMs: 52 }, true));
        }
        emit({ type: "checkpoint", durationMs: 849000 });
      }
      if (text.includes("核对任务 · 代号甲") || text.includes("核对这篇文献 · 代号甲")) {
        emit({ type: "checkpoint", durationMs: 7100 });
        emit({ type: "text", phase: "commentary", key: "plan", delta: "先查看当前资料。" });
        const { codexTool } = require("./chat/tool-activity.cjs");
        emit(codexTool({ id: "guide", type: "dynamicToolCall", tool: s.roleId === "literature" ? "literature_get_guidance" : "research_get_guidance",
          arguments: { category: "bootstrap" }, success: true, durationMs: 37,
          contentItems: [{ type: "inputText", text: '{"mode":"bootstrap","entryIndex":[{}]}' }] }, true));
        for (const command of ["Get-Content report.md", "Get-Command pdftotext"])
          emit(codexTool({ id: command, type: "commandExecution", command, exitCode: 1, durationMs: 423,
            aggregatedOutput: "未找到指定的文件或命令" }, true));
        emit({ type: "text", phase: "commentary", key: "change", delta: "本地读取失败，接下来检索公开资料。" });
        for (let i = 1; i <= 4; i++)
          emit(codexTool({ id: "search-" + i, type: "webSearch", query: "检索样本 " + i, durationMs: 512 }, true));
      }
      if (text.endsWith("独立核对样本数量")) {
        if (s.role !== "home" || !text.includes("原生子 Agent") || this.labels?.助手 !== "课题助手")
          throw Error("主会话身份或委派指令丢失");
        emit({ type: "agent", id: "reviewer", name: "样本核查", status: "running", detail: "检查汇总表" });
        emit({ type: "agent", id: "reviewer", status: "completed", detail: "逐行核对，共 24 组记录。" });
        emit({ type: "text", delta: "已复核子任务结果。汇总表和原始数据均为 24 组。" });
        return;
      }
      if (text.includes("代号甲") || text.includes("代号乙") || text.includes("验证分支")) {
        if (text.includes("验证分支") && (!text.includes("代号甲") || text.includes("代号乙")))
          throw Error("分支继承错误");
        if (text.endsWith("代号乙") && !text.includes("引用会话消息")) throw Error("引用未传递");
        emit({
          type: "text",
          delta: text.includes("验证分支")
            ? "分支仅继承了第一轮。"
            : text.endsWith("代号乙")
              ? "已记录第二轮。"
              : text.includes("核对文件 · 代号甲")
                ? "已记录 **代号甲**。[查看文件](README.md) · [网页](https://example.org/test)"
                : "你好！已记录 **代号甲**。",
        });
        return;
      }
      emit({ type: "thinking" });
      emit({ type: "tool", id: "read", name: "读取实验记录", status: "running" });
      await pause(220);
      emit({
        type: "tool",
        id: "read",
        name: "读取实验记录",
        status: "completed",
        detail: "读取 metrics.csv，返回 24 条指标记录。",
      });
      emit({ type: "text", delta: "核对了 **24 组实验**，其中 **`baseline`** 的误差最低。" });
      await pause(120);
      emit({
        type: "text",
        delta:
          "建议先按批次汇总，再比较不同条件下的波动。\n\n```python\nsummary = results.groupby('batch').mean()\n```",
      });
      const answer = await ask({
        id: "ok",
        kind: "approval",
        title: "允许在课题工作区写入实验汇总表 summary.csv 吗？",
        options: [
          { id: "allow", label: "允许一次" },
          { id: "deny", label: "拒绝" },
        ],
      });
      if (answer.optionId !== "allow") throw Error("审批结果不匹配");
      emit({ type: "text", delta: "已收到本次确认。" });
      await ask({
        id: "question",
        kind: "question",
        title: "核对汇总范围",
        options: [],
        questions: [{ id: "batch", text: "需要保留哪些批次？", options: [] }],
      });
    },
    async cancel() {},
    async close() {},
  };
}

// 此函数序列化到冒烟窗口执行。只用桌面控件交互，避免直接构造前端状态。
async function gesture(step) {
  const query = (s) => document.querySelector(s),
    wait = async (s) => {
      for (let i = 0; i < 180; i++) {
        const x = typeof s === "string" ? query(s) : s();
        if (x) return x;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw Error("Bot 未就绪 " + step + " " + s + " " + query(".bc")?.innerText.slice(0, 450));
    };
  const click = async (s) => (await wait(s)).click();
  const type = async (s, value) => {
    const node = await wait(s);
    node.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const box = ".bc-box textarea",
    key = (k, target = query(box)) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const picker = '.bc-tools button[aria-label="选择模型"]',
    menu = ".bc-popup[data-menu=model]",
    search = menu + ' input[type=search][placeholder="搜索所有模型和智能体…"]',
    option = menu + " [role=option][aria-selected]",
    effort = menu + ' input[type=range][aria-label="推理强度"]',
    pickerButtons = (label) => menu + ' button[aria-label="' + label + '"]',
    options = () => Array.from(document.querySelectorAll(option));
  const home = "[data-nav-module=sessions]",
    sub = ".db-sidebar .bc-tree .bc-row[data-role=subchat]",
    openTerminal = async () => {
      await click('[aria-label="更多会话操作"]');
      await click(".bc-legacy");
      await wait(".wb-layout");
    };
  const noOverlay = () => {
    if (query('.ld-ball,.ld-flag,.ld-panel,[title*="标记为 Bear"],[aria-label^="打开 Bear"]'))
      throw Error("仍可访问旧批注标记或悬浮窗");
  };
  if (step === "roleSettings") {
    await click(home + ":enabled");
    await wait(home + "[aria-current=true]");
    await wait(".bc-welcome");
    await wait(box);
    await click('[data-testid="toggle-sidebar-btn"]');
    await wait('.bc-head [aria-label="新建子会话"]');
    await click('[title="展开侧栏"]');
    await wait(home + "[aria-current=true]");
    await click('[data-testid="guidance-open"]');
    await click('[data-testid="guidance-root-core"]');
    await wait('[data-role-page="topic"]:enabled');
    return true;
  }
  if (step === "editSouls") {
    for (const [scope, text] of [["global", "先说结论，再说明证据。"], ["topic", "本课题以 GPU 小时为单位。"]]) {
      await click('[data-role-page="' + scope + '"]');
      await type('.db-profile textarea[aria-label="SOUL.md"]', text);
      await click(".db-profile footer .db-btn-primary:enabled");
      await wait(() => query('[data-role-page="' + scope + '"]')?.innerText.includes(text));
    }
    await click('[data-role-page="topic"]');
    await wait(() => query(".db-soul-preview")?.innerText.includes("本课题以 GPU 小时为单位。"));
    return true;
  }
  if (step === "checkSouls") {
    await click('dialog.db-profile [aria-label="关闭"]');
    await click('[data-role-page="system"]');
    await wait('[data-part="common"]');
    if (query('[data-source="topicSoul"], [data-source="globalSoul"]')) throw Error("系统目录混入灵魂");
    await click('[data-source="delegation"]');
    await wait('[data-part="delegation"]');
    return true;
  }
  if (step === "checkHandbook") {
    await click('[data-source="manual"]');
    const manual = (await wait('[data-part="manual"] .db-role-prose')).innerText;
    if (!manual.includes("课题 Bot") || manual.includes("本课题以 GPU 小时为单位。") ||
        manual.includes("先说结论，再说明证据。")) throw Error("请核对角色手册与偏好隔离");
    return true;
  }
  if (step === "open" || step === "openWithWorkspaces") {
    if (step === "openWithWorkspaces") await click('dialog.db-profile [aria-label="关闭"]');
    await click('[data-role-page="bot"]');
    await type(".db-profile-form input", "课题助手");
    await click(".db-profile-form button");
    await wait(() => !query("dialog.db-profile[open]"));
    await click('[data-testid="guidance-return"]');
    await wait(() => query(home + " strong")?.innerText === "课题助手");
    await click('[aria-label="新建子会话"]');
    await wait('[data-testid="create-child-session"]:enabled');
    await click('[data-testid="create-child-session"]');
    await wait(sub + "[aria-current=true]");
    await wait(() => !query(home + "[aria-current=true]"));
    await wait(box);
    if (step === "openWithWorkspaces") {
      await click('[data-testid="guidance-open"]');
      await click('[data-testid="guidance-root-general"]');
      await wait('[data-role-page="topic"]:enabled');
      await click('[data-role-page="system"]');
      await click('[data-source="delegation"]');
      const content = (await wait('[data-part="delegation"]')).innerText;
      await click('[data-instruction-additions]');
      await click('[data-example="manifest"]');
      await wait(() => query("[data-example-text]")?.innerText.includes("sessionRoot"));
      if (!content.includes("独立执行者") || content.includes("本课题以 GPU 小时为单位。") ||
          content.includes("先说结论，再说明证据。")) throw Error("子会话串用了课题 Bot 的灵魂");
      await click('dialog.db-profile [aria-label="关闭"]');
      await click('[data-testid="guidance-return"]');
      const panel = '.db-role-dialog[aria-label="会话工作区"]';
      const save = async (expectTitle) => {
        await click('[data-testid="save-session-runs"]:enabled');
        await wait(() => !query(panel) && query(".bc-foot span")?.textContent.includes(expectTitle));
      };
      const add = async (title) => {
        await click(".bc-head .bc-workspace");
        await click(".db-run-picker .db-role-line button:last-child");
        await type('[aria-label="探索任务名称"]', title);
        await click('[aria-label="设为当前任务 · ' + title + '"]');
        await save(title);
      };
      await add("验收甲");
      await add("验收乙");
      await click(".bc-head .bc-workspace");
      await wait('[aria-label="设为当前任务 · 验收乙"]:checked');
      await click('[aria-label="设为当前任务 · 验收甲"]');
      await save("验收甲");
      await click(".bc-head .bc-workspace");
      await click('[aria-label="解除关联 · 验收甲"]');
      await wait('[aria-label="设为当前任务 · 验收乙"]:checked');
      await click('[aria-label="解除关联 · 验收乙"]');
      await save("会话目录");
      await click(".bc-head .bc-workspace");
      await click(".db-run-picker button[aria-expanded=false]");
      await type('[aria-label="查找已有任务"]', "验收乙");
      await wait(() => query(".db-run-results button")?.innerText.includes("验收乙"));
      await click(".db-run-results button");
      await save("验收乙");
      await click(".bc-head .bc-workspace");
      await click('[aria-label="解除关联 · 验收乙"]');
      await save("会话目录");
      await wait(() => query(".bc-foot span")?.textContent === "会话目录");
    }
    await click(sub + " + .bc-more");
    await click(".bc-row-actions button");
    await type(".bc-entry input", "实验结果复核");
    query(".bc-entry input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait('.bc-row[title^="实验结果复核"]');
    await click('[aria-label="搜索会话与归档"]');
    await type(".bc-filter", "不存在的会话");
    await wait(".bc-empty");
    await type(".bc-filter", "实验结果");
    await wait(sub + "[aria-current=true]");
    await click('[aria-label="清除搜索"]');
    await wait(() => query(".bc-filter")?.value === "");
    await click('[aria-label="收起子会话"]');
    await wait(() => !query(".bc-tree") && query(box));
    await click('[aria-label="展开子会话"]');
    await wait(sub + "[aria-current=true]");
    if (
      document.querySelectorAll(picker).length !== 1 ||
      query('.bc-tools button:is([aria-label="选择 CLI"],[aria-label="推理强度"])')
    )
      throw Error("会话模型、助手和推理强度未合并到同一入口");
    const permission = '.bc-tools button[aria-label="权限模式"]';
    const choices = '.bc-permissions [role="menuitemradio"]';
    await click(permission + ":enabled");
    await wait(() => document.activeElement === query(choices + '[aria-checked="true"]'));
    if (Array.from(document.querySelectorAll(choices), el => el.textContent).join("/") !== "请求批准/替我批准/完全访问/只读")
      throw Error("Codex 权限选项不完整");
    key("ArrowDown", document.activeElement);
    if (document.activeElement.textContent !== "替我批准") throw Error("权限键盘选择未移动");
    key("Escape", document.activeElement);
    await wait(() => !query(choices) && document.activeElement === query(permission));
    for (const mode of ["autoReview", "fullAccess", "readOnly", "default"]) {
      await click(permission + ":enabled");
      const choice = '[data-permission="' + mode + '"]';
      await click(choices + choice);
      await wait(() => !query(choices) && query(permission + choice + ":enabled"));
    }
    const original = query(picker).textContent;
    await click(picker);
    await wait(() => query(search) && document.activeElement === query(search));
    await wait(pickerButtons("Codex") + "[aria-pressed=true]");
    await wait(() => options().filter((el) => /Research \d+|DeepSeek V4/.test(el.textContent)).length === 81);
    const scrollAreas = Array.from(query(menu).querySelectorAll("*")).filter(
      (el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1,
    );
    if (scrollAreas.length !== 1 || !scrollAreas[0].matches(".bc-model-list"))
      throw Error("模型弹层没有单独且唯一的列表滚动区域");
    await click(pickerButtons("Claude Code"));
    await wait(pickerButtons("Claude Code") + "[aria-pressed=true]");
    await wait(() => options().some((el) => el.textContent.includes("Claude Lab")));
    key("Escape", document.activeElement);
    await wait(() => !query(menu) && document.activeElement === query(picker));
    if (query(picker).textContent !== original || !query(permission))
      throw Error("关闭助手预览后，原会话配置发生变化");
    await click(picker);
    await wait(pickerButtons("Codex") + "[aria-pressed=true]");
    await type(search, "Claude Lab");
    await wait(() => options().length === 1 && options()[0].textContent.includes("Claude Lab"));
    options()[0].click();
    await wait(() => query(picker + ":enabled")?.textContent.includes("Claude Lab") && !query(menu));
    if (query(permission)) throw Error("跨助手选择保留了旧权限");
    await click(picker);
    await click(pickerButtons("Codex") + ":enabled");
    await wait(pickerButtons("Codex") + "[aria-pressed=true]");
    (await wait(() => options().find(el => el.textContent.includes("默认模型")))).click();
    await wait(() => !query(menu) && query(picker + ":enabled")?.textContent === original);
    await click(picker);
    await type(search, "deepseek");
    await wait(() => options().length === 2 && options().every((el) => el.textContent.includes("DeepSeek")));
  }
  if (step === "selectModel") {
    const input = await wait(search);
    key("ArrowDown", input);
    await wait(() =>
      document.getElementById(input.getAttribute("aria-activedescendant"))?.textContent.includes("DeepSeek V4 Flash"),
    );
    key("Enter", input);
    await wait(() => !query(menu) && query(picker + ":enabled")?.textContent.includes("DeepSeek V4 Flash"));
    await click(picker);
    await wait(() => query(search)?.value === "" && query(effort + ":enabled")?.value === "0");
    const slider = query(effort);
    slider.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
    await type(effort, "3");
    slider.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
    await wait(() => !query(menu) && query(picker + ":enabled"));
    await click(picker);
    await wait(() => query(search)?.value === "" && query(effort)?.value === "3");
    await wait(() =>
      options().some((el) => el.getAttribute("aria-selected") === "true" && el.textContent.includes("DeepSeek")),
    );
  }
  if (step === "send") {
    key("Escape", await wait(search));
    await wait(() => !query(menu));
    await type(box, "请复核各批次的误差，并整理一份实验汇总表。");
    await click(".bc-send:enabled");
    const request = (await wait(".bc-request[data-state=pending]")).dataset.request;
    await type(box, "请保留原始记录。");
    await click("[data-nav-module=files]");
    await wait(() => !query(".bc") && query("[data-nav-module=files].is-active"));
    await click(home);
    await wait(home + "[aria-current=true]");
    await wait(".bc-welcome");
    await wait(() => query(sub)?.innerText.includes("待确认"));
    await click('[aria-label="收起子会话"]');
    await wait('[aria-label="展开子会话"] .bc-fold-pill.is-warn');
    await click('[aria-label="展开子会话"]');
    await click(sub);
    await wait(sub + "[aria-current=true]");
    await wait('[data-request="' + request + '"][data-state=pending]');
    await wait(() => query(box)?.value === "请保留原始记录。");
    await wait('.bc-ring[title*="24,200 / 128,000"]');
    await wait(".db-md-code-bar");
    await wait(".bc-md strong code");
    return request;
  }
  if (step === "answer") {
    await click(".bc-choices button");
    await wait(".bc-request[data-state=answered]");
    await type(".bc-request textarea", "第三批");
    await click(".bc-running button:last-child:enabled");
    await wait(".bc-request[data-state=expired]");
    await wait(
      () =>
        !query(".bc-request textarea") &&
        !Object.keys(localStorage).some((k) => k.includes("dashbear.question")) &&
        !query(".bc-running"),
    );
    await click(home);
    await wait(home + "[aria-current=true]");
    await wait(".bc-welcome");
    await type(box, "/");
    await wait(".bc-popup[data-menu=slash]");
    key("ArrowDown");
    await wait(() => query(".bc-popup [aria-selected=true] b")?.textContent === "/delegate");
    key("Tab");
    await wait(() => query(box).value === "/delegate ");
    await type(box, "/");
    await wait(".bc-popup");
  }
  if (step === "legacy") {
    key("Escape");
    await wait(() => !query(".bc-popup"));
    // 粘贴一张本次生成的测试图片，验证草稿重开、预览和移除，不读取用户剪贴板。
    const canvas = document.createElement("canvas");
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], "figure.png", { type: "image/png" }));
    query(box).dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
    await wait(() => query(".bc-tray button img")?.naturalWidth);
    await click(sub);
    await wait(".bc-request[data-state=expired]");
    await click(home);
    await wait(() => query(".bc-tray button img")?.naturalWidth);
    await click('.bc-tray [aria-label="预览 figure.png"]');
    await click("dialog.bc-zoom[open]");
    await click('.bc-tray [aria-label="移除 figure.png"]');
    await wait(() => !query(".bc-tray"));
    await click(".bc-ring");
    await wait("[data-menu=context]");
    key("Escape");
    await type(box, "代号甲");
    await click(".bc-send:enabled");
    await wait(".bc-delivery");
    await click(".bc-delivery button:enabled");
    await wait(".bc-actions [aria-label=从此处分支]:enabled");
    return;
  }
  if (step === "hover") {
    const target = await wait(".bc-user");
    const b = target.getBoundingClientRect();
    return { x: Math.round(b.left + 10), y: Math.round(b.top + 10) };
  }
  if (step === "copy") {
    // 在隔离渲染页验证写入内容，不读取或覆盖系统剪贴板。
    let copied;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { copied = text; } },
    });
    const actions = await wait(() => {
      const a = query("[data-user=true] .bc-actions");
      return a && getComputedStyle(a).opacity === "1" && a;
    });
    const copy = actions.querySelector("[aria-label=复制消息]");
    const { x, y } = copy.getBoundingClientRect();
    if (!copy.contains(document.elementFromPoint(x + 9, y + 9))) throw Error("复制热区遮挡");
    copy.click();
    await wait(".bc-feedback");
    await click("[data-user=false] [aria-label=复制消息]");
    await wait(() => query("[data-user=false] .bc-feedback")?.innerText === "已复制");
    delete navigator.clipboard;
    if (copied !== "你好！已记录 **代号甲**。") throw Error("消息复制范围错误");
  }
  if (step === "quote") {
    const md = query(".bc-md"),
      sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(md.querySelector("strong"));
    sel.removeAllRanges();
    sel.addRange(range);
    md.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, clientX: 600, clientY: 200, cancelable: true }),
    );
    await click(".bc-menu [aria-label=回复]");
    await wait(() => query(".bc-quote span")?.textContent === "代号甲");
    await click("[aria-label=取消引用]");
    await click("[data-user=false] [aria-label=回复]");
    await wait(".bc-quote");
    await type(box, "代号乙");
    await click(".bc-send:enabled");
    await wait(() => query(".bc-feed").innerText.includes("已记录第二轮") && !query(".bc-running"));
    const old = query("[aria-label=从此处分支]");
    old.focus();
    await wait(() => getComputedStyle(old.parentNode).opacity === "1");
    old.click();
    await click(".bc-confirm[open] button:last-child");
    await wait(".bc-source");
    if (query(".bc-feed").innerText.includes("代号乙")) throw Error("越界继承");
    await type(box, "验证分支");
    await click(".bc-send:enabled");
    await wait(() => query(".bc-feed").innerText.includes("分支仅继承") && !query(".bc-running"));
  }
  if (step === "rewind") {
    await click(".bc-source");
    await wait(".bc-user blockquote");
    document.querySelectorAll("[aria-label=回退到此处]")[1].click();
    await click(".bc-confirm[open] button:last-child");
    await wait(() => query(box)?.value === "代号乙" && query(".bc-quote") && !query(".bc-running"));
    if (query(".bc-feed").innerText.includes("已记录第二轮")) throw Error("回退越界");
    await type(box, "/fo");
    await wait(".bc-popup [aria-selected=true] b");
    key("Tab");
    await wait(() => query(box)?.value === "/fork");
    const restored = '.bc-row[title^="实验结果复核"]';
    await click(restored + " + .bc-more");
    await click(".bc-row-actions button:last-child");
    await click('[data-testid="session-archive-open"]');
    await wait(".bc-archived .bc-row");
    await click(".bc-archived .bc-row");
    await wait(".bc-archived " + restored + "[aria-current=true]");
    await wait('.bc-scroller[aria-label="归档会话记录"] [data-history]');
    if (query(box)) throw Error("归档预览不应挂载输入框");
    await wait(".bc-archived .bc-restore");
    await click(".bc-archived .bc-restore");
    await wait(() => !query(".bc-archived " + restored));
    await click('.bc-nav-top [aria-label="返回会话"]');
    await wait(restored + "[aria-current=true]");
    await wait(".bc-request[data-state=expired]");
    await openTerminal();
    await wait(".db-sidebar [data-terminal-nav]");
    await click("[data-nav-module=files]");
    await wait("[data-nav-module=files].is-active");
    await click("[data-terminal-nav]");
    await wait(".wb-layout");
    await click(home + "[data-return-bot]");
    await wait(home + "[aria-current=true]");
    await wait(() => query(".bc-feed")?.innerText.includes("代号甲"));
    if (query(".bc-feed").innerText.includes("分支仅继承")) throw Error("从终端返回了分支而非主聊天");
    const count = document.querySelectorAll(sub).length;
    await type(box, "/delegate 独立核对样本数量");
    await click(".bc-send:enabled");
    await wait(() => query(".bc-feed")?.innerText.includes("已复核子任务结果") && !query(".bc-running"));
    if (document.querySelectorAll(sub).length !== count) throw Error("执行者出现在子会话栏");
    await click(".bc-agent-link");
    await wait(() => query(".bc-child-log")?.innerText.includes("逐行核对"));
    await click(".bc-children header button:last-child");
    await wait(() => !query(".bc-children"));
  }
  if (step === "annotate") {
    await click('.bc-row[title^="实验结果复核"]');
    await wait(".bc-request[data-state=expired]");
    await click("[data-nav-module=files]");
    await wait("[data-nav-module=files].is-active");
    await click('[data-topic-file="README.md"]');
    const preview = '[data-testid=topic-file-preview][data-document-path="README.md"] .db-prose';
    await wait(() => query(preview + " img")?.naturalWidth);
    const title = await wait(preview + " h1");
    noOverlay();
    const range = document.createRange();
    range.selectNodeContents(title);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    title.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    const ask = await wait(() => Array.from(document.querySelectorAll(".ld-picker button:enabled"))
      .find((el) => el.textContent.trim() === "问课题 Bot"));
    ask.click();
    await wait(home + '[aria-current=true][data-pending-annotations="1"]');
    await click('.ld-batch .ld-count[aria-expanded=false]');
    const note = await wait(".ld-batch .ld-note");
    noOverlay();
    if (!note.querySelector(".ld-reference")?.textContent.includes("README.md") ||
        note.querySelector("blockquote")?.textContent.trim() !== "Smoke workspace")
      throw Error("待发批注未保留文件来源或选文");
    const toggle = ".ld-batch input[type=checkbox]";
    await click(toggle + ":checked");
    await wait(toggle + ":not(:checked)");
    await click(toggle);
    await wait(toggle + ":checked");
    Array.from(note.querySelectorAll("button")).find((el) => el.textContent === "编辑").click();
    await type('.ld-editor textarea[aria-label="批注内容"]', "核对标题");
    await click(".ld-editor [type=submit]");
    await wait(() => query(".ld-batch .ld-note p")?.innerText === "核对标题");
    await click('.bc-row[title^="实验结果复核"]');
    await wait(".bc-request[data-state=expired]");
    await wait(() => query(box)?.value === "请保留原始记录。");
    noOverlay();
    if (query(".ld-batch,.ld-sent")) throw Error("子会话出现了待发批注");
    await openTerminal();
    noOverlay();
    if (query(".ld-batch,.ld-sent")) throw Error("传统终端出现了待发批注");
    await click(home + '[data-return-bot][data-pending-annotations="1"]');
    await wait(home + "[aria-current=true]");
    await click('.ld-batch .ld-count[aria-expanded=false]');
    await wait(() => query(".ld-batch .ld-note p")?.innerText === "核对标题");
    await type(box, "请核对这一段资料。");
    await click(".bc-send:enabled");
    await wait("dialog.ld-review[open] .ld-confirm:enabled");
    const review = query("dialog.ld-review").innerText;
    if (!["课题助手", "README.md", "Smoke workspace", "核对标题", "请核对这一段资料。"].every(t => review.includes(t)))
      throw Error("确认窗口未显示接收人、来源、选文、批注和补充要求");
    await click(".ld-review .ld-cancel");
    await wait(() => !query("dialog.ld-review[open]") && query(".ld-batch") &&
      query(box)?.value === "请核对这一段资料。");
    if (query(".bc-feed .ld-sent,.bc-running .bc-dot")) throw Error("取消确认前已发送批注");
    await click(".bc-send:enabled");
    await wait("dialog.ld-review[open] .ld-confirm:enabled");
  }
  if (step === "confirmAnnotation") {
    await click(".ld-review .ld-confirm:enabled");
    await wait(() => query(".bc-feed")?.innerText.includes("主聊天已核对阅读批注。") &&
      !query(".bc-running .bc-dot,.ld-batch,[data-pending-annotations],dialog.ld-review[open]"));
    const sent = await wait(".bc-feed .ld-sent summary");
    if (!sent.innerText.includes("1 条批注") || document.querySelectorAll(".bc-feed .ld-sent").length !== 1)
      throw Error("已发送批注数量错误");
    sent.click();
    await wait(() => query(".bc-feed .ld-sent[open]")?.innerText.includes("核对标题"));
    await click('.bc-row[title^="实验结果复核"]');
    await wait(".bc-request[data-state=expired]");
    await wait(() => query(box)?.value === "请保留原始记录。");
    if (query(".ld-batch,.ld-sent") || query(".bc-feed").innerText.includes("核对这一段资料"))
      throw Error("批注串入子会话或覆盖了子会话草稿");
    noOverlay();
    await openTerminal();
    noOverlay();
    if (query(".ld-batch,.ld-sent") || query(".wb-layout").innerText.includes("核对这一段资料"))
      throw Error("批注串入传统终端");
  }
  if (step === "terminalReady") {
    await wait(".wb-nav .wb-add");
    noOverlay();
    if (query(".ld-batch,.ld-sent") || query(".wb-layout textarea:not(.xterm-helper-textarea)"))
      throw Error("传统终端出现了主聊天的批注或草稿");
  }
  if (step === "measureSettings") {
    const panel = await wait(() => query("dialog.db-profile[open]") || query(".db-bot-profile"));
    const b = panel.getBoundingClientRect();
    if (b.top < 0 || b.left < 0 || b.bottom > innerHeight || b.right > innerWidth ||
        panel.scrollWidth > panel.clientWidth || panel.querySelector(".db-profile-body")?.scrollWidth > panel.clientWidth)
      throw Error("角色设置越界");
    return { x: Math.floor(b.x) - 10, y: Math.floor(b.y) - 10, width: Math.ceil(b.width) + 20, height: Math.ceil(b.height) + 20 };
  }
  if (step === "measure") {
    const sidebar = query(".db-sidebar");
    if (
      document.querySelectorAll(home).length !== 1 ||
      !sidebar?.contains(query(home)) ||
      !sidebar.contains(query(".bc-tree")) ||
      query(".bc-rail,.bc-row[data-role=home]")
    )
      throw Error("主会话或子会话没有合并到工作台侧栏");
    const violations = [
      ...document.querySelectorAll(
        ".bc,.bc-main,.bc-scroller,.bc-box,.bc-tools,.bc-popup,.bc-feed,.bc-foot",
      ),
    ].filter((el) => {
      const b = el.getBoundingClientRect();
      // 展开批注后正文可以长于视口。外层滚动区仍须完整可见，正文首尾必须能滚到。
      const scroll = el.matches(".bc-feed") && el.closest(".bc-scroller");
      const bounds = scroll && scroll.getBoundingClientRect();
      const outside = scroll
        ? b.top < bounds.top - scroll.scrollTop - 1 ||
          b.bottom > bounds.top - scroll.scrollTop + scroll.scrollHeight + 1 ||
          (scroll.scrollHeight > scroll.clientHeight && !/^(auto|scroll)$/.test(getComputedStyle(scroll).overflowY))
        : b.top < 0 || b.bottom > innerHeight + 1;
      return (
        el.scrollWidth > el.clientWidth + 1 ||
        b.left < 0 ||
        b.right > innerWidth + 1 ||
        outside
      );
    });
    if (violations.length) throw Error("会话布局溢出 " + violations.map((v) => v.className));
    const rect = (s) => query(s)?.getBoundingClientRect();
    // 不能用 DOM click() 通过不可见的审批卡。正文和每个选项都要真正处于可点击区域。
    const viewport = rect(".bc-scroller");
    for (const el of document.querySelectorAll(".bc-request[data-state=pending] :is(p,button)")) {
      const box = el.getBoundingClientRect();
      if (
        box.top < viewport.top - 1 ||
        box.bottom > viewport.bottom + 1 ||
        !el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      )
        throw Error("待答内容被遮挡 " + el.textContent);
    }
    if (query(".bc-bottom")) {
      const b = rect(".bc-bottom");
      if (b.left < viewport.left || b.right > viewport.right || b.top < viewport.top || b.bottom > viewport.bottom + 1)
        throw Error("回底按钮越出对话视口");
    }
    const main = rect(".bc-main .bc-head");
    if (rect(".bc-stream").bottom > rect(".bc-compose").top + 1)
      throw Error("输入框遮挡正文");
    const tools = Array.from(document.querySelectorAll(".bc-tools>button,.bc-tools>select"), (el) =>
      el.getBoundingClientRect(),
    );
    if (tools.some((b, i) => i && b.left < tools[i - 1].right - 1 && b.top < tools[i - 1].bottom - 1))
      throw Error("工具按钮重叠");
    return [innerWidth, innerHeight, sidebar.getBoundingClientRect().width, rect(".bc-feed").width, main.height];
  }
  return true;
}
async function captureBot(win, base) {
  const run = (step) =>
    win.webContents.executeJavaScript("(" + gesture.toString() + ")(" + JSON.stringify(step) + ")");
  const bounds = win.getNormalBounds(),
    maximized = win.isMaximized(),
    sizes = {};
  if (maximized) {
    win.unmaximize();
    await pause(300);
  }
  async function captureSettings(name) {
    await win.webContents.capturePage(undefined, { stayAwake: true });
    win.webContents.invalidate();
    await pause(270);
    const area = await run("measureSettings");
    const panel = await win.webContents.capturePage(area, { stayAwake: true });
    await fs.writeFile(base.replace(/\.png$/i, "-bot-" + name + ".png"), panel.toPNG());
  }
  async function snap(name, w, h) {
    if (!win.isVisible()) {
      // Windows 隐藏窗口可能返回上一帧，先唤醒合成器并刷新当前页面。
      await win.webContents.capturePage(undefined, { stayAwake: true });
      win.webContents.invalidate();
    }
    await pause(240);
    const size = await run("measure");
    if (size[0] !== w || size[1] !== h) throw Error("画布尺寸不符 " + size);
    const page = await win.webContents.capturePage(undefined, { stayAwake: true });
    await fs.writeFile(
      base.replace(/\.png$/i, "-bot-" + name + ".png"),
      page.resize({ width: w, height: h }).toPNG(),
    );
    sizes[name] = size;
  }
  try {
    win.setContentSize(1440, 900);
    const workspaces = process.env.DASHBEAR_DESKTOP_SMOKE_CHAT_ONLY === "1";
    await run("roleSettings");
    if (workspaces) {
      await captureSettings("settings");
      await run("editSouls");
      await captureSettings("soul");
      await run("checkSouls");
      await captureSettings("instructions");
      await run("checkHandbook");
      await captureSettings("manual");
    }
    await run(workspaces ? "openWithWorkspaces" : "open");
    await snap("models", 1440, 900);
    await run("selectModel");
    await snap("model-effort", 1440, 900);
    // 记录面板和触发按钮的相对位置，同时检查所有可操作项是否位于工作区内。
    const area = await win.webContents.executeJavaScript(`(() => {
      const menu = document.querySelector(".bc-popup[data-menu=model]").getBoundingClientRect();
      const trigger = document.querySelector(".bc-tools .bc-model").getBoundingClientRect();
      if (menu.bottom > trigger.top || menu.top < 0 || menu.left < 0 || menu.right > innerWidth)
        throw Error("模型菜单越界或遮挡了触发按钮");
      return { x: Math.floor(menu.left) - 14, y: Math.floor(menu.top) - 14,
        width: Math.ceil(menu.width) + 28, height: Math.ceil(trigger.bottom - menu.top) + 26 };
    })()`);
    const picker = await win.webContents.capturePage(area, { stayAwake: true });
    await fs.writeFile(base.replace(/\.png$/i, "-bot-picker.png"), picker.toPNG());
    await run("send");
    await snap("wide", 1440, 900);
    win.setContentSize(1100, 720);
    await snap("standard", 1100, 720);
    await run("answer");
    await snap("slash", 1100, 720);
    await run("legacy");
    const hover = await run("hover");
    win.webContents.sendInputEvent({ type: "mouseMove", ...hover });
    await run("copy");
    await pause(200);
    await snap("actions", 1100, 720);
    await pause(1800);
    await snap("normal", 1100, 720);
    win.setContentSize(1440, 900);
    await snap("normal-wide", 1440, 900);
    win.webContents.setZoomFactor(1.25);
    await pause(200);
    await snap("zoom", 1152, 720);
    win.webContents.setZoomFactor(1);
    await pause(200);
    await run("quote");
    win.setContentSize(1440, 900);
    await snap("branch", 1440, 900);
    await run("rewind");
    await snap("delegation", 1440, 900);
    const before = await fs.readFile(callsFile(), "utf8");
    await run("annotate");
    await snap("review", 1440, 900);
    if (await fs.readFile(callsFile(), "utf8") !== before) throw Error("确认前已向模型发送消息");
    await run("confirmAnnotation");
    if (process.env.DASHBEAR_DESKTOP_SMOKE_CHAT_ONLY === "1") await run("terminalReady");
    if (await fs.readFile(callsFile(), "utf8") !== before + "home\n")
      throw Error("确认后应仅由主聊天接收一次批注");
    return {
      sizes,
      workspaces,
      souls: workspaces,
      annotationReview: true,
      delegation: true,
      messageActions: true,
      modelSearch: true,
      modelPicker: true,
      singleSidebar: true,
      requestRoundTrip: true,
      expiredDraft: true,
      attachments: true,
      restored: true,
      legacy: true,
    };
  } finally {
    win.webContents.setZoomFactor(1);
    win.setBounds(bounds);
    if (maximized) win.maximize();
  }
}
module.exports = { fixture, captureBot, providers };
