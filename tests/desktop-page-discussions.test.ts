// 用真实消息投影、SQLite 与角色会话模拟页面，不接触用户目录或模型服务。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type { PageState } from "../desktop/renderer-src/page-chat-types.js";

const { Host } = createRequire(import.meta.url)("../desktop/lib/chat/host.cjs");
let dir: string, pluginDir: string, host: any, home: string;
const topicId = "top_demo";
const pageId = "plugin:probe";
const context = { key:"item_a", title:"核查记录", path:"runs/sample.md", selection:"选择的原文" };
const received: {id:string;text:string}[] = [];
const holds = new Map<string,()=>void>();
async function boot() {
  host = new Host(dir, () => {}, (s:any,_root:string,emit:Function) => ({
    async send(text:string) {
      received.push({id:s.sessionId,text});
      if (text.includes("等待一下")) await new Promise<void>(resolve=>holds.set(s.sessionId,resolve));
      emit({type:"text",delta:"本轮的公开答复"});
    },
    async close() {},
  }));
  await host.syncRoles({ revision: 1, force: true, sources: [{
    pluginDir, ready: true, manifest: {
      id: "probe", displayName: "材料台", workspaceDir: "library", version: "1",
      layer1: { bootstrapTool: 'probe_get_guidance(category="bootstrap")' },
      expert: { name: "材料专家", description: "查阅材料", instructions: "role.md" },
    },
  }] });
}
const call = (op:string,d:object = {})=>host.call(op,{topicId,...d},dir);
const page = (action:string,d:object={},s?:PageState):Promise<PageState> => call("pageChat",{
  pageId,context,action,clientOperationId:randomUUID(),
  ...(s ? {discussionId:s.discussionId,version:s.version} : {}),...d,
});
const busy = async (sessionId:string)=> {
  await call("sendMessage",{sessionId,clientOperationId:randomUUID(),text:"等待一下，这是另一处私聊"});
};
const finish = async (id:string) => {
  holds.get(id)?.();
  await vi.waitFor(()=>expect(host.j.session({topicId,sessionId:id}).status).toBe("idle"));
};
beforeEach(async()=>{
  dir=await mkdtemp(join(tmpdir(),"page-chat-"));
  pluginDir=await mkdtemp(join(tmpdir(),"page-chat-plugin-"));
  await writeFile(join(pluginDir,"role.md"),"材料台手册");
  await boot();
  home=(await host.call("listBotSessions",topicId,dir)).bot.homeChatId;
});
afterEach(async()=>{
  holds.forEach(f=>f());
  holds.clear();
  await host.close();
  received.length=0;
  await rm(dir,{recursive:true,force:true});
  await rm(pluginDir,{recursive:true,force:true});
});

it("冷读候选会话只批量补齐当前课题，已加载对象保留原引用",async()=>{
  const sessions = [];
  for (let i = 0; i < 12; i++) sessions.push(await call("createSession", { title: "助手 " + i }));
  const first = host.j.session(sessions[0]);
  for (const s of sessions.slice(1)) host.j.cache.delete(s.sessionId);
  const prepare = vi.spyOn(host.j.db, "prepare");
  const result = await page("read");
  expect(result.candidates.filter(s => s.role === "subchat")).toHaveLength(12);
  expect(host.j.session(sessions[0])).toBe(first);
  await page("read");
  const queries = prepare.mock.calls.map(([sql]) => String(sql));
  expect(queries.filter(sql => sql.includes("FROM sessions WHERE topic=? AND id IN"))).toHaveLength(1);
  expect(queries.filter(sql => sql.includes("SELECT data FROM sessions WHERE id=? AND topic=?"))).toHaveLength(0);
});

it("页面阅读不创建常驻会话，按对象续聊，任务与文件互不污染",async()=>{
  const initial=await page("read");
  expect(initial.members.map(x=>x.sessionId)).toEqual([home]);
  expect((await host.call("listBotSessions",topicId)).sessions).toHaveLength(1);
  await call("configureBot",{title:"星星"});
  const files=await page("read",{pageId:"files",context:{key:"a.md",title:"报告",path:"a.md"}});
  expect(files.members.map(x=>x.title)).toEqual(["星星"]);
  expect(received).toEqual([]);
  const s=await page("send",{text:"帮我核对"});
  await finish(s.activeId!);
  expect(s.members[0]?.sessionId).toBe(home);
  expect((await page("read",{pageId:"tasks"})).activeId).toBe(home);
  expect(received[0]!.text).toContain("选择的原文");
  const history = await call("getSnapshot", {sessionId: s.activeId});
  expect(history.messages[0].text).toBe("帮我核对");
  const other=await page("read",{context:{key:"run_b",title:"其他任务"}});
  expect(other.messages).toEqual([]);
  expect(other.related).toEqual([]);
  await expect(page("resume",{context:{key:"run_b",title:"其他任务"}},s)).rejects.toThrow(/对象/);
  await host.close(); await boot(); await host.call("listBotSessions",topicId,dir);
  expect((await page("read")).related[0]?.title).toBe("帮我核对");
  const restored=await page("resume",{},s);
  expect(restored.messages.map(m=>m.text)).toEqual(["帮我核对","本轮的公开答复"]);
  expect(received).toHaveLength(1);
});

it("只有显式切换才改变后续接话人，私询和迟到回复均不抢话",async()=>{
  const worker=await call("createSession",{title:"阿衡"});
  await busy(worker.sessionId);
  const first=await page("send",{text:"本地提问"});
  const consult=await page("consult",{text:"核对样本数",targetId:worker.sessionId},first);
  expect(consult.observers?.[0]?.sessionId).toBe(worker.sessionId);
  expect(consult.members).toHaveLength(1);
  expect(consult.needsReview).toContain("排队");
  await finish(worker.sessionId);
  await vi.waitFor(()=>expect(received).toHaveLength(3));
  const read=await page("read",{},consult);
  expect(read.activeId).toBe(first.activeId);
  expect(read.messages.map(m=>m.text)).toContain("核对样本数");
  expect(read.messages.map(m=>m.text).join("")).not.toContain("另一处私聊");
  const group=await page("invite",{targetId:worker.sessionId},read);
  expect(group.activeId).toBe(first.activeId);
  expect(group.members.map(m=>m.sessionId)).toContain(worker.sessionId);
  expect(received).toHaveLength(3);
  await expect(page("send",{text:"误投",targetId:worker.sessionId},group)).rejects.toThrow(/变化/);
  const chosen=await page("switch",{targetId:worker.sessionId},group);
  expect(chosen.activeId).toBe(worker.sessionId);
  await expect(page("send",{text:"错误窗口"},read)).rejects.toThrow(/变更/);
  const follow=await page("send",{text:"等待一下",targetId:chosen.activeId},chosen);
  const back=await page("switch",{targetId:first.activeId},follow);
  await finish(worker.sessionId);
  const after=await page("read",{},back);
  expect(after.activeId).toBe(first.activeId);
  expect(after.messages.at(-1)?.sessionId).toBe(worker.sessionId);
  expect(received).toHaveLength(4);
});

it("同号只投一次，切课题、伪造材料、误投或改写重复请求不被接受",async()=>{
  const d={text:"第一次",clientOperationId:randomUUID()};
  const [one,two]=await Promise.all([page("send",d),page("send",d)]);
  expect(one.discussionId).toBe(two.discussionId);
  expect(received).toHaveLength(1);
  await expect(page("send",{...d,text:"第二次"})).rejects.toThrow(/重复/);
  await expect(page("read",{topicId:"top_other"},one)).rejects.toThrow(/课题/);
  await expect(page("send",{context:{...context,path:"../secrets"},text:"测试"})).rejects.toThrow();
  const other = await call("createSession", { roleId: "general" });
  await expect(page("send",{targetId:other.sessionId,text:"测试"},one)).rejects.toThrow(/变化/);
  await expect(page("invite",{targetId:"missing-session",pageId:"files",context:{key:"x",title:"x"}})).rejects.toThrow();
  expect(received).toHaveLength(1);
});

it.each([false,true])("主聊天和页面派工均直达执行会话，不转派给常驻身份，origin=%s",async origin=>{
  const subject = origin ? (await call("createSession", { roleId: "core", parallel: true })).sessionId : home;
  const first=await page("send",{text:"等待一下",...(origin?{originSessionId:subject}:{})});
  expect(first.activeId).toBe(subject);
  const sender=first.activeId!;
  const conn=host.live.get(sender).connection;
  await conn.onProposeExpert({roleId:"general",task:"另开一个核查"});
  await finish(sender);
  const read=await page("read",{},first);
  const messageId=read.messages.find(m=>m.expertProposal)?.id;
  expect(messageId).toBeTruthy();
  const work=await page("dispatch",{messageId},read);
  const worker=work.members.find(m=>m.sessionId!==sender)!;
  expect(worker.residentPage).toBeUndefined();
  expect(host.j.session({topicId,sessionId:worker.sessionId}).parentSessionId).toBe(sender);
  expect(work.activeId).toBe(sender);
  expect(received[1]!.id).toBe(worker.sessionId);
  expect(received[1]!.text).not.toContain("选择的原文");
  await page("dispatch",{messageId},work);
  expect(received).toHaveLength(2);
  const sessions=(await host.call("listBotSessions",topicId)).sessions;
  expect(sessions.filter((x:any)=>x.residentPage)).toHaveLength(0);
});

it("工具建议只有在用户确认后才会联系对方，咨询目标不能继续派工",async()=>{
  const target = (await call("createSession", { roleId: "general" })).sessionId;
  const s=await page("send",{text:"等待一下"});
  const api=host.live.get(s.activeId).connection.onPageCollaboration;
  expect((await api({action:"lookup"})).candidates.some((x:any)=>x.targetId===target)).toBe(true);
  const question="等待一下，核对项目方向";
  await api({action:"consult",targetId:target,question});
  await finish(s.activeId!);
  const proposal=(await page("read",{},s)).messages.find(m=>m.proposal);
  expect(proposal?.proposal?.targetId).toBe(target);
  expect(received).toHaveLength(1);
  const confirmation={targetId:target,text:question,messageId:proposal!.id};
  await expect(page("consult",{...confirmation,text:"另外的问题"},s)).rejects.toThrow(/私询建议/);
  const answered=await page("consult",confirmation,s);
  expect(received[1]?.text).not.toContain(context.selection);
  expect(answered.messages.find(m=>m.id===proposal?.id)?.assignedId).toBe(target);
  expect(()=>host.live.get(target).connection.onProposeExpert({task:"派工",roleId:"general"})).toThrow();
  await finish(target);
  await page("consult",confirmation,answered);
  expect(received).toHaveLength(2);
  const other=await page("read",{originSessionId:home,context:{key:"run_b",title:"相邻任务"}});
  expect(other.messages).toHaveLength(0);
});

it("私聊的预览、原生标识和任务说明不会随候选列表进入页面",async()=>{
  const worker=await call("createSession",{title:"检索"});
  await busy(worker.sessionId);
  await finish(worker.sessionId);
  const found=(await page("read")).candidates.find(m=>m.sessionId===worker.sessionId);
  expect(found?.title).toBe("检索");
  expect(found?.preview).toEqual("");
  expect(found).not.toHaveProperty("nativeId");
  expect(found).not.toHaveProperty("assignment");
  expect(found).not.toHaveProperty("inputs");
});

it("重启后同一助手的跨对象留言不会串发，可撤回或只发队首",async()=>{
  const a=await page("send",{text:"等待一下"});
  const targetId=a.activeId!;
  const b={key:"run_b",title:"另一项任务"};
  const first=await page("queue",{text:"甲的问题"},a);
  const second=await page("queue",{text:"乙的问题",context:b});
  const id1=first.queued![0]!.id;
  const id2=second.queued![0]!.id;
  expect(second.queued?.map(q=>q.body)).toEqual(["乙的问题"]);
  const {version}=host.j.session({topicId,sessionId:targetId}).outbox;
  await call("queueMessage",{sessionId:targetId,action:"pause",version,clientOperationId:randomUUID()});
  await finish(targetId);
  await host.close();
  await boot();
  await host.call("listBotSessions",topicId,dir);
  const original=await page("read",{},first);
  expect(original.queued![0]?.once).toBe(true);
  await expect(page("sendNext",{targetId,messageId:id2},first)).rejects.toThrow(/来源讨论/);
  await expect(page("sendNext",{targetId,messageId:id2,context:b},second)).rejects.toThrow(/顺序/);
  const cancelled=await page("cancelQueue",{targetId,messageId:id1},first);
  expect(cancelled.queued).toEqual([]);
  expect(cancelled.needsReview).toBeUndefined();
  await page("sendNext",{targetId,messageId:id2,context:b},second);
  await vi.waitFor(()=>expect(received).toHaveLength(2));
  expect(received[1]?.text).toContain("乙的问题");
  expect(received[1]?.text).not.toContain("甲的问题");
});

it("按实际文件修订标识关联执行者，目录或角色相同不能冒充作者",async()=>{
  const s=await call("createSession",{title:"原执行者"});
  await writeFile(join(dir,"proof.md"),"evidence");
  await host.pages.recordOutputs({...s,cwd:dir,turnId:"turn1"},[{kind:"add",path:"proof.md"}]);
  await host.pages.close();
  const revision=createHash("sha256").update("evidence").digest("hex");
  const read=(hash:string)=>page("read",{pageId:"files",context:{key:"proof",title:"证据",path:"proof.md",revision:hash}});
  expect((await read(revision)).candidates.find(m=>m.sessionId===s.sessionId)?.provenance).toBe("修改过此版本");
  expect((await read("other")).candidates.find(m=>m.sessionId===s.sessionId)?.provenance).toBeUndefined();
});

it("长历史只投影当前讨论末尾，已读凭证不清除其他讨论的未读",async()=>{
  const a=await page("send",{text:"第一项任务"});
  const sessionId=a.activeId!;
  await finish(sessionId);
  const initial=await page("read",{},a);
  const seq=initial.messages.at(-1)?.readSeq;
  expect(seq).toBeDefined();
  const b=await page("send",{text:"另一项的私有内容",context:{key:"run_b",title:"另一项"}});
  await finish(b.activeId!);
  await call("markRead",{sessionId,seq});
  const s=host.j.session({topicId,sessionId});
  expect(s.unread).toBe(2);
  const db=host.j.db;
  const message=db.prepare("INSERT INTO messages VALUES(?,?,?)");
  const link=db.prepare("INSERT INTO page_items VALUES(?,?)");
  host.j.transaction(()=>{
    for (let n=0;n<12000;n++) {
      const id="history-"+n;
      message.run(sessionId,id,JSON.stringify({id,turnId:initial.messages[0]?.turnId,type:"assistant",text:"材料 "+n}));
      link.run(a.discussionId,id);
    }
  });
  const elapsed=[];
  for (let i=0;i<6;i++) {
    const start=performance.now();
    const state=await page("read",{},a);
    elapsed.push(Math.round(performance.now()-start));
    expect(state.messages).toHaveLength(120);
    expect(state.messages.at(-1)?.text).toBe("材料 11999");
    expect(state.messages.some(m=>m.readSeq || m.text.includes("私有内容"))).toBe(false);
  }
  expect(received).toHaveLength(2);
  console.log("12,000 条记录，读取末尾 120 条，耗时（毫秒）",elapsed);
});

it("恢复旧讨论活动，隔离同一常驻专家的其他轮次，已结束轮次不谎报运行中",async()=>{
  const a=await page("send",{text:"等待一下，核对文献"});
  const sessionId=a.activeId!;
  const s=host.j.session({topicId,sessionId});
  const tool=host.j.message(s,{type:"tool",text:"内部字段",tool:{name:"检索",status:"running",raw:"私密结果"}});
  const live=await page("read",{},a);
  expect(live.members[0]?.activeTurnId).toBe(s.turnId);
  expect(live.messages.find(m=>m.id===tool.id)?.tool?.status).toBe("running");
  host.j.message(s,{tool:{...tool.tool,status:"failed"}},tool);
  host.j.message(s,{type:"thinking",text:"私有推理"});
  const lost=host.j.message(s,{type:"tool",text:"旧命令",tool:{name:"旧命令",status:"running"}});
  await finish(sessionId);
  const b=await page("send",{text:"等待一下，另一项",context:{key:"other",title:"另一项"}});
  expect(b.activeId).toBe(sessionId);
  expect((await page("read",{},a)).members[0]?.activeTurnId).toBeUndefined();
  host.j.message(s,{type:"tool",text:"其他讨论",tool:{name:"其他讨论",status:"completed"}});
  expect(host.j.find(s,"旧命令")).toEqual([lost.id]);
  expect(host.j.find(s,"私密结果")).toEqual([]);
  const history=(await call("getSnapshot",{sessionId})).messages;
  expect(history.find((m:any)=>m.id===lost.id).tool.status).toBe("unknown");
  await finish(sessionId);
  // 模拟升级前的数据库，只保留会话本身和原讨论索引。
  host.j.db.exec("DROP TABLE page_activity; DROP INDEX page_pending");
  await host.close();
  await boot();
  const restored=await page("read",{},a);
  expect(restored.messages.map(m=>m.type)).toEqual(["user","tool","thinking","tool","assistant"]);
  expect(restored.messages.filter(m=>m.tool).map(m=>m.tool?.status)).toEqual(["failed","unknown"]);
  expect(JSON.stringify(restored.messages)).not.toMatch(/其他讨论|私有推理|内部字段|私密结果/);
  const current=host.j.session({topicId,sessionId});
  host.j.transaction(()=>{
    for(let i=0;i<120;i++) host.j.message(current,{turnId:tool.turnId,type:"assistant",text:"后续答复"+i});
  });
  const first=await page("read",{},a);
  expect(first.messages).toHaveLength(120);
  expect(first.messages.every(m=>m.type==="assistant")).toBe(true);
  const older=await page("read",{before:first.earlier},a);
  expect(older.messages.map(m=>m.id)).toEqual(restored.messages.map(m=>m.id));
  expect(older.hasEarlier).toBeFalsy();
});

it("长活动和正文独立翻页，待审批始终可见，跨讨论游标不可用",async()=>{
  const a=await page("send",{text:"等待一下，测试审批"});
  const sessionId=a.activeId!;
  const s=host.j.session({topicId,sessionId});
  const request=host.j.message(s,{type:"request",text:"授权",request:{requestId:"ask",state:"pending"}});
  const db=host.j.db;
  const insert=db.prepare("INSERT INTO messages VALUES(?,?,?)");
  const link=db.prepare("INSERT INTO page_activity VALUES(?,?)");
  host.j.transaction(()=>{
    for(let i=0;i<121;i++) host.j.message(s,{type:"assistant",text:"答复"+i});
    for(let i=0;i<12000;i++) {
      const id="call-"+i;
      insert.run(sessionId,id,JSON.stringify({id,turnId:s.turnId,type:"tool",tool:{name:id,status:"completed"}}));
      link.run(a.discussionId,id);
    }
  });
  const start=performance.now();
  const first=await page("read",{},a);
  expect(first.messages.filter(m=>m.type==="assistant")).toHaveLength(120);
  expect(first.messages.filter(m=>m.type==="tool")).toHaveLength(240);
  expect(first.messages.filter(m=>m.id===request.id)).toHaveLength(1);
  expect(first.earlier?.activity).toBe("call-11760");
  expect(first.messages.find(m=>m.activityTruncated)?.id).toBe(first.earlier?.activity);
  const next=await page("read",{before:first.earlier},a);
  expect(next.messages.filter(m=>m.id===request.id)).toHaveLength(1);
  expect(next.messages.at(-1)?.id).toBe("call-11759");
  expect(next.messages[0]?.type).toBe("user");
  expect(next.earlier?.body).toBeUndefined();
  const third=await page("read",{before:next.earlier},a);
  expect(third.messages.filter(m=>m.type==="assistant")).toHaveLength(0);
  expect(third.messages.at(-1)?.id).toBe("call-11519");
  console.log("12,000 条活动，读取前三页耗时（毫秒）",Math.round(performance.now()-start));
  await finish(sessionId);
  const b=await page("send",{text:"另开",context:{key:"other",title:"另一项"}});
  await finish(sessionId);
  await expect(page("read",{context:{key:"other",title:"另一项"},before:first.earlier},b)).rejects.toThrow("历史位置");
});
