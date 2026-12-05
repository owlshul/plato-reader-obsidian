import { Modal, Notice, TFile, type App, type MarkdownPostProcessorContext } from "obsidian";
import { formatSingleImageQuote } from "./visualInserter";
import type { GallerySlide, VisualGalleryData } from "./visualTypes";

class ImageZoomModal extends Modal {
  private readonly slides: GallerySlide[];
  private readonly concept: string;
  private idx: number;
  private readonly onChangeIndex?: (newIdx: number) => void;

  constructor(
    app: App,
    slides: GallerySlide[],
    concept: string,
    startIndex: number,
    onChangeIndex?: (newIdx: number) => void
  ) {
    super(app);
    this.slides = slides;
    this.concept = concept;
    this.idx = Math.max(0, Math.min(startIndex, slides.length - 1));
    this.onChangeIndex = onChangeIndex;
  }

  onOpen(): void {
    this.modalEl.addClass("vni-zoom-modal");
    this.renderZoomed();
  }

  private renderZoomed(): void {
    const { contentEl } = this;
    contentEl.empty();
    const slide = this.slides[this.idx];
    if (!slide) return;

    const wrap = contentEl.createDiv({ cls: "vni-zoom-wrap" });
    const topBar = wrap.createDiv({ cls: "vni-zoom-top" });
    topBar.createSpan({
      text: `${this.concept} (${this.idx + 1} / ${this.slides.length})`,
      cls: "vni-zoom-title",
    });

    const rightBtns = topBar.createDiv({ cls: "vni-zoom-top-btns" });
    if (slide.sourcePageUrl) {
      rightBtns.createEl("a", {
        text: "Open site ↗",
        href: slide.sourcePageUrl,
        cls: "vni-source-link",
        attr: { target: "_blank", rel: "noopener noreferrer" },
      });
    }
    const closeBtn = rightBtns.createEl("button", { text: "Close", attr: { type: "button" } });
    closeBtn.addEventListener("click", () => this.close());

    const imgStage = wrap.createDiv({ cls: "vni-zoom-stage" });
    const img = imgStage.createEl("img", {
      cls: "vni-zoom-img",
      attr: { src: resolveSlideSrc(this.app, slide.url), alt: slide.title || this.concept },
    });
    img.addEventListener("error", () => {
      if (slide.thumbnailUrl && img.src !== slide.thumbnailUrl) {
        img.src = resolveSlideSrc(this.app, slide.thumbnailUrl);
      }
    });

    if (this.slides.length > 1) {
      const nav = wrap.createDiv({ cls: "vni-zoom-nav" });
      const prev = nav.createEl("button", { text: "‹ Prev", attr: { type: "button" } });
      const next = nav.createEl("button", { text: "Next ›", attr: { type: "button" } });
      prev.addEventListener("click", () => {
        this.idx = (this.idx - 1 + this.slides.length) % this.slides.length;
        this.onChangeIndex?.(this.idx);
        this.renderZoomed();
      });
      next.addEventListener("click", () => {
        this.idx = (this.idx + 1) % this.slides.length;
        this.onChangeIndex?.(this.idx);
        this.renderZoomed();
      });
    }
  }
}

function resolveSlideSrc(app: App, rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("data:")) {
    return trimmed;
  }
  const file = app.vault.getAbstractFileByPath(trimmed);
  if (file instanceof TFile) {
    return app.vault.getResourcePath(file);
  }
  return trimmed;
}

function replaceCodeBlockLines(
  app: App,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext,
  transformBlock: (blockLines: string[]) => string[] | null
): Promise<boolean> {
  const section = ctx.getSectionInfo(el);
  const abstract = app.vault.getAbstractFileByPath(ctx.sourcePath);
  if (!section || !(abstract instanceof TFile)) {
    return Promise.resolve(false);
  }

  let updated = false;
  return app.vault
    .process(abstract, (content) => {
      const lines = content.split(/\r?\n/);
      if (
        section.lineStart < 0 ||
        section.lineEnd >= lines.length ||
        !lines[section.lineStart]?.trim().startsWith("```")
      ) {
        return content;
      }
      const nextLines = transformBlock(lines.slice(section.lineStart, section.lineEnd + 1));
      if (!nextLines) return content;
      lines.splice(section.lineStart, section.lineEnd - section.lineStart + 1, ...nextLines);
      updated = true;
      return lines.join("\n");
    })
    .then(() => updated);
}

/**
 * Renders an interactive swipeable visual slideshow card inside Obsidian Live Preview & Reading View.
 */
export function renderVisualGalleryBlock(
  app: App,
  source: string,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext,
  defaultWidthPx = 420
): void {
  let data: VisualGalleryData | null = null;
  try {
    const parsed = JSON.parse(source) as Partial<VisualGalleryData>;
    if (parsed && Array.isArray(parsed.slides) && parsed.slides.length > 0) {
      data = {
        concept: String(parsed.concept ?? "Visual Study Aid"),
        caption: typeof parsed.caption === "string" ? parsed.caption : undefined,
        widthPx: typeof parsed.widthPx === "number" ? parsed.widthPx : defaultWidthPx,
        activeIndex: typeof parsed.activeIndex === "number" ? parsed.activeIndex : 0,
        includeSourceLinks: parsed.includeSourceLinks !== false,
        slides: parsed.slides.filter(
          (s): s is GallerySlide => Boolean(s && typeof s.url === "string" && s.url.trim())
        ),
      };
    }
  } catch {
    data = null;
  }

  if (!data || data.slides.length === 0) {
    const errBox = el.createDiv({ cls: "vni-gallery-card vni-gallery-error" });
    errBox.setText("Could not parse visual-gallery block.");
    return;
  }

  const gallery = data;
  const total = gallery.slides.length;
  const savedIdx = Math.max(0, Math.min(gallery.activeIndex, total - 1));
  let currentIdx = savedIdx;
  let currentWidth = Math.round(
    Math.max(220, Math.min(960, gallery.widthPx || defaultWidthPx || 460)),
  );

  const card = el.createDiv({
    cls: "vni-gallery-card",
    attr: { tabindex: "0", "aria-label": `${gallery.concept} image gallery` },
  });

  // Prevent CodeMirror Live Preview from collapsing the widget while interacting/dragging
  card.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        "button, input, a, .vni-gallery-edge-handle, .vni-gallery-resize-handle",
      )
    ) {
      e.stopPropagation();
    }
  });

  let sizeSlider: HTMLInputElement | null = null;
  const stage = card.createDiv({ cls: "vni-gallery-stage" });
  const applyStageSize = (w: number) => {
    const clamped = Math.round(Math.max(220, Math.min(960, w)));
    currentWidth = clamped;
    stage.style.width = `${clamped}px`;
    stage.style.maxWidth = "100%";
    stage.style.height = `${Math.round(clamped * 0.62)}px`;
    if (sizeSlider) {
      sizeSlider.value = String(clamped);
    }
  };
  applyStageSize(currentWidth);

  const persistWidth = async (widthToSave: number) => {
    if (widthToSave === gallery.widthPx) return;
    gallery.widthPx = widthToSave;
    const nextData: VisualGalleryData = {
      ...gallery,
      widthPx: widthToSave,
      activeIndex: currentIdx,
    };
    await replaceCodeBlockLines(app, el, ctx, () => [
      "```visual-gallery",
      JSON.stringify(nextData, null, 2),
      "```",
    ]);
  };

  const imgWrap = stage.createDiv({ cls: "vni-gallery-img-wrap" });

  const sizeBadge = stage.createDiv({ cls: "vni-gallery-size-badge" });
  const edgeHandle = stage.createDiv({
    cls: "vni-gallery-edge-handle",
    attr: { title: "Drag to resize slideshow", "aria-label": "Resize slideshow" },
  });
  const cornerHandle = stage.createDiv({
    cls: "vni-gallery-resize-handle",
    attr: { title: "Drag to resize slideshow", "aria-label": "Resize slideshow" },
  });

  const attachResizeBehavior = (handleEl: HTMLElement) => {
    handleEl.addEventListener("pointerdown", (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const startW = stage.getBoundingClientRect().width || currentWidth;
      const maxAvail = Math.max(320, Math.min(960, card.clientWidth || 960));
      let moved = false;

      stage.addClass("is-resizing");
      sizeBadge.setText(`${Math.round(startW)} px`);
      try {
        handleEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if unsupported
      }

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const deltaX = dx * 2; // centered element expands symmetrically
        const deltaY = dy / 0.62;
        const delta = Math.abs(deltaX) >= Math.abs(deltaY) ? deltaX : deltaY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        const nextW = Math.max(220, Math.min(maxAvail, Math.round(startW + delta)));
        applyStageSize(nextW);
        sizeBadge.setText(`${nextW} px`);
      };

      const finish = async () => {
        handleEl.removeEventListener("pointermove", onMove);
        handleEl.removeEventListener("pointerup", finish);
        handleEl.removeEventListener("pointercancel", finish);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        stage.removeClass("is-resizing");
        if (moved) {
          await persistWidth(currentWidth);
        }
      };

      handleEl.addEventListener("pointermove", onMove);
      handleEl.addEventListener("pointerup", finish);
      handleEl.addEventListener("pointercancel", finish);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
    });
  };
  attachResizeBehavior(edgeHandle);
  attachResizeBehavior(cornerHandle);

  let prevOverlayBtn: HTMLButtonElement | null = null;
  let nextOverlayBtn: HTMLButtonElement | null = null;
  if (total > 1) {
    prevOverlayBtn = stage.createEl("button", {
      text: "‹",
      cls: "vni-gallery-arrow vni-gallery-arrow-prev",
      attr: { "aria-label": "Previous image", type: "button" },
    });
    nextOverlayBtn = stage.createEl("button", {
      text: "›",
      cls: "vni-gallery-arrow vni-gallery-arrow-next",
      attr: { "aria-label": "Next image", type: "button" },
    });
  }

  const controls = card.createDiv({ cls: "vni-gallery-controls" });
  const navGroup = controls.createDiv({ cls: "vni-gallery-nav" });
  const prevBtn = navGroup.createEl("button", {
    text: "‹",
    cls: "vni-gallery-btn",
    attr: { "aria-label": "Previous slide", type: "button" },
  });
  const counterEl = navGroup.createEl("span", { cls: "vni-gallery-counter" });
  const dotsWrap = navGroup.createDiv({ cls: "vni-gallery-dots" });
  const nextBtn = navGroup.createEl("button", {
    text: "›",
    cls: "vni-gallery-btn",
    attr: { "aria-label": "Next slide", type: "button" },
  });

  const actionGroup = controls.createDiv({ cls: "vni-gallery-actions" });
  const sizeWrap = actionGroup.createDiv({ cls: "vni-gallery-size-control" });
  sizeSlider = sizeWrap.createEl("input", {
    cls: "vni-gallery-size-slider",
    attr: {
      type: "range",
      min: "240",
      max: "860",
      step: "10",
      value: String(currentWidth),
      title: "Drag to resize slideshow",
      "aria-label": "Slideshow width",
    },
  });
  sizeSlider.addEventListener("input", () => {
    const val = Number(sizeSlider?.value || currentWidth);
    stage.addClass("is-resizing");
    applyStageSize(val);
    sizeBadge.setText(`${val} px`);
  });
  sizeSlider.addEventListener("change", async () => {
    stage.removeClass("is-resizing");
    await persistWidth(currentWidth);
  });

  const saveDefaultBtn = actionGroup.createEl("button", {
    text: "Set Cover",
    cls: "vni-gallery-action-btn",
    attr: { title: "Save this slide as the default cover image", type: "button" },
  });
  const pinSingleBtn = actionGroup.createEl("button", {
    text: "Keep Only This",
    cls: "vni-gallery-action-btn",
    attr: { title: "Replace slideshow with this single plain Markdown image", type: "button" },
  });

  const captionBox = card.createDiv({ cls: "vni-gallery-caption" });

  if (total <= 1) {
    prevBtn.style.display = "none";
    nextBtn.style.display = "none";
    dotsWrap.style.display = "none";
  }

  const renderSlide = () => {
    const slide = gallery.slides[currentIdx];
    imgWrap.empty();

    const img = imgWrap.createEl("img", {
      cls: "vni-gallery-img",
      attr: {
        src: resolveSlideSrc(app, slide.url),
        alt: slide.title || gallery.concept,
        title: "Click to zoom",
        loading: "lazy",
      },
    });
    img.addEventListener("click", () => {
      new ImageZoomModal(app, gallery.slides, gallery.concept, currentIdx, (newIdx) => {
        currentIdx = newIdx;
        renderSlide();
      }).open();
    });

    let triedThumb = false;
    img.addEventListener("error", () => {
      if (!triedThumb && slide.thumbnailUrl && slide.thumbnailUrl !== slide.url) {
        triedThumb = true;
        img.src = resolveSlideSrc(app, slide.thumbnailUrl);
        return;
      }
      img.remove();
      const broken = imgWrap.createDiv({ cls: "vni-gallery-broken" });
      broken.setText(
        "Image couldn't load directly — use Next › or Open site ↗."
      );
    });

    counterEl.setText(`${currentIdx + 1} / ${total}`);

    dotsWrap.empty();
    if (total > 1 && total <= 10) {
      for (let i = 0; i < total; i++) {
        const dot = dotsWrap.createEl("button", {
          cls: `vni-gallery-dot${i === currentIdx ? " is-active" : ""}`,
          attr: { "aria-label": `Slide ${i + 1}`, type: "button" },
        });
        dot.addEventListener("click", () => {
          currentIdx = i;
          renderSlide();
        });
      }
    }

    saveDefaultBtn.style.display = total > 1 && currentIdx !== savedIdx ? "" : "none";

    captionBox.empty();
    const em = captionBox.createEl("em");
    const slideCaption = slide.title?.trim() || gallery.caption?.trim() || "";
    if (slideCaption) {
      em.appendText(slideCaption);
    }

    const activeSourceUrl =
      slide.sourcePageUrl?.trim() ||
      (/^https?:\/\//i.test(slide.url) ? slide.url.trim() : "");
    if (gallery.includeSourceLinks !== false && activeSourceUrl) {
      if (em.textContent && em.textContent.trim().length > 0) {
        em.appendText(" · ");
      }
      em.createEl("a", {
        text: slide.source ? `Source (${slide.source}) ↗` : "Source ↗",
        href: activeSourceUrl,
        cls: "external-link",
        attr: { target: "_blank", rel: "noopener noreferrer" },
      });
    } else if (slide.source) {
      if (em.textContent && em.textContent.trim().length > 0) {
        em.appendText(` · ${slide.source}`);
      } else {
        em.appendText(slide.source);
      }
    }
  };

  const step = (delta: number) => {
    if (total <= 1) return;
    currentIdx = (currentIdx + delta + total) % total;
    renderSlide();
  };

  prevBtn.addEventListener("click", () => step(-1));
  nextBtn.addEventListener("click", () => step(1));
  prevOverlayBtn?.addEventListener("click", () => step(-1));
  nextOverlayBtn?.addEventListener("click", () => step(1));

  // Touch swipe support for iPad / mobile / touchscreens
  let touchStartX = 0;
  let touchStartY = 0;
  stage.addEventListener(
    "touchstart",
    (e) => {
      const t = e.changedTouches[0];
      if (!t) return;
      touchStartX = t.clientX;
      touchStartY = t.clientY;
    },
    { passive: true }
  );
  stage.addEventListener(
    "touchend",
    (e) => {
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - touchStartX;
      const dy = t.clientY - touchStartY;
      if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy)) {
        step(dx < 0 ? 1 : -1);
      }
    },
    { passive: true }
  );

  card.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      step(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      step(1);
    }
  });

  saveDefaultBtn.addEventListener("click", async () => {
    const nextData: VisualGalleryData = { ...gallery, widthPx: currentWidth, activeIndex: currentIdx };
    const ok = await replaceCodeBlockLines(app, el, ctx, () => [
      "```visual-gallery",
      JSON.stringify(nextData, null, 2),
      "```",
    ]);
    if (ok) {
      new Notice(`Saved slide ${currentIdx + 1} as cover for "${gallery.concept}".`);
    }
  });

  pinSingleBtn.addEventListener("click", async () => {
    const slide = gallery.slides[currentIdx];
    const isRemote = /^https?:\/\//i.test(slide.url);
    const chosenCaption = slide.title?.trim() || gallery.caption?.trim();
    const quoteLines = formatSingleImageQuote({
      concept: gallery.concept,
      imageUrl: isRemote ? slide.url : undefined,
      vaultImagePath: isRemote ? undefined : slide.url,
      widthPx: currentWidth,
      caption: chosenCaption,
      includeCaptions: Boolean(chosenCaption),
      sourcePageUrl: slide.sourcePageUrl || (isRemote ? slide.url : undefined),
      includeSourceLinks: gallery.includeSourceLinks,
    });
    const ok = await replaceCodeBlockLines(app, el, ctx, () => quoteLines);
    if (ok) {
      new Notice(`Kept slide ${currentIdx + 1} as a single Markdown image.`);
    }
  });

  renderSlide();
}
