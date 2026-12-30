// 系统任务栏数字角标（类似 Codex / ChatGPT）：
// 1. 直接消费主进程聊天事件流（listTopicActivity 快照 + updated 增量 + offline），不依赖渲染层额外回传；
// 2. 与 topic-activity.ts 保持同一客观口径：统计待确认、待决策、非派工未读完成与主聊天未读出错；
// 3. 零外部依赖生成多倍率抗锯齿 PNG，Windows 下通过 BrowserWindow.setOverlayIcon 显示，macOS/Linux 同步 app.setBadgeCount。

const zlib = require("node:zlib");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

// 角度采用屏幕坐标系（0 为右侧，顺时针递增，90° 为正下方，-90°/270° 为正上方）。
function arcDist(px, py, cx, cy, rx, ry, startDeg, endDeg) {
  const steps = 20;
  const a0 = (startDeg * Math.PI) / 180;
  const a1 = (endDeg * Math.PI) / 180;
  let best = Infinity;
  let prevX = cx + rx * Math.cos(a0);
  let prevY = cy + ry * Math.sin(a0);
  for (let i = 1; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    const x = cx + rx * Math.cos(a);
    const y = cy + ry * Math.sin(a);
    const d = segDist(px, py, prevX, prevY, x, y);
    if (d < best) best = d;
    prevX = x;
    prevY = y;
  }
  return best;
}

// 现代无衬线几何数字路径（归一化 [0, 1] x [0, 1] 字框）。
const GLYPHS = {
  "0": [["arc", 0.5, 0.5, 0.33, 0.44, 0, 360]],
  "1": [
    ["seg", 0.27, 0.24, 0.54, 0.06],
    ["seg", 0.54, 0.06, 0.54, 0.94],
    ["seg", 0.26, 0.94, 0.8, 0.94],
  ],
  "2": [
    ["arc", 0.5, 0.3, 0.32, 0.24, 200, 392],
    ["seg", 0.77, 0.43, 0.17, 0.94],
    ["seg", 0.17, 0.94, 0.84, 0.94],
  ],
  "3": [
    ["arc", 0.48, 0.28, 0.32, 0.22, -145, 90],
    ["arc", 0.48, 0.71, 0.34, 0.23, -90, 150],
  ],
  "4": [
    ["seg", 0.67, 0.06, 0.14, 0.68],
    ["seg", 0.14, 0.68, 0.88, 0.68],
    ["seg", 0.67, 0.06, 0.67, 0.94],
  ],
  "5": [
    ["seg", 0.79, 0.06, 0.23, 0.06],
    ["seg", 0.23, 0.06, 0.2, 0.46],
    ["arc", 0.49, 0.68, 0.33, 0.26, -135, 155],
  ],
  "6": [
    ["arc", 0.55, 0.48, 0.37, 0.42, 180, 305],
    ["arc", 0.5, 0.69, 0.32, 0.25, 0, 360],
  ],
  "7": [
    ["seg", 0.17, 0.06, 0.84, 0.06],
    ["seg", 0.84, 0.06, 0.39, 0.94],
  ],
  "8": [
    ["arc", 0.5, 0.28, 0.28, 0.22, 0, 360],
    ["arc", 0.5, 0.71, 0.33, 0.23, 0, 360],
  ],
  "9": [
    ["arc", 0.5, 0.31, 0.32, 0.25, 0, 360],
    ["arc", 0.45, 0.52, 0.37, 0.42, 0, 125],
  ],
  "+": [
    ["seg", 0.14, 0.52, 0.86, 0.52],
    ["seg", 0.5, 0.2, 0.5, 0.84],
  ],
};

function glyphDist(ch, gx, gy, scaleX, scaleY) {
  const cmds = GLYPHS[ch];
  if (!cmds) return Infinity;
  let best = Infinity;
  for (const cmd of cmds) {
    let d;
    if (cmd[0] === "seg") {
      d = segDist(gx * scaleX, gy * scaleY, cmd[1] * scaleX, cmd[2] * scaleY, cmd[3] * scaleX, cmd[4] * scaleY);
    } else {
      d = arcDist(
        gx * scaleX,
        gy * scaleY,
        cmd[1] * scaleX,
        cmd[2] * scaleY,
        cmd[3] * scaleX,
        cmd[4] * scaleY,
        cmd[5],
        cmd[6],
      );
    }
    if (d < best) best = d;
  }
  return best;
}

function formatBadgeLabel(count) {
  const n = Math.floor(Number(count) || 0);
  if (n <= 0) return "";
  if (n > 99) return "99+";
  return String(n);
}

/** 生成 Codex 风格深色圆形数字角标 PNG（4x4 超采样抗锯齿）。 */
function renderBadgePng(label, size = 32) {
  const text = String(label || "").trim();
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.475;
  const rimWidth = Math.max(0.9, size * 0.045);
  const innerR = outerR - rimWidth;

  // 按字数自适应排版，保证 1 位、2 位与 99+ 均居中清晰且保留舒适呼吸边。
  const len = text.length;
  const glyphW = len <= 1 ? size * 0.4 : len === 2 ? size * 0.31 : size * 0.225;
  const glyphH = len <= 1 ? size * 0.52 : len === 2 ? size * 0.44 : size * 0.36;
  const gap = len <= 1 ? 0 : len === 2 ? size * 0.045 : size * 0.025;
  const strokeR = len <= 1 ? size * 0.052 : len === 2 ? size * 0.043 : size * 0.035;
  const totalW = len * glyphW + Math.max(0, len - 1) * gap;
  const startX = cx - totalW / 2;
  const startY = cy - glyphH / 2;

  // 背景深炭灰（#1d1f24）+ 细微亮边（兼容浅色与深色 Windows 任务栏）。
  const bgR = 29, bgG = 31, bgB = 36;
  const rimR = 255, rimG = 255, rimB = 255, rimMix = 0.24;
  const fgR = 255, fgG = 255, fgB = 255;

  const samples = 4;
  const invSamples = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0, accG = 0, accB = 0, accA = 0;
      for (let sy = 0; sy < samples; sy++) {
        const py = y + (sy + 0.5) / samples;
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          const dist = Math.hypot(px - cx, py - cy);
          if (dist > outerR) continue;

          let r = bgR, g = bgG, b = bgB;
          if (dist > innerR) {
            r = bgR * (1 - rimMix) + rimR * rimMix;
            g = bgG * (1 - rimMix) + rimG * rimMix;
            b = bgB * (1 - rimMix) + rimB * rimMix;
          }

          if (len > 0) {
            let minD = Infinity;
            for (let i = 0; i < len; i++) {
              const gx = (px - (startX + i * (glyphW + gap))) / glyphW;
              const gy = (py - startY) / glyphH;
              if (gx < -0.35 || gx > 1.35 || gy < -0.35 || gy > 1.35) continue;
              const d = glyphDist(text[i], gx, gy, glyphW, glyphH);
              if (d < minD) minD = d;
            }
            if (minD <= strokeR) {
              r = fgR;
              g = fgG;
              b = fgB;
            }
          }

          accR += r;
          accG += g;
          accB += b;
          accA += 255;
        }
      }

      const idx = (y * size + x) * 4;
      if (accA > 0) {
        const alpha = accA * invSamples;
        const norm = 255 / accA;
        rgba[idx] = Math.round(accR * norm);
        rgba[idx + 1] = Math.round(accG * norm);
        rgba[idx + 2] = Math.round(accB * norm);
        rgba[idx + 3] = Math.round(alpha);
      }
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

function isDispatchedWorker(row) {
  return row.role === "subchat" && !row.residentPage && Boolean(row.reportToParent || row.assignment || row.proposalId);
}

function isWorkingSession(row) {
  if (row.archived || row.role === "worker") return false;
  if (row.pendingDecision) return false;
  return row.status === "replying" || (row.status === "needs_you" && row.workerState === "asking_bot");
}

function projectSessionEntry(row) {
  if (!row || typeof row.topicId !== "string" || !row.topicId || row.topicId.startsWith("__topic_creator__:")) return null;
  if (typeof row.sessionId !== "string" || !row.sessionId) return null;
  if (row.archived || row.role === "worker") return null;

  const dispatched = isDispatchedWorker(row);
  const pendingCount = row.workerState === "asking_bot" ? 0 : Math.max(0, Number(row.pendingCount) || 0);
  const hasDecision = Boolean(row.pendingDecision);
  const working = !hasDecision && isWorkingSession(row);

  let completed = false;
  let failed = false;
  if (
    !dispatched &&
    !row.residentPage &&
    row.status === "idle" &&
    pendingCount === 0 &&
    !hasDecision &&
    row.workerState !== "failed" &&
    !row.interruptedByRestart &&
    (Number(row.unread) || 0) > 0
  ) {
    if (row.lastTurnFailed) failed = row.role === "home" || row.role === "parallel";
    else completed = true;
  }

  const interrupted =
    row.status === "idle" &&
    !row.residentPage &&
    Boolean(row.interruptedByRestart) &&
    (row.role === "home" || row.role === "parallel" || dispatched);

  if (!working && !completed && !failed && !interrupted && !hasDecision && pendingCount === 0) return null;
  return {
    topicId: row.topicId,
    sessionId: row.sessionId,
    role: row.role,
    working,
    completed,
    failed,
    interrupted,
    hasDecision,
    pendingCount,
    seq: Number(row.seq) || 0,
  };
}

/** 按与 topic-activity.ts 一致的跨课题口径统计任务栏提示数。 */
function summarizeBadgeAttention(entries) {
  const byTopic = new Map();
  for (const entry of entries) {
    if (!entry) continue;
    let list = byTopic.get(entry.topicId);
    if (!list) {
      list = [];
      byTopic.set(entry.topicId, list);
    }
    list.push(entry);
  }

  let pendingCount = 0;
  let decisionCount = 0;
  let completedCount = 0;
  let failedCount = 0;

  for (const list of byTopic.values()) {
    let topicWorking = 0;
    let topicPending = 0;
    let topicDecisions = 0;
    let topicHomeCompleted = 0;
    let topicSubCompleted = 0;
    let topicFailed = 0;
    let topicInterrupted = 0;

    for (const e of list) {
      if (e.hasDecision) topicDecisions += 1;
      else if (e.working) topicWorking += 1;
      if (e.pendingCount > 0) topicPending += e.pendingCount;
      if (e.completed) {
        if (e.role === "home" || e.role === "parallel") topicHomeCompleted += 1;
        else topicSubCompleted += 1;
      }
      if (e.failed) topicFailed += 1;
      if (e.interrupted) topicInterrupted += 1;
    }

    pendingCount += topicPending;
    decisionCount += topicDecisions;
    failedCount += topicFailed;
    // 主干 Bot 的「已完成」与同课题进行中/待决策/待答/出错/重启中断互斥；独立自建子会话的未读完成照常计入。
    if (
      topicWorking === 0 &&
      topicDecisions === 0 &&
      topicPending === 0 &&
      topicFailed === 0 &&
      topicInterrupted === 0
    ) {
      completedCount += topicHomeCompleted;
    }
    completedCount += topicSubCompleted;
  }

  const total = pendingCount + decisionCount + completedCount + failedCount;
  const parts = [];
  if (pendingCount > 0) parts.push(`${pendingCount} 项待确认`);
  if (decisionCount > 0) parts.push(`${decisionCount} 项待决策`);
  if (completedCount > 0) parts.push(`${completedCount} 个已完成`);
  if (failedCount > 0) parts.push(`${failedCount} 个出错`);
  const description = total > 0 ? `DashBear：${parts.join("，")}` : "";

  return { total, pendingCount, decisionCount, completedCount, failedCount, description };
}

function buildOverlayNativeImage(nativeImage, label) {
  if (!nativeImage || !label) return null;
  if (typeof nativeImage.createEmpty === "function") {
    const img = nativeImage.createEmpty();
    if (img && typeof img.addRepresentation === "function") {
      for (const [scaleFactor, size] of [
        [1, 16],
        [1.5, 24],
        [2, 32],
      ]) {
        img.addRepresentation({ scaleFactor, width: size, height: size, buffer: renderBadgePng(label, size) });
      }
      if (!img.isEmpty || !img.isEmpty()) return img;
    }
  }
  if (typeof nativeImage.createFromBuffer === "function") {
    return nativeImage.createFromBuffer(renderBadgePng(label, 32));
  }
  return null;
}

function createTaskbarBadge({ app, nativeImage, getWindow, platform = process.platform } = {}) {
  const entries = new Map(); // sessionId -> entry
  const latestSeq = new Map(); // sessionId -> seq
  const imageCache = new Map(); // label -> NativeImage
  const attachedWindows = new WeakSet();

  let lastWindow = null;
  let lastCount = -1;
  let lastDescription = "";

  function getImage(label) {
    if (!label) return null;
    if (imageCache.has(label)) return imageCache.get(label);
    const img = buildOverlayNativeImage(nativeImage, label);
    if (img) imageCache.set(label, img);
    return img;
  }

  function summary() {
    return summarizeBadgeAttention(entries.values());
  }

  function apply(force = false) {
    const current = summary();
    const win = typeof getWindow === "function" ? getWindow() : null;
    const aliveWin = win && (!win.isDestroyed || !win.isDestroyed()) ? win : null;

    if (!force && aliveWin === lastWindow && current.total === lastCount && current.description === lastDescription) {
      return current;
    }
    lastWindow = aliveWin;
    lastCount = current.total;
    lastDescription = current.description;

    const label = formatBadgeLabel(current.total);

    if (platform === "win32") {
      if (aliveWin && typeof aliveWin.setOverlayIcon === "function") {
        try {
          if (current.total > 0) {
            const img = getImage(label);
            aliveWin.setOverlayIcon(img, current.description || `${current.total} 项未读提示`);
          } else {
            aliveWin.setOverlayIcon(null, "");
          }
        } catch {
          // 窗口处于销毁或系统托盘隐藏态时忽略 Win32 覆盖图标错误。
        }
      }
    }

    if (app && typeof app.setBadgeCount === "function") {
      try {
        app.setBadgeCount(current.total);
      } catch {
        // 部分平台不支持原生 badgeCount。
      }
    }
    if (platform === "darwin" && app?.dock && typeof app.dock.setBadge === "function") {
      try {
        app.dock.setBadge(label);
      } catch {
        // 忽略 dock 角标异常。
      }
    }

    return current;
  }

  function upsertRow(row) {
    if (!row || typeof row.sessionId !== "string" || !row.sessionId) return false;
    const seq = Number(row.seq) || 0;
    const prevSeq = latestSeq.get(row.sessionId);
    if (prevSeq !== undefined && seq < prevSeq) return false;
    latestSeq.delete(row.sessionId);
    latestSeq.set(row.sessionId, seq);
    if (latestSeq.size > 4096) latestSeq.delete(latestSeq.keys().next().value);

    const projected = projectSessionEntry(row);
    if (projected) entries.set(row.sessionId, projected);
    else entries.delete(row.sessionId);
    return true;
  }

  function handleEvent(event) {
    if (!event || typeof event !== "object") return summary();
    if (event.type === "snapshot" && Array.isArray(event.rows)) {
      const present = new Set();
      for (const row of event.rows) {
        if (row && typeof row.sessionId === "string" && row.sessionId) present.add(row.sessionId);
      }
      for (const sessionId of [...entries.keys()]) {
        if (!present.has(sessionId)) entries.delete(sessionId);
      }
      for (const row of event.rows) upsertRow(row);
      return apply();
    }
    if (event.type === "update" && event.session) {
      upsertRow(event.session);
      return apply();
    }
    if (event.type === "offline") {
      for (const [id, entry] of [...entries.entries()]) {
        if (entry.working || entry.pendingCount > 0) entries.delete(id);
      }
      return apply();
    }
    if (event.type === "pruneTopic" && typeof event.topicId === "string") {
      for (const [id, entry] of [...entries.entries()]) {
        if (entry.topicId === event.topicId) entries.delete(id);
      }
      return apply();
    }
    return summary();
  }

  function attachWindow(win) {
    if (!win || typeof win.on !== "function" || attachedWindows.has(win)) return;
    attachedWindows.add(win);
    const refresh = () => apply(true);
    if (typeof win.once === "function") win.once("ready-to-show", refresh);
    win.on("show", refresh);
    win.on("restore", refresh);
    win.on("closed", () => {
      if (lastWindow === win) lastWindow = null;
    });
    refresh();
  }

  return { handleEvent, attachWindow, sync: () => apply(true), summary };
}

module.exports = {
  createTaskbarBadge,
  summarizeBadgeAttention,
  formatBadgeLabel,
  renderBadgePng,
};
