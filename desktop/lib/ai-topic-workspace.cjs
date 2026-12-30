const fs = require("node:fs/promises");
const path = require("node:path");

function checkDevRoot(base, target) {
  if (!base) return;
  const rel = path.relative(base, target);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw Error("开发模式只允许在测试课题目录下新建子目录：" + base);
  }
}

// 仅由创建工具调用。内核登记需要已存在的目录，选择、预览和暂存会话都不在这里落盘。
async function registerAiWorkspace(input, devBase, register) {
  const target = path.resolve(input.workspaceRoot);
  const create = input.createDirectory === true;
  const source = create ? path.dirname(target) : target;
  const realSource = await fs.realpath(source);
  if (input.selectedFolder && path.relative(input.selectedFolder, realSource)) {
    throw Error("所选文件夹已经改变，请重新选择");
  }
  const root = create ? path.join(realSource, path.basename(target)) : realSource;
  checkDevRoot(devBase, target);
  checkDevRoot(devBase, root);
  if (create) {
    try {
      await fs.mkdir(root);
    } catch (error) {
      if (error.code === "EEXIST") throw Error("该名称已被占用，请换一个新文件夹名：" + path.basename(root));
      throw error;
    }
  }

  let result;
  try {
    result = await register(root);
  } catch (error) {
    // 绝不递归清理。登记可能已经写入认证，或有其他人同时写入了资料。
    if (create) await fs.rmdir(root).catch(() => {});
    throw error;
  }

  let createdReadme = false;
  if (input.initReadme !== false && !result.reused) {
    const defaultBody = `# ${input.title || path.basename(root)}\n\n${input.goal ? input.goal + "\n" : ""}`;
    const body = typeof input.readmeContent === "string" && input.readmeContent.trim()
      ? input.readmeContent.slice(0, 32000)
      : defaultBody;
    try {
      await fs.writeFile(path.join(root, "README.md"), body, { encoding: "utf8", flag: "wx" });
      createdReadme = true;
    } catch (error) {
      // 登记已经成功，不能因可选说明文件写入失败而重建一个课题。
      if (error.code !== "EEXIST") console.warn("课题已登记，无法写入初始 README.md", error);
    }
  }
  return { ...result, createdDirectory: create, createdReadme };
}

module.exports = { registerAiWorkspace };
