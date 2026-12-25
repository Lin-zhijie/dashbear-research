import mermaid from "mermaid";

let configuredTheme: "dark" | "default" | null = null;
let renderSeq = 0;

function currentTheme(): "dark" | "default" {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "dark") return "dark";
    if (attr === "light") return "default";
  }
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "default";
}

function ensureConfigured(theme: "dark" | "default") {
  if (configuredTheme === theme) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme,
    fontFamily: "inherit",
    flowchart: { useMaxWidth: true },
    sequence: { useMaxWidth: true },
  });
  configuredTheme = theme;
}

function openMermaidLightbox(svgMarkup: string, source: string) {
  // 确保同时只存在一个灯箱
  document.querySelector(".db-mermaid-lightbox")?.remove();

  const overlay = document.createElement("div");
  overlay.className = "db-mermaid-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Mermaid 图表放大预览");

  const toolbar = document.createElement("div");
  toolbar.className = "db-mermaid-lb-bar";

  const makeBtn = (label: string, title: string, onClick: () => void, cls = "") => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `db-mermaid-lb-btn ${cls}`.trim();
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  };

  const scaleLabel = document.createElement("span");
  scaleLabel.className = "db-mermaid-lb-scale";

  const stage = document.createElement("div");
  stage.className = "db-mermaid-lb-stage";

  const canvas = document.createElement("div");
  canvas.className = "db-mermaid-lb-canvas";
  canvas.innerHTML = svgMarkup;

  const svgEl = canvas.querySelector("svg");
  if (svgEl) {
    svgEl.style.maxWidth = "none";
    svgEl.style.height = "auto";
    // 从 viewBox 推断自然宽度，确保矢量图放大清晰不缩成小条
    const vb = svgEl.viewBox?.baseVal;
    const natW = vb && vb.width > 0 ? vb.width : Number(svgEl.getAttribute("width")) || 960;
    const fitW = Math.min(Math.max(window.innerWidth * 0.86, 480), natW * 1.6);
    svgEl.style.width = `${Math.round(Math.max(fitW, natW))}px`;
  }

  let scale = 1;
  let tx = 0;
  let ty = 0;
  const apply = () => {
    canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    scaleLabel.textContent = `${Math.round(scale * 100)}%`;
  };
  const setScale = (next: number) => {
    scale = Math.min(5, Math.max(0.35, Math.round(next * 100) / 100));
    apply();
  };
  const fit = () => {
    tx = 0;
    ty = 0;
    scale = 1;
    if (svgEl) {
      const rect = svgEl.getBoundingClientRect();
      const natW = rect.width || 1;
      const natH = rect.height || 1;
      const maxW = window.innerWidth * 0.9;
      const maxH = window.innerHeight * 0.82;
      const ratio = Math.min(maxW / natW, maxH / natH, 1.5);
      scale = Math.min(2, Math.max(0.35, Math.round(ratio * 100) / 100));
    }
    apply();
  };

  const copyBtn = makeBtn("复制代码", "复制原始 Mermaid 代码", async () => {
    try {
      await navigator.clipboard.writeText(source);
      copyBtn.textContent = "已复制";
      setTimeout(() => (copyBtn.textContent = "复制代码"), 1500);
    } catch {
      copyBtn.textContent = "复制失败";
    }
  });

  const close = () => {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "+" || e.key === "=") {
      setScale(scale * 1.2);
    } else if (e.key === "-") {
      setScale(scale / 1.2);
    } else if (e.key === "0") {
      fit();
    }
  };

  toolbar.append(
    makeBtn("−", "缩小 (-)", () => setScale(scale / 1.2)),
    scaleLabel,
    makeBtn("+", "放大 (+)", () => setScale(scale * 1.2)),
    makeBtn("适应", "适应窗口 (0)", fit),
    copyBtn,
    makeBtn("×", "关闭 (Esc)", close, "is-close"),
  );

  // 滚轮缩放
  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setScale(scale * factor);
    },
    { passive: false },
  );

  // 拖拽平移
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let baseX = 0;
  let baseY = 0;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    baseX = tx;
    baseY = ty;
    canvas.classList.add("is-dragging");
    canvas.setPointerCapture(e.pointerId);
    e.stopPropagation();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
    tx = baseX + dx;
    ty = baseY + dy;
    apply();
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    canvas.classList.remove("is-dragging");
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {}
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("click", (e) => e.stopPropagation());

  stage.addEventListener("click", () => {
    if (!moved) close();
  });
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  stage.append(canvas);
  overlay.append(toolbar, stage);
  document.body.append(overlay);
  document.addEventListener("keydown", onKey);
  requestAnimationFrame(fit);
}

function attachZoomControls(node: HTMLElement, svgMarkup: string, source: string) {
  let bar = node.querySelector<HTMLElement>(".db-md-mermaid-actions");
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "db-md-mermaid-actions";
    node.append(bar);
  }
  bar.replaceChildren();
  const zoomBtn = document.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "db-md-mermaid-btn";
  zoomBtn.textContent = "放大查看";
  zoomBtn.title = "点击放大查看（支持滚轮缩放与拖拽平移）";
  zoomBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openMermaidLightbox(svgMarkup, source);
  });
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "db-md-mermaid-btn";
  copyBtn.textContent = "复制代码";
  copyBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(source);
      copyBtn.textContent = "已复制";
      setTimeout(() => (copyBtn.textContent = "复制代码"), 1400);
    } catch {
      copyBtn.textContent = "复制失败";
    }
  });
  bar.append(zoomBtn, copyBtn);

  const canvas = node.querySelector<HTMLElement>(".db-md-mermaid-svg");
  if (canvas) {
    canvas.title = "点击放大查看";
    canvas.onclick = (e) => {
      e.stopPropagation();
      openMermaidLightbox(svgMarkup, source);
    };
  }
}

/**
 * 懒加载渲染容器内的 Mermaid 代码块。
 * 保留原始源码以便语法出错或切换明暗主题时无损回退/重绘，并支持点击灯箱放大预览。
 */
export async function renderMermaidIn(
  container: HTMLElement,
  isAlive: () => boolean = () => true,
  forceRerender = false,
): Promise<void> {
  const selector = forceRerender
    ? ".db-md-mermaid"
    : ".db-md-mermaid[data-mermaid-pending='1']";
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(selector));
  if (!nodes.length) return;

  const theme = currentTheme();
  ensureConfigured(theme);

  for (const node of nodes) {
    if (!isAlive() || !container.contains(node)) return;
    if (!forceRerender && node.dataset.mermaidTheme === theme && node.dataset.mermaidRendered === "1") {
      continue;
    }
    const sourceEl = node.querySelector<HTMLElement>(".db-md-mermaid-source code");
    const source = (node.dataset.mermaidSource ?? sourceEl?.textContent ?? "").trim();
    if (!source) continue;
    node.dataset.mermaidSource = source;

    const id = `db-mermaid-${++renderSeq}`;
    try {
      const { svg } = await mermaid.render(id, source);
      if (!isAlive() || !container.contains(node)) return;
      let canvas = node.querySelector<HTMLElement>(".db-md-mermaid-svg");
      if (!canvas) {
        canvas = document.createElement("div");
        canvas.className = "db-md-mermaid-svg";
        node.prepend(canvas);
      }
      canvas.innerHTML = svg;
      attachZoomControls(node, svg, source);
      node.querySelector(".db-md-mermaid-error")?.remove();
      node.dataset.mermaidRendered = "1";
      node.dataset.mermaidTheme = theme;
      delete node.dataset.mermaidPending;
      node.classList.add("is-rendered");
      node.classList.remove("is-error");
    } catch {
      if (!isAlive() || !container.contains(node)) return;
      document.getElementById(`d${id}`)?.remove();
      node.querySelector(".db-md-mermaid-svg")?.remove();
      node.querySelector(".db-md-mermaid-actions")?.remove();
      delete node.dataset.mermaidRendered;
      delete node.dataset.mermaidPending;
      node.classList.remove("is-rendered");
      node.classList.add("is-error");
      if (!node.querySelector(".db-md-mermaid-error")) {
        const err = document.createElement("div");
        err.className = "db-md-mermaid-error";
        err.textContent = "图表语法暂时无法渲染，已保留原始 Mermaid 代码";
        node.prepend(err);
      }
    }
  }
}
