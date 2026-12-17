import { App, Modal, Platform, setIcon } from "obsidian";
import { SvgSize, parseSvgNaturalSize } from "./visualQueryHelpers";

const MERMAID_STYLE_VARS = [
  "--mermaid-background",
  "--mermaid-surface",
  "--mermaid-surface-alt",
  "--mermaid-border-color",
  "--mermaid-text-color",
  "--mermaid-muted-color",
  "--mermaid-line-color",
  "--mermaid-accent",
  "--pele-bg",
  "--pele-fg",
  "--pele-muted",
  "--pele-line",
  "--pele-surface",
  "--pele-surface-alt",
  "--pele-border",
  "--pele-accent",
];

export class MermaidFullscreenModal extends Modal {
  private readonly sourceMermaidEl: HTMLElement;
  private readonly sourceSvgEl: SVGSVGElement;
  private zoomMode: "fit" | number = "fit";
  private naturalSize: SvgSize = { width: 800, height: 500 };
  private stageEl!: HTMLDivElement;
  private canvasEl!: HTMLDivElement;
  private zoomReadoutEl!: HTMLSpanElement;
  private clonedSvg!: SVGSVGElement;
  private onWinMouseMove: ((e: MouseEvent) => void) | null = null;
  private onWinMouseUp: (() => void) | null = null;
  private onWinResize: (() => void) | null = null;

  constructor(app: App, sourceMermaidEl: HTMLElement, sourceSvgEl: SVGSVGElement) {
    super(app);
    this.sourceMermaidEl = sourceMermaidEl;
    this.sourceSvgEl = sourceSvgEl;
  }

  onOpen(): void {
    this.modalEl.addClass("plato-mermaid-modal");
    const { contentEl } = this;
    contentEl.empty();

    const wrap = contentEl.createDiv({ cls: "plato-mermaid-modal-wrap" });

    // ─── Top Toolbar ───
    const bar = wrap.createDiv({ cls: "plato-mermaid-modal-bar" });
    bar.createSpan({ text: "Diagram", cls: "plato-mermaid-modal-title" });

    const controls = bar.createDiv({ cls: "plato-mermaid-modal-controls" });
    const zoomOutBtn = controls.createEl("button", {
      cls: "plato-mermaid-modal-btn",
      attr: { type: "button", title: "Zoom out", "aria-label": "Zoom out" },
    });
    setIcon(zoomOutBtn, "zoom-out");

    this.zoomReadoutEl = controls.createSpan({
      cls: "plato-mermaid-zoom-readout",
      text: "Fit",
    });

    const zoomInBtn = controls.createEl("button", {
      cls: "plato-mermaid-modal-btn",
      attr: { type: "button", title: "Zoom in", "aria-label": "Zoom in" },
    });
    setIcon(zoomInBtn, "zoom-in");

    const fitBtn = controls.createEl("button", {
      cls: "plato-mermaid-modal-btn is-text",
      text: "Fit",
      attr: { type: "button", title: "Fit diagram to screen" },
    });

    const actualBtn = controls.createEl("button", {
      cls: "plato-mermaid-modal-btn is-text",
      text: "100%",
      attr: { type: "button", title: "Actual size (100%)" },
    });

    const closeBtn = controls.createEl("button", {
      cls: "plato-mermaid-modal-btn is-close",
      attr: { type: "button", title: "Close", "aria-label": "Close" },
    });
    setIcon(closeBtn, "x");

    // ─── Scrollable / Pannable Fullscreen Stage ───
    this.stageEl = wrap.createDiv({ cls: "plato-mermaid-modal-stage" });

    // Inherit computed Mermaid & note background colors so SVG matches the active theme
    const computedMermaid = getComputedStyle(this.sourceMermaidEl);
    for (const v of MERMAID_STYLE_VARS) {
      const val = computedMermaid.getPropertyValue(v).trim();
      if (val) this.stageEl.style.setProperty(v, val);
    }
    const bgCarrier =
      this.sourceMermaidEl.closest<HTMLElement>(".markdown-reading-view, .markdown-source-view") ??
      document.body;
    const noteBg = getComputedStyle(bgCarrier).backgroundColor;
    if (noteBg && noteBg !== "rgba(0, 0, 0, 0)" && noteBg !== "transparent") {
      this.stageEl.style.backgroundColor = noteBg;
    }

    this.canvasEl = this.stageEl.createDiv({ cls: "mermaid plato-mermaid-modal-canvas" });
    if (this.sourceMermaidEl.dataset.colored) {
      this.canvasEl.dataset.colored = this.sourceMermaidEl.dataset.colored;
    }

    let fallbackRect: SvgSize | null = null;
    try {
      const bbox = this.sourceSvgEl.getBBox();
      if (bbox.width > 0 && bbox.height > 0) {
        fallbackRect = { width: bbox.width, height: bbox.height };
      }
    } catch {
      const r = this.sourceSvgEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        fallbackRect = { width: r.width, height: r.height };
      }
    }

    this.naturalSize = parseSvgNaturalSize(
      this.sourceSvgEl.getAttribute("viewBox"),
      this.sourceSvgEl.getAttribute("width"),
      this.sourceSvgEl.getAttribute("height"),
      fallbackRect,
    );

    this.clonedSvg = this.sourceSvgEl.cloneNode(true) as SVGSVGElement;
    if (!this.clonedSvg.getAttribute("viewBox")) {
      this.clonedSvg.setAttribute(
        "viewBox",
        `0 0 ${Math.round(this.naturalSize.width)} ${Math.round(this.naturalSize.height)}`,
      );
    }
    this.clonedSvg.removeAttribute("width");
    this.clonedSvg.removeAttribute("height");
    this.clonedSvg.style.maxWidth = "none";
    this.clonedSvg.style.maxHeight = "none";
    this.canvasEl.appendChild(this.clonedSvg);

    const stepZoom = (delta: number) => {
      const current = this.zoomMode === "fit" ? this.estimateFitScale() : this.zoomMode;
      const next = Math.max(0.4, Math.min(4.0, Math.round((current + delta) * 100) / 100));
      this.zoomMode = next;
      this.applyZoom();
    };

    zoomInBtn.addEventListener("click", () => stepZoom(0.25));
    zoomOutBtn.addEventListener("click", () => stepZoom(-0.25));
    fitBtn.addEventListener("click", () => {
      this.zoomMode = "fit";
      this.applyZoom();
    });
    actualBtn.addEventListener("click", () => {
      this.zoomMode = 1;
      this.applyZoom();
    });
    closeBtn.addEventListener("click", () => this.close());

    // Ctrl / Cmd + mouse wheel (or trackpad pinch) zooming
    this.stageEl.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        stepZoom(e.deltaY < 0 ? 0.15 : -0.15);
      },
      { passive: false },
    );

    // Drag-to-pan on desktop
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;

    this.stageEl.addEventListener("mousedown", (e: MouseEvent) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startScrollLeft = this.stageEl.scrollLeft;
      startScrollTop = this.stageEl.scrollTop;
      this.stageEl.addClass("is-panning");
    });

    this.onWinMouseMove = (e: MouseEvent) => {
      if (!dragging) return;
      this.stageEl.scrollLeft = startScrollLeft - (e.clientX - startX);
      this.stageEl.scrollTop = startScrollTop - (e.clientY - startY);
    };

    this.onWinMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      this.stageEl.removeClass("is-panning");
    };

    this.onWinResize = () => {
      if (this.zoomMode === "fit") this.applyZoom();
    };

    window.addEventListener("mousemove", this.onWinMouseMove);
    window.addEventListener("mouseup", this.onWinMouseUp);
    window.addEventListener("resize", this.onWinResize);

    window.requestAnimationFrame(() => this.applyZoom());
  }

  private estimateFitScale(): number {
    const rect = this.stageEl.getBoundingClientRect();
    const availW = Math.max(240, rect.width - 32);
    const availH = Math.max(200, rect.height - 32);
    const sx = availW / this.naturalSize.width;
    const sy = availH / this.naturalSize.height;
    return Math.max(0.25, Math.min(3.0, Math.min(sx, sy)));
  }

  private applyZoom(): void {
    if (!this.clonedSvg) return;
    if (this.zoomMode === "fit") {
      const rect = this.stageEl.getBoundingClientRect();
      const availW = Math.max(240, rect.width - 32);
      const availH = Math.max(200, rect.height - 32);
      const fitScale = Math.min(3.0, Math.min(availW / this.naturalSize.width, availH / this.naturalSize.height));
      const targetW = Math.round(this.naturalSize.width * fitScale);
      const targetH = Math.round(this.naturalSize.height * fitScale);
      this.clonedSvg.style.width = `${targetW}px`;
      this.clonedSvg.style.height = `${targetH}px`;
      this.stageEl.removeClass("is-zoomed");
      this.zoomReadoutEl.setText(`Fit (${Math.round(fitScale * 100)}%)`);
      return;
    }

    const targetW = Math.round(this.naturalSize.width * this.zoomMode);
    const targetH = Math.round(this.naturalSize.height * this.zoomMode);
    this.clonedSvg.style.width = `${targetW}px`;
    this.clonedSvg.style.height = `${targetH}px`;
    this.stageEl.addClass("is-zoomed");
    this.zoomReadoutEl.setText(`${Math.round(this.zoomMode * 100)}%`);
  }

  onClose(): void {
    if (this.onWinMouseMove) {
      window.removeEventListener("mousemove", this.onWinMouseMove);
      this.onWinMouseMove = null;
    }
    if (this.onWinMouseUp) {
      window.removeEventListener("mouseup", this.onWinMouseUp);
      this.onWinMouseUp = null;
    }
    if (this.onWinResize) {
      window.removeEventListener("resize", this.onWinResize);
      this.onWinResize = null;
    }
    this.contentEl.empty();
  }
}

function hasCustomMermaidColors(svg: SVGSVGElement): boolean {
  if (svg.querySelector('.node [style*="fill"], [class*="section-"]')) {
    return true;
  }
  const styleText = svg.querySelector("style")?.textContent ?? "";
  // Custom classDef rules add fill rules targeting named classes beyond Mermaid defaults
  return /\.[A-Za-z0-9_-]+\s*>\s*(?:rect|polygon|circle|ellipse|path)\s*\{[^}]*fill:/i.test(
    styleText,
  );
}

export function decorateMermaidDiagrams(app: App, root: ParentNode): void {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(".mermaid"));
  for (const container of candidates) {
    if (container.closest(".plato-mermaid-modal")) continue;
    const svg = container.querySelector("svg");
    if (!svg) continue;
    if (hasCustomMermaidColors(svg)) {
      container.dataset.colored = "true";
    } else {
      delete container.dataset.colored;
    }
    if (container.querySelector(".plato-mermaid-fs-btn")) continue;

    container.classList.add("plato-mermaid-host");
    if (Platform.isMobile) {
      container.classList.add("is-mobile");
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "plato-mermaid-fs-btn";
    btn.setAttribute("aria-label", "View diagram fullscreen");
    btn.setAttribute("title", "View diagram fullscreen");
    setIcon(btn, "maximize-2");

    const stopLeak = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    btn.addEventListener("mousedown", stopLeak);
    btn.addEventListener("pointerdown", stopLeak);
    btn.addEventListener(
      "touchstart",
      (e) => {
        e.stopPropagation();
      },
      { passive: true },
    );
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const latestSvg = container.querySelector("svg") ?? svg;
      new MermaidFullscreenModal(app, container, latestSvg).open();
    });

    container.appendChild(btn);
  }
}
