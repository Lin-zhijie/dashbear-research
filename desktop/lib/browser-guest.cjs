const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { sanitizeURL } = require("./browser-url.cjs");

const prefix = "about:blank#";
const shortcuts = new Map([
  ["t", "new"], ["w", "close"], ["l", "address"], ["d", "bookmark"], ["f", "find"],
]);

function leaseId(src) {
  return typeof src === "string" && src.startsWith(prefix) ? src.slice(prefix.length) : "";
}

function partitionFor(topicId) {
  if (typeof topicId !== "string" || !topicId.trim() || topicId.length > 512) throw new Error("缺少有效课题 ID");
  return "persist:dashbear-browser-" + createHash("sha256").update(topicId).digest("hex");
}

function suggestedName(filename) {
  const name = path.win32.basename(filename).normalize("NFKC")
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "_").replace(/^[.\s]+|[.\s]+$/g, "");
  if (!name || Buffer.byteLength(name) > 220 || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\s*\.|$)/i.test(name)) return "download";
  return /\.(?:exe|msi|com|cmd|bat|scr|pif|lnk|url|scf|reg|ps1|vbs|js|hta|desktop|command|sh)$/i.test(name)
    ? name + ".download" : name;
}

function configureSession(ses, allowed, download) {
  ses.setPermissionRequestHandler((_guest, _permission, reply) => reply(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, reply) => reply({}));
  ses.on("will-download", download);
  ses.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
    const main = resourceType === "mainFrame";
    const internal = /^about:blank(?:#|$)/.test(url) || (!main && /^(?:blob:|data:|about:srcdoc$)/.test(url));
    reply({ cancel: !internal && !allowed(url, !main) });
  });
}

function installInput(win, guest, send, allowed, { Menu, clipboard }) {
  const page = () => ({ url: sanitizeURL(guest.getURL()), title: guest.getTitle().slice(0, 512) });
  guest.ipc.on("browser:dirty", event => {
    if (event.senderFrame === guest.mainFrame) send("dirty");
  });
  guest.ipc.on("browser:selection", (event, text) => {
    if (event.senderFrame !== guest.mainFrame || typeof text !== "string" || !allowed(guest.getURL())) return;
    send("selection", { ...page(), text: text.slice(0, 16001) });
  });

  guest.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !(input.control || input.meta) || input.alt || input.shift || input.isComposing) return;
    const action = shortcuts.get(input.key.toLowerCase());
    if (!action) return;
    event.preventDefault();
    if (!input.isAutoRepeat) send(action);
  });

  guest.on("context-menu", (event, params) => {
    event.preventDefault();
    const menu = [];
    const original = guest.getURL();
    const source = page();
    if (!params.isEditable && params.formControlType === "none" && allowed(source.url)) {
      const text = params.selectionText.trim().slice(0, 16001);
      if (text) {
        menu.push(
          { label: "询问课题 Bot", click: () => send("ask", { ...source, text }) },
          { label: "摘录原文", click: () => send("excerpt", { ...source, text }) },
          { type: "separator" },
        );
      }
    }
    const link = params.linkURL;
    if (link && allowed(link)) {
      menu.push(
        { label: "在新标签页打开链接", click: () => send("open", { url: link }) },
        { label: "复制干净链接", enabled: !!sanitizeURL(link), click: () => clipboard.writeText(sanitizeURL(link)) },
        { type: "separator" },
      );
    }
    const edit = (label, method, enabled) => ({
      label, enabled, click: () => {
        if (!guest.isDestroyed() && guest.getURL() === original) guest[method]();
      },
    });
    const flags = params.editFlags;
    if (params.isEditable) menu.push(edit("剪切", "cut", flags.canCut));
    menu.push(edit("复制", "copy", flags.canCopy));
    if (params.isEditable) menu.push(edit("粘贴", "paste", flags.canPaste));
    menu.push(edit("全选", "selectAll", flags.canSelectAll));
    Menu.buildFromTemplate(menu).popup({ window: win });
  });
}

function createBrowserGuests({ getKernelUrl, onVisit, getVisitedUrls = () => [], electron = require("electron") }) {
  const owners = new WeakMap();
  const configured = new WeakSet();
  const leases = new Map();

  function allowed(value, socket = false) {
    try {
      const url = new URL(value);
      if (url.username || url.password) return false;
      if (!["http:", "https:"].includes(url.protocol) && !(socket && ["ws:", "wss:"].includes(url.protocol))) return false;
      const kernel = new URL(getKernelUrl());
      // Reserve the kernel's custom port even behind DNS aliases. Other local dev ports stay usable.
      const port = address => address.port || (["https:", "wss:"].includes(address.protocol) ? "443" : "80");
      if (port(kernel) !== port(url)) return true;
      const hostname = url.hostname.replace(/\.$/, "");
      return !kernel.port && hostname !== kernel.hostname.replace(/\.$/, "") &&
        !/(^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[::/.test(hostname);
    } catch {
      return false;
    }
  }

  let nextDownload = 0;
  function download(event, item, guest) {
    const entry = guest && Array.from(leases.values()).find(record => record.guest === guest);
    const win = entry && owners.get(entry.owner);
    if (!win || entry.owner.isDestroyed() || guest.isDestroyed() || Date.now() < nextDownload ||
        !item.hasUserGesture() || !allowed(item.getInitiatorOrigin()) || !allowed(item.getURL()) ||
        !item.getURLChain().every(url => allowed(url))) {
      event.preventDefault();
      return;
    }
    // DownloadItem accepts a path only during will-download. Cancel by default,
    // including dismissal, a closed tab, and another request during the dialog.
    nextDownload = Infinity;
    try {
      const chosen = electron.dialog.showSaveDialogSync(win, {
        title: "另存为 · " + new URL(item.getURL()).host,
        defaultPath: suggestedName(item.getFilename()),
        properties: ["showOverwriteConfirmation", "dontAddToRecent"],
      });
      if (chosen && leases.has(entry.lease) && !guest.isDestroyed() && !entry.owner.isDestroyed()) item.setSavePath(chosen);
      else event.preventDefault();
    } catch {
      event.preventDefault();
    } finally {
      nextDownload = Date.now() + 1000;
    }
  }

  function storage(owner, topicId) {
    if (!owners.has(owner) || owner.isDestroyed()) throw new Error("无效的浏览器宿主窗口");
    const partition = partitionFor(topicId);
    const ses = electron.session.fromPartition(partition);
    if (!configured.has(ses)) {
      configureSession(ses, allowed, download);
      configured.add(ses);
    }
    return { partition, ses };
  }

  function acquire(owner, topicId) {
    const { partition, ses } = storage(owner, topicId);
    const lease = randomUUID();
    leases.set(lease, { lease, owner, topicId, partition, ses, attached: false });
    return { lease, partition };
  }

  function resolve(owner, topicId, lease) {
    const entry = leases.get(lease);
    if (!entry?.guest || entry.owner !== owner || entry.topicId !== topicId ||
        owner.isDestroyed() || entry.guest.isDestroyed()) throw new Error("网页标签已失效或不属于当前课题");
    return entry.guest;
  }

  function release(owner, lease) {
    const entry = leases.get(lease);
    if (!entry) return;
    if (entry.owner !== owner) throw new Error("网页标签不属于当前窗口");
    leases.delete(lease);
    if (entry.guest && !entry.guest.isDestroyed()) entry.guest.close({ waitForBeforeUnload: false });
  }

  function bind(win) {
    const owner = win.webContents;
    if (owners.has(owner)) return;
    owners.set(owner, win);
    owner.on("will-attach-webview", (event, prefs, params) => {
      const entry = leases.get(leaseId(params.src));
      if (!entry || entry.owner !== owner || entry.attached || params.partition !== entry.partition) {
        event.preventDefault();
        return;
      }
      entry.attached = true;
      // Never inherit a renderer-supplied preload, arbitrary webpreferences or the host bridge.
      for (const key of Object.keys(prefs)) delete prefs[key];
      Object.assign(prefs, {
        partition: entry.partition, preload: path.join(__dirname, "browser-selection.cjs"),
        sandbox: true, contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        plugins: false, webviewTag: false, devTools: false, disableDialogs: true, navigateOnDragDrop: false,
        disablePopups: false, // Dispatch to setWindowOpenHandler below, which always denies native windows.
      });
      params.httpreferrer = "";
      params.useragent = "";
    });

    owner.on("did-attach-webview", (_event, guest) => {
      let activeLease;
      function send(type, details) {
        if (leases.get(activeLease)?.guest === guest && !owner.isDestroyed() && !guest.isDestroyed()) {
          owner.send("browser:event", { lease: activeLease, type, ...details });
        }
      }
      let nextPopup = 0;
      guest.setWindowOpenHandler(({ url, postBody }) => {
        if (activeLease && !postBody && Date.now() >= nextPopup && allowed(url)) {
          nextPopup = Date.now() + 500;
          send("open", { url });
        }
        return { action: "deny" };
      });
      const guard = event => {
        if (event.isMainFrame && !allowed(event.url)) event.preventDefault();
      };
      guest.on("will-frame-navigate", guard);
      guest.on("will-redirect", guard);
      guest.on("will-attach-webview", event => event.preventDefault());
      guest.on("login", (event, _details, _auth, reply) => { event.preventDefault(); reply(); });
      guest.on("select-client-certificate", (event, _url, _certs, reply) => { event.preventDefault(); reply(); });

      // Concurrent tabs in one partition may reach dom-ready in any order.
      guest.once("dom-ready", () => {
        const lease = leaseId(guest.getURL());
        const entry = leases.get(lease);
        if (!entry?.attached || entry.guest || entry.owner !== owner || guest.hostWebContents !== owner || guest.session !== entry.ses) {
          guest.close({ waitForBeforeUnload: false });
          return;
        }
        entry.guest = guest;
        activeLease = lease;
        guest.once("destroyed", () => leases.delete(lease));
        installInput(win, guest, send, allowed, electron);
        const visit = () => {
          const url = guest.getURL();
          if (leases.has(lease) && allowed(url)) onVisit(entry.topicId, { url, title: guest.getTitle().slice(0, 512) });
        };
        guest.on("did-finish-load", visit);
        guest.on("did-navigate-in-page", (_event, _url, main) => { if (main) visit(); });
      });
    });
    const releaseAll = () => {
      for (const [id, entry] of leases) if (entry.owner === owner) release(owner, id);
    };
    owner.on("did-start-navigation", event => { if (event.isMainFrame && !event.isSameDocument) releaseAll(); });
    owner.on("render-process-gone", releaseAll);
    owner.once("destroyed", releaseAll);
  }

  async function clear(owner, topicId, origin) {
    const { ses } = storage(owner, topicId);
    if (origin === undefined) {
      await ses.clearData();
      await ses.clearAuthCache();
    } else {
      if (typeof origin !== "string" || !allowed(origin) || new URL(origin).origin !== origin) throw new Error("无效的网站地址");
      // Chromium clears cookies for the registrable domain, storage for the given origin.
      await ses.clearData({ origins: [origin], originMatchingMode: "origin-in-all-contexts" });
    }
  }

  async function sites(owner, topicId) {
    const { ses } = storage(owner, topicId);
    // Cookies have a domain but no origin. Prefer current and visited origins,
    // so clearing localhost also covers its real protocol and development port.
    const origins = new Map();
    const remember = url => {
      if (!allowed(url)) return;
      const { hostname, origin } = new URL(url);
      if (!origins.has(hostname)) origins.set(hostname, new Set());
      origins.get(hostname).add(origin);
    };
    for (const entry of leases.values()) {
      if (entry.ses === ses && entry.guest && !entry.guest.isDestroyed()) remember(entry.guest.getURL());
    }
    for (const url of await getVisitedUrls(topicId)) remember(url);
    const domainCounts = new Map();
    for (const { domain } of await ses.cookies.get({})) {
      if (domain) domainCounts.set(domain, (domainCounts.get(domain) || 0) + 1);
    }
    const totals = new Map();
    for (const [domain, count] of domainCounts) {
      const host = domain.replace(/^\./, "");
      const matches = new Set(origins.get(host));
      if (domain.startsWith(".")) {
        for (const [name, group] of origins) {
          if (name.endsWith(domain)) for (const origin of group) matches.add(origin);
        }
      }
      if (!matches.size) matches.add("https://" + host);
      for (const origin of matches) {
        if (allowed(origin)) totals.set(origin, (totals.get(origin) || 0) + count);
      }
    }
    return Array.from(totals, ([origin, cookies]) => ({ origin, cookies }));
  }

  return { acquire, release, bind, resolve, clear, sites };
}

module.exports = { createBrowserGuests };
