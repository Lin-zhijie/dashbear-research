// 可选联调。只加载明确指定的本机插件发布入口和静态资源，所有操作都在测试目录中。
const { protocol, net, ipcMain, session } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const xml = '<mxfile><diagram id="page1" name="样本"><mxGraphModel><root>' +
  '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
  ["纳入样本", "核对条件", "形成队列"].map((name,i) =>
    '<mxCell id="n'+i+'" vertex="1" parent="1" value="'+name+'" style="rounded=1;fillColor=#EDF4FC;strokeColor=#0072B2;fontSize=16;">' +
    '<mxGeometry x="'+(70+i*202)+'" y="145" width="144" height="56" as="geometry"/></mxCell>' +
    (i ? '<mxCell id="e'+i+'" edge="1" parent="1" source="n'+(i-1)+'" target="n'+i+'"><mxGeometry relative="1" as="geometry"/></mxCell>' : "")
  ).join("") + "</root></mxGraphModel></diagram></mxfile>";

async function prepare(pluginDir) {
  const manifest = JSON.parse(await fs.readFile(path.join(pluginDir,"dashbear-plugin.json"),"utf8"));
  if (!["diagram","literature","news"].includes(manifest.id) || manifest.ui.mode !== "iframe") throw Error("需要绘图台、文献台或新闻台插件");
  const { createDashBearPlugin } = await import(pathToFileURL(path.resolve(pluginDir,manifest.entry)).href);
  const plugin = createDashBearPlugin();
  return {
    descriptor:{manifest,pluginDir,enabled:true,ready:true},
    async start(topic) {
      const scope = {scopeId:topic.id,displayName:topic.title,workspaceRoot:topic.workspaceRoot};
      const call = (action,payload)=>plugin.handleBridgeAction(scope,action,payload);
      if (manifest.id==="diagram") await call("diagram.create",{key:"fig1",title:"样本筛选流程",xml});
      else if (manifest.id==="news") await call("tasks.create",{id:"science",title:"科研晨报"});
      else {
        const dir = path.join(topic.workspaceRoot,"literature/papers/演示组/sample");
        await fs.mkdir(dir,{recursive:true});
        const text = "# 样本筛选方法\n\n研究记录包含 24 组样本。\n\n## 纳入条件\n\n按采集批次核对，排除重复登记的样本。";
        await fs.writeFile(path.join(dir,"record.json"), JSON.stringify({title:"样本筛选方法",year:2026}));
        await fs.writeFile(path.join(dir,"report-ai.md"),text);
        ipcMain.handle("manager:plugin-fs-read",(_event,d)=>{
          if (d.topicId!==topic.id || d.pluginId!==manifest.id || d.relativePath!=="literature/papers/演示组/sample/report-ai.md")
            throw Error("测试文献范围不匹配");
          return {exists:true, content:text};
        });
      }
      ipcMain.handle("manager:plugin-invoke",(_event,{pluginId,topicId,action,payload})=>{
        if (pluginId!==manifest.id || topicId!==topic.id) throw Error("插件课题不匹配");
        return call(action,payload);
      });
      const folder = await fs.realpath(path.resolve(pluginDir,manifest.ui.distDir));
      protocol.handle("dashbear-plugin-ui",async request=>{
        const url = new URL(request.url);
        if (url.hostname!==manifest.id) return new Response(null,{status:404});
        const file = await fs.realpath(path.resolve(folder,"."+decodeURIComponent(url.pathname))).catch(()=>null);
        if (!file?.startsWith(folder+path.sep)) return new Response(null,{status:404});
        return net.fetch(pathToFileURL(file).href);
      });
      protocol.handle("dashbear-plugin",()=>new Response(null,{status:404}));
      session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));
    },
    async edit(win) {
      let requested = false;
      for (let i=0;i<190;i++) {
        const frame = win.webContents.mainFrame.frames.find(f=>f.url.startsWith("dashbear-plugin-ui://diagram/"));
        if (frame && !requested) requested = await frame.executeJavaScript(
          "(()=>{const edit=document.querySelector('article button[title=编辑]');edit?.click();return !!edit})()",
        );
        if (requested && frame?.frames[0] && await frame.frames[0].executeJavaScript("!!document.querySelector('.geDiagramContainer svg')"))
          return;
        await new Promise(r=>setTimeout(r,90));
      }
      throw Error(requested?"未载入绘图画布":"未找到测试图");
    },
  };
}
module.exports = {prepare};
