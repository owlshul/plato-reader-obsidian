import { App, Component, MarkdownRenderer, Platform } from "obsidian";
import { SelectionAnchorRect } from "./floatingPill";

export interface PopoverCallbacks {
  onRequestSimpler: () => void;
  onSubmitDoubt: (doubtText: string) => Promise<string>;
  onSubmitQuickQuestion: (questionText: string) => void;
  onOpenSettings: () => void;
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

  private renderComponent: Component;
  private isPinned: boolean;
  private isOpen = false;
  private hasPositionedOnce = false;
  private currentExplanationMarkdown = "";
  private currentNoteContext = "";
  private currentSourcePath = "";

  // Drag state (mouse + touch)
  private dragActive = false;
  private dragOffsetX = 0;
  private dragOffsetY = 0;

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
    this.closeBtn.textContent = "✕";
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

    this.root.appendChild(this.headerEl);
    this.root.appendChild(this.bodyEl);
    document.body.appendChild(this.root);

    this.updatePinAppearance();

    const startDrag = (clientX: number, clientY: number) => {
      this.dragActive = true;
      const rect = this.root.getBoundingClientRect();
      this.dragOffsetX = clientX - rect.left;
      this.dragOffsetY = clientY - rect.top;
      this.root.classList.add("is-dragging");
    };

    const moveDrag = (clientX: number, clientY: number) => {
      if (!this.dragActive) return;
      const vv = window.visualViewport;
      const vw = vv?.width ?? window.innerWidth;
      const vh = vv?.height ?? window.innerHeight;
      const width = this.root.offsetWidth || 480;
      const height = this.root.offsetHeight || 320;
      const x = Math.max(8, Math.min(clientX - this.dragOffsetX, vw - width - 8));
      const y = Math.max(8, Math.min(clientY - this.dragOffsetY, vh - height - 8));
      this.root.style.left = `${Math.round(x)}px`;
      this.root.style.top = `${Math.round(y)}px`;
    };

    const endDrag = () => {
      if (!this.dragActive) return;
      this.dragActive = false;
      this.root.classList.remove("is-dragging");
    };

    // Mouse drag
    this.headerEl.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      startDrag(e.clientX, e.clientY);
      e.preventDefault();
    });

    // Touch drag (iPad)
    this.headerEl.addEventListener(
      "touchstart",
      (e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        const touch = e.touches[0];
        if (!touch) return;
        startDrag(touch.clientX, touch.clientY);
      },
      { passive: true },
    );

    this.onDocMouseMove = (e: MouseEvent) => moveDrag(e.clientX, e.clientY);
    this.onDocMouseUp = () => endDrag();

    this.onDocTouchMove = (e: TouchEvent) => {
      if (!this.dragActive) return;
      const touch = e.touches[0];
      if (!touch) return;
      e.preventDefault();
      moveDrag(touch.clientX, touch.clientY);
    };
    this.onDocTouchEnd = () => endDrag();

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
    const rect = this.root.getBoundingClientRect();
    const w = rect.width || Math.min(490, vw - 20);
    const h = rect.height || Math.min(360, vh - 20);
    const left = Math.max(8, Math.min(rect.left, vw - w - 8));
    const top = Math.max(offsetTop + 8, Math.min(rect.top, offsetTop + vh - h - 8));
    this.root.style.left = `${Math.round(left)}px`;
    this.root.style.top = `${Math.round(top)}px`;
  }

  private updatePinAppearance(): void {
    if (this.isPinned) {
      this.pinBtn.textContent = "📍 Pinned";
      this.pinBtn.classList.add("is-pinned");
    } else {
      this.pinBtn.textContent = "📌 Pin";
      this.pinBtn.classList.remove("is-pinned");
    }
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
    const height = Math.min(Platform.isMobile ? 380 : 360, vh - 24);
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

  showLoading(params: {
    selection: string;
    noteTitle: string;
    sectionDisplay?: string;
    status?: string;
    anchor?: SelectionAnchorRect;
  }): void {
    this.updateHeader(params.noteTitle, params.sectionDisplay);
    this.bodyEl.empty();

    const quote = this.bodyEl.createDiv({ cls: "plato-quote-box" });
    quote.setText(`“${params.selection}”`);

    const loadingBox = this.bodyEl.createDiv({ cls: "plato-loading-box" });
    loadingBox.createDiv({ cls: "plato-spinner" });
    const statusEl = loadingBox.createDiv({ cls: "plato-status-text" });
    statusEl.setText(params.status ?? "Reading note context...");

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
    this.currentExplanationMarkdown = params.explanationMarkdown;
    this.currentNoteContext = params.noteContext ?? "";
    this.currentSourcePath = params.sourcePath;
    this.updateHeader(params.noteTitle, params.sectionDisplay);

    this.resetRenderComponent();
    this.bodyEl.empty();

    // 1. Clickable Quote Box -> toggles Context Drawer
    const quoteBox = this.bodyEl.createDiv({
      cls: "plato-quote-box is-clickable",
      attr: { title: "Tap quote to inspect note context sent to AI" },
    });
    quoteBox.setText(`“${params.selection}”`);

    const drawer = this.bodyEl.createDiv({ cls: "plato-context-drawer" });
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
        copyCtxBtn.setText("✓ Copied");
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

    // 2. Scrollable Markdown Explanation + Model Attribution + Doubt Thread
    const scrollArea = this.bodyEl.createDiv({ cls: "plato-explanation-scroll" });
    const explanationHost = scrollArea.createDiv({ cls: "plato-markdown-body" });
    await this.renderMarkdownInto(explanationHost, params.explanationMarkdown);

    const footerBadge = scrollArea.createDiv({ cls: "plato-model-footer-badge" });
    const badgeText = footerBadge.createSpan({ cls: "plato-model-badge-text" });
    badgeText.setText(params.modelDisplay.replace(/\s*\[Fallback\]$/, ""));
    if (params.isFallback) {
      footerBadge.createSpan({ cls: "plato-fallback-tag", text: "Fallback" });
    }

    const doubtThread = scrollArea.createDiv({ cls: "plato-doubt-thread" });

    // 3. Expandable Follow-up Doubt Bar
    const doubtBar = this.bodyEl.createDiv({ cls: "plato-doubt-bar" });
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
        replyBox.setText(`⚠️ Could not answer follow-up: ${msg}`);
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

    // 4. Bottom Action Bar
    const bottomBar = this.bodyEl.createDiv({ cls: "plato-bottom-bar" });
    const btnGroup = bottomBar.createDiv({ cls: "plato-btn-group" });

    const copyBtn = btnGroup.createEl("button", {
      cls: "plato-action-btn",
      text: "Copy",
      attr: { type: "button" },
    });
    copyBtn.addEventListener("click", () => {
      void this.copyText(this.currentExplanationMarkdown);
      copyBtn.setText("✓ Copied");
      copyBtn.addClass("is-copied");
      window.setTimeout(() => {
        copyBtn.setText("Copy");
        copyBtn.removeClass("is-copied");
      }, 1400);
    });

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
    followUpBtn.addEventListener("click", () => {
      const show = doubtBar.style.display === "none";
      doubtBar.style.display = show ? "flex" : "none";
      if (show) {
        doubtInput.focus();
        window.setTimeout(() => this.clampToViewport(), 250);
      }
    });

    if (!Platform.isMobile) {
      bottomBar.createDiv({ cls: "plato-hint-text", text: "Esc to close" });
    }

    this.isOpen = true;
    this.root.classList.add("is-open");
    this.clampToViewport();
  }

  showQuickAsk(params: { modelDisplay: string; noteTitle?: string; initialText?: string }): void {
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
    this.bodyEl.empty();

    const quote = this.bodyEl.createDiv({ cls: "plato-quote-box" });
    quote.setText(`“${params.selection}”`);

    const errScroll = this.bodyEl.createDiv({ cls: "plato-explanation-scroll plato-error-text" });
    errScroll.setText(params.errorMessage);

    const bottomBar = this.bodyEl.createDiv({ cls: "plato-bottom-bar" });
    const settingsBtn = bottomBar.createEl("button", {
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
