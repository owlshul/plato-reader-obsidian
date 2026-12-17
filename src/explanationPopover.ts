import { App, Component, MarkdownRenderer, Notice, Platform, setIcon } from "obsidian";
import { SelectionAnchorRect } from "./floatingPill";
import { AIProvider } from "./types";

export interface PopoverModelChoice {
  provider: AIProvider;
  model: string;
  label: string;
}

export interface PopoverCallbacks {
  onRequestSimpler: () => void;
  onSubmitDoubt: (doubtText: string) => Promise<string>;
  onSubmitQuickQuestion: (questionText: string) => void;
  onOpenSettings: () => void;
  onAddToNote: (selection: string, explanationMarkdown: string, sourcePath: string) => Promise<void>;
  onStopRequest: () => void;
  onRetryRequest: () => void;
  onNextModel: () => void;
  getModelChoices: () => PopoverModelChoice[];
  onSelectModel: (provider: AIProvider, model: string) => void;
}

export class ExplanationPopover {
  private readonly app: App;
  private readonly callbacks: PopoverCallbacks;
  private readonly root: HTMLDivElement;
  private readonly headerEl: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly badgeEl: HTMLSpanElement;
  private readonly pinBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly resizeHandleEl: HTMLDivElement;

  private renderComponent: Component;
  private isPinned: boolean;
  private isOpen = false;
  private isLoading = false;
  private hasPositionedOnce = false;
  private currentExplanationMarkdown = "";
  private currentNoteContext = "";
  private currentSourcePath = "";
  private slowLoadingTimer: number | null = null;
  private activeScrollEl: HTMLElement | null = null;
  private hoveringChromeEdge = false;

  // Drag & resize state (mouse + touch)
  private dragPending = false;
  private dragActive = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private suppressNextClick = false;

  private resizeActive = false;
  private resizeStartX = 0;
  private resizeStartY = 0;
  private resizeStartW = 0;
  private resizeStartH = 0;

  private readonly onDocMouseMove: (e: MouseEvent) => void;
  private readonly onDocMouseUp: () => void;
  private readonly onDocTouchMove: (e: TouchEvent) => void;
  private readonly onDocTouchEnd: () => void;
  private readonly onDocPointerDown: (e: Event) => void;
  private readonly onDocKeyDown: (e: KeyboardEvent) => void;
  private readonly onViewportChange: () => void;

  constructor(app: App, defaultPinned: boolean, callbacks: PopoverCallbacks) {
    this.app = app;
    this.callbacks = callbacks;
    this.isPinned = defaultPinned;
    this.renderComponent = new Component();
    this.renderComponent.load();

    this.root = document.createElement("div");
    this.root.className = "plato-popover";
    if (Platform.isMobile) {
      this.root.classList.add("is-mobile");
    }
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", "PlatoReader Explanation");

    this.headerEl = document.createElement("div");
    this.headerEl.className = "plato-popover-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "plato-popover-title-group";

    this.titleEl = document.createElement("span");
    this.titleEl.className = "plato-popover-title";
    this.titleEl.textContent = "Note";

    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "plato-popover-badge";

    titleGroup.appendChild(this.titleEl);
    titleGroup.appendChild(this.badgeEl);

    const headerActions = document.createElement("div");
    headerActions.className = "plato-popover-header-actions";

    this.pinBtn = document.createElement("button");
    this.pinBtn.type = "button";
    this.pinBtn.className = "plato-popover-pin-btn";
    this.pinBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.isPinned = !this.isPinned;
      this.updatePinAppearance();
    });

    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "plato-popover-close-btn";
    setIcon(this.closeBtn, "x");
    this.closeBtn.setAttribute("aria-label", "Close");
    this.closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.close();
    });

    headerActions.appendChild(this.pinBtn);
    headerActions.appendChild(this.closeBtn);

    this.headerEl.appendChild(titleGroup);
    this.headerEl.appendChild(headerActions);

    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "plato-popover-body";

    this.root.addEventListener("mousemove", (e: MouseEvent) => {
      if (!this.isOpen || !this.activeScrollEl) return;
      const r = this.root.getBoundingClientRect();
      const nearTop = e.clientY - r.top <= 34;
      const nearBottom = r.bottom - e.clientY <= 44;
      this.hoveringChromeEdge = nearTop || nearBottom;
      if (this.hoveringChromeEdge) {
        this.root.classList.remove("is-chrome-hidden");
      }
    });

    this.root.addEventListener("mouseleave", () => {
      this.hoveringChromeEdge = false;
      if (!this.isOpen || !this.activeScrollEl) return;
      const scrollable = this.activeScrollEl.scrollHeight > this.activeScrollEl.clientHeight + 8;
      if (
        scrollable &&
        this.activeScrollEl.scrollTop > 18 &&
        !this.root.querySelector(".plato-doubt-bar:focus-within")
      ) {
        this.root.classList.add("is-chrome-hidden");
      }
    });

    // Touch + mouse resize grip in bottom-right corner
    this.resizeHandleEl = document.createElement("div");
    this.resizeHandleEl.className = "plato-popover-resize-handle";
    this.resizeHandleEl.setAttribute("aria-label", "Resize popup");
    this.resizeHandleEl.setAttribute("title", "Drag to resize");

    this.root.appendChild(this.headerEl);
    this.root.appendChild(this.bodyEl);
    this.root.appendChild(this.resizeHandleEl);
    document.body.appendChild(this.root);

    this.updatePinAppearance();

    const beginDragPending = (clientX: number, clientY: number) => {
      const rect = this.root.getBoundingClientRect();
      this.dragPending = true;
      this.dragActive = false;
      this.dragStartX = clientX;
      this.dragStartY = clientY;
      this.dragOffsetX = clientX - rect.left;
      this.dragOffsetY = clientY - rect.top;
    };

    const promoteDragIfMoved = (clientX: number, clientY: number): boolean => {
      if (this.dragActive) return true;
      if (!this.dragPending) return false;
      if (Math.hypot(clientX - this.dragStartX, clientY - this.dragStartY) < 4) {
        return false;
      }
      this.dragPending = false;
      this.dragActive = true;
      this.suppressNextClick = true;
      window.getSelection()?.removeAllRanges();
      this.root.classList.add("is-dragging");
      return true;
    };

    const moveDrag = (clientX: number, clientY: number) => {
      if (!this.dragActive) return;
      const { width: vw, height: vh, offsetTop } = this.getViewportBounds();
      const width = this.root.offsetWidth || 480;
      const height = this.root.offsetHeight || 320;
      const x = Math.max(8, Math.min(clientX - this.dragOffsetX, vw - width - 8));
      const y = Math.max(offsetTop + 8, Math.min(clientY - this.dragOffsetY, offsetTop + vh - height - 8));
      this.root.style.left = `${Math.round(x)}px`;
      this.root.style.top = `${Math.round(y)}px`;
    };

    const startResize = (clientX: number, clientY: number) => {
      this.resizeActive = true;
      const rect = this.root.getBoundingClientRect();
      this.resizeStartX = clientX;
      this.resizeStartY = clientY;
      this.resizeStartW = rect.width;
      this.resizeStartH = rect.height;
      this.root.classList.add("is-resizing");
    };

    const moveResize = (clientX: number, clientY: number) => {
      if (!this.resizeActive) return;
      const { width: vw, height: vh, offsetTop } = this.getViewportBounds();
      const rect = this.root.getBoundingClientRect();
      const minW = Platform.isMobile ? 280 : 340;
      const minH = 210;
      const maxW = Math.max(minW, vw - rect.left - 8);
      const maxH = Math.max(minH, offsetTop + vh - rect.top - 8);

      const nextW = Math.max(minW, Math.min(this.resizeStartW + (clientX - this.resizeStartX), maxW));
      const nextH = Math.max(minH, Math.min(this.resizeStartH + (clientY - this.resizeStartY), maxH));
      this.root.style.width = `${Math.round(nextW)}px`;
      this.root.style.height = `${Math.round(nextH)}px`;
    };

    const endInteractions = () => {
      this.dragPending = false;
      if (this.dragActive) {
        this.dragActive = false;
        this.root.classList.remove("is-dragging");
        window.setTimeout(() => {
          this.suppressNextClick = false;
        }, 0);
      }
      if (this.resizeActive) {
        this.resizeActive = false;
        this.root.classList.remove("is-resizing");
      }
    };

    // Swallow click that immediately follows a body drag (e.g. from quote box)
    this.root.addEventListener(
      "click",
      (e) => {
        if (!this.suppressNextClick) return;
        this.suppressNextClick = false;
        e.preventDefault();
        e.stopPropagation();
      },
      true,
    );

    // Drag window from top bar, bottom bar gaps, or empty/between-text space in body (Alt+drag works anywhere)
    this.root.addEventListener("mousedown", (e) => {
      this.suppressNextClick = false;
      if (e.button !== 0 || this.resizeActive) return;
      const target = e.target as HTMLElement | null;
      if (this.isInteractiveDragExclusion(target) || this.isOnScrollbar(target, e.clientX)) {
        return;
      }
      const inChromeBar = Boolean(target?.closest(".plato-popover-header, .plato-popover-bottom-dock"));
      if (!inChromeBar && !e.altKey && this.isPointOverText(e.clientX, e.clientY)) {
        return;
      }
      beginDragPending(e.clientX, e.clientY);
      e.preventDefault();
    });

    // Touch drag on non-scrollable chrome bars (keeps scrollArea touch-scrolling intact)
    this.root.addEventListener(
      "touchstart",
      (e) => {
        this.suppressNextClick = false;
        if (this.resizeActive) return;
        const target = e.target as HTMLElement | null;
        if (this.isInteractiveDragExclusion(target)) return;
        if (!target?.closest(".plato-popover-header, .plato-popover-bottom-dock, .plato-loading-box")) {
          return;
        }
        const touch = e.touches[0];
        if (!touch) return;
        beginDragPending(touch.clientX, touch.clientY);
      },
      { passive: true },
    );

    // Corner resize (mouse & touch)
    this.resizeHandleEl.addEventListener("mousedown", (e) => {
      startResize(e.clientX, e.clientY);
      e.preventDefault();
      e.stopPropagation();
    });

    this.resizeHandleEl.addEventListener(
      "touchstart",
      (e) => {
        const touch = e.touches[0];
        if (!touch) return;
        startResize(touch.clientX, touch.clientY);
        e.preventDefault();
        e.stopPropagation();
      },
      { passive: false },
    );

    this.onDocMouseMove = (e: MouseEvent) => {
      if (promoteDragIfMoved(e.clientX, e.clientY)) moveDrag(e.clientX, e.clientY);
      if (this.resizeActive) moveResize(e.clientX, e.clientY);
    };
    this.onDocMouseUp = () => endInteractions();

    this.onDocTouchMove = (e: TouchEvent) => {
      if (!this.dragPending && !this.dragActive && !this.resizeActive) return;
      const touch = e.touches[0];
      if (!touch) return;
      if (promoteDragIfMoved(touch.clientX, touch.clientY) || this.resizeActive) {
        e.preventDefault();
      }
      if (this.dragActive) moveDrag(touch.clientX, touch.clientY);
      if (this.resizeActive) moveResize(touch.clientX, touch.clientY);
    };
    this.onDocTouchEnd = () => endInteractions();

    this.onDocPointerDown = (e: Event) => {
      if (!this.isOpen || this.isPinned) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (this.root.contains(target) || target.closest(".plato-floating-pill")) return;
      this.close();
    };

    this.onDocKeyDown = (e: KeyboardEvent) => {
      if (!this.isOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    };

    this.onViewportChange = () => {
      if (!this.isOpen) return;
      this.clampToViewport();
    };

    document.addEventListener("mousemove", this.onDocMouseMove);
    document.addEventListener("mouseup", this.onDocMouseUp);
    document.addEventListener("touchmove", this.onDocTouchMove, { passive: false });
    document.addEventListener("touchend", this.onDocTouchEnd);
    document.addEventListener("mousedown", this.onDocPointerDown);
    document.addEventListener("touchstart", this.onDocPointerDown, { passive: true });
    document.addEventListener("keydown", this.onDocKeyDown, true);
    window.visualViewport?.addEventListener("resize", this.onViewportChange);
    window.addEventListener("resize", this.onViewportChange);
  }

  private isInteractiveDragExclusion(target: HTMLElement | null): boolean {
    if (!target) return true;
    return Boolean(
      target.closest(
        "button, input, textarea, select, option, a, label, [contenteditable='true'], .plato-popover-resize-handle, .plato-more-menu, .plato-context-drawer-body, .plato-context-copy-btn",
      ),
    );
  }

  private isOnScrollbar(target: HTMLElement | null, clientX: number): boolean {
    const scrollEl = target?.closest(".plato-explanation-scroll, .plato-context-drawer-body") as HTMLElement | null;
    if (!scrollEl) return false;
    const rect = scrollEl.getBoundingClientRect();
    return scrollEl.scrollHeight > scrollEl.clientHeight && clientX >= rect.left + scrollEl.clientWidth;
  }

  private isPointOverText(clientX: number, clientY: number): boolean {
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    if (typeof doc.caretRangeFromPoint !== "function") return false;
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return false;
    const node = range.startContainer;
    const text = node.textContent ?? "";
    if (!text.trim()) return false;

    const hitsGlyph = (idx: number): boolean => {
      if (idx < 0 || idx >= text.length) return false;
      if (/\s/.test(text[idx])) return false;
      const charRange = document.createRange();
      charRange.setStart(node, idx);
      charRange.setEnd(node, idx + 1);
      for (const r of Array.from(charRange.getClientRects())) {
        if (
          clientX >= r.left - 3 &&
          clientX <= r.right + 3 &&
          clientY >= r.top - 2 &&
          clientY <= r.bottom + 2
        ) {
          return true;
        }
      }
      return false;
    };

    const offset = range.startOffset;
    return hitsGlyph(offset) || hitsGlyph(offset - 1);
  }

  getBoundingRect(): SelectionAnchorRect | null {
    if (!this.isOpen) return null;
    const r = this.root.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  setDefaultPinned(pinned: boolean): void {
    this.isPinned = pinned;
    this.updatePinAppearance();
  }

  private getViewportBounds(): { width: number; height: number; offsetTop: number } {
    const vv = window.visualViewport;
    return {
      width: vv?.width ?? window.innerWidth,
      height: vv?.height ?? window.innerHeight,
      offsetTop: vv?.offsetTop ?? 0,
    };
  }

  private clampToViewport(): void {
    const { width: vw, height: vh, offsetTop } = this.getViewportBounds();
    this.root.style.maxHeight = `${Math.max(200, Math.round(vh - 20))}px`;
    this.root.style.maxWidth = `${Math.max(280, Math.round(vw - 16))}px`;
    const rect = this.root.getBoundingClientRect();
    const w = rect.width || Math.min(490, vw - 20);
    const h = rect.height || Math.min(360, vh - 20);
    const left = Math.max(8, Math.min(rect.left, vw - w - 8));
    const top = Math.max(offsetTop + 8, Math.min(rect.top, offsetTop + vh - h - 8));
    this.root.style.left = `${Math.round(left)}px`;
    this.root.style.top = `${Math.round(top)}px`;
  }

  private updatePinAppearance(): void {
    this.pinBtn.empty();
    const iconSpan = this.pinBtn.createSpan({ cls: "plato-pin-icon" });
    setIcon(iconSpan, "pin");
    this.pinBtn.createSpan({ text: this.isPinned ? "Pinned" : "Pin" });
    this.pinBtn.classList.toggle("is-pinned", this.isPinned);
  }

  private updateHeader(title: string, badge?: string): void {
    this.titleEl.textContent = title || "Note";
    this.badgeEl.textContent = badge ? `• ${badge}` : "";
    this.badgeEl.style.display = badge ? "inline" : "none";
  }

  private openAndPosition(anchor?: SelectionAnchorRect): void {
    const wasOpen = this.isOpen;
    this.isOpen = true;
    this.root.classList.add("is-open");

    if (!this.isPinned || !this.hasPositionedOnce || !wasOpen) {
      if (!this.hasPositionedOnce || !this.isPinned) {
        this.positionNear(anchor);
        this.hasPositionedOnce = true;
      }
    }
    this.clampToViewport();
  }

  private positionNear(anchor?: SelectionAnchorRect): void {
    const { width: vw, height: vh, offsetTop } = this.getViewportBounds();
    const width = Math.min(490, vw - 24);
    const height = Math.min(Platform.isMobile ? 430 : 360, vh - 24);
    const margin = 12;

    if (!anchor) {
      const x = Math.round((vw - width) / 2);
      const y = Math.round(offsetTop + Math.max(24, (vh - height) / 3));
      this.root.style.left = `${x}px`;
      this.root.style.top = `${y}px`;
      return;
    }

    const midX = (anchor.left + anchor.right) / 2;
    let x = midX - width / 2;
    let y = anchor.bottom + 12;

    if (y + height > offsetTop + vh - margin) {
      const aboveY = anchor.top - height - 12;
      if (aboveY >= offsetTop + margin) {
        y = aboveY;
      }
    }

    x = Math.max(margin, Math.min(x, vw - width - margin));
    y = Math.max(offsetTop + margin, Math.min(y, offsetTop + vh - height - margin));

    this.root.style.left = `${Math.round(x)}px`;
    this.root.style.top = `${Math.round(y)}px`;
  }

  private resetRenderComponent(): void {
    this.renderComponent.unload();
    this.renderComponent = new Component();
    this.renderComponent.load();
  }

  private async copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  private clearSlowTimer(): void {
    if (this.slowLoadingTimer !== null) {
      window.clearTimeout(this.slowLoadingTimer);
      this.slowLoadingTimer = null;
    }
  }

  private resetChromeState(overlayChrome = false): void {
    this.hoveringChromeEdge = false;
    this.root.classList.remove("is-chrome-hidden");
    this.root.classList.toggle("is-overlay-chrome", overlayChrome);
  }

  showLoading(params: {
    selection: string;
    noteTitle: string;
    sectionDisplay?: string;
    status?: string;
    anchor?: SelectionAnchorRect;
  }): void {
    this.clearSlowTimer();
    this.activeScrollEl = null;
    this.resetChromeState(false);
    this.isLoading = true;
    this.updateHeader(params.noteTitle, params.sectionDisplay);
    this.bodyEl.empty();

    const quote = this.bodyEl.createDiv({ cls: "plato-quote-box" });
    quote.setText(`“${params.selection}”`);

    const loadingBox = this.bodyEl.createDiv({ cls: "plato-loading-box" });
    loadingBox.createDiv({ cls: "plato-spinner" });
    const statusEl = loadingBox.createDiv({ cls: "plato-status-text" });
    statusEl.setText(params.status ?? "Reading note context...");

    const actionRow = loadingBox.createDiv({ cls: "plato-loading-actions" });
    const stopBtn = actionRow.createEl("button", {
      cls: "plato-stop-btn",
      text: "■ Stop",
      attr: { type: "button" },
    });
    stopBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.callbacks.onStopRequest();
    });

    const choices = this.callbacks.getModelChoices();
    if (choices.length > 1) {
      this.slowLoadingTimer = window.setTimeout(() => {
        this.slowLoadingTimer = null;
        if (!this.isLoading || !actionRow.isConnected) return;
        const nextBtn = actionRow.createEl("button", {
          cls: "plato-action-btn",
          text: "Next Model",
          attr: { type: "button", title: "Taking too long — switch to the next AI model" },
        });
        nextBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.callbacks.onNextModel();
        });
      }, 3000);
    }

    this.openAndPosition(params.anchor);
  }

  updateStatus(status: string): void {
    const statusEl = this.bodyEl.querySelector(".plato-status-text");
    if (statusEl) {
      statusEl.textContent = status;
    }
  }

  async showExplanation(params: {
    selection: string;
    noteTitle: string;
    sectionDisplay?: string;
    sourcePath: string;
    modelDisplay: string;
    isFallback: boolean;
    noteContext: string | null;
    explanationMarkdown: string;
  }): Promise<void> {
    this.clearSlowTimer();
    this.isLoading = false;
    this.resetChromeState(true);
    this.currentExplanationMarkdown = params.explanationMarkdown;
    this.currentNoteContext = params.noteContext ?? "";
    this.currentSourcePath = params.sourcePath;
    this.updateHeader(params.noteTitle, params.sectionDisplay);

    this.resetRenderComponent();
    this.bodyEl.empty();

    const scrollArea = this.bodyEl.createDiv({ cls: "plato-explanation-scroll" });
    this.activeScrollEl = scrollArea;

    const quoteBox = scrollArea.createDiv({
      cls: "plato-quote-box is-clickable",
      attr: { title: "Tap quote to inspect note context sent to AI" },
    });
    quoteBox.setText(`“${params.selection}”`);

    const drawer = scrollArea.createDiv({ cls: "plato-context-drawer" });
    drawer.style.display = "none";

    const drawerHeader = drawer.createDiv({ cls: "plato-context-drawer-header" });
    const drawerTitle = drawerHeader.createDiv({ cls: "plato-context-drawer-title" });
    drawerTitle.createSpan({
      cls: `plato-context-dot ${this.currentNoteContext ? "is-green" : "is-gray"}`,
    });

    const cleanCtx = this.currentNoteContext.trim();
    const wordCount = cleanCtx ? cleanCtx.split(/\s+/).length : 0;
    const titleLabel = drawerTitle.createSpan();
    titleLabel.setText(
      cleanCtx
        ? `(${wordCount} words context from ${params.sectionDisplay ?? params.noteTitle})`
        : "Privacy: Highlighted text only",
    );

    if (cleanCtx) {
      const copyCtxBtn = drawerHeader.createEl("button", {
        cls: "plato-context-copy-btn",
        text: "Copy Text",
        attr: { type: "button" },
      });
      copyCtxBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.copyText(this.currentNoteContext);
        copyCtxBtn.setText("Copied");
        window.setTimeout(() => copyCtxBtn.setText("Copy Text"), 1200);
      });
    }

    const drawerBody = drawer.createDiv({ cls: "plato-context-drawer-body" });
    drawerBody.setText(
      cleanCtx ||
        "Note context extraction is disabled in settings. Only your highlighted text was sent.",
    );

    quoteBox.addEventListener("click", () => {
      drawer.style.display = drawer.style.display === "none" ? "block" : "none";
    });

    const explanationHost = scrollArea.createDiv({ cls: "plato-markdown-body" });
    await this.renderMarkdownInto(explanationHost, params.explanationMarkdown);

    const footerBadge = scrollArea.createDiv({ cls: "plato-model-footer-badge" });
    const choices = this.callbacks.getModelChoices();
    if (choices.length > 1) {
      const selectEl = footerBadge.createEl("select", {
        cls: "plato-inline-model-select",
        attr: { title: "Switch model & re-run" },
      });
      const currentClean = params.modelDisplay.replace(/\s*\[Fallback\]$/, "");
      for (const c of choices) {
        const opt = selectEl.createEl("option", {
          value: `${c.provider}:::${c.model}`,
          text: c.label,
        });
        if (c.label === currentClean) opt.selected = true;
      }
      selectEl.addEventListener("change", () => {
        const [prov, mod] = selectEl.value.split(":::");
        if (prov && mod) {
          this.callbacks.onSelectModel(prov as AIProvider, mod);
        }
      });
    } else {
      const badgeText = footerBadge.createSpan({ cls: "plato-model-badge-text" });
      badgeText.setText(params.modelDisplay.replace(/\s*\[Fallback\]$/, ""));
    }
    if (params.isFallback) {
      footerBadge.createSpan({ cls: "plato-fallback-tag", text: "Fallback" });
    }

    const doubtThread = scrollArea.createDiv({ cls: "plato-doubt-thread" });

    const bottomDock = this.bodyEl.createDiv({ cls: "plato-popover-bottom-dock" });
    const doubtBar = bottomDock.createDiv({ cls: "plato-doubt-bar" });
    doubtBar.style.display = "none";

    const doubtInput = doubtBar.createEl("input", {
      cls: "plato-doubt-input",
      attr: {
        type: "text",
        placeholder: "Ask a follow-up question...",
      },
    });
    const doubtAskBtn = doubtBar.createEl("button", {
      cls: "plato-action-btn",
      text: "Ask",
      attr: { type: "button" },
    });

    const submitDoubt = async () => {
      const text = doubtInput.value.trim();
      if (!text) return;
      doubtInput.value = "";

      const item = doubtThread.createDiv({ cls: "plato-doubt-item" });
      item.createDiv({ cls: "plato-doubt-query-bubble", text });
      const replyBox = item.createDiv({ cls: "plato-doubt-reply-box is-pending" });
      replyBox.createSpan({ cls: "plato-spinner-inline" });
      replyBox.createSpan({ text: " Thinking..." });
      scrollArea.scrollTop = scrollArea.scrollHeight;

      try {
        const answerMd = await this.callbacks.onSubmitDoubt(text);
        replyBox.removeClass("is-pending");
        replyBox.empty();
        await this.renderMarkdownInto(replyBox, answerMd);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        replyBox.removeClass("is-pending");
        replyBox.setText(`Could not answer follow-up: ${msg}`);
      }
      scrollArea.scrollTop = scrollArea.scrollHeight;
    };

    doubtAskBtn.addEventListener("click", () => {
      void submitDoubt();
    });
    doubtInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void submitDoubt();
      }
    });
    doubtInput.addEventListener("focus", () => {
      window.setTimeout(() => this.clampToViewport(), 250);
    });

    const bottomBar = bottomDock.createDiv({ cls: "plato-bottom-bar" });
    const btnGroup = bottomBar.createDiv({ cls: "plato-btn-group" });

    const runCopy = async (onDone?: () => void) => {
      const ok = await this.copyText(this.currentExplanationMarkdown);
      if (ok && onDone) onDone();
    };

    const runAddToNote = async (triggerBtn?: HTMLButtonElement, onDone?: () => void) => {
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        await this.callbacks.onAddToNote(
          params.selection,
          this.currentExplanationMarkdown,
          this.currentSourcePath,
        );
        if (onDone) onDone();
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
    };

    const toggleDoubtBar = () => {
      const show = doubtBar.style.display === "none";
      doubtBar.style.display = show ? "flex" : "none";
      if (show) {
        this.root.classList.remove("is-chrome-hidden");
        doubtInput.focus();
        window.setTimeout(() => this.clampToViewport(), 250);
      }
    };

    if (Platform.isMobile) {
      const simplerBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "Simpler",
        attr: { type: "button" },
      });
      simplerBtn.addEventListener("click", () => {
        this.callbacks.onRequestSimpler();
      });

      const followUpBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "Follow-up",
        attr: { type: "button" },
      });
      followUpBtn.addEventListener("click", toggleDoubtBar);

      const moreWrap = bottomBar.createDiv({ cls: "plato-more-wrap" });
      const moreBtn = moreWrap.createEl("button", {
        cls: "plato-more-btn",
        attr: {
          type: "button",
          title: "More actions",
          "aria-label": "More actions",
          "aria-expanded": "false",
        },
      });
      setIcon(moreBtn, "more-vertical");

      const moreMenu = moreWrap.createDiv({ cls: "plato-more-menu" });
      moreMenu.style.display = "none";

      const closeMenu = () => {
        moreMenu.style.display = "none";
        moreBtn.setAttribute("aria-expanded", "false");
        moreBtn.removeClass("is-active");
      };

      const addMenuItem = (
        iconName: string,
        label: string,
        onClick: (itemEl: HTMLButtonElement) => void | Promise<void>,
      ): HTMLButtonElement => {
        const item = moreMenu.createEl("button", {
          cls: "plato-more-item",
          attr: { type: "button" },
        });
        const ic = item.createSpan({ cls: "plato-more-item-icon" });
        setIcon(ic, iconName);
        item.createSpan({ text: label });
        item.addEventListener("click", (e) => {
          e.stopPropagation();
          void onClick(item);
        });
        return item;
      };

      addMenuItem("copy", "Copy", async () => {
        await runCopy(() => {
          closeMenu();
          new Notice("Copied explanation.");
        });
      });

      addMenuItem("file-plus", "+ Note", async (itemEl) => {
        await runAddToNote(itemEl, () => closeMenu());
      });

      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const isShowing = moreMenu.style.display !== "none";
        if (isShowing) {
          closeMenu();
        } else {
          moreMenu.style.display = "flex";
          moreBtn.setAttribute("aria-expanded", "true");
          moreBtn.addClass("is-active");
        }
      });

      this.bodyEl.addEventListener("click", (e) => {
        if (moreMenu.style.display !== "none" && !moreWrap.contains(e.target as Node)) {
          closeMenu();
        }
      });
    } else {
      const simplerBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "Simpler",
        attr: { type: "button" },
      });
      simplerBtn.addEventListener("click", () => {
        this.callbacks.onRequestSimpler();
      });

      const followUpBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "Follow-up",
        attr: { type: "button" },
      });
      followUpBtn.addEventListener("click", toggleDoubtBar);

      const copyBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "Copy",
        attr: { type: "button" },
      });
      copyBtn.addEventListener("click", () => {
        void runCopy(() => {
          copyBtn.setText("Copied");
          copyBtn.addClass("is-copied");
          window.setTimeout(() => {
            copyBtn.setText("Copy");
            copyBtn.removeClass("is-copied");
          }, 1400);
        });
      });

      const addNoteBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "+ Note",
        attr: { type: "button", title: "Insert collapsed below selected text" },
      });
      addNoteBtn.addEventListener("click", async () => {
        await runAddToNote(addNoteBtn, () => {
          addNoteBtn.setText("Added");
          addNoteBtn.addClass("is-copied");
          window.setTimeout(() => {
            addNoteBtn.setText("+ Note");
            addNoteBtn.removeClass("is-copied");
          }, 1600);
        });
      });
    }

    // Responsively auto-hide overlay header & bottom dock on scroll down; reveal on deliberate scroll up
    let lastScrollTop = 0;
    let downDist = 0;
    let upDist = 0;
    let lastChromeToggleAt = 0;
    scrollArea.addEventListener(
      "scroll",
      () => {
        const maxScroll = Math.max(0, scrollArea.scrollHeight - scrollArea.clientHeight);
        if (maxScroll <= 48) {
          this.root.classList.remove("is-chrome-hidden");
          lastScrollTop = 0;
          downDist = 0;
          upDist = 0;
          return;
        }
        // Clamp rubber-band overscroll so bounce at top/bottom never flips scroll direction
        const st = Math.max(0, Math.min(scrollArea.scrollTop, maxScroll));
        const delta = st - lastScrollTop;
        lastScrollTop = st;
        const now = Date.now();
        if (st <= 8) {
          downDist = 0;
          upDist = 0;
          if (this.root.classList.contains("is-chrome-hidden")) {
            this.root.classList.remove("is-chrome-hidden");
            lastChromeToggleAt = now;
          }
          return;
        }
        if (now - lastChromeToggleAt < 220) return;
        if (delta > 0) {
          upDist = 0;
          downDist += delta;
          const doubtOpen = doubtBar.style.display !== "none" || document.activeElement === doubtInput;
          if (
            downDist > 18 &&
            st > 20 &&
            !this.hoveringChromeEdge &&
            !doubtOpen &&
            !this.root.classList.contains("is-chrome-hidden")
          ) {
            this.root.classList.add("is-chrome-hidden");
            lastChromeToggleAt = now;
            downDist = 0;
          }
        } else if (delta < 0) {
          downDist = 0;
          upDist += -delta;
          // Ignore micro-bounce near the bottom; require deliberate upward scroll (> 24px)
          if (upDist > 24 && this.root.classList.contains("is-chrome-hidden")) {
            this.root.classList.remove("is-chrome-hidden");
            lastChromeToggleAt = now;
            upDist = 0;
          }
        }
      },
      { passive: true },
    );

    this.isOpen = true;
    this.root.classList.add("is-open");
    this.clampToViewport();
  }

  showQuickAsk(params: { modelDisplay: string; noteTitle?: string; initialText?: string }): void {
    this.clearSlowTimer();
    this.activeScrollEl = null;
    this.resetChromeState(false);
    this.updateHeader("Quick Ask", params.noteTitle ? `${params.noteTitle}` : params.modelDisplay);
    this.bodyEl.empty();

    const note = this.bodyEl.createDiv({ cls: "plato-ask-header-note" });
    note.createSpan({ text: "Paste text or ask a question (" });
    note.createEl("strong", { text: params.modelDisplay });
    note.createSpan({ text: ")" });

    const textarea = this.bodyEl.createEl("textarea", {
      cls: "plato-quick-ask-input",
      attr: {
        placeholder: "Paste text or type your question...\nEnter to send, Shift+Enter for new line",
      },
    });
    if (params.initialText) {
      textarea.value = params.initialText;
    }

    const submit = () => {
      const val = textarea.value.trim();
      if (!val) {
        textarea.focus();
        return;
      }
      this.callbacks.onSubmitQuickQuestion(val);
    };

    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    });

    const bottomBar = this.bodyEl.createDiv({ cls: "plato-bottom-bar" });
    const btnGroup = bottomBar.createDiv({ cls: "plato-btn-group" });

    const askBtn = btnGroup.createEl("button", {
      cls: "plato-action-btn is-primary",
      text: "Ask",
      attr: { type: "button" },
    });
    askBtn.addEventListener("click", submit);

    const settingsBtn = btnGroup.createEl("button", {
      cls: "plato-action-btn",
      text: "Settings",
      attr: { type: "button" },
    });
    settingsBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings();
    });

    bottomBar.createDiv({
      cls: "plato-hint-text",
      text: Platform.isMobile ? "Tap Ask to send" : "Enter to send · Esc to close",
    });

    this.openAndPosition();
    window.setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }, 20);
  }

  showError(params: { selection: string; errorMessage: string }): void {
    this.clearSlowTimer();
    this.activeScrollEl = null;
    this.resetChromeState(false);
    this.isLoading = false;
    this.bodyEl.empty();

    const quote = this.bodyEl.createDiv({ cls: "plato-quote-box" });
    quote.setText(`“${params.selection}”`);

    const errScroll = this.bodyEl.createDiv({ cls: "plato-explanation-scroll plato-error-text" });
    errScroll.setText(params.errorMessage);

    const bottomBar = this.bodyEl.createDiv({ cls: "plato-bottom-bar" });
    const btnGroup = bottomBar.createDiv({ cls: "plato-btn-group" });

    const retryBtn = btnGroup.createEl("button", {
      cls: "plato-action-btn is-primary",
      text: "Retry",
      attr: { type: "button" },
    });
    retryBtn.addEventListener("click", () => {
      this.callbacks.onRetryRequest();
    });

    if (this.callbacks.getModelChoices().length > 1) {
      const nextModelBtn = btnGroup.createEl("button", {
        cls: "plato-action-btn",
        text: "Next Model ↻",
        attr: { type: "button" },
      });
      nextModelBtn.addEventListener("click", () => {
        this.callbacks.onNextModel();
      });
    }

    const settingsBtn = btnGroup.createEl("button", {
      cls: "plato-action-btn",
      text: "Settings",
      attr: { type: "button" },
    });
    settingsBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings();
    });
    if (!Platform.isMobile) {
      bottomBar.createDiv({ cls: "plato-hint-text", text: "Esc to close" });
    }

    this.isOpen = true;
    this.root.classList.add("is-open");
    this.clampToViewport();
  }

  close(): void {
    this.clearSlowTimer();
    this.activeScrollEl = null;
    this.dragPending = false;
    this.dragActive = false;
    this.suppressNextClick = false;
    this.root.classList.remove("is-dragging", "is-resizing");
    this.resetChromeState(false);
    if (this.isLoading) {
      this.isLoading = false;
      this.callbacks.onStopRequest();
    }
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove("is-open");
  }

  private async renderMarkdownInto(container: HTMLElement, markdown: string): Promise<void> {
    try {
      await MarkdownRenderer.render(
        this.app,
        markdown,
        container,
        this.currentSourcePath,
        this.renderComponent,
      );
    } catch {
      container.setText(markdown);
    }
  }

  destroy(): void {
    this.clearSlowTimer();
    this.renderComponent.unload();
    document.removeEventListener("mousemove", this.onDocMouseMove);
    document.removeEventListener("mouseup", this.onDocMouseUp);
    document.removeEventListener("touchmove", this.onDocTouchMove);
    document.removeEventListener("touchend", this.onDocTouchEnd);
    document.removeEventListener("mousedown", this.onDocPointerDown);
    document.removeEventListener("touchstart", this.onDocPointerDown);
    document.removeEventListener("keydown", this.onDocKeyDown, true);
    window.visualViewport?.removeEventListener("resize", this.onViewportChange);
    window.removeEventListener("resize", this.onViewportChange);
    this.root.remove();
  }
}
