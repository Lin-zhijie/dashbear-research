import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { screenInfo,createHost } = require("../desktop/lib/herdr.cjs");
const { sessionTitle } = require("../desktop/lib/session-title.cjs");
const { intro } = require("../desktop/lib/annotation-format.json");
const agent = {kind:"codex",status:"idle"};
const hooks = (cursor=0,count=4) => [
  "Hooks need review", count+" hooks are new or changed.",
  "Hooks can run outside the sandbox after you trust them.", "",
  ...["Review hooks","Trust all and continue","Continue without trusting (hooks won't run)"].map(
    (label,i)=>(cursor===i?"› ":"  ")+(i+1)+". "+label),
  "", "  enter confirm · esc skip",
].join("\n");
const codexMenu = [
  "Select Model and Effort","", "› 1. GPT-6.3-Astra   Description",
  "  2. GPT-6.2-Sol     Another model", "↓", "enter select · esc back",
].join("\n");
const effort = [
  "Select Reasoning Level for GPT-6.3-Astra","","  1. Low (default)   Faster",
  "› 2. Medium   Balanced","  3. High   Detailed","enter default · s session · esc back",
].join("\n");
const claudeMenu = [
  "Select model","Your pick is the default for new sessions. For other models, use --model.",
  "    1. Default (recommended)  Use default","    2. Haiku  Fast replies",
  "        over 100k)", "  ❯ 3. MiniMax-M4 ✔    Custom model", "",
  "  ● High effort (default) ←/→ to adjust", "",
  "  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel",
].join("\n");

function replay(text:string, kind="codex") {
  const keys:string[] = [];
  const label = "db-"+kind+"-000000000001";
  const s = {name:label,agent:kind,terminal_id:"T",agent_status:"idle",interactive_ready:true};
  const snapshot = {workspaces:[{workspace_id:1,label}],agents:[s],
    panes:[{pane_id:"P",terminal_id:"T",workspace_id:1}]};
  const state = {text, change:false};
  const host = createHost({topic:{id:"test",workspaceRoot:process.cwd()},binary:"herdr",
    execute:async (_:string,args:string[])=>{
      if (args[3]==="read") return {stdout:state.text};
      if (args[3]==="send-keys") {
        keys.push(...args.slice(5));
        if (args[5]==="down") state.text = hooks(args.length-5,state.change?7:4);
      }
      return {stdout:JSON.stringify({result:{snapshot}})};
    }});
  return {host,keys,state,label};
}

describe("focused terminal menu replay",()=>{
  it("extracts only the active menu, with wrapped descriptions and no question mark",()=>{
    const text = "• previous answer\n1. old\n2. old\n\nChoose a color\n\n› 1. Blue\n    and green\n  2. Red\n\nenter select · esc back";
    expect(screenInfo(agent,text)).toMatchObject({question:"Choose a color",blocked:true,ready:false,
      dialog:{kind:"menu",labels:["Blue and green","Red"],cursor:0}});
    expect(screenInfo(agent,codexMenu).dialog.labels).toHaveLength(2);
    expect(screenInfo({kind:"claude",status:"done"},claudeMenu).dialog).toMatchObject({kind:"session",cursor:2});
  });
  it("rejects stale, scrolled, truncated and conflicting menus",()=>{
    for(const input of [hooks().replace("2. Trust","3. Trust"),hooks().replace("  2.", "› 2."),
      hooks().replace("Trust all","Allow all"),hooks()+"\n› Ask Codex to do anything\n? for shortcuts",
      "• Example\n  1. A\n  2. B", hooks().replace("enter confirm","enter select")])
      expect(screenInfo(agent,input).choices).toEqual([]);
    expect(screenInfo({...agent,scrolled:true},hooks()).choices).toEqual([]);
    const unsafe = screenInfo(agent,"Delete the project\n› 1. Yes\n  2. No\nenter confirm · esc cancel");
    expect(unsafe).toMatchObject({blocked:true,choices:[],dialog:{kind:"readonly"}});
  });
  it("requires independent trust confirmation and refuses to confirm a changed count",async()=>{
    const {host,state,label,keys} = replay(hooks());
    const v = await host.view("T");
    expect(v).toMatchObject({messages:[],dialog:{kind:"hooks",confirmIndex:1},blocked:true});
    await expect(host.send("T","",v.stamp,1)).rejects.toThrow("确认");
    expect(keys).toEqual([]);
    state.change=true;
    await expect(host.send("T","",v.stamp,1,()=>true,label,true)).rejects.toThrow("变化");
    expect(keys).toEqual(["down"]);
  });
  it("can explicitly skip hooks, and cannot replay an old choice",async()=>{
    const {host,keys}=replay(hooks());
    const {stamp}=await host.view("T");
    await host.send("T","",stamp,2);
    expect(keys).toEqual(["down","down","enter"]);
    await expect(host.send("T","",stamp,2)).rejects.toThrow();
  });
  it("only backs out of recognized live model screens and never overwrites terminal input",async()=>{
    for (const [kind,frame] of [["codex",codexMenu],["codex",effort],["claude",claudeMenu]] as const) {
      const {host,keys}=replay(frame,kind);
      const {stamp}=await host.view("T");
      await host.send("T","",stamp,-1);
      await expect(host.send("T","",stamp,-1)).rejects.toThrow();
      expect(keys).toEqual(["esc"]);
    }
    const {host,keys,state,label}=replay(hooks());
    const {stamp}=await host.view("T");
    await expect(host.send("T","",stamp,-1)).rejects.toThrow();
    state.text="› Ask Codex to do anything\n› unsent text\n? for shortcuts";
    await expect(host.modelMenu("T",label,()=>true)).rejects.toThrow("输入");
    expect(keys).toEqual([]);
  });
  it("uses only the session action, never the global Enter default",async()=>{
    for (const [kind,frame,i] of [["codex",effort,1],["claude",claudeMenu,2]] as const) {
      const {host,keys}=replay(frame,kind);
      const {stamp}=await host.view("T");
      await host.send("T","",stamp,i);
      expect(keys).toEqual(["s"]);
    }
  });
  it("reads active effort and only offers levels actually painted by the CLI",async()=>{
    const {host}=replay("› Ask Codex to do anything\nGPT-6.3-Astra high · D:/work\n? for shortcuts");
    expect(await host.view("T")).toMatchObject({model:"GPT-6.3-Astra",effort:"high"});
    expect(screenInfo(agent,effort).dialog.levels).toEqual(["low","medium","high"]);
    expect(screenInfo(agent,effort.replace("Medium","Custom")).dialog.levels).toBeUndefined();
  });
  it("rejects stale model choices and keeps unrelated native titles",async()=>{
    const {host,keys,state}=replay(codexMenu);
    const {stamp}=await host.view("T");
    state.text = effort;
    await expect(host.send("T","",stamp,0)).rejects.toThrow("变化");
    expect(keys).toEqual([]);
    expect(sessionTitle({terminal_title:intro+" 批注 1 来源：file.md"},{})).toBe("阅读批注");
    expect(sessionTitle({terminal_title:"真实标题"},{})).toBe("真实标题");
  });
});
