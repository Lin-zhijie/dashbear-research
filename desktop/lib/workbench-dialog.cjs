// Parse the focused tail only. A numbered list in an assistant reply is
// not an interaction. Recognition never authorizes an arbitrary key sequence.
const cursor = /^[›❯>→]\s*/u;
const option = /^(?:[›❯>→]\s*)?([1-9]\d?)[.)]\s+(.+)$/u;
const controls = /^(?:[↑↓/ ←→]+(?:to )?(?:navigate|move)\s*·\s*)?enter\s+(?:to\s+)?(select|confirm|continue|choose|submit)\s*·\s*esc\s+(?:to\s+)?(back|cancel|skip|dismiss|exit)$/i;
const sensitive = /\b(?:trust\w*|allow\w*|approv\w*|authoriz\w*|permission\w*|deny|reject|login|sign in|log in|sandbox|execute|install|delete|overwrite|proceed|accept|yes|no|run (?:this|the))\b|确认|允许|授权|登录|信任|执行|删除|覆盖/i;
const hookActions = ["Review hooks","Trust all and continue","Continue without trusting (hooks won't run)"];
const stems = new Map([
  ["Select Model", "选择模型"], ["Select model", "选择模型"],
  ["Select reasoning effort", "选择推理强度"], ["Select Reasoning Effort", "选择推理强度"],
]);

function menuFrame(text) {
  const lines = text.trimEnd().split("\n");
  let end = lines.length - 1;
  const footer = lines[end]?.trim().replace(/\s+/g," ");
  const sessionKey = /^enter default · s session · esc back$/i.test(footer) ||
    /^↑\/↓ to navigate · s to use this session only · enter to save · esc to cancel$/i.test(footer);
  const navigation = sessionKey || controls.exec(footer);
  if (navigation) end--;
  while (end >= 0 && !lines[end].trim()) end--;
  const clipped = lines[end]?.trim() === "↓";
  if (clipped || (sessionKey && /^● .*←\/→ to adjust$/.test(lines[end]?.trim()))) end--;
  // Anchor at option 1; reject skipped/duplicated numbers and missing cursors.
  let start = end;
  for (; start >= 0 && end - start < 80; start--) {
    if (option.exec(lines[start].trim())?.[1] === "1") break;
  }
  if (start < 1 || end - start >= 80) return;
  const items = [];
  let active = -1;
  for (let i=start; i<=end; i++) {
    const line = lines[i].trim();
    const row = option.exec(line);
    if (!row) {
      if (line && navigation && items.length && /^\s{4,}\S/.test(lines[i]) && !cursor.test(line) &&
          !/^\d+[.)]/.test(line)) items[items.length-1] += " " + line;
      else if (line) return;
      continue;
    }
    if (Number(row[1]) !== items.length + 1) return;
    if (cursor.test(line)) {
      if (active !== -1) return;
      active = items.length;
    }
    items.push(row[2].trim().replace(/\s+/g," "));
  }
  if (items.length < 2 || active < 0 || items.some(x=>x.length > 512)) return;
  let first = start - 1;
  while (first >= 0 && !lines[first].trim()) first--;
  if (first < 0) return;
  while (first > 0 && first > start-10 && lines[first-1].trim() &&
         !/^\s*(?:[─━]{4,}|[•●›❯]|\d+[.)]\s)/.test(lines[first-1])) first--;
  const heading = lines.slice(first,start).map(l=>l.trim()).filter(Boolean);
  if (!heading.length || heading[0].length > 300 || option.test(heading.at(-1))) return;
  const title = heading[0].replace(/^[•●]\s+/,"");
  const detail = heading.slice(1).join(" ");
  return { active, items, title, detail, navigation, footer, sessionKey, clipped, original:lines.slice(first).join("\n"),
    body:lines.slice(0,first).join("\n").trimEnd() };
}

function terminalDialog(s, text) {
  if (s.scrolled || s.status === "terminal" || s.status === "working") return;
  if (!/^[ \t]*[›❯>→]\s*\d{1,2}[.)]\s+/mu.test(text)) return;
  const parsed = menuFrame(text);
  if (!parsed) return;
  const {active,items,title,detail,navigation,footer,original,body} = parsed;
  const choices = items.map((item,i)=> (i+1) + ". " + item);
  const identity = JSON.stringify([title,detail,items,footer && navigation ? footer : ""]);
  const dialog = { kind:"menu", cursor:active, labels:items, detail, original, identity };
  const result = { question:stems.get(title) || title, choices, dialog, body };
  if (s.kind === "codex" && title === "Hooks need review") {
    const count = /^(\d+) hooks? (?:are|is) new or changed\. Hooks can run outside the sandbox after you trust them\.$/.exec(detail);
    if (!count || !/^enter confirm\s*·\s*esc skip$/i.test(footer) ||
        items.length !== hookActions.length || !items.every((v,i)=>v===hookActions[i])) return;
    result.question = "需要审查 Hooks";
    Object.assign(dialog,{kind:"hooks", labels:["逐项查看 Hooks","全部信任并继续","暂不信任，继续运行"],
      detail:count[1]+" 个 Hook 新增或变更。信任后，它们可在沙箱外执行。暂不信任时不会运行。",
      confirmIndex:1});
    return result;
  }
  if (parsed.sessionKey) {
    const codex = s.kind === "codex" && /^Select Reasoning Level for [\w .-]+$/i.test(title) && footer.startsWith("enter default");
    const claude = s.kind === "claude" && title === "Select model" && footer.includes("s to use this session only");
    if (!codex && !claude) return;
    result.question = codex ? "选择推理强度 · " + title.slice(27) : "选择模型";
    if (codex) {
      const levels = items.map(item=>/^(extra high|xhigh|minimal|none|low|medium|high|ultra|max)\b/i.exec(item)?.[1].toLowerCase());
      if (!levels.includes(undefined) && new Set(levels).size === levels.length) {
        dialog.levels = levels;
        dialog.model = title.slice("Select Reasoning Level for ".length);
      }
    }
    dialog.kind = "session";
    dialog.back = true;
    dialog.detail = "只应用于本次会话，保留全局默认设置。";
    return result;
  }
  if (title === "Select Model and Effort" && s.kind === "codex" && navigation) {
    result.question = "选择模型";
    dialog.back = /^enter select · esc back$/i.test(footer);
    dialog.detail = "下一步选择推理强度。" + (parsed.clipped ? "更多选项可在终端查看。" : "");
  }
  if (sensitive.test(original) || /Approaching rate limits|Accessing workspace:|Update available|Hooks need review|MCP server|Security notes:|Update Model Permissions/i.test(original)) {
    // An unrecognized permission form may be shown for reading but never
    // answered using the generic menu transport.
    if (!navigation || /login|sign in|log in|token|password|api key|MCP server|Approaching rate limits/i.test(original)) return;
    return { ...result, choices:[], dialog:{ ...dialog, kind:"readonly", back:false } };
  }
  if (!navigation) {
    if (s.status !== "blocked" || !/[?？]$/.test(title) || items.length>9) return;
    dialog.kind = "digits";
  }
  return result;
}
module.exports = { terminalDialog, menuFrame };
