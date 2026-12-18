import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { resumeArgs, hasComposer } = require("../desktop/lib/session-resume.cjs");
const { sessionRoute } = require("../desktop/lib/workbench-providers.cjs");
const { groupActivity } = require("../desktop/lib/workbench-activity.cjs");
const { decode, paneMessages, chatMessages, resumeCandidate, transcript, historyPage } = require("../desktop/lib/workbench-transcript.cjs");
const { createHost, screenInfo } = require("../desktop/lib/herdr.cjs");
const id = "019b76da-a800-7000-8000-000000000001";
const second = id.slice(0,-1) + "2";
const version = "codex-cli 0.178.0";
const opencode = "ses_019b76da0000";
const label = "db-codex-000000000001";
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "db resume "));
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  vi.stubEnv("CODEX_HOME", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

describe("Codex paginated forks", () => {
  const third = id.slice(0,-1) + "3";
  const day = new Date(parseInt(id.replaceAll("-","").slice(0,12),16)).toISOString().slice(0,10);
  const file = (native:string) => path.join(root,"sessions",...day.split("-"),"rollout-date-"+native+".jsonl");
  const head = (native:string, ordinal:number, extra = {}) => JSON.stringify({
    type:"session_meta", ordinal, payload:{id:native, session_id:native, source:"cli", cwd:root,
      thread_source:"user",history_mode:"paginated", ...extra}
  }) + "\n";
  const fork = (native:string, parent:string, next:number, offset:number) => head(native,next,{
    forked_from_id:parent, forked_from_ordinal_exclusive:next,
    history_base:{thread_id:parent, end_byte_offset:offset, end_ordinal_exclusive:next}
  });
  const say = (ordinal:number, text:string) => JSON.stringify({ordinal,type:"event_msg",payload:{
    type:"item_completed",item:{type:"AgentMessage",content:[{type:"text",text}]}
  }}) + "\n";
  const show = async (native:string, expanded = true, status = {}) =>
    (await transcript(root,{kind:"codex",native},[],expanded,undefined,status)).map((m:{text:string})=>m.text);

  beforeEach(async () => { await fs.mkdir(path.dirname(file(id)),{recursive:true}); });

  it("pages a long native thread with repeated text across file blocks without losing or duplicating turns", async () => {
    const label = "db-codex-000000000001";
    const ref = {value:id};
    const snapshot = {
      workspaces:[{workspace_id:1,label}],
      panes:[{workspace_id:1,terminal_id:"T",pane_id:"P",scroll:{viewport_rows:40,max_offset_from_bottom:200}}],
      agents:[{agent:"codex",terminal_id:"T",name:label,agent_status:"done",agent_session:ref}],
    };
    const calls:string[][] = [];
    const host = createHost({topic:{id:"t",workspaceRoot:root},binary:"herdr",
      execute:async (_:string,args:string[])=>{
        calls.push(args.slice(2));
        return {stdout:args[2]==="pane" ? "" : JSON.stringify({result:{snapshot}})};
      }});
    const expected = Array.from({length:1240},(_,i)=>i%2 ? "回复 "+i : "继续");
    const padding = "x".repeat(4800);
    const rows = expected.map((message,i)=>JSON.stringify({type:"event_msg",ordinal:i+1,padding,
      payload:{type:i%2?"agent_message":"user_message",message}}));
    await fs.writeFile(file(id),head(id,0)+rows.join("\n")+"\n");
    const initial = await host.view("T");
    expect(initial.messages).toHaveLength(100);
    expect(calls.filter(c=>c[0]==="pane")).toHaveLength(1);
    let cursor = initial.cursor;
    const actual = initial.messages.map((m:{text:string})=>m.text);
    let pages=0;
    while (cursor && pages++ < 45) {
      const result = await host.history("T",cursor);
      expect(result.messages.length).toBeLessThanOrEqual(60);
      actual.unshift(...result.messages.map((m:{text:string})=>m.text));
      cursor = result.cursor;
    }
    expect(actual).toEqual(expected);
    expect(cursor).toBeUndefined();
    expect(calls.filter(c=>c[0]==="pane")).toHaveLength(1);
    const again = await host.view("T");
    ref.value=second;
    await expect(host.history("T",again.cursor)).rejects.toThrow("会话记录已变化");
    await expect(host.history("T","not-a-real-cursor")).rejects.toThrow("会话记录已变化");
  });

  it("leaves verified short logs alone and follows a fork one prefix at a time", async () => {
    const base = head(id,0) + say(1,"父会话");
    const mid = fork(second,id,2,Buffer.byteLength(base)) + say(3,"中间");
    await fs.writeFile(file(id),base + say(2,"分叉后"));
    await fs.writeFile(file(second),mid);
    await fs.writeFile(file(third),fork(third,second,4,Buffer.byteLength(mid)) + say(5,"最新"));
    const short:{previous?:unknown} = {}, status:{previous?:unknown} = {};
    await show(id,false,short);
    expect(short.previous).toBeUndefined();
    expect(await show(third,false,status)).toEqual(["最新"]);
    const page = await historyPage(root,status.previous);
    expect(page.messages).toEqual([{role:"assistant",text:"中间"}]);
    const first = await historyPage(root,page.previous);
    expect(first.messages).toEqual([{role:"assistant",text:"父会话"}]);
    expect(first.previous).toBeUndefined();
  });

  it("skips large private rows at a fork boundary and can retry a missing file", async () => {
    const parent = head(id,0) + say(1,"公开回答") + JSON.stringify({
      ordinal:2,type:"response_item",payload:{role:"user",content:"hidden".repeat(200000)}
    }) + "\n";
    await fs.writeFile(file(second),fork(second,id,3,Buffer.byteLength(parent)) + say(4,"当前"));
    const status:{previous?:unknown} = {};
    await show(second,false,status);
    await expect(historyPage(root,status.previous)).rejects.toThrow();
    await fs.writeFile(file(id),parent + say(3,"分叉后"));
    const first=await historyPage(root,status.previous);
    expect(first.messages).toEqual([{role:"assistant",text:"公开回答"}]);
    expect(first.previous).toBeUndefined();
  });

  it("paginates Claude messages without merging repeated questions", async () => {
    const dir=path.join(root,"projects",root.replace(/[^a-z0-9]/gi,"-"));
    await fs.mkdir(dir,{recursive:true});
    const rows=Array.from({length:204},(_,i)=>{
      const role=i%2?"assistant":"user";
      return JSON.stringify({type:role,message:{role,content:i%2?"回复 "+i:"重复"}});
    });
    await fs.writeFile(path.join(dir,id+".jsonl"),rows.join("\n"));
    const status:{previous?:unknown}={};
    const now=await transcript(root,{kind:"claude",native:id},[],false,undefined,status);
    expect(now).toHaveLength(100);
    const earlier=await historyPage(root,status.previous);
    expect(earlier.messages).toHaveLength(40);
    expect(earlier.messages.at(-1).text).toBe("回复 103");
  });

  it("loads only committed public prefixes across two forks on demand, preserving repeated turns", async () => {
    const base = head(id,0,{source:"vscode",originator:"codex-tui"}) +
      JSON.stringify({ordinal:1,type:"response_item",payload:{role:"user",content:"hidden"}}) + "\n" +
      say(2,"研究 🧪");
    const mid = fork(second,id,3,Buffer.byteLength(base)) + say(4,"相同");
    await fs.writeFile(file(id),base + say(3,"后来"));
    await fs.writeFile(file(second),mid + say(5,"另一分支"));
    await fs.writeFile(file(third),fork(third,second,5,Buffer.byteLength(mid)) + say(6,"相同"));
    expect(await show(third,false)).toEqual(["相同"]);
    expect(await show(third)).toEqual(["研究 🧪","相同","相同"]);
    expect(await show(third,false)).toEqual(["相同"]);
    expect(await show(third)).toEqual(["研究 🧪","相同","相同"]);
  });

  it("retries an unavailable parent and rejects wrong cwd, thread, ordinal or byte range", async () => {
    const parent = head(id,0) + say(1,"原始");
    const child = fork(second,id,2,Buffer.byteLength(parent)) + say(3,"当前");
    await fs.writeFile(file(second),child);
    for (const invalid of [null, parent.slice(0,-1), parent.replace('"ordinal":1','"ordinal":2'),
      parent.replace(id,third), head(id,0,{cwd:root.slice(0,-1)+"!"}) + say(1,"其他"),
      parent.replace("原始","异常字"), parent.replace('"user"','"tool"')]) {
      if (invalid) await fs.writeFile(file(id),invalid);
      const status = {};
      expect(await show(second,true,status)).toEqual(["当前"]);
      expect(status).toEqual({incomplete:true});
    }
    await fs.writeFile(file(id),parent);
    expect(await show(second)).toEqual(["原始","当前"]);
  });
});

describe("Claude Code public activity and model identity", () => {
  const assistant = (content:unknown,model="MiniMax-M4",extra={}) =>
    ({type:"assistant",sessionId:id,message:{role:"assistant",model,content},...extra});
  const use = (name:string,input:unknown={},key=name) => ({type:"tool_use",id:key,name,input});
  const result = (tool_use_id:string,is_error=false) => ({type:"user",message:{role:"user",content:[
    {type:"tool_result",tool_use_id,is_error,content:"private-output"}]}});
  const log = (rows:unknown[]) => rows.map(r=>JSON.stringify(r)).join("\n");
  const run = (rows:unknown[],working=false) => groupActivity(decode(log(rows),"claude"),working);

  it("uses public fields, joins results by ID, and keeps private blocks out of the timeline", () => {
    const messages=run([
      {type:"user",message:{role:"user",content:"问题"}},
      assistant([use("ToolSearch",{query:"select:mcp__dashbear-research__research_get_guidance"},"a"),
        use("ToolSearch",{query:"research guidance",max_results:3},"b"),
        use("mcp__dashbear-research__research_get_guidance",{category:"bootstrap",other:"hidden-param"},"c")]),
      result("b",true), result("a"), result("c"),
      assistant([{type:"thinking",text:"hidden-text"},{type:"text",text:"回答"}]),
      {type:"system",subtype:"turn_duration",durationMs:11237,isMeta:true}
    ]);
    expect(messages).toHaveLength(3);
    expect(messages[1]).toMatchObject({role:"progress",durationMs:11237,finished:true,steps:[
      {text:"查找工具",summary:"research_get_guidance"},
      {text:"查找工具 · 失败",summary:"research guidance",detail:expect.stringContaining("3 项")},
      {text:"dashbear-research · research_get_guidance",summary:"bootstrap",detail:"分类  bootstrap"}
    ]});
    expect(messages.at(-1)).toEqual({role:"assistant",text:"回答"});
    expect(JSON.stringify(messages)).not.toMatch(/private-output|hidden-param|hidden-text|tool_use_id/);
  });

  it("summarizes file, command and search tools and redacts sensitive fields", () => {
    const [progress]=run([assistant([
      use("Read",{file_path:"work.md",offset:10,limit:5}),
      use("Edit",{file_path:"work.md",new_string:"private-edit"}),
      use("Bash",{description:"检查状态",command:"echo secret=private-value"}),
      use("Grep",{pattern:"数据",path:"docs"}),
      use("Write",{file_path:".env",content:"private-body"}),
      use("Agent",{description:"检查数据",prompt:"hidden-prompt"}),
    ])],true);
    expect(progress.steps.map((s:{text:string})=>s.text)).toEqual([
      "读取文件","编辑文件","运行命令","搜索内容","写入文件","调用子任务 · 执行中"
    ]);
    expect(progress.steps[0].detail).toContain("起始行 10");
    expect(progress.steps[2].detail).toContain("隐藏");
    expect(JSON.stringify(progress)).not.toMatch(/hidden-prompt|private-|\.env/);
  });

  it("renders a confirmed terminal tool without the output or a fake assistant reply", () => {
    const pane = paneMessages('❯ Hello\n● ToolSearch("research guidance")\n  ⎿  private-output\n● Done', "claude");
    expect(groupActivity(pane,false)).toMatchObject([
      {role:"user"},{role:"progress",steps:[{text:"查找工具",summary:"research guidance"}]},
      {role:"assistant",text:"Done"}
    ]);
    expect(JSON.stringify(pane)).not.toContain("private-output");
    expect(paneMessages('● ToolSearch(test)',"claude")[0].role).toBe("assistant");
  });

  it("uses the active non-synthetic reply and ignores copied requests and other sessions", () => {
    const meta={native:id};
    decode(log([assistant("ok"),assistant("child","child",{isSidechain:true}),
      assistant("copy","copy",{type:"api-request-blob"}),assistant("other","wrong",{sessionId:second}),
      assistant("system","<synthetic>"),assistant("bad","sk-test-key")]),"claude",false,100,undefined,meta);
    expect(meta).toMatchObject({model:"MiniMax-M4"});
  });

  it("keeps a live model through repaints, then updates it on a new response without process probes", async () => {
    const dir=path.join(root,"projects",root.replace(/[^a-z0-9]/gi,"-"));
    await fs.mkdir(dir,{recursive:true});
    const file=path.join(dir,id+".jsonl");
    const label="db-claude-000000000001";
    const agent={agent:"claude",terminal_id:"T",name:label,agent_status:"working",agent_session:{value:id},interactive_ready:true};
    const snapshot={workspaces:[{workspace_id:1,label}],panes:[{workspace_id:1,terminal_id:"T",pane_id:"P"}],agents:[agent]};
    let text = "▝▜██████▀  MiniMax-M4 · API Usage Billing";
    const host=createHost({topic:{id:"t",workspaceRoot:root},binary:"herdr",
      execute:async (_:string,args:string[])=>{
        if (args[3]==="process-info") throw Error("unexpected");
        return {stdout:args[2]==="pane"?text:JSON.stringify({result:{snapshot}})};
      }});
    await fs.writeFile(file,"");
    expect((await host.view("T")).model).toBe("MiniMax-M4");
    const now = Date.now();
    const clock=vi.spyOn(Date,"now");
    try {
      await fs.writeFile(file,log([assistant("hello","model-a",{uuid:"first"})]));
      clock.mockReturnValue(now+1500);
      expect((await host.view("T")).model).toBe("model-a");
      text="❯ /model\n  ⎿  Set model to model-b\n❯ ";
      expect((await host.view("T")).model).toBe("model-b");
      text="❯ new";
      expect((await host.view("T")).model).toBe("model-b");
      text="  ⎿  Set model to model-b\n❯ new\n● done";
      agent.agent_status="done";
      await fs.appendFile(file,"\n"+log([assistant("done","model-c",{uuid:"last"})]));
      clock.mockReturnValue(now+3200);
      expect((await host.view("T")).model).toBe("model-c");
    } finally { clock.mockRestore(); }
  });
});

describe("Codex terminal hook diagnostics", () => {
  const warning = "• Hook failed\n  └ plugin contents changed; hook approval required";
  const live = ["› 继续",warning,warning].join("\n");
  it("keeps the same combined notice before and after the native answer arrives", () => {
    const native = [{role:"user",text:"继续"},{role:"assistant",text:"收到",durationMs:7000}];
    for (const [messages,text] of [[[],live],[native,live+"\n• 收到"]] as const) {
      const result = groupActivity(chatMessages(messages,text,"codex"),!messages.length);
      expect(result[1]).toMatchObject({role:"progress",steps:[{hook:"approval",summary:"2 次未执行"}]});
      if (!messages.length) expect(result).toHaveLength(2);
      else expect(result[2]).toEqual({role:"assistant",text:"收到"});
      expect(JSON.stringify(result)).not.toContain("Hook failed");
    }
  });

  it("does not swallow actual errors, expose hook output or attach diagnostics to another turn", () => {
    const error = "› 继续\n• Hook failed\n  └ private output\n■ API Error";
    const result = groupActivity(paneMessages(error,"codex"),false);
    expect(result[1].steps[0].hook).toBe("failed");
    expect(JSON.stringify(result)).not.toContain("private output");
    expect(result[2].role).toBe("error");
    const other = [{role:"user",text:"另一轮"}];
    expect(chatMessages(other,live,"codex")).toEqual(other);
    expect(paneMessages("• Hook failed is a warning","codex")[0].role).toBe("assistant");
    expect(paneMessages("● Hook failed","claude")[0].role).toBe("assistant");
  });
});

describe("native CLI handoff", () => {
  it("resumes explicit IDs and keeps live threads via native forks", () => {
    expect(resumeArgs("codex",id,version)).toEqual(["--no-alt-screen","--no-daemon","resume",id]);
    expect(resumeArgs("codex",id,"0.177.4")).not.toContain("--no-daemon");
    expect(resumeArgs("codex",id,version,["-m","one"],true)).toEqual(
      ["--no-alt-screen","--no-daemon","-m","one","fork",id]);
    expect(resumeArgs("claude",id,version,[],true)).toEqual(["--resume",id,"--fork-session"]);
    for (const agent of ["qwen","claude","gemini"]) expect(resumeArgs(agent,id)).toEqual(["--resume",id]);
    expect(resumeArgs("kimi",id)).toEqual(["--session",id]);
    expect(resumeArgs("opencode",opencode)).toEqual(["--session",opencode]);
    expect(resumeArgs("copilot",id)).toEqual(["--resume="+id]);
    for (const value of ["--last","",id + ";whoami", "latest", id + "\n"])
      expect(() => resumeArgs("codex",value)).toThrow();
    expect(() => resumeArgs("shell",id)).toThrow();
  });

  it("distinguishes painted composers from early idle, menu or shell frames", () => {
    expect(hasComposer("claude", "PS C:\\> claude --resume " + id)).toBe(false);
    expect(hasComposer("claude", "─────\n❯\u00a0 \n─────\n⏵⏵ auto mode on")).toBe(true);
    expect(hasComposer("claude", "❯ No, exit\nYes, I trust this folder")).toBe(false);
    expect(hasComposer("codex", "› Ask Codex to do anything\n \n  model · path\n  ← for agents · ? for shortcuts")).toBe(true);
    expect(hasComposer("codex", "› earlier\nThis conversation is open in another app")).toBe(false);
  });

  it("isolates model settings, validates protocol and model and never passes a helper to the shell", async () => {
    const profiles = [{ id, agent:"codex", name:"test", models:["m1","m2"],
      urls:{ codex:"https://example.org", claude:"https://example.org/anthropic" } }];
    const base = path.join(root,"config.toml");
    await fs.writeFile(base, 'model="old"\n');
    const args = await sessionRoute(root,"codex",profiles,id,"m2");
    expect(args).toEqual(["--profile",expect.stringMatching(/^dashbear-[a-f0-9]+$/),"--model","m2"]);
    expect(await fs.readFile(path.join(root,args[1]+".config.toml"),"utf8")).toContain('model = "m2"');
    expect(await fs.readFile(base,"utf8")).toBe('model="old"\n');
    vi.stubEnv("OPENAI_BASE_URL",undefined);
    expect(await sessionRoute(root,"codex",profiles,"official","")).toEqual(["-c","model_provider=openai"]);
    await expect(sessionRoute(root,"codex",profiles,id,"bad")).rejects.toThrow();
    await expect(sessionRoute(root,"codex",profiles,"official","x;echo")).rejects.toThrow();
    await expect(sessionRoute(root,"codex",[{...profiles[0],urls:{}}],id,"m2")).rejects.toThrow();
    for (const key of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(key)) vi.stubEnv(key,undefined);
    const settings = path.join(root,"settings.json");
    await fs.writeFile(settings,'{"apiKeyHelper":"previous"}');
    const cc = await sessionRoute(root,"claude",profiles,id,"m1");
    expect(cc[0]).toBe("--settings");
    expect(JSON.parse(await fs.readFile(cc[1],"utf8")).env.ANTHROPIC_BASE_URL).toBe(profiles[0]!.urls.claude);
    expect(cc.join()).not.toMatch(/EncodedCommand|previous/);
    expect(await fs.readFile(settings,"utf8")).toBe('{"apiKeyHelper":"previous"}');
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN","other");
    await expect(sessionRoute(root,"claude",profiles,id,"m1")).rejects.toThrow();
  });

  it("separates failed Codex turns by cwd and tail without exposing a guessed transcript", async () => {
    const dir = path.join(root,"sessions",...new Date(parseInt(id.replaceAll("-","").slice(0,12),16)).toISOString().slice(0,10).split("-"));
    await fs.mkdir(dir,{recursive:true});
    const pane = [{role:"user",text:"first"}];
    const history = [id,second].map(session_id => JSON.stringify({session_id,text:"first"}));
    await fs.writeFile(path.join(root,"history.jsonl"),history.join("\n"));
    const log = async (native:string, turns:string[]) => fs.writeFile(path.join(dir,"rollout-date-"+native+".jsonl"),
      [{type:"session_meta",payload:{id:native,source:"cli",cwd:root}},...turns.map(message => ({
        type:"event_msg",payload:{type:"user_message",message}
      }))].map(x=>JSON.stringify(x)).join("\n"));
    await log(id,["first","next"]);
    await log(second,["first"]);
    const s = {kind:"codex",id:"t"};
    expect(await resumeCandidate(root,s,pane)).toBe(second);
    expect(await resumeCandidate(path.join(root,"other"),s,pane)).toBeUndefined();
    expect(await transcript(root,s,pane)).toEqual([]);
    await log(id,["first"]);
    expect(await resumeCandidate(root,{...s,id:"new"},pane)).toBeUndefined();
  });

  it("verifies the fork parent independently of titles and separates old token errors from retries", async () => {
    const dir = path.join(root,"sessions",...new Date(parseInt(id.replaceAll("-","").slice(0,12),16)).toISOString().slice(0,10).split("-"));
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(root,"history.jsonl"),JSON.stringify({session_id:id,text:"question"}));
    await fs.writeFile(path.join(dir,"rollout-date-"+id+".jsonl"),[
      {type:"session_meta",payload:{id,source:"cli",cwd:root}},
      {type:"event_msg",payload:{type:"user_message",message:"question"}},
    ].map(x=>JSON.stringify(x)).join("\n"));
    const old = "› question\n\n■ Your access token could not be refreshed.\n\n";
    const marker = "• Thread forked from same (" + id + ")\n\n";
    const prompt = "› Ask Codex to do anything\n  ? for shortcuts";
    function setup(parent:string) {
      const names = [label,label.slice(0,-1)+"2"];
      const snapshot = {
        workspaces:names.map((label,i)=>({label,workspace_id:i})),
        agents:names.map((name,i)=>({name,agent:"codex",terminal_id:String(i),terminal_title:"same",
          agent_status:"idle",interactive_ready:true})),
        panes:names.map((_,i)=>({workspace_id:i,pane_id:String(i),terminal_id:String(i),
          scroll:{viewport_rows:40,max_offset_from_bottom:1}})),
      };
      return createHost({topic:{id:"replay",workspaceRoot:root},binary:"herdr",
        execute:async (_:string,args:string[])=>{
          if (args[3]==="read") return {stdout:(args[4]==="1"?marker:"")+old+prompt};
          const process_info={foreground_processes:[{argv:["codex","fork",parent]}]};
          return {stdout:JSON.stringify({result:{snapshot,process_info}})};
        }});
    }
    const unrelated=setup(second);
    expect(await unrelated.predecessors(await unrelated.list())).toEqual([]);
    const host=setup(id);
    expect(await host.predecessors(await host.list())).toEqual([{before:label,after:label.slice(0,-1)+"2"}]);
    expect((await host.view("0")).messages).toContainEqual(expect.objectContaining({role:"error"}));
    expect((await host.view("1")).messages.map((x:{text:string})=>x.text)).toEqual(["question"]);
    await host.send("1","retry");
    expect((await host.view("1")).messages).toContainEqual(expect.objectContaining({role:"error"}));
  });

  it("does not merge Claude thinking footers into prompts, including on a fork", async () => {
    const pane = paneMessages("❯ Hello\n  Thought for 2s (ctrl+o to expand)\n● world","claude");
    expect(pane.map((m:{text:string})=>m.text)).toEqual(["Hello","world"]);
    const dir = path.join(root,"projects",root.replace(/[^a-z0-9]/gi,"-"));
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(root,"history.jsonl"),JSON.stringify({sessionId:id,display:"Hello",project:root}));
    const event = (role:string,content:string,cwd=root) => JSON.stringify({
      type:role,sessionId:id,cwd,message:{role,content},
    });
    const answer = "a complete response";
    await fs.writeFile(path.join(dir,id+".jsonl"),[
      event("user","other workspace",path.join(root,"other")), event("user","Hello"),event("assistant",answer),
    ].join("\n"));
    expect(await transcript(root,{kind:"claude"},pane)).toEqual([]);
    expect(await transcript(root,{kind:"claude"},[pane[0],{role:"assistant",text:answer}])).toEqual([
      pane[0],{role:"assistant",text:answer},
    ]);
    expect(await resumeCandidate(root,{kind:"claude"},pane)).toBe(id);
  });

  it("recognizes the Claude security link in plain terminals and refuses a changed destination or stale viewport", () => {
    const agent = {kind:"claude",native:id,status:"blocked"};
    const trust = ["Accessing workspace:",root,
      "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder",
      "first.", "Claude Code'll be able to read, edit, and execute files here.",
      "Files here can run code and change settings without asking. Security guide: https://code.claude.com/docs/en/security",
      "❯ No, exit","Yes, I trust this folder","enter to confirm · esc to cancel"].join("\n");
    expect(screenInfo(agent,trust,root).startup).toMatchObject({kind:"trust",folder:root,cursor:0});
    expect(screenInfo(agent,trust.replace("docs/en/","docs/\nen/"),root).startup.kind).toBe("trust");
    expect(screenInfo(agent,trust.replace("code.claude.com","example.org"),root).startup).toBeUndefined();
    expect(screenInfo({...agent,scrolled:true},trust,root).startup).toBeUndefined();
  });

  it("branches pasted and stopped Codex threads on explicit routes, preserves plain resume", async () => {
    for (const stopped of [true,false]) {
      for (const provider of ["current","official","profile"]) {
        const starts:string[][]=[];
        const host=createHost({topic:{id:"topic",workspaceRoot:root},binary:"herdr",codexVersion:version,
          execute:async (_:string,args:string[])=>{
            if (args[2]==="pane") return {stdout:"› Ask Codex to do anything\n? for shortcuts"};
            if (args[3]==="start") starts.push(args);
            const nextLabel=starts[0]?.[4];
            const snapshot={
              agents:nextLabel?[{agent:"codex",name:nextLabel,terminal_id:"n",agent_status:"idle",
                agent_session:{value:provider==="current"?id:second},interactive_ready:true}]:[],
              workspaces:[{label,workspace_id:1},{label:nextLabel,workspace_id:2}],
              panes:[{workspace_id:1,terminal_id:"t",pane_id:"p"},{workspace_id:2,terminal_id:"n",pane_id:"q"}],
            };
            return {stdout:JSON.stringify({result:{snapshot,root_pane:{terminal_id:"n",pane_id:"q"}}})};
          }});
        const request={kind:"codex",native:id,provider,...(stopped?{id:"t",label}: {})};
        const result=await host.resume(request,"codex",provider==="current"?[]:["--model","test-model"]);
        expect(starts[0]!.slice(-2)).toEqual([provider==="current"?"resume":"fork",id]);
        expect(result).toMatchObject({ready:true,linked:false});
      }
    }
  });
  it("does not hand over a busy, stale or locked thread even when Herdr reports idle", async () => {
    const s = {agent:"codex",name:label,terminal_id:"t",agent_status:"idle",interactive_ready:true,
      agent_session:{value:id},state_change_seq:1};
    const snapshot = {agents:[s],workspaces:[{label,workspace_id:1}],
      panes:[{workspace_id:1,terminal_id:"t",pane_id:"p"}]};
    let started = 0;
    const host = createHost({topic:{id:"topic",workspaceRoot:root},binary:"herdr",codexVersion:version,
      execute:async (_:string,a:string[])=>{
        if (a[2]==="pane") return {stdout:a[4]==="p"?"› Ask Codex to do anything\n───────":
          "This conversation is open in another app\nr retry   f fork   ←/esc command center"};
        if (a[2]==="workspace") {
          snapshot.workspaces.push({label:a[a.indexOf("--label")+1]!,workspace_id:2});
          snapshot.panes.push({workspace_id:2,terminal_id:"other",pane_id:"p2"});
          snapshot.agents.push({...s,terminal_id:"other",name:snapshot.workspaces[1]!.label});
          started++;
        }
        return {stdout:JSON.stringify({result:{snapshot,root_pane:{terminal_id:"other",pane_id:"p2"}}})};
      }});
    const req = {...await host.recovery("t",label),id:"t",label};
    await expect(host.resume({...req,seq:2})).rejects.toThrow();
    s.agent_status="working";
    await expect(host.resume(req)).rejects.toThrow();
    expect(started).toBe(0);
    s.agent_status="idle";
    expect(await host.resume(req)).toMatchObject({ready:false,linked:false});
    expect(started).toBe(1);
    expect(await host.view("other")).toMatchObject({ready:false,blocked:true,locked:true,messages:[]});
  });
});
