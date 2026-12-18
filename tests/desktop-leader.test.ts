import { describe, expect, it } from "vitest";
import { acceptSelection, composeMessage, parseAnnotations, identity, resolveLeader, type Note } from "../desktop/renderer-src/leader/model.js";
import { Shelf } from "../desktop/renderer-src/leader/store.js";

const a = {id:"1", label:"first", title:"会话一", kind:"codex", status:"idle", archived:false};
const b = {...a, id:"2", label:"second", kind:"claude"};
const note: Note = {id:"n", source:"报告", quote:"选文\n下一行", comment:"解释图表", included:true,
  path:"runs/change/a/paper.pdf", page:3, endPage:4};

describe("课题 Leader", () => {
  it("仅自动选取可聊天的活动会话，切换后与标题、顺序无关", () => {
    const shell = {...a, kind:"shell"};
    expect(resolveLeader([shell],null)).toBeUndefined();
    expect(resolveLeader([shell,b],null)).toBe(b);
    expect(resolveLeader([a,b],identity(b))).toBe(b);
    expect(resolveLeader([{...b,title:"新名"},a],identity(b))?.label).toBe(b.label);
    expect(resolveLeader([a,{...b,archived:true}],identity(b))).toBe(a);
    expect(resolveLeader([a,{...b,label:"changed"}],identity(b))).toBe(a);
  });
  it("引用保留来源、页码和多行原文，普通会话和补充问题不改写", () => {
    expect(composeMessage("普通消息",[])).toBe("普通消息");
    const { page, endPage, ...plain } = note;
    const text = composeMessage("总结", [note,{...plain,id:"m",path:"docs/报告.md",heading:"讨论"}]);
    expect(text).toContain("runs/change/a/paper.pdf · 第 3–4 页");
    expect(text).toContain("> 选文\n> 下一行");
    expect(text).toContain("docs/报告.md · 讨论");
    expect(text).toContain("我的批注：解释图表");
    expect(text.endsWith("总结")).toBe(true);
  });
  it("已发批注按数量折叠，保留多段评论、引用和补充消息，非完整信封原样显示", () => {
    const batch = [note,{...note,comment:"首段\n\n第二段"}];
    const text = composeMessage("再看图 1\n\n比较两组",batch);
    const result = parseAnnotations(text.replace(/\n/g,"\r\n"));
    expect(result?.notes).toHaveLength(2);
    expect(result?.notes[0]?.quote).toBe(note.quote);
    expect(result?.notes[1]?.comment).toBe("首段\n\n第二段");
    expect(result?.body).toBe("再看图 1\n\n比较两组");
    expect(parseAnnotations(composeMessage("",[note]))?.body).toBe("");
    expect(parseAnnotations(text.split("> ")[0]!)).toBeUndefined();
    expect(parseAnnotations("## 批注 1\n\n正文")).toBeUndefined();
  });
  it("拒绝跨根路径、空选区和无效坐标", () => {
    const selection = {quote:"正文",x:1,y:2,path:"literature/papers/a/paper.pdf",page:3};
    expect(acceptSelection(selection)).toBe(true);
    for (const invalid of [{path:"../x"},{path:"D:\\x"},{path:"a/../b"},{x:NaN},{page:-1},{quote:" "}]) {
      expect(acceptSelection({...selection,...invalid})).toBe(false);
    }
  });
  it("失败、发送途中新增或编辑、各课题的批注均被保留", () => {
    const first = new Shelf("a"), second = new Shelf("b");
    first.put(note);
    second.put(note);
    first.start();
    expect(() => first.start()).toThrow();
    first.finish([]);
    expect(first.get().notes).toEqual([note]);
    first.start();
    const revision = {...note, comment:"补充说明"};
    first.put(revision);
    first.put({...note,id:"new"});
    first.finish([note]);
    expect(first.get().notes).toHaveLength(2);
    first.start();
    first.finish([revision]);
    expect(first.get().notes.map(n=>n.id)).toEqual(["new"]);
    expect(second.get().notes).toEqual([note]);
    expect(first.get().pending).toBe(false);
  });
});
