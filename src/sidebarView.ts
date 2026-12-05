import { Component, ItemView, MarkdownRenderer, Platform, WorkspaceLeaf } from "obsidian";
import { AIProvider, SidebarEntry, SidebarSession } from "./types";

export const PLATO_SIDEBAR_VIEW_TYPE = "plato-reader-sidebar";

export interface SidebarFocusedSelection {
  text: string;
  sectionDisplay?: string;
}

export interface SidebarModelChoice {
  provider: AIProvider;
  model: string;
  label: string;
}

export interface SidebarCallbacks {
  getSession: () => SidebarSession;
  getHistory: () => SidebarSession[];
  getActiveNoteTitle: () => string | null;
  getFocusedSelection: () => SidebarFocusedSelection | null;
  onClearFocusedSelection: () => void;
  onNewSession: () => void;
  onSelectHistorySession: (sessionId: string) => void;
  onDeleteHistorySession: (sessionId: string) => void;
  onClearHistory: () => void;
  onSubmitChat: (promptText: string, includeNoteContext: boolean) => void;
  getDefaultUseContext: () => boolean;
  onSimplifyEntry: (entryId: string) => void;
  onAddEntryToNote: (entryId: string) => Promise<void>;
  onStopEntry: (entryId: string) => void;
  onRetryEntry: (entryId: string, useNextModel: boolean) => void;
  getModelChoices: () => SidebarModelChoice[];
  onSelectModel: (provider: AIProvider, model: string, rerollEntryId?: string) => void;
  onOpenSettings: () => void;
}

function formatTimeAgo(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export class PlatoSidebarView extends ItemView {
  private readonly callbacks: SidebarCallbacks;
  private renderComponent: Component;
  private showingHistory = false;

  private noteBadgeEl!: HTMLSpanElement;
  private historyBtnEl!: HTMLButtonElement;
  private threadContainerEl!: HTMLDivElement;
  private historyContainerEl!: HTMLDivElement;
  private focusChipEl!: HTMLDivElement;
  private focusChipLabelEl!: HTMLSpanElement;
  private focusChipTextEl!: HTMLDivElement;
  private composerInputEl!: HTMLTextAreaElement;
  private sendBtnEl!: HTMLButtonElement;
  private modelSelectEl!: HTMLSelectElement;
  private useContextCheckboxEl!: HTMLInputElement;
  private useNoteContext = true;

  constructor(leaf: WorkspaceLeaf, callbacks: SidebarCallbacks) {
    super(leaf);
    this.callbacks = callbacks;
    this.renderComponent = new Component();
  }

  getViewType(): string {
    return PLATO_SIDEBAR_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "PlatoReader";
  }

  getIcon(): string {
    return "book-open";
  }

  async onOpen(): Promise<void> {
    this.renderComponent.load();
    const container = this.contentEl;
    container.empty();
    container.addClass("plato-sidebar-root");
    if (Platform.isMobile) {
      container.addClass("is-mobile");
    }

    // Top Header
    const header = container.createDiv({ cls: "plato-sidebar-header" });
    const titleWrap = header.createDiv({ cls: "plato-sidebar-title-wrap" });
    titleWrap.createSpan({ cls: "plato-sidebar-title", text: "PlatoReader" });
    this.noteBadgeEl = titleWrap.createSpan({ cls: "plato-sidebar-note-badge" });

    const headerBtns = header.createDiv({ cls: "plato-sidebar-header-actions" });

    this.historyBtnEl = headerBtns.createEl("button", {
      cls: "plato-action-btn",
      text: "History",
      attr: { type: "button", title: "View saved explanation & chat history" },
    });
    this.historyBtnEl.addEventListener("click", () => {
      this.showingHistory = !this.showingHistory;
      this.syncModeVisibility();
      if (this.showingHistory) {
        this.renderHistory();
      }
    });

    const newBtn = headerBtns.createEl("button", {
      cls: "plato-action-btn",
      text: "+ New",
      attr: { type: "button", title: "Start a new session" },
    });
    newBtn.addEventListener("click", () => {
      this.showingHistory = false;
      this.syncModeVisibility();
      this.callbacks.onNewSession();
    });

    const settingsBtn = headerBtns.createEl("button", {
      cls: "plato-action-btn",
      text: "⚙",
      attr: { type: "button", title: "PlatoReader settings", "aria-label": "Settings" },
    });
    settingsBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings();
    });

    // Main Thread & History Containers
    this.threadContainerEl = container.createDiv({ cls: "plato-sidebar-thread" });
    this.historyContainerEl = container.createDiv({ cls: "plato-sidebar-history" });
    this.historyContainerEl.style.display = "none";

    // Bottom Chat Composer
    const composer = container.createDiv({ cls: "plato-sidebar-composer" });

    // Live Focused Selection Chip (updates automatically as user highlights text in the .md file)
    this.focusChipEl = composer.createDiv({ cls: "plato-sidebar-focus-chip" });
    this.focusChipEl.style.display = "none";

    const focusHeader = this.focusChipEl.createDiv({ cls: "plato-sidebar-focus-header" });
    this.focusChipLabelEl = focusHeader.createSpan({ cls: "plato-sidebar-focus-label" });
    const clearFocusBtn = focusHeader.createEl("button", {
      cls: "plato-sidebar-focus-clear",
      text: "✕",
      attr: { type: "button", title: "Clear focused line" },
    });
    clearFocusBtn.addEventListener("click", () => {
      this.callbacks.onClearFocusedSelection();
      this.refreshFocusedSelection();
    });

    this.focusChipTextEl = this.focusChipEl.createDiv({ cls: "plato-sidebar-focus-text" });

    this.composerInputEl = composer.createEl("textarea", {
      cls: "plato-sidebar-input",
      attr: {
        rows: "2",
        placeholder: "Ask about the selected line or active note...",
      },
    });
    this.composerInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !Platform.isMobile) {
        e.preventDefault();
        this.submitComposer();
      }
    });

    this.useNoteContext = this.callbacks.getDefaultUseContext();

    const composerOptions = composer.createDiv({ cls: "plato-sidebar-composer-options" });
    const ctxLabel = composerOptions.createEl("label", {
      cls: "plato-sidebar-context-toggle",
      attr: { title: "Uncheck to ask a standalone question without sending your note (saves tokens)" },
    });
    this.useContextCheckboxEl = ctxLabel.createEl("input", { type: "checkbox" });
    this.useContextCheckboxEl.checked = this.useNoteContext;
    ctxLabel.createSpan({ text: "Use note context" });
    this.useContextCheckboxEl.addEventListener("change", () => {
      this.useNoteContext = this.useContextCheckboxEl.checked;
      this.refreshFocusedSelection();
    });

    const composerActions = composer.createDiv({ cls: "plato-sidebar-composer-actions" });
    const modelGroup = composerActions.createDiv({ cls: "plato-sidebar-model-switcher" });
    this.modelSelectEl = modelGroup.createEl("select", {
      cls: "plato-inline-model-select",
      attr: { title: "Active AI model" },
    });
    this.modelSelectEl.addEventListener("change", () => {
      const [prov, mod] = this.modelSelectEl.value.split(":::");
      if (prov && mod) {
        this.callbacks.onSelectModel(prov as AIProvider, mod);
      }
    });
    this.refreshModelSelector();

    this.sendBtnEl = composerActions.createEl("button", {
      cls: "plato-action-btn is-primary",
      text: "Ask",
      attr: { type: "button" },
    });
    this.sendBtnEl.addEventListener("click", () => {
      this.submitComposer();
    });

    this.refreshActiveNoteBadge();
    this.refreshFocusedSelection();
    await this.renderThread();
  }

  refreshModelSelector(): void {
    if (!this.modelSelectEl) return;
    const choices = this.callbacks.getModelChoices();
    this.modelSelectEl.empty();
    if (choices.length === 0) {
      this.modelSelectEl.style.display = "none";
      return;
    }
    this.modelSelectEl.style.display = "inline-block";
    choices.forEach((c, idx) => {
      const opt = this.modelSelectEl.createEl("option", {
        value: `${c.provider}:::${c.model}`,
        text: c.label,
      });
      if (idx === 0) opt.selected = true;
    });
  }

  async onClose(): Promise<void> {
    this.renderComponent.unload();
  }

  refreshActiveNoteBadge(): void {
    if (!this.noteBadgeEl) return;
    const noteTitle = this.callbacks.getActiveNoteTitle();
    if (noteTitle) {
      this.noteBadgeEl.setText(`• ${noteTitle}`);
      this.noteBadgeEl.style.display = "inline";
    } else {
      this.noteBadgeEl.setText("");
      this.noteBadgeEl.style.display = "none";
    }
  }

  refreshFocusedSelection(): void {
    if (!this.focusChipEl) return;
    if (!this.useNoteContext) {
      this.focusChipEl.style.display = "none";
      if (this.composerInputEl) {
        this.composerInputEl.placeholder = "Ask a general question (no note context sent)...";
      }
      return;
    }
    const focused = this.callbacks.getFocusedSelection();
    if (!focused || !focused.text.trim()) {
      this.focusChipEl.style.display = "none";
      if (this.composerInputEl) {
        this.composerInputEl.placeholder = "Ask about the active note...";
      }
      return;
    }

    const label = focused.sectionDisplay
      ? `Selected (${focused.sectionDisplay})`
      : "Selected line";
    this.focusChipLabelEl.setText(label);
    this.focusChipTextEl.setText(`“${focused.text}”`);
    this.focusChipEl.style.display = "flex";
    if (this.composerInputEl) {
      this.composerInputEl.placeholder = "Ask a question about this selected line...";
    }
  }

  showThreadView(): void {
    if (this.showingHistory) {
      this.showingHistory = false;
      this.syncModeVisibility();
    }
  }

  private syncModeVisibility(): void {
    if (!this.threadContainerEl || !this.historyContainerEl || !this.historyBtnEl) return;
    this.threadContainerEl.style.display = this.showingHistory ? "none" : "flex";
    this.historyContainerEl.style.display = this.showingHistory ? "flex" : "none";
    this.historyBtnEl.toggleClass("is-primary", this.showingHistory);
  }

  private submitComposer(): void {
    const val = this.composerInputEl.value.trim();
    if (!val) {
      this.composerInputEl.focus();
      return;
    }
    this.composerInputEl.value = "";
    this.showingHistory = false;
    this.syncModeVisibility();
    this.callbacks.onSubmitChat(val, this.useNoteContext);
  }

  async renderThread(scrollToBottom = false): Promise<void> {
    if (!this.threadContainerEl) return;
    this.refreshActiveNoteBadge();

    this.renderComponent.unload();
    this.renderComponent = new Component();
    this.renderComponent.load();

    this.threadContainerEl.empty();
    const session = this.callbacks.getSession();

    if (session.entries.length === 0) {
      const empty = this.threadContainerEl.createDiv({ cls: "plato-sidebar-empty" });
      empty.createDiv({ cls: "plato-sidebar-empty-title", text: "Ready to explain" });
      empty.createDiv({
        cls: "plato-sidebar-empty-desc",
        text: "Highlight any phrase in your Markdown note and click Explain — explanations stack here in order. Or ask a question below based on the opened note.",
      });
      return;
    }

    for (const entry of session.entries) {
      await this.renderEntryCard(entry);
    }

    if (scrollToBottom) {
      window.requestAnimationFrame(() => {
        this.threadContainerEl.scrollTop = this.threadContainerEl.scrollHeight;
      });
    }
  }

  private async renderEntryCard(entry: SidebarEntry): Promise<void> {
    const card = this.threadContainerEl.createDiv({
      cls: `plato-sidebar-card is-${entry.kind}`,
      attr: { "data-entry-id": entry.id },
    });

    if (entry.kind === "explain") {
      const quoteBox = card.createDiv({
        cls: "plato-quote-box is-clickable",
        attr: { title: "Click quote to inspect note context sent to AI" },
      });
      quoteBox.setText(`“${entry.promptOrSelection}”`);

      const drawer = card.createDiv({ cls: "plato-context-drawer" });
      drawer.style.display = "none";

      const drawerHeader = drawer.createDiv({ cls: "plato-context-drawer-header" });
      const drawerTitle = drawerHeader.createDiv({ cls: "plato-context-drawer-title" });
      const cleanCtx = entry.noteContext?.trim() ?? "";
      drawerTitle.createSpan({
        cls: `plato-context-dot ${cleanCtx ? "is-green" : "is-gray"}`,
      });
      const wordCount = cleanCtx ? cleanCtx.split(/\s+/).length : 0;
      drawerTitle.createSpan({
        text: cleanCtx
          ? `(${wordCount} words from ${entry.sectionDisplay || entry.noteTitle})`
          : "Highlighted text only",
      });

      if (cleanCtx) {
        const copyCtxBtn = drawerHeader.createEl("button", {
          cls: "plato-context-copy-btn",
          text: "Copy",
          attr: { type: "button" },
        });
        copyCtxBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          void navigator.clipboard.writeText(cleanCtx);
          copyCtxBtn.setText("✓");
          window.setTimeout(() => copyCtxBtn.setText("Copy"), 1000);
        });
      }

      const drawerBody = drawer.createDiv({ cls: "plato-context-drawer-body" });
      drawerBody.setText(cleanCtx || "Note context extraction was disabled.");

      quoteBox.addEventListener("click", () => {
        drawer.style.display = drawer.style.display === "none" ? "block" : "none";
      });
    } else {
      if (entry.focusedSelection) {
        const ref = card.createDiv({ cls: "plato-chat-focus-ref" });
        ref.setText(`Re: “${entry.focusedSelection}”`);
      }
      const bubble = card.createDiv({ cls: "plato-doubt-query-bubble" });
      bubble.setText(entry.promptOrSelection);
    }

    if (entry.error) {
      card.createDiv({ cls: "plato-error-text plato-sidebar-answer", text: entry.error });
      const errBtns = card.createDiv({ cls: "plato-btn-group plato-err-actions" });
      const retryBtn = errBtns.createEl("button", {
        cls: "plato-action-btn is-primary",
        text: "Retry",
        attr: { type: "button" },
      });
      retryBtn.addEventListener("click", () => {
        this.callbacks.onRetryEntry(entry.id, false);
      });
      if (this.callbacks.getModelChoices().length > 1) {
        const nextBtn = errBtns.createEl("button", {
          cls: "plato-action-btn",
          text: "Next Model ↻",
          attr: { type: "button" },
        });
        nextBtn.addEventListener("click", () => {
          this.callbacks.onRetryEntry(entry.id, true);
        });
      }
      return;
    }

    if (!entry.answerMarkdown) {
      const loading = card.createDiv({ cls: "plato-sidebar-loading" });
      const left = loading.createDiv({ cls: "plato-sidebar-loading-left" });
      left.createSpan({ cls: "plato-spinner-inline" });
      left.createSpan({
        text: entry.kind === "explain" ? "Explaining..." : "Thinking...",
      });

      const right = loading.createDiv({ cls: "plato-btn-group" });
      const stopBtn = right.createEl("button", {
        cls: "plato-stop-btn",
        text: "■ Stop",
        attr: { type: "button" },
      });
      stopBtn.addEventListener("click", () => {
        this.callbacks.onStopEntry(entry.id);
      });

      if (this.callbacks.getModelChoices().length > 1) {
        const nextBtn = right.createEl("button", {
          cls: "plato-action-btn",
          text: "Next Model ↻",
          attr: { type: "button", title: "Stop & try next configured model" },
        });
        nextBtn.addEventListener("click", () => {
          this.callbacks.onRetryEntry(entry.id, true);
        });
      }
      return;
    }

    const answerHost = card.createDiv({ cls: "plato-markdown-body plato-sidebar-answer" });
    try {
      await MarkdownRenderer.render(
        this.app,
        entry.answerMarkdown,
        answerHost,
        entry.sourcePath,
        this.renderComponent,
      );
    } catch {
      answerHost.setText(entry.answerMarkdown);
    }

    const metaRow = card.createDiv({ cls: "plato-sidebar-card-footer" });
    const modelWrap = metaRow.createDiv({ cls: "plato-sidebar-model-wrap" });
    modelWrap.createSpan({
      cls: "plato-model-badge-text",
      text: entry.modelDisplay.replace(/\s*\[Fallback\]$/, ""),
    });
    if (entry.isFallback) {
      modelWrap.createSpan({ cls: "plato-fallback-tag", text: "Fallback" });
    }

    const btnRow = metaRow.createDiv({ cls: "plato-btn-group" });
    const copyBtn = btnRow.createEl("button", {
      cls: "plato-action-btn",
      text: "Copy",
      attr: { type: "button" },
    });
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard.writeText(entry.answerMarkdown);
      copyBtn.setText("✓ Copied");
      copyBtn.addClass("is-copied");
      window.setTimeout(() => {
        copyBtn.setText("Copy");
        copyBtn.removeClass("is-copied");
      }, 1200);
    });

    const addNoteBtn = btnRow.createEl("button", {
      cls: "plato-action-btn",
      text: "+ Note",
      attr: { type: "button", title: "Insert collapsed below selected text in note" },
    });
    addNoteBtn.addEventListener("click", async () => {
      addNoteBtn.disabled = true;
      try {
        await this.callbacks.onAddEntryToNote(entry.id);
        addNoteBtn.setText("✓ Added");
        addNoteBtn.addClass("is-copied");
        window.setTimeout(() => {
          addNoteBtn.setText("+ Note");
          addNoteBtn.removeClass("is-copied");
        }, 1600);
      } finally {
        addNoteBtn.disabled = false;
      }
    });

    if (entry.kind === "explain") {
      const simplerBtn = btnRow.createEl("button", {
        cls: "plato-action-btn",
        text: "Simpler",
        attr: { type: "button" },
      });
      simplerBtn.addEventListener("click", () => {
        this.callbacks.onSimplifyEntry(entry.id);
      });
    }

    if (this.callbacks.getModelChoices().length > 1) {
      const nextBtn = btnRow.createEl("button", {
        cls: "plato-action-btn",
        text: "Next Model ↻",
        attr: { type: "button", title: "Re-generate with next configured model" },
      });
      nextBtn.addEventListener("click", () => {
        this.callbacks.onRetryEntry(entry.id, true);
      });
    }
  }

  renderHistory(): void {
    if (!this.historyContainerEl) return;
    this.historyContainerEl.empty();

    const topBar = this.historyContainerEl.createDiv({ cls: "plato-history-topbar" });
    topBar.createSpan({ cls: "plato-history-heading", text: "Saved History" });

    const history = this.callbacks.getHistory();
    if (history.length > 0) {
      const clearBtn = topBar.createEl("button", {
        cls: "plato-action-btn",
        text: "Clear all",
        attr: { type: "button" },
      });
      clearBtn.addEventListener("click", () => {
        this.callbacks.onClearHistory();
        this.renderHistory();
      });
    }

    if (history.length === 0) {
      this.historyContainerEl.createDiv({
        cls: "plato-sidebar-empty-desc",
        text: "No saved sessions yet. Explanations and sidebar chats appear here automatically.",
      });
      return;
    }

    const list = this.historyContainerEl.createDiv({ cls: "plato-history-list" });
    for (const sess of history) {
      const row = list.createDiv({ cls: "plato-history-item" });
      const info = row.createDiv({ cls: "plato-history-info" });
      info.createDiv({ cls: "plato-history-title", text: sess.title || "Untitled session" });
      info.createDiv({
        cls: "plato-history-meta",
        text: `${sess.noteTitle || "Note"} · ${sess.entries.length} item${
          sess.entries.length === 1 ? "" : "s"
        } · ${formatTimeAgo(sess.updatedAt)}`,
      });

      info.addEventListener("click", () => {
        this.showingHistory = false;
        this.syncModeVisibility();
        this.callbacks.onSelectHistorySession(sess.id);
      });

      const delBtn = row.createEl("button", {
        cls: "plato-history-delete-btn",
        text: "✕",
        attr: { type: "button", title: "Delete session" },
      });
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.callbacks.onDeleteHistorySession(sess.id);
        this.renderHistory();
      });
    }
  }
}
