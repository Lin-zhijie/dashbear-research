const path = require("node:path");
const { spawn } = require("node:child_process");
const { resolveWorkspacePath } = require("./run-documents.cjs");

// Invoke a system application with literal arguments, never a command string.
function launch(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { shell: false, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

async function topicFileAction(root, relativePath, action, { shell, dialog, window,
  platform = process.platform, start = launch }) {
  const file = await resolveWorkspacePath(root, relativePath);
  if (!file.exists) throw Error("文件或目录已不存在，请刷新文件列表。");
  const win = process.env.SystemRoot || "C:\\Windows";
  if (action === "reveal") {
    if (file.isDirectory) {
      const error = await shell.openPath(file.absolutePath);
      if (error) throw Error("无法打开文件夹。" + error);
      return;
    }
    // Select the visible directory entry, including an in-workspace link.
    const location = file.logicalPath;
    if (platform === "win32") {
      try {
        await start(path.join(win, "explorer.exe"), ["/select,", location]);
        return;
      } catch { /* Some managed desktops have a different shell. */ }
    }
    shell.showItemInFolder(location);
    return;
  }
  if (!file.isFile || !["default", "choose"].includes(action)) throw Error("请选择要打开的文件。");
  const target = file.absolutePath;
  if (action === "default") {
    if (/\.(exe|com|scr|bat|cmd|msi|ps1|vbs|js|hta|lnk|url|desktop|sh)$/i.test(target)) {
      const { response } = await dialog.showMessageBox(window, {
        type: "question", buttons: ["取消", "打开"], defaultId: 0, cancelId: 0,
        message: "此文件可能会运行程序，确定打开吗？", detail: target,
      });
      if (response !== 1) return;
    }
    const error = await shell.openPath(target);
    if (error) throw Error("默认应用无法打开此文件，请从「打开方式」选择其他应用。" + error);
    return;
  }
  if (platform === "win32") {
    try {
      await start(path.join(win, "System32", "OpenWith.exe"), [target]);
      return;
    } catch { /* Fall back to the system file picker below. */ }
  }
  const mac = platform === "darwin";
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: "选择打开此文件的应用", properties: ["openFile"],
    defaultPath: mac ? "/Applications" : platform === "win32" ? process.env.ProgramFiles : "/usr/bin",
    ...(mac || platform === "win32" ? { filters: [{ name: "应用程序", extensions: [mac ? "app" : "exe"] }] } : {}),
  });
  if (canceled || !filePaths.length) return;
  if (mac) await start("/usr/bin/open", ["-a", filePaths[0], target]);
  else await start(filePaths[0], [target]);
}

module.exports = { topicFileAction };
