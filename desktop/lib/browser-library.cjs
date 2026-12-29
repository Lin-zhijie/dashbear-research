const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { sanitizeURL, cleanText } = require("./browser-url.cjs");

const collections = ["bookmarks", "history", "excerpts", "passwords"];
const maxBytes = 8 * 1024 * 1024;
const historyLimit = 500;
const fillWorld = 1073; // Separate from page scripts (0) and Electron preload (999).
const unavailable = "系统密钥存储不可用，无法安全保存或填充密码。";
const invalidForm = "请在对应 HTTPS 站点打开唯一可见、同源 POST 提交的登录表单。";

function httpsOrigin(input) {
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
  } catch {}
  throw new Error("密码仅支持 HTTPS 站点。");
}

function page(input, previous) {
  const url = sanitizeURL(input.url);
  if (!url) throw new Error("请输入有效的 HTTP 或 HTTPS 地址。");
  const title = typeof input.title === "string" ? cleanText(input.title.slice(0, 8192)).slice(0, 512) : "";
  return { id: previous?.id ?? randomUUID(), createdAt: previous?.createdAt ?? Date.now(), url, title: title || url };
}

function metadata({ id, createdAt, origin, username }) {
  return { id, createdAt, origin, username };
}

async function read(file, collection) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error();
    const items = JSON.parse(await fs.readFile(file, "utf8"));
    // Project known fields explicitly, even for local data. Corrupt files stay untouched.
    return items.map((item) => {
      if (typeof item.id !== "string" || !Number.isSafeInteger(item.createdAt)) throw new Error();
      if (collection === "passwords") {
        if (httpsOrigin(item.origin) !== item.origin || typeof item.username !== "string" ||
            typeof item.encrypted !== "string") throw new Error();
        return { ...metadata(item), encrypted: item.encrypted };
      }
      if (typeof item.url !== "string" || typeof item.title !== "string") throw new Error();
      const { id, createdAt, url, title } = item;
      if (collection !== "excerpts") return { id, createdAt, url, title };
      if (typeof item.text !== "string") throw new Error();
      return { id, createdAt, url, title, text: item.text };
    });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error("无法读取本机浏览器资料，原文件未改动。");
  }
}

async function write(file, items) {
  const data = JSON.stringify(items);
  if (Buffer.byteLength(data) > maxBytes) throw new Error("本机浏览器资料已满，请先删除部分记录。");
  const temporary = file + "." + randomUUID() + ".tmp";
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function available(storage) {
  try {
    if (!await storage.isAsyncEncryptionAvailable()) return false;
    if (process.platform === "linux" || storage.getSelectedStorageBackend) {
      return ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(storage.getSelectedStorageBackend());
    }
    return ["win32", "darwin"].includes(process.platform);
  } catch {
    return false;
  }
}

async function protect(storage, topic, input, old) {
  const origin = httpsOrigin(input.origin);
  const username = typeof input.username === "string" ? input.username.trim() : "";
  if (!username || username.length > 512 || typeof input.password !== "string" ||
      !input.password || input.password.length > 4096) throw new Error("请填写有效的账号和密码。");
  if (!await available(storage)) throw new Error(unavailable);
  const entry = { id: old?.id ?? randomUUID(), createdAt: old?.createdAt ?? Date.now(), origin, username };
  try {
    // Also bind the ciphertext to its topic and displayed metadata. Editing the JSON cannot retarget a fill.
    const payload = JSON.stringify({ topic, ...entry, password: input.password });
    const bytes = await storage.encryptStringAsync(payload);
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.includes(Buffer.from(payload))) throw new Error();
    return { ...entry, encrypted: bytes.toString("base64") };
  } catch {
    throw new Error(unavailable);
  }
}

// Runs exclusively in an isolated world in the guest main frame. No credential is sent in this pass.
function prepareFill(origin, nonce) {
  function target() {
    if (window !== window.top || !window.isSecureContext || window.origin !== origin ||
        location.protocol !== "https:" || location.origin !== origin || document.visibilityState !== "visible") return;
    function visible(field) {
      if (field.readOnly || field.matches(":disabled") || field.closest("[inert],[hidden]") ||
          !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const rect = field.getBoundingClientRect();
      return rect.width >= 12 && rect.height >= 8 &&
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === field;
    }
    const inputs = Array.from(document.querySelectorAll("input"));
    const passwords = inputs.filter((field) => field.type === "password" && visible(field));
    const password = passwords[0];
    const form = password?.form;
    if (passwords.length !== 1 || !form || password.autocomplete.includes("new-password")) return;
    const destination = new URL(form.action, document.baseURI);
    if (form.method !== "post" || destination.protocol !== "https:" || destination.origin !== origin ||
        destination.username || destination.password ||
        document.querySelector("[formaction],[formmethod]")) return;
    const users = inputs.filter((field) => field.form === form && ["email", "text", "tel"].includes(field.type) &&
      !field.autocomplete.includes("one-time-code") && visible(field));
    if (users.length > 1) return;
    return { password, user: users[0], form };
  }
  const initial = target();
  if (!initial) return false;
  const address = location.href;
  window[Symbol.for("dashbear.fill")] = (key, username, password) => {
    if (key !== nonce || location.href !== address) return false;
    delete window[Symbol.for("dashbear.fill")];
    const fields = target();
    if (!fields || fields.form !== initial.form || fields.password !== initial.password || fields.user !== initial.user) return false;
    // Finish both native writes before page event handlers can change field types or replace the form.
    if (fields.user) fields.user.value = username;
    fields.password.value = password;
    fields.user?.dispatchEvent(new Event("input", { bubbles: true }));
    fields.password.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  return true;
}

function capture(guest) {
  if (!guest || guest.isDestroyed() || guest.isLoadingMainFrame()) throw new Error(invalidForm);
  const frame = guest.mainFrame;
  const url = guest.getURL();
  const origin = httpsOrigin(url);
  return {
    origin,
    async execute(code) {
      if (guest.isDestroyed() || guest.isLoadingMainFrame() || guest.getURL() !== url ||
          guest.mainFrame !== frame || frame.detached || frame.origin !== origin) throw new Error();
      const result = await guest.executeJavaScriptInIsolatedWorld(fillWorld, [{ code }], false);
      if (result !== true) throw new Error();
    },
  };
}

async function fill(storage, topic, entry, target) {
  if (target.origin !== entry.origin) throw new Error(invalidForm);
  if (!await available(storage)) throw new Error(unavailable);
  try {
    const nonce = randomUUID();
    await target.execute(`(${prepareFill})(${JSON.stringify(entry.origin)}, "${nonce}")`);
    const { result } = await storage.decryptStringAsync(Buffer.from(entry.encrypted, "base64"));
    const secret = JSON.parse(result);
    if (secret.topic !== topic || secret.id !== entry.id || secret.origin !== entry.origin ||
        secret.username !== entry.username || secret.createdAt !== entry.createdAt ||
        typeof secret.password !== "string" || !secret.password) throw new Error();
    const args = [nonce, secret.username, secret.password].map((s) => JSON.stringify(s)).join(",");
    await target.execute(`window[Symbol.for("dashbear.fill")]?.(${args})`);
  } catch {
    // Never forward guest errors or script source (which can contain the credential) over IPC.
    throw new Error("无法安全填充。请检查系统密钥、当前页面和同源 POST 登录表单。");
  }
}

function createBrowserLibrary({ dir, safeStorage }) {
  // A single writer per topic. Keep auto-recorded visits independent of large excerpt and password files.
  const pending = new Map();
  async function run(topicId, operation) {
    if (typeof topicId !== "string" || !topicId.trim()) throw new Error("缺少课题标识。");
    const topic = createHash("sha256").update(topicId).digest("hex");
    const file = (name) => path.join(dir, topic + "." + name + ".json");
    const next = (pending.get(topic) ?? Promise.resolve()).then(() => operation(topic, file));
    const settled = next.catch(() => {});
    pending.set(topic, settled);
    try {
      return await next;
    } finally {
      if (pending.get(topic) === settled) pending.delete(topic);
    }
  }

  function visit(topicId, input) {
    return run(topicId, async (_, file) => {
      if (!sanitizeURL(input.url)) return;
      const history = await read(file("history"), "history");
      const item = page(input);
      if (history[0]?.url === item.url) item.id = history.shift().id;
      history.unshift(item);
      await write(file("history"), history.slice(0, historyLimit));
    });
  }

  function snapshot(topicId) {
    return run(topicId, async (_, file) => {
      const [bookmarks, history, excerpts, passwords] = await Promise.all(collections.map((name) => read(file(name), name)));
      return { bookmarks, history, excerpts, passwords: passwords.map(metadata), passwordsAvailable: await available(safeStorage) };
    });
  }

  async function change(topicId, action, guest) {
    if (typeof action?.kind !== "string") throw new Error("无效的浏览器操作。");
    const target = action.kind === "fill" ? capture(guest) : null;
    return run(topicId, async (topic, file) => {
      const name = action.kind === "remove" ? action.collection : ({
        bookmark: "bookmarks", excerpt: "excerpts", clearHistory: "history", password: "passwords", fill: "passwords",
      })[action.kind];
      if (!collections.includes(name)) throw new Error("无效的浏览器操作。");
      const items = await read(file(name), name);
      const index = items.findIndex((item) => item.id === action.id);
      if (index < 0 && (action.id !== undefined || action.kind === "remove" || target)) throw new Error("记录已不存在。");
      if (target) return fill(safeStorage, topic, items[index], target);
      if (action.kind === "remove") items.splice(index, 1);
      else if (action.kind === "clearHistory") items.length = 0;
      else if (action.kind === "excerpt") {
        if (typeof action.text !== "string" || !action.text.trim() || action.text.length > 32000) {
          throw new Error("请选择 1 到 32000 个字符。");
        }
        const text = cleanText(action.text);
        if (!text) throw new Error("未找到可保存的摘录。");
        items.unshift({ ...page(action), text });
      } else {
        const item = action.kind === "password"
          ? await protect(safeStorage, topic, action, items[index])
          : page(action, items[index]);
        if (index < 0) items.unshift(item);
        else items[index] = item;
      }
      await write(file(name), items);
    });
  }
  return { visit, snapshot, change };
}

module.exports = { createBrowserLibrary };
