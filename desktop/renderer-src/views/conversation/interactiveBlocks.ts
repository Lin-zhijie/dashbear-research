type Preview = { html: string; title?: string; manual: boolean; index: number };
type Part = string | Preview;

// 与 document-kit 一样成对消费所有围栏，避免把示例里嵌套的标记当作预览。
export function interactiveBlocks(text: string, streaming: boolean): Part[] {
  if (!/^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:dashbear-)?html(?:\s|$)/im.test(text)) return [text];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const parts: Part[] = [];
  let start = 0;
  let index = 0;
  let comment = false;
  let mathEnd = "";
  let inList = false;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (mathEnd) {
      if (trimmed === mathEnd) mathEnd = "";
      continue;
    }
    if (comment || trimmed.startsWith("<!--")) {
      comment = !line.includes("-->");
      continue;
    }
    if (trimmed === "$$" || trimmed === "\\[") {
      mathEnd = trimmed === "$$" ? "$$" : "\\]";
      continue;
    }
    // 保持列表编号与折叠容器完整，不拆开其中的示例。
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) inList = true;
    else if (/^\S/.test(line)) inList = false;
    if (/^<(?:div|p|center|details|summary)(?:\s[^>]*)?>$/i.test(trimmed)) depth++;
    else if (/^<\/(?:div|p|center|details|summary)\s*>$/i.test(trimmed)) depth = Math.max(0, depth - 1);
    const open = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) continue;
    const marker = open[2]!;
    const info = open[3]!.trim();
    if (marker[0] === "`" && info.includes("`")) continue;
    const first = i;
    while (++i < lines.length) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(lines[i]!)?.[1];
      if (close && close[0] === marker[0] && close.length >= marker.length) break;
    }
    // 流式末行可能在下一次增量变成 ```js，等换行或消息结束才确认闭合。
    if (i >= lines.length || (streaming && i === lines.length - 1)) break;
    const kind = /^(dashbear-html|html)(?:[ \t]+(.*))?$/i.exec(info);
    if (!kind || inList || depth || !/^ {0,3}$/.test(open[1]!)) continue;
    const html = lines.slice(first + 1, i).join("\n");
    if (!html.trim()) continue;
    const before = lines.slice(start, first).join("\n");
    if (before.trim()) parts.push(before);
    parts.push({
      html,
      ...(kind[2] ? { title: kind[2] } : {}),
      manual: kind[1]!.toLowerCase() === "html",
      index: index++,
    });
    start = i + 1;
  }
  if (!parts.length) return [text];
  const after = lines.slice(start).join("\n");
  if (after.trim()) parts.push(after);
  return parts;
}
