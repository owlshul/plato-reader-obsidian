import { MarkdownRenderChild, Modal, Notice, TFile, requestUrl, setIcon, type App, type MarkdownPostProcessorContext } from "obsidian";
import { formatSingleImageQuote, mergeSlideIntoAdjacentImageOrGallery } from "./visualInserter";
import { extractDroppedImageCandidates } from "./visualQueryHelpers";
import type { GallerySlide, VisualGalleryData } from "./visualTypes";

const NATIVE_IMAGE_BLOB_CACHE = new Map<string, string>();
const NATIVE_IMAGE_PENDING = new Map<string, Promise<string | null>>();
const MAX_BLOB_CACHE = 80;

function inferMimeFromUrl(url: string, headerType?: string): string {
  const ct = (headerType || "").split(";")[0].trim().toLowerCase();
  if (ct.startsWith("image/")) return ct;
  if (/\.png(?:$|\?)/i.test(url)) return "image/png";
  if (/\.webp(?:$|\?)/i.test(url)) return "image/webp";
  if (/\.gif(?:$|\?)/i.test(url)) return "image/gif";
  if (/\.svg(?:$|\?)/i.test(url)) return "image/svg+xml";
  return "image/jpeg";
}

function looksLikeHtmlOrJson(buf: ArrayBuffer, headerType?: string): boolean {
  const ct = (headerType || "").toLowerCase();
  if (/text\/html|application\/json|application\/xml|text\/plain/.test(ct)) return true;
  const bytes = new Uint8Array(buf.slice(0, Math.min(32, buf.byteLength)));
  const head = Array.from(bytes, (b) => String.fromCharCode(b))
    .join("")
    .trimStart()
    .toLowerCase();
  return head.startsWith("<html") || head.startsWith("<!doc") || head.startsWith("<script") || head.startsWith("{");
}

async function fetchNativeImageObjectUrl(url: string, sourcePageUrl?: string): Promise<string | null> {
  const cleanUrl = (url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return null;

  const cached = NATIVE_IMAGE_BLOB_CACHE.get(cleanUrl);
  if (cached) return cached;

  const inflight = NATIVE_IMAGE_PENDING.get(cleanUrl);
  if (inflight) return inflight;

  const task = (async (): Promise<string | null> => {
    try {
      let referer = "";
      if (sourcePageUrl && /^https?:\/\//i.test(sourcePageUrl)) {
        referer = sourcePageUrl;
      } else {
        try {
          referer = `${new URL(cleanUrl).origin}/`;
        } catch {
          referer = "";
        }
      }

      const reqPromise = requestUrl({
        url: cleanUrl,
        method: "GET",
        headers: {
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          ...(referer ? { Referer: referer } : {}),
        },
        throw: false,
      });

      const res = await Promise.race([
        reqPromise,
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 12000)),
      ]);
      if (!res || res.status < 200 || res.status >= 300 || !res.arrayBuffer || res.arrayBuffer.byteLength < 64) {
        return null;
      }
      const headerType = res.headers?.["content-type"] || res.headers?.["Content-Type"] || "";
      if (looksLikeHtmlOrJson(res.arrayBuffer, headerType)) {
        return null;
      }

      const blob = new Blob([res.arrayBuffer], { type: inferMimeFromUrl(cleanUrl, headerType) });
      const blobUrl = URL.createObjectURL(blob);
      if (NATIVE_IMAGE_BLOB_CACHE.size >= MAX_BLOB_CACHE) {
        const oldestKey = NATIVE_IMAGE_BLOB_CACHE.keys().next().value;
        if (oldestKey) {
          NATIVE_IMAGE_BLOB_CACHE.delete(oldestKey);
        }
      }
      NATIVE_IMAGE_BLOB_CACHE.set(cleanUrl, blobUrl);
      return blobUrl;
    } catch {
      return null;
    } finally {
      NATIVE_IMAGE_PENDING.delete(cleanUrl);
    }
  })();

  NATIVE_IMAGE_PENDING.set(cleanUrl, task);
  return task;
}

export function attachNativeImageFallback(
  imgEl: HTMLImageElement,
  primaryUrl: string,
  opts?: {
    thumbnailUrl?: string;
    sourcePageUrl?: string;
    onAllFailed?: () => void;
  },
): void {
  if (imgEl.dataset.platoImgHandled === "1") return;
  imgEl.dataset.platoImgHandled = "1";
  imgEl.setAttribute("referrerpolicy", "no-referrer");
  imgEl.setAttribute("loading", "eager");

  let stage: "primary" | "primary-blob" | "thumb" | "thumb-blob" | "done" = "primary";

  const cachedPrimary = NATIVE_IMAGE_BLOB_CACHE.get(primaryUrl);
  if (cachedPrimary) {
    stage = "primary-blob";
    imgEl.src = cachedPrimary;
  }

  const handleFailure = async () => {
    if (!imgEl.isConnected) return;

    if (stage === "primary") {
      stage = "primary-blob";
      const blobUrl = await fetchNativeImageObjectUrl(primaryUrl, opts?.sourcePageUrl);
      if (blobUrl && imgEl.isConnected) {
        imgEl.src = blobUrl;
        return;
      }
    }

    const thumb = opts?.thumbnailUrl?.trim();
    if (stage === "primary-blob" && thumb && thumb !== primaryUrl) {
      stage = "thumb";
      const cachedThumb = NATIVE_IMAGE_BLOB_CACHE.get(thumb);
      if (cachedThumb) {
        stage = "thumb-blob";
        imgEl.src = cachedThumb;
        return;
      }
      imgEl.src = thumb;
      return;
    }

    if (stage === "thumb" && thumb) {
      stage = "thumb-blob";
      const thumbBlob = await fetchNativeImageObjectUrl(thumb, opts?.sourcePageUrl);
      if (thumbBlob && imgEl.isConnected) {
        imgEl.src = thumbBlob;
        return;
      }
    }

    stage = "done";
    opts?.onAllFailed?.();
  };

  imgEl.addEventListener("error", () => {
    void handleFailure();
  });

  if (imgEl.complete && imgEl.naturalWidth === 0 && /^https?:\/\//i.test(primaryUrl)) {
    void handleFailure();
  }
}

export class ImageZoomModal extends Modal {
  private readonly slides: GallerySlide[];
  private readonly concept: string;
  private idx: number;
  private readonly onChangeIndex?: (newIdx: number) => void;
  private zoomMode: "fit" | number = "fit";
  private stageEl!: HTMLDivElement;
  private imgEl!: HTMLImageElement;
  private zoomReadoutEl!: HTMLSpanElement;
  private titleElRef!: HTMLSpanElement;
  private sourceLinkEl: HTMLAnchorElement | null = null;
  private captionBarEl!: HTMLDivElement;
  private thumbButtons: HTMLButtonElement[] = [];
  private onKeyDownHandler: ((e: KeyboardEvent) => void) | null = null;
  private onWinMouseMove: ((e: MouseEvent) => void) | null = null;
  private onWinMouseUp: (() => void) | null = null;
  private onWinResize: (() => void) | null = null;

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
    const { contentEl } = this;
    contentEl.empty();

    const wrap = contentEl.createDiv({ cls: "vni-zoom-wrap" });

    // ─── Top Bar ───
    const topBar = wrap.createDiv({ cls: "vni-zoom-top" });
    this.titleElRef = topBar.createSpan({ cls: "vni-zoom-title" });

    const controls = topBar.createDiv({ cls: "vni-zoom-controls" });
    const zoomOutBtn = controls.createEl("button", {
      cls: "vni-zoom-ctrl-btn",
      attr: { type: "button", title: "Zoom out (-)", "aria-label": "Zoom out" },
    });
    setIcon(zoomOutBtn, "zoom-out");

    this.zoomReadoutEl = controls.createSpan({ cls: "vni-zoom-readout", text: "Fit" });

    const zoomInBtn = controls.createEl("button", {
      cls: "vni-zoom-ctrl-btn",
      attr: { type: "button", title: "Zoom in (+)", "aria-label": "Zoom in" },
    });
    setIcon(zoomInBtn, "zoom-in");

    const fitBtn = controls.createEl("button", {
      cls: "vni-zoom-ctrl-btn is-text",
      text: "Fit",
      attr: { type: "button", title: "Fit image to screen (0)" },
    });

    const actualBtn = controls.createEl("button", {
      cls: "vni-zoom-ctrl-btn is-text",
      text: "100%",
      attr: { type: "button", title: "Actual pixel size" },
    });

    this.sourceLinkEl = controls.createEl("a", {
      cls: "vni-zoom-ctrl-btn is-link",
      attr: { target: "_blank", rel: "noopener noreferrer", title: "Open source page" },
    });
    setIcon(this.sourceLinkEl, "external-link");

    const closeBtn = controls.createEl("button", {
      cls: "vni-zoom-ctrl-btn is-close",
      attr: { type: "button", title: "Close (Esc)", "aria-label": "Close" },
    });
    setIcon(closeBtn, "x");

    // ─── Stage + Overlay Prev/Next Arrows ───
    const stageShell = wrap.createDiv({ cls: "vni-zoom-stage-shell" });
    this.stageEl = stageShell.createDiv({ cls: "vni-zoom-stage" });

    if (this.slides.length > 1) {
      const prevArrow = stageShell.createEl("button", {
        cls: "vni-zoom-arrow vni-zoom-arrow-prev",
        attr: { type: "button", title: "Previous image (Left Arrow)", "aria-label": "Previous image" },
      });
      setIcon(prevArrow, "chevron-left");
      prevArrow.addEventListener("click", (e) => {
        e.stopPropagation();
        this.step(-1);
      });

      const nextArrow = stageShell.createEl("button", {
        cls: "vni-zoom-arrow vni-zoom-arrow-next",
        attr: { type: "button", title: "Next image (Right Arrow)", "aria-label": "Next image" },
      });
      setIcon(nextArrow, "chevron-right");
      nextArrow.addEventListener("click", (e) => {
        e.stopPropagation();
        this.step(1);
      });
    }

    this.captionBarEl = wrap.createDiv({ cls: "vni-zoom-caption" });

    // ─── Bottom Thumbnail Strip ───
    if (this.slides.length > 1) {
      const strip = wrap.createDiv({ cls: "vni-zoom-strip" });
      this.thumbButtons = this.slides.map((s, i) => {
        const tb = strip.createEl("button", {
          cls: "vni-zoom-thumb-btn",
          attr: {
            type: "button",
            title: s.title || `Image ${i + 1}`,
            "aria-label": `View image ${i + 1}`,
          },
        });
        const thumbSrc = resolveSlideSrc(this.app, s.thumbnailUrl || s.url);
        tb.createEl("img", {
          cls: "vni-zoom-thumb-img",
          attr: { src: thumbSrc, alt: s.title || `${i + 1}`, referrerpolicy: "no-referrer" },
        });
        tb.addEventListener("click", () => {
          this.goTo(i);
        });
        return tb;
      });
    }

    const stepZoom = (delta: number) => {
      const current = this.zoomMode === "fit" ? this.computeFitScale() : this.zoomMode;
      const next = Math.max(0.25, Math.min(4.0, Math.round((current + delta) * 100) / 100));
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

    this.stageEl.addEventListener("dblclick", () => {
      this.zoomMode = this.zoomMode === "fit" ? 2.0 : "fit";
      this.applyZoom();
    });

    this.stageEl.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        stepZoom(e.deltaY < 0 ? 0.15 : -0.15);
      },
      { passive: false },
    );

    // Drag-to-pan on desktop when zoomed
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;

    this.stageEl.addEventListener("mousedown", (e: MouseEvent) => {
      if (e.button !== 0 || this.zoomMode === "fit") return;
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

    // Swipe left/right to navigate when in Fit mode
    let touchStartX = 0;
    let touchStartY = 0;
    this.stageEl.addEventListener(
      "touchstart",
      (e) => {
        const t = e.changedTouches[0];
        if (!t) return;
        touchStartX = t.clientX;
        touchStartY = t.clientY;
      },
      { passive: true },
    );
    this.stageEl.addEventListener(
      "touchend",
      (e) => {
        if (this.slides.length <= 1 || this.zoomMode !== "fit") return;
        const t = e.changedTouches[0];
        if (!t) return;
        const dx = t.clientX - touchStartX;
        const dy = t.clientY - touchStartY;
        if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          this.step(dx < 0 ? 1 : -1);
        }
      },
      { passive: true },
    );

    this.onKeyDownHandler = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        this.step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        this.step(1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        stepZoom(0.25);
      } else if (e.key === "-") {
        e.preventDefault();
        stepZoom(-0.25);
      } else if (e.key === "0") {
        e.preventDefault();
        this.zoomMode = "fit";
        this.applyZoom();
      }
    };

    window.addEventListener("mousemove", this.onWinMouseMove);
    window.addEventListener("mouseup", this.onWinMouseUp);
    window.addEventListener("resize", this.onWinResize);
    window.addEventListener("keydown", this.onKeyDownHandler);

    this.renderSlideContent();
  }

  private step(delta: number): void {
    if (this.slides.length <= 1) return;
    this.goTo((this.idx + delta + this.slides.length) % this.slides.length);
  }

  private goTo(newIdx: number): void {
    this.idx = Math.max(0, Math.min(newIdx, this.slides.length - 1));
    this.zoomMode = "fit";
    this.onChangeIndex?.(this.idx);
    this.renderSlideContent();
  }

  private computeFitScale(): number {
    const natW = this.imgEl?.naturalWidth || 800;
    const natH = this.imgEl?.naturalHeight || 600;
    const rect = this.stageEl.getBoundingClientRect();
    const availW = Math.max(240, rect.width - 28);
    const availH = Math.max(200, rect.height - 28);
    return Math.max(0.2, Math.min(3.0, Math.min(availW / natW, availH / natH)));
  }

  private applyZoom(): void {
    if (!this.imgEl || !this.imgEl.isConnected) return;
    const natW = this.imgEl.naturalWidth;
    const natH = this.imgEl.naturalHeight;

    if (this.zoomMode === "fit") {
      this.imgEl.style.width = "";
      this.imgEl.style.height = "";
      this.imgEl.style.maxWidth = "100%";
      this.imgEl.style.maxHeight = "100%";
      this.stageEl.removeClass("is-zoomed");
      if (natW > 0 && natH > 0) {
        const fitPct = Math.round(this.computeFitScale() * 100);
        this.zoomReadoutEl.setText(`Fit (${fitPct}%)`);
      } else {
        this.zoomReadoutEl.setText("Fit");
      }
      return;
    }

    if (natW > 0 && natH > 0) {
      this.imgEl.style.maxWidth = "none";
      this.imgEl.style.maxHeight = "none";
      this.imgEl.style.width = `${Math.round(natW * this.zoomMode)}px`;
      this.imgEl.style.height = `${Math.round(natH * this.zoomMode)}px`;
    } else {
      this.imgEl.style.maxWidth = "none";
      this.imgEl.style.maxHeight = "none";
      this.imgEl.style.width = `${Math.round(this.zoomMode * 100)}%`;
      this.imgEl.style.height = "auto";
    }
    this.stageEl.addClass("is-zoomed");
    this.zoomReadoutEl.setText(`${Math.round(this.zoomMode * 100)}%`);
  }

  private renderSlideContent(): void {
    const slide = this.slides[this.idx];
    if (!slide) return;

    const countTag = this.slides.length > 1 ? ` (${this.idx + 1} / ${this.slides.length})` : "";
    this.titleElRef.setText(`${this.concept}${countTag}`);

    if (this.sourceLinkEl) {
      if (slide.sourcePageUrl) {
        this.sourceLinkEl.href = slide.sourcePageUrl;
        this.sourceLinkEl.style.display = "inline-flex";
      } else {
        this.sourceLinkEl.style.display = "none";
      }
    }

    this.captionBarEl.setText(slide.title?.trim() || "");
    this.captionBarEl.style.display = slide.title?.trim() ? "block" : "none";

    this.thumbButtons.forEach((btn, i) => {
      btn.toggleClass("is-active", i === this.idx);
    });
    this.thumbButtons[this.idx]?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
      inline: "nearest",
    });

    this.stageEl.empty();
    const resolvedMain = resolveSlideSrc(this.app, slide.url);
    const resolvedThumb = slide.thumbnailUrl ? resolveSlideSrc(this.app, slide.thumbnailUrl) : undefined;
    this.imgEl = this.stageEl.createEl("img", {
      cls: "vni-zoom-img",
      attr: {
        src: resolvedMain,
        alt: slide.title || this.concept,
        referrerpolicy: "no-referrer",
        loading: "eager",
        draggable: "false",
      },
    });
    this.imgEl.addEventListener("load", () => this.applyZoom());
    attachNativeImageFallback(this.imgEl, resolvedMain, {
      thumbnailUrl: resolvedThumb,
      sourcePageUrl: slide.sourcePageUrl,
    });
    window.requestAnimationFrame(() => this.applyZoom());
  }

  onClose(): void {
    if (this.onKeyDownHandler) {
      window.removeEventListener("keydown", this.onKeyDownHandler);
      this.onKeyDownHandler = null;
    }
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

function resolveSlideSrc(app: App, rawUrl: string, sourcePath = ""): string {
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("data:")) {
    return trimmed;
  }
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }
  const direct = app.vault.getAbstractFileByPath(trimmed) ?? app.vault.getAbstractFileByPath(decoded);
  if (direct instanceof TFile) {
    return app.vault.getResourcePath(direct);
  }
  const linked = app.metadataCache?.getFirstLinkpathDest?.(decoded, sourcePath);
  if (linked instanceof TFile) {
    return app.vault.getResourcePath(linked);
  }
  const bare = decoded.split("/").pop() || decoded;
  const inAttachments = app.vault.getAbstractFileByPath(`attachments/${bare}`);
  if (inAttachments instanceof TFile) {
    return app.vault.getResourcePath(inAttachments);
  }
  return trimmed;
}

function sanitizeAttachmentExt(fileName: string, mime?: string): string {
  const m = /\.([a-zA-Z0-9]+)$/.exec(fileName);
  if (m?.[1] && /^(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(m[1])) {
    return m[1].toLowerCase();
  }
  if (mime?.includes("png")) return "png";
  if (mime?.includes("webp")) return "webp";
  if (mime?.includes("gif")) return "gif";
  if (mime?.includes("svg")) return "svg";
  return "jpg";
}

async function saveBinaryToVaultAttachment(
  app: App,
  sourcePath: string,
  buffer: ArrayBuffer,
  rawName: string,
  mime?: string,
): Promise<string> {
  const ext = sanitizeAttachmentExt(rawName, mime);
  const baseRaw = rawName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const fileName = `${baseRaw || `image-${Date.now()}`}.${ext}`;
  const fileManager = app.fileManager as unknown as {
    getAvailablePathForAttachment?: (filename: string, sourcePath?: string) => Promise<string>;
  };
  let targetPath = "";
  if (typeof fileManager.getAvailablePathForAttachment === "function") {
    targetPath = await fileManager.getAvailablePathForAttachment(fileName, sourcePath);
  }
  if (!targetPath) {
    targetPath = fileName;
  }
  const dir = targetPath.includes("/") ? targetPath.slice(0, targetPath.lastIndexOf("/")) : "";
  if (dir && !app.vault.getAbstractFileByPath(dir)) {
    await app.vault.createFolder(dir).catch(() => undefined);
  }
  await app.vault.createBinary(targetPath, buffer);
  return targetPath;
}

export async function saveDataImageUriToVault(
  app: App,
  sourcePath: string,
  dataUri: string,
  titleHint?: string,
): Promise<string | null> {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i.exec(dataUri.trim());
  if (!m?.[2]) return null;
  try {
    const binStr = atob(m[2].replace(/\s+/g, ""));
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    return await saveBinaryToVaultAttachment(
      app,
      sourcePath,
      bytes.buffer,
      titleHint || "dropped-image",
      m[1],
    );
  } catch {
    return null;
  }
}

export function hasImageInDataTransfer(dt: DataTransfer | null, allowPlainText = false): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      if (f.type.startsWith("image/") || /\.(?:png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(f.name)) {
        return true;
      }
    }
  }
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === "file" && (!item.type || item.type.startsWith("image/"))) {
        return true;
      }
    }
  }
  const types = Array.from(dt.types || []);
  if (types.some((t) => /^obsidian/i.test(t))) return false;
  if (types.some((t) => /html|uri-list|files|public\.url|moz-url|image/i.test(t))) return true;
  if (allowPlainText && types.length > 0) return true;
  return false;
}

export async function resolveDroppedSlidesFromDataTransfer(
  app: App,
  sourcePath: string,
  dt: DataTransfer | null,
  allowAnyHttpUrl: boolean,
): Promise<GallerySlide[]> {
  if (!dt) return [];

  const html = dt.getData("text/html") || "";
  const uriList = dt.getData("text/uri-list") || "";
  const plainText = dt.getData("text/plain") || "";
  const extracted = extractDroppedImageCandidates({
    html,
    uriList,
    plainText,
    allowAnyHttpUrl,
  });

  const slides: GallerySlide[] = [];
  const seen = new Set<string>();
  const addSlide = (s: GallerySlide) => {
    const k = s.url.trim().toLowerCase();
    if (!k || seen.has(k)) return;
    seen.add(k);
    slides.push(s);
  };

  for (const cand of extracted) {
    if (cand.url.startsWith("data:image/")) {
      const savedPath = await saveDataImageUriToVault(
        app,
        sourcePath,
        cand.url,
        cand.title || "dropped-image",
      );
      if (savedPath) {
        addSlide({ url: savedPath, ...(cand.title ? { title: cand.title } : {}) });
      }
      continue;
    }

    addSlide({
      url: cand.url,
      ...(cand.sourcePageUrl ? { sourcePageUrl: cand.sourcePageUrl } : {}),
      ...(cand.title ? { title: cand.title } : {}),
    });
  }

  // Handle dragged local image files (from Finder / desktop / Files app)
  if (slides.length === 0 && dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      if (!file.type.startsWith("image/") && !/\.(?:png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(file.name)) {
        continue;
      }
      try {
        const buf = await file.arrayBuffer();
        const savedPath = await saveBinaryToVaultAttachment(app, sourcePath, buf, file.name, file.type);
        const title = file.name.replace(/\.[^.]+$/, "").trim();
        addSlide({ url: savedPath, ...(title ? { title } : {}) });
      } catch {
        // Skip unreadable dropped file
      }
    }
  }

  return slides;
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
      if (nextLines.length === 0) {
        if (section.lineStart > 0 && lines[section.lineStart - 1] === "" && lines[section.lineStart] === "") {
          lines.splice(section.lineStart, 1);
        } else if (section.lineStart === 0 && lines[0] === "") {
          lines.splice(0, 1);
        }
      }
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
  const stopCmLeak = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, a, .vni-gallery-resize-handle, .vni-gallery-slide")) {
      e.stopPropagation();
    }
  };
  card.addEventListener("mousedown", stopCmLeak);
  card.addEventListener("pointerdown", stopCmLeak);

  const stage = card.createDiv({ cls: "vni-gallery-stage" });

  const dropOverlay = stage.createDiv({ cls: "vni-gallery-drop-overlay" });
  const frontHalf = dropOverlay.createDiv({ cls: "vni-gallery-drop-half is-front" });
  frontHalf.createDiv({ cls: "vni-gallery-drop-plus", text: "+" });
  frontHalf.createDiv({ cls: "vni-gallery-drop-label", text: "Add to Front" });
  const backHalf = dropOverlay.createDiv({ cls: "vni-gallery-drop-half is-back" });
  backHalf.createDiv({ cls: "vni-gallery-drop-plus", text: "+" });
  backHalf.createDiv({ cls: "vni-gallery-drop-label", text: "Add Behind" });

  const computeDropSide = (e: DragEvent): "front" | "back" => {
    const rect = stage.getBoundingClientRect();
    return e.clientX < rect.left + rect.width / 2 ? "front" : "back";
  };

  const clearDropOverlay = () => {
    stage.removeClass("is-drop-target");
    frontHalf.removeClass("is-active");
    backHalf.removeClass("is-active");
  };

  const updateDropOverlay = (e: DragEvent) => {
    const side = computeDropSide(e);
    stage.addClass("is-drop-target");
    frontHalf.toggleClass("is-active", side === "front");
    backHalf.toggleClass("is-active", side === "back");
  };

  el.addEventListener(
    "dragenter",
    (e: DragEvent) => {
      if (!hasImageInDataTransfer(e.dataTransfer, true)) return;
      e.preventDefault();
      e.stopPropagation();
      updateDropOverlay(e);
    },
    true,
  );

  el.addEventListener(
    "dragover",
    (e: DragEvent) => {
      if (!hasImageInDataTransfer(e.dataTransfer, true)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      updateDropOverlay(e);
    },
    true,
  );

  el.addEventListener(
    "dragleave",
    (e: DragEvent) => {
      const related = e.relatedTarget as Node | null;
      if (related && el.contains(related)) return;
      clearDropOverlay();
    },
    true,
  );

  window.addEventListener("dragend", clearDropOverlay, { passive: true });
  const lifecycle = new MarkdownRenderChild(el);
  lifecycle.onunload = () => window.removeEventListener("dragend", clearDropOverlay);
  ctx.addChild(lifecycle);

  el.addEventListener(
    "drop",
    async (e: DragEvent) => {
      if (!hasImageInDataTransfer(e.dataTransfer, true)) return;
      e.preventDefault();
      e.stopPropagation();
      const side = computeDropSide(e);
      clearDropOverlay();

      const droppedSlides = await resolveDroppedSlidesFromDataTransfer(
        app,
        ctx.sourcePath,
        e.dataTransfer,
        true,
      );
      if (droppedSlides.length === 0) return;

      let nextTotal = gallery.slides.length;
      const ok = await replaceCodeBlockLines(app, el, ctx, (blockLines) => {
        const merged = mergeSlideIntoAdjacentImageOrGallery(
          blockLines.join("\n"),
          0,
          droppedSlides,
          { position: side },
        );
        if (!merged.merged) return null;
        nextTotal = merged.totalSlides ?? nextTotal;
        return merged.content.split(/\r?\n/);
      });
      if (ok) {
        new Notice(
          `Added slide to ${side === "front" ? "front of" : "end of"} "${gallery.concept}" (${nextTotal} slides).`,
        );
      }
    },
    true,
  );

  const deleteBtn = stage.createEl("button", {
    cls: "vni-gallery-delete-btn",
    attr: { title: "Delete carousel", "aria-label": "Delete carousel", type: "button" },
  });
  deleteBtn.innerHTML =
    `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>`;
  deleteBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  deleteBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await replaceCodeBlockLines(app, el, ctx, () => []);
    if (ok) {
      new Notice("Removed carousel from note.");
    }
  });
  const applyStageSize = (w: number): number => {
    const clamped = Math.round(Math.max(220, Math.min(960, w)));
    currentWidth = clamped;
    const rowH = Math.max(125, Math.round(clamped * 0.56));
    stage.style.width = "100%";
    stage.style.maxWidth = "100%";
    stage.style.height = "auto";
    stage.style.setProperty("--vni-row-height", `${rowH}px`);
    return rowH;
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

  const track = stage.createDiv({
    cls: `vni-gallery-track${total <= 1 ? " is-single" : ""}`,
  });

  let prevOverlayBtn: HTMLButtonElement | null = null;
  let nextOverlayBtn: HTMLButtonElement | null = null;
  if (total > 1) {
    prevOverlayBtn = stage.createEl("button", {
      text: "‹",
      cls: "vni-gallery-arrow vni-gallery-arrow-prev",
      attr: { "aria-label": "Scroll left", type: "button" },
    });
    nextOverlayBtn = stage.createEl("button", {
      text: "›",
      cls: "vni-gallery-arrow vni-gallery-arrow-next",
      attr: { "aria-label": "Scroll right", type: "button" },
    });
  }

  const controls = card.createDiv({ cls: "vni-gallery-controls" });
  const navGroup = controls.createDiv({ cls: "vni-gallery-nav" });
  const counterEl = navGroup.createEl("span", { cls: "vni-gallery-counter" });
  const dotsWrap = navGroup.createDiv({ cls: "vni-gallery-dots" });

  const actionGroup = controls.createDiv({ cls: "vni-gallery-actions" });
  const saveDefaultBtn = actionGroup.createEl("button", {
    text: "Add to Cover",
    cls: "vni-gallery-action-btn",
    attr: { title: "Make this image Slide 1 (cover) of the carousel", type: "button" },
  });
  const pinSingleBtn = actionGroup.createEl("button", {
    text: "Keep Only This",
    cls: "vni-gallery-action-btn",
    attr: { title: "Replace slideshow with this single plain Markdown image", type: "button" },
  });
  let removeSlideBtn: HTMLButtonElement | null = null;
  if (total > 1) {
    removeSlideBtn = actionGroup.createEl("button", {
      text: "Remove Slide",
      cls: "vni-gallery-action-btn is-danger",
      attr: { title: "Remove only this image from carousel", type: "button" },
    });
  }

  const captionBox = card.createDiv({ cls: "vni-gallery-caption" });

  if (total <= 1) {
    dotsWrap.style.display = "none";
  }

  const slideEls: HTMLElement[] = [];
  const sizeBadges: HTMLElement[] = [];

  const updateActiveUI = (scrollIntoView = false) => {
    const slide = gallery.slides[currentIdx];

    slideEls.forEach((elItem, idx) => {
      elItem.toggleClass("is-active", total > 1 && idx === currentIdx);
    });
    if (scrollIntoView && total > 1) {
      slideEls[currentIdx]?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "nearest",
      });
    }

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
          updateActiveUI(true);
        });
      }
    }

    if (total <= 1) {
      saveDefaultBtn.style.display = "none";
    } else {
      saveDefaultBtn.style.display = "";
      const isCurrentCover = currentIdx === 0 && savedIdx === 0;
      saveDefaultBtn.setText(isCurrentCover ? "Cover ✓" : "Add to Cover");
      saveDefaultBtn.toggleClass("is-active", isCurrentCover);
    }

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

  const openZoom = (idx: number) => {
    new ImageZoomModal(app, gallery.slides, gallery.concept, idx, (newIdx) => {
      currentIdx = newIdx;
      updateActiveUI(true);
    }).open();
  };

  gallery.slides.forEach((slide, idx) => {
    const slideFrame = track.createDiv({
      cls: "vni-gallery-slide vni-gallery-img-frame",
      attr: { tabindex: "0" },
    });
    slideEls.push(slideFrame);

    const resolvedMain = resolveSlideSrc(app, slide.url, ctx.sourcePath);
    const resolvedThumb = slide.thumbnailUrl ? resolveSlideSrc(app, slide.thumbnailUrl, ctx.sourcePath) : undefined;
    const img = slideFrame.createEl("img", {
      cls: "vni-gallery-img",
      attr: {
        src: resolvedMain,
        alt: slide.title || gallery.concept,
        title: total > 1
          ? "Click to select · Click again or use expand icon to zoom"
          : "Click to zoom",
        referrerpolicy: "no-referrer",
        loading: "eager",
        draggable: "false",
      },
    });

    const zoomBtn = slideFrame.createEl("button", {
      cls: "vni-gallery-zoom-btn",
      attr: { title: "Zoom image", "aria-label": "Zoom image", type: "button" },
    });
    setIcon(zoomBtn, "maximize-2");
    zoomBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      currentIdx = idx;
      updateActiveUI(false);
      openZoom(idx);
    });

    const sizeBadge = slideFrame.createDiv({ cls: "vni-gallery-size-badge" });
    sizeBadges.push(sizeBadge);

    const cornerHandle = slideFrame.createDiv({
      cls: "vni-gallery-resize-handle",
      attr: { title: "Drag image corner to resize", "aria-label": "Resize carousel height" },
    });

    cornerHandle.addEventListener("pointerdown", (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const startW = currentWidth;
      let moved = false;

      stage.addClass("is-resizing");
      const startH = Math.max(125, Math.round(startW * 0.56));
      sizeBadge.setText(`${startH} px`);
      try {
        cornerHandle.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if unsupported
      }

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const delta = Math.abs(dy) >= Math.abs(dx) ? dy / 0.56 : dx * 1.4;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        const nextW = Math.max(220, Math.min(960, Math.round(startW + delta)));
        const nextH = applyStageSize(nextW);
        sizeBadge.setText(`${nextH} px`);
      };

      const finish = async () => {
        cornerHandle.removeEventListener("pointermove", onMove);
        cornerHandle.removeEventListener("pointerup", finish);
        cornerHandle.removeEventListener("pointercancel", finish);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        stage.removeClass("is-resizing");
        if (moved) {
          await persistWidth(currentWidth);
        }
      };

      cornerHandle.addEventListener("pointermove", onMove);
      cornerHandle.addEventListener("pointerup", finish);
      cornerHandle.addEventListener("pointercancel", finish);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
    });

    slideFrame.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".vni-gallery-resize-handle, .vni-gallery-zoom-btn")) return;
      if (total <= 1 || currentIdx === idx) {
        openZoom(idx);
      } else {
        currentIdx = idx;
        updateActiveUI(true);
      }
    });

    attachNativeImageFallback(img, resolvedMain, {
      thumbnailUrl: resolvedThumb,
      sourcePageUrl: slide.sourcePageUrl,
      onAllFailed: () => {
        img.remove();
        const broken = slideFrame.createDiv({ cls: "vni-gallery-broken" });
        broken.setText("Image couldn't load directly — use Open site ↗.");
        slideFrame.insertBefore(broken, sizeBadge);
      },
    });
  });

  const step = (delta: number) => {
    if (total <= 1) return;
    currentIdx = (currentIdx + delta + total) % total;
    updateActiveUI(true);
  };

  const scrollStrip = (delta: number) => {
    if (total <= 1) return;
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    if (maxScroll <= 8) {
      step(delta);
      return;
    }
    const stride = Math.max(200, Math.round(track.clientWidth * 0.68));
    if (delta > 0 && track.scrollLeft >= maxScroll - 8) {
      track.scrollTo({ left: 0, behavior: "smooth" });
      currentIdx = 0;
      updateActiveUI(false);
    } else if (delta < 0 && track.scrollLeft <= 8) {
      track.scrollTo({ left: maxScroll, behavior: "smooth" });
      currentIdx = total - 1;
      updateActiveUI(false);
    } else {
      track.scrollBy({ left: delta * stride, behavior: "smooth" });
    }
  };

  prevOverlayBtn?.addEventListener("click", () => scrollStrip(-1));
  nextOverlayBtn?.addEventListener("click", () => scrollStrip(1));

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
    const selected = gallery.slides[currentIdx];
    const reordered =
      currentIdx === 0
        ? gallery.slides
        : [selected, ...gallery.slides.filter((_, idx) => idx !== currentIdx)];
    const nextData: VisualGalleryData = {
      ...gallery,
      widthPx: currentWidth,
      activeIndex: 0,
      slides: reordered,
    };
    const ok = await replaceCodeBlockLines(app, el, ctx, () => [
      "```visual-gallery",
      JSON.stringify(nextData, null, 2),
      "```",
    ]);
    if (ok) {
      new Notice(`Moved slide ${currentIdx + 1} to cover (Slide 1) for "${gallery.concept}".`);
    }
  });

  const buildSingleImageLines = (slide: GallerySlide) => {
    const isRemote = /^https?:\/\//i.test(slide.url);
    const chosenCaption = slide.title?.trim() || gallery.caption?.trim();
    return formatSingleImageQuote({
      concept: gallery.concept,
      imageUrl: isRemote ? slide.url : undefined,
      vaultImagePath: isRemote ? undefined : slide.url,
      widthPx: currentWidth,
      caption: chosenCaption,
      includeCaptions: Boolean(chosenCaption),
      sourcePageUrl: slide.sourcePageUrl || (isRemote ? slide.url : undefined),
      includeSourceLinks: gallery.includeSourceLinks,
    });
  };

  pinSingleBtn.addEventListener("click", async () => {
    const slide = gallery.slides[currentIdx];
    const quoteLines = buildSingleImageLines(slide);
    const ok = await replaceCodeBlockLines(app, el, ctx, () => quoteLines);
    if (ok) {
      new Notice(`Kept slide ${currentIdx + 1} as a single Markdown image.`);
    }
  });

  removeSlideBtn?.addEventListener("click", async () => {
    if (gallery.slides.length <= 1) return;
    const removedNum = currentIdx + 1;
    const remaining = gallery.slides.filter((_, idx) => idx !== currentIdx);

    if (remaining.length === 1) {
      const quoteLines = buildSingleImageLines(remaining[0]);
      const ok = await replaceCodeBlockLines(app, el, ctx, () => quoteLines);
      if (ok) {
        new Notice(`Removed slide ${removedNum} (1 image left).`);
      }
      return;
    }

    const nextIdx = Math.min(currentIdx, remaining.length - 1);
    const nextData: VisualGalleryData = {
      ...gallery,
      widthPx: currentWidth,
      activeIndex: nextIdx,
      slides: remaining,
    };
    const ok = await replaceCodeBlockLines(app, el, ctx, () => [
      "```visual-gallery",
      JSON.stringify(nextData, null, 2),
      "```",
    ]);
    if (ok) {
      new Notice(`Removed slide ${removedNum} (${remaining.length} remaining).`);
    }
  });

  updateActiveUI(false);
}
