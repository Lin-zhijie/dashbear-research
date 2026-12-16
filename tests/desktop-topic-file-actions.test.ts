import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

const { topicFileAction } = createRequire(import.meta.url)("../desktop/lib/topic-file-actions.cjs");
const name = "中文 + 空格 #1/样例 #1, 结果.pptx";
let dir: string;
let root: string;
let target: string;
const options = () => ({
  platform: "win32",
  shell: { openPath: vi.fn().mockResolvedValue(""), showItemInFolder: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
  start: vi.fn().mockResolvedValue(undefined),
});

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "db-actions-"));
  root = path.join(dir, "workspace");
  await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await fs.writeFile(path.join(root, name), new Uint8Array([0, 1, 2]));
  target = await fs.realpath(path.join(root, name));
});
afterEach(async () => { await fs.rm(dir, { force: true, recursive: true }); });

it("selects the exact file in Explorer and opens directories directly", async () => {
  const opts = options();
  await topicFileAction(root, name, "reveal", opts);
  expect(opts.start).toHaveBeenCalledWith(expect.stringMatching(/explorer\.exe$/i), ["/select,", path.join(root, name)]);
  expect(opts.shell.openPath).not.toHaveBeenCalled();
  await topicFileAction(root, ".", "reveal", opts);
  expect(opts.shell.openPath).toHaveBeenCalledWith(await fs.realpath(root));
  opts.start.mockRejectedValueOnce(Error("unavailable"));
  await topicFileAction(root, name, "reveal", opts);
  expect(opts.shell.showItemInFolder).toHaveBeenCalledWith(path.join(root, name));
});

it("keeps the system default and the Windows application picker separate", async () => {
  const opts = options();
  await topicFileAction(root, name, "default", opts);
  expect(opts.shell.openPath).toHaveBeenCalledWith(target);
  expect(opts.start).not.toHaveBeenCalled();
  await topicFileAction(root, name, "choose", opts);
  expect(opts.start).toHaveBeenCalledWith(expect.stringMatching(/OpenWith\.exe$/i), [target]);
  expect(opts.shell.openPath).toHaveBeenCalledTimes(1);
  opts.shell.openPath.mockResolvedValueOnce("unassociated");
  await expect(topicFileAction(root, name, "default", opts)).rejects.toThrow("选择其他应用");
});

it("checks the file again at action time and rejects outside or missing files", async () => {
  const opts = options();
  await fs.mkdir(path.join(dir, "outside"));
  await fs.symlink(path.join(dir, "outside"), path.join(root, "linked"), "junction");
  await fs.rename(target, path.join(dir, "outside", "moved.pptx"));
  for (const file of [name, "../outside/moved.pptx", "linked/moved.pptx", target]) {
    for (const action of ["reveal", "default", "choose"]) {
      await expect(topicFileAction(root, file, action, opts)).rejects.toThrow();
    }
  }
  await expect(topicFileAction(root, ".", "default", opts)).rejects.toThrow();
  expect(opts.start).not.toHaveBeenCalled();
  expect(opts.shell.openPath).not.toHaveBeenCalled();
});

it("does nothing when choosing another application or opening a program is cancelled", async () => {
  const opts = { ...options(), platform: "linux" };
  opts.dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  await topicFileAction(root, name, "choose", opts);
  await fs.writeFile(path.join(root, "sample.exe"), "");
  opts.dialog.showMessageBox.mockResolvedValue({ response: 0 });
  await topicFileAction(root, "sample.exe", "default", opts);
  expect(opts.start).not.toHaveBeenCalled();
  expect(opts.shell.openPath).not.toHaveBeenCalled();
});
