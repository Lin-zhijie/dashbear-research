// SDK 与内核共用纯函数。首段是公共引言，其后每段与输入清单一一对应。
function pluginSections(manifests) {
  if (!manifests.length) return [];
  const blocks = manifests.map(manifest => {
    const toolList = manifest.layer1.tools.map(name => `\`${name}\``).join("、");
    const triggerLine =
      manifest.layer1.triggerScenarios && manifest.layer1.triggerScenarios.length > 0
        ? `- **强制触发场景**：${manifest.layer1.triggerScenarios.join("、")}。`
        : null;
    return [
      `### ${manifest.layer1.title}`,
      "",
      ...(triggerLine ? [triggerLine] : []),
      `- **覆盖范围**：${manifest.layer1.coverage}`,
      `- **资产位置**：${manifest.layer1.assetLocation}`,
      `- **独立启动入口（强制）**：涉及上述场景或本插件覆盖领域，且当前上下文尚无本插件有效 bootstrap（首次进入或上下文压缩后）时，**必须先调用** \`${manifest.layer1.bootstrapTool}\`；会话内有效时复用，不重复读取。`,
      `- **MCP 工具（${manifest.layer1.tools.length}）**：${toolList}`,
      ...(manifest.cli ? [`- **CLI** \`${manifest.cli.executable} --help\``] : []),
    ].join("\n");
  });
  const intro = [
    "## 已挂载能力插件（独立四层，涉及对应领域强制读 bootstrap）",
    "",
    "下列插件由当前内核启用并挂载。**强制规则**：只要任务涉及任一插件的触发场景或覆盖领域，且当前上下文尚无该插件有效 bootstrap（首次进入该领域或上下文压缩后丢失），在开始检索、阅读、分析或落盘前**必须先调用对应插件的独立 bootstrap**；会话内已读且有效时复用。过程证据归当前 Run，长期资产归对应插件目录。",

  ].join("\n");
  return [intro, ...blocks];
}

module.exports = { pluginSections };
