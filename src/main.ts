import { Editor, MarkdownView, Menu, Notice, Platform, Plugin, TFile, requestUrl } from "obsidian";
import {
  PlatoAIService,
  RequestAbortedError,
  getOrderedModelCandidates,
  hasAnyConfiguredKey,
} from "./aiService";
import { extractNoteContext, insertCollapsedCalloutBelowSelection } from "./context";
import { ExplanationPopover } from "./explanationPopover";
import { FloatingExplainPill, SelectionAnchorRect } from "./floatingPill";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
import { PlatoReaderSettingTab } from "./settingsTab";
import { PLATO_SIDEBAR_VIEW_TYPE, PlatoSidebarView } from "./sidebarView";
import {
  AIProvider,
  DoubtTurn,
  PROVIDERS,
  PlatoReaderSettings,
  SidebarEntry,
  SidebarSession,
  buildChainFromLegacyFields,
  createDefaultSettings,
  syncLegacyFieldsFromChain,
} from "./types";

interface CapturedSelection {
  text: string;
  noteTitle: string;
  sourcePath: string;
  noteText: string;
  startOffset?: number;
  endOffset?: number;
  startLine?: number;
  endLine?: number;
  anchor?: SelectionAnchorRect;
}

interface ActivePopoverState {
  mode: "explain" | "quickAsk";
  selection: string;
  noteTitle: string;
  sourcePath: string;
  sectionDisplay: string;
  noteContext: string | null;
  explanationMarkdown: string;
  doubtHistory: DoubtTurn[];
  anchor?: SelectionAnchorRect;
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export default class PlatoReaderPlugin extends Plugin {
  settings: PlatoReaderSettings = createDefaultSettings();
  aiService!: PlatoAIService;

  private pill!: FloatingExplainPill;
  private popover!: ExplanationPopover;
  private pillTimer: number | null = null;
  private pendingSelection: CapturedSelection | null = null;
  private sidebarFocusedSelection: CapturedSelection | null = null;
  private activePopover: ActivePopoverState | null = null;
  private lastMarkdownFile: TFile | null = null;
  private requestCounter = 0;
  private currentSession: SidebarSession = this.createEmptySession();
  private activePopoverController: AbortController | null = null;
  private lastPopoverRequest: {
    mode: "explain" | "quickAsk";
    captured?: CapturedSelection;
    simpler?: boolean;
    precomputedContext?: string | null;
    precomputedSectionDisplay?: string;
    questionText?: string;
  } | null = null;
  private sidebarControllers = new Map<string, AbortController>();

  async onload(): Promise<void> {
    await this.loadSettings();

    this.aiService = new PlatoAIService(async (params) => {
      if (params.signal?.aborted) {
        throw new RequestAbortedError();
      }
      const reqPromise = requestUrl({
        url: params.url,
        method: params.method,
        headers: params.headers,
        body: params.body,
        throw: false,
      });
      const response = params.signal
        ? await new Promise<Awaited<typeof reqPromise>>((resolve, reject) => {
            const onAbort = () => reject(new RequestAbortedError());
            params.signal!.addEventListener("abort", onAbort, { once: true });
            reqPromise.then(
              (res) => {
                params.signal?.removeEventListener("abort", onAbort);
                resolve(res);
              },
              (err) => {
                params.signal?.removeEventListener("abort", onAbort);
                reject(err);
              },
            );
          })
        : await reqPromise;

      return {
        status: response.status,
        json: response.json,
        text: response.text,
      };
    });

    this.registerView(PLATO_SIDEBAR_VIEW_TYPE, (leaf) => {
      return new PlatoSidebarView(leaf, {
        getSession: () => this.currentSession,
        getHistory: () => this.settings.history,
        getActiveNoteTitle: () => this.getTargetMarkdownFile()?.basename ?? null,
        getFocusedSelection: () => {
          if (!this.sidebarFocusedSelection) return null;
          const s = this.sidebarFocusedSelection;
          const lineLabel = s.startLine
            ? s.endLine && s.endLine !== s.startLine
              ? `Lines ${s.startLine}–${s.endLine}`
              : `Line ${s.startLine}`
            : undefined;
          return { text: s.text, sectionDisplay: lineLabel };
        },
        onClearFocusedSelection: () => {
          this.sidebarFocusedSelection = null;
        },
        onNewSession: () => {
          this.currentSession = this.createEmptySession();
          void this.refreshOpenSidebars(false);
        },
        onSelectHistorySession: (sessionId) => {
          const found = this.settings.history.find((s) => s.id === sessionId);
          if (!found) return;
          this.currentSession = {
            ...found,
            entries: found.entries.map((e) => ({ ...e })),
          };
          void this.refreshOpenSidebars(true);
        },
        onDeleteHistorySession: (sessionId) => {
          this.settings.history = this.settings.history.filter((s) => s.id !== sessionId);
          void this.saveSettings();
        },
        onClearHistory: () => {
          this.settings.history = [];
          void this.saveSettings();
        },
        onSubmitChat: (promptText, includeNoteContext) => {
          void this.runSidebarChat(promptText, includeNoteContext);
        },
        getDefaultUseContext: () => this.settings.enableNoteContext,
        onSimplifyEntry: (entryId) => {
          void this.simplifySidebarEntry(entryId);
        },
        onAddEntryToNote: async (entryId) => {
          const entry = this.currentSession.entries.find((e) => e.id === entryId);
          if (!entry || !entry.answerMarkdown.trim()) return;
          const anchor = entry.focusedSelection || entry.promptOrSelection;
          await this.insertAnswerIntoNote({
            selection: anchor,
            answerMarkdown: entry.answerMarkdown,
            sourcePath: entry.sourcePath,
            label: entry.promptOrSelection,
          });
        },
        onStopEntry: (entryId) => {
          this.stopSidebarEntry(entryId);
        },
        onRetryEntry: (entryId, useNextModel) => {
          void this.retrySidebarEntry(entryId, useNextModel);
        },
        getModelChoices: () =>
          getOrderedModelCandidates(this.settings).map((c) => ({
            provider: c.provider,
            model: c.model,
            label: c.label,
          })),
        onSelectModel: (provider, model, rerollEntryId) => {
          void this.selectPrimaryModel(provider, model).then(() => {
            if (rerollEntryId) {
              void this.retrySidebarEntry(rerollEntryId, false);
            }
          });
        },
        onOpenSettings: () => {
          this.openPluginSettings();
        },
      });
    });

    this.pill = new FloatingExplainPill(() => {
      const captured = this.captureActiveSelection() ?? this.pendingSelection;
      if (captured) {
        void this.handleExplainTrigger(captured);
      }
    });

    this.popover = new ExplanationPopover(this.app, this.settings.defaultPinned, {
      onRequestSimpler: () => {
        if (!this.activePopover) return;
        if (this.activePopover.mode === "quickAsk") {
          void this.runQuickAsk(this.activePopover.selection);
          return;
        }
        const captured: CapturedSelection = {
          text: this.activePopover.selection,
          noteTitle: this.activePopover.noteTitle,
          sourcePath: this.activePopover.sourcePath,
          noteText: this.activePopover.noteContext ?? "",
          anchor: this.activePopover.anchor,
        };
        void this.runExplainInPopover(
          captured,
          true,
          this.activePopover.noteContext,
          this.activePopover.sectionDisplay,
        );
      },
      onSubmitDoubt: async (doubtText: string) => {
        if (!this.activePopover) {
          throw new Error("No active explanation context found.");
        }
        const res = await this.aiService.answerDoubt({
          selection: this.activePopover.selection,
          pageContext: this.activePopover.noteContext,
          previousExplanation: this.activePopover.explanationMarkdown,
          doubtHistory: this.activePopover.doubtHistory,
          doubt: doubtText,
          settings: this.settings,
        });
        let answer = res.text;
        if (res.fallbackUsed) {
          answer += `\n\n*(Answered via fallback: ${res.fallbackUsed})*`;
        }
        this.activePopover.doubtHistory.push({ question: doubtText, answer });
        return answer;
      },
      onSubmitQuickQuestion: (questionText: string) => {
        void this.runQuickAsk(questionText);
      },
      onOpenSettings: () => {
        this.openPluginSettings();
      },
      onAddToNote: async (selection, explanationMarkdown, sourcePath) => {
        await this.insertAnswerIntoNote({
          selection,
          answerMarkdown: explanationMarkdown,
          sourcePath,
          label: selection,
        });
      },
      onStopRequest: () => {
        this.stopPopoverRequest();
      },
      onRetryRequest: () => {
        this.rerunLastPopoverRequest();
      },
      onNextModel: () => {
        void this.cycleToNextModel().then(() => {
          this.rerunLastPopoverRequest();
        });
      },
      getModelChoices: () =>
        getOrderedModelCandidates(this.settings).map((c) => ({
          provider: c.provider,
          model: c.model,
          label: c.label,
        })),
      onSelectModel: (provider, model) => {
        void this.selectPrimaryModel(provider, model).then(() => {
          this.rerunLastPopoverRequest();
        });
      },
    });

    this.addSettingTab(new PlatoReaderSettingTab(this.app, this));

    this.addRibbonIcon("book-open", "PlatoReader: Explain / Open Sidebar", () => {
      const captured = this.captureActiveSelection();
      if (captured) {
        void this.handleExplainTrigger(captured);
      } else if (this.settings.displayMode === "sidebar") {
        void this.openSidebar();
      } else {
        this.openQuickAsk();
      }
    });

    this.addCommand({
      id: "explain-selection",
      name: "Explain selected text",
      callback: () => {
        const captured = this.captureActiveSelection();
        if (captured) {
          void this.handleExplainTrigger(captured);
        } else if (this.settings.displayMode === "sidebar") {
          void this.openSidebar();
        } else {
          this.openQuickAsk();
        }
      },
    });

    this.addCommand({
      id: "open-sidebar",
      name: "Open PlatoReader Sidebar",
      callback: () => {
        void this.openSidebar();
      },
    });

    this.addCommand({
      id: "quick-ask",
      name: "Quick Ask",
      callback: () => {
        if (this.settings.displayMode === "sidebar") {
          void this.openSidebar();
        } else {
          this.openQuickAsk();
        }
      },
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor) => {
        const sel = editor.getSelection().trim();
        if (!sel) return;
        menu.addItem((item) => {
          item
            .setTitle("Explain with PlatoReader")
            .setIcon("book-open")
            .onClick(() => {
              const captured = this.captureActiveSelection();
              if (captured) {
                void this.handleExplainTrigger(captured);
              }
            });
        });
      }),
    );

    const scheduleEvaluation = () => this.scheduleSelectionCheck();

    this.registerDomEvent(document, "mouseup", (e: MouseEvent) => {
      if (this.pill.containsTarget(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest(".plato-popover, .plato-sidebar-root")) return;
      scheduleEvaluation();
    });

    this.registerDomEvent(
      document,
      "touchend",
      (e: TouchEvent) => {
        if (this.pill.containsTarget(e.target)) return;
        if ((e.target as HTMLElement | null)?.closest(".plato-popover, .plato-sidebar-root")) return;
        scheduleEvaluation();
      },
      { passive: true },
    );

    this.registerDomEvent(document, "keyup", (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest(".plato-popover, .plato-sidebar-root")) return;
      if (e.shiftKey || e.key === "Shift" || e.metaKey || e.ctrlKey) {
        scheduleEvaluation();
      } else if (e.key === "Escape") {
        this.hidePill();
      }
    });

    this.registerDomEvent(document, "selectionchange", () => {
      const sel = window.getSelection();
      if (sel && sel.anchorNode) {
        const anchorEl =
          sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode.parentElement;
        if (anchorEl?.closest(".plato-popover, .plato-floating-pill, .plato-sidebar-root")) {
          return;
        }
      }

      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        window.setTimeout(() => {
          if (!this.captureActiveSelection()) {
            this.hidePill();
          }
        }, 50);
        return;
      }

      if (this.isTouchDevice()) {
        scheduleEvaluation();
      }
    });

    this.registerDomEvent(
      document,
      "scroll",
      () => {
        if (this.pill.isVisible()) {
          this.hidePill();
        }
      },
      true,
    );

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        this.hidePill();
        if (leaf?.view instanceof MarkdownView && leaf.view.file) {
          this.lastMarkdownFile = leaf.view.file;
          this.updateSidebarNoteBadges();
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (file && file.extension === "md") {
          this.lastMarkdownFile = file;
          this.updateSidebarNoteBadges();
        }
      }),
    );

    const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeMd?.file) {
      this.lastMarkdownFile = activeMd.file;
    }
  }

  onunload(): void {
    this.clearPillTimer();
    this.pill?.destroy();
    this.popover?.destroy();
  }

  hidePill(): void {
    this.clearPillTimer();
    this.pendingSelection = null;
    this.pill?.hide();
  }

  updateDefaultPinned(pinned: boolean): void {
    this.popover?.setDefaultPinned(pinned);
  }

  async loadSettings(): Promise<void> {
    const defaults = createDefaultSettings();
    const loaded = (await this.loadData()) as Partial<PlatoReaderSettings> | null;
    this.settings = {
      ...defaults,
      ...(loaded ?? {}),
      apiKeys: { ...defaults.apiKeys, ...(loaded?.apiKeys ?? {}) },
      selectedModels: { ...defaults.selectedModels, ...(loaded?.selectedModels ?? {}) },
      cachedModels: { ...defaults.cachedModels, ...(loaded?.cachedModels ?? {}) },
      history: Array.isArray(loaded?.history) ? loaded.history : [],
    };

    if (!Array.isArray(loaded?.modelChain) || loaded.modelChain.length === 0) {
      this.settings.modelChain = buildChainFromLegacyFields(this.settings);
    } else {
      syncLegacyFieldsFromChain(this.settings);
    }

    if (!hasAnyConfiguredKey(this.settings)) {
      const imported = importFromPlatoReaderDesktop(this.settings, {
        overwritePrompts: !loaded,
      });
      if (imported) {
        await this.saveData(this.settings);
      }
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async openSidebar(): Promise<PlatoSidebarView | null> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(PLATO_SIDEBAR_VIEW_TYPE)[0];
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      leaf = rightLeaf ?? workspace.getLeaf("split");
      await leaf.setViewState({ type: PLATO_SIDEBAR_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
    if (leaf.view instanceof PlatoSidebarView) {
      leaf.view.showThreadView();
      leaf.view.refreshActiveNoteBadge();
      return leaf.view;
    }
    return null;
  }

  private updateSidebarNoteBadges(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(PLATO_SIDEBAR_VIEW_TYPE)) {
      if (leaf.view instanceof PlatoSidebarView) {
        leaf.view.refreshActiveNoteBadge();
      }
    }
  }

  private refreshSidebarFocusChips(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(PLATO_SIDEBAR_VIEW_TYPE)) {
      if (leaf.view instanceof PlatoSidebarView) {
        leaf.view.refreshFocusedSelection();
      }
    }
  }

  private async refreshOpenSidebars(scrollToBottom: boolean): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(PLATO_SIDEBAR_VIEW_TYPE)) {
      if (leaf.view instanceof PlatoSidebarView) {
        await leaf.view.renderThread(scrollToBottom);
      }
    }
  }

  private createEmptySession(): SidebarSession {
    return {
      id: makeId(),
      title: "",
      noteTitle: this.getTargetMarkdownFile()?.basename ?? "Note",
      sourcePath: this.getTargetMarkdownFile()?.path ?? "",
      updatedAt: Date.now(),
      entries: [],
    };
  }

  private async persistCurrentSession(): Promise<void> {
    if (this.currentSession.entries.length === 0) return;
    if (!this.currentSession.title) {
      const first = this.currentSession.entries[0];
      this.currentSession.title = first.promptOrSelection.slice(0, 72);
    }
    this.currentSession.updatedAt = Date.now();

    const snapshot: SidebarSession = {
      ...this.currentSession,
      entries: this.currentSession.entries.map((e) => ({ ...e })),
    };

    const existingIdx = this.settings.history.findIndex((s) => s.id === snapshot.id);
    if (existingIdx !== -1) {
      this.settings.history.splice(existingIdx, 1);
    }
    this.settings.history.unshift(snapshot);
    if (this.settings.history.length > 50) {
      this.settings.history = this.settings.history.slice(0, 50);
    }
    await this.saveSettings();
  }

  private getTargetMarkdownFile(): TFile | null {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeView?.file) {
      this.lastMarkdownFile = activeView.file;
      return activeView.file;
    }
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile && activeFile.extension === "md") {
      this.lastMarkdownFile = activeFile;
      return activeFile;
    }
    return this.lastMarkdownFile;
  }

  private async handleExplainTrigger(captured: CapturedSelection): Promise<void> {
    if (this.settings.displayMode === "sidebar") {
      await this.runExplainInSidebar(captured);
    } else {
      await this.runExplainInPopover(captured, false);
    }
  }

  private isTouchDevice(): boolean {
    return Platform.isMobile || Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  }

  private clearPillTimer(): void {
    if (this.pillTimer !== null) {
      window.clearTimeout(this.pillTimer);
      this.pillTimer = null;
    }
  }

  private scheduleSelectionCheck(): void {
    const immediate = this.captureActiveSelection();
    if (immediate) {
      this.sidebarFocusedSelection = immediate;
      this.refreshSidebarFocusChips();
    }

    if (!this.settings.enableFloatingPill) {
      this.hidePill();
      return;
    }

    this.clearPillTimer();
    const baseDelay = Math.max(0, this.settings.pillDelayMs);
    const delay = this.isTouchDevice() ? Math.max(baseDelay, 350) : baseDelay;
    this.pillTimer = window.setTimeout(() => {
      this.pillTimer = null;
      const captured = this.captureActiveSelection();
      if (captured && captured.anchor) {
        this.pendingSelection = captured;
        this.sidebarFocusedSelection = captured;
        this.refreshSidebarFocusChips();
        this.pill.show(
          captured.anchor,
          this.isTouchDevice(),
          this.popover.getBoundingRect(),
        );
      } else {
        this.hidePill();
      }
    }, delay);
  }

  private captureActiveSelection(): CapturedSelection | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return null;

    const domSel = window.getSelection();
    if (domSel && domSel.anchorNode) {
      const anchorEl =
        domSel.anchorNode instanceof Element ? domSel.anchorNode : domSel.anchorNode.parentElement;
      if (anchorEl?.closest(".plato-popover, .plato-floating-pill, .plato-sidebar-root")) {
        return null;
      }
    }

    const file = view.file;
    this.lastMarkdownFile = file;
    const mode = view.getMode();

    if (mode === "source") {
      const editor = view.editor;
      const selected = editor.getSelection();
      if (!selected || !selected.trim()) return null;

      const from = editor.getCursor("from");
      const to = editor.getCursor("to");
      const startOffset = editor.posToOffset(from);
      const endOffset = editor.posToOffset(to);
      let anchor =
        this.getEditorSelectionRect(view, startOffset, endOffset) ?? this.getDomSelectionRect();
      if (!anchor && this.isTouchDevice()) {
        const viewRect = view.contentEl.getBoundingClientRect();
        anchor = {
          left: viewRect.left + viewRect.width / 2 - 40,
          right: viewRect.left + viewRect.width / 2 + 40,
          top: viewRect.top + 80,
          bottom: viewRect.top + 104,
        };
      }
      if (!anchor) return null;

      return {
        text: selected.trim(),
        noteTitle: file.basename,
        sourcePath: file.path,
        noteText: editor.getValue(),
        startOffset,
        endOffset,
        startLine: from.line + 1,
        endLine: to.line + 1,
        anchor,
      };
    }

    if (!domSel || domSel.isCollapsed) return null;
    const text = domSel.toString().trim();
    if (!text) return null;

    const anchorNode = domSel.anchorNode;
    const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
    if (!anchorEl || !view.contentEl.contains(anchorEl)) {
      return null;
    }

    const anchor = this.getDomSelectionRect();
    if (!anchor) return null;

    return {
      text,
      noteTitle: file.basename,
      sourcePath: file.path,
      noteText: "",
      anchor,
    };
  }

  private getDomSelectionRect(): SelectionAnchorRect | null {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    let targetRect: DOMRect | null = null;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.width > 0 && r.height > 0) {
        targetRect = r;
        break;
      }
    }
    const rect = targetRect ?? range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  }

  private getEditorSelectionRect(
    view: MarkdownView,
    startOffset: number,
    endOffset: number,
  ): SelectionAnchorRect | null {
    const cm = (view.editor as unknown as {
      cm?: {
        coordsAtPos?: (pos: number) => { left: number; right: number; top: number; bottom: number } | null;
      };
    }).cm;
    if (!cm?.coordsAtPos) return null;

    const startCoords = cm.coordsAtPos(startOffset);
    const endCoords = cm.coordsAtPos(endOffset);
    if (!startCoords && !endCoords) return null;

    const a = startCoords ?? endCoords!;
    const b = endCoords ?? startCoords!;
    return {
      left: Math.min(a.left, b.left),
      right: Math.max(a.right, b.right),
      top: Math.min(a.top, b.top),
      bottom: Math.max(a.bottom, b.bottom),
    };
  }

  private async resolveContextForSelection(
    captured: CapturedSelection,
    precomputedContext?: string | null,
    precomputedSectionDisplay?: string,
  ): Promise<{ noteContext: string | null; sectionDisplay: string }> {
    if (!this.settings.enableNoteContext) {
      return { noteContext: null, sectionDisplay: precomputedSectionDisplay ?? "Note" };
    }
    if (precomputedContext !== undefined) {
      return {
        noteContext: precomputedContext,
        sectionDisplay: precomputedSectionDisplay ?? "Note",
      };
    }

    let rawText = captured.noteText;
    if (!rawText && captured.sourcePath) {
      const abstractFile = this.app.vault.getAbstractFileByPath(captured.sourcePath);
      if (abstractFile instanceof TFile) {
        rawText = await this.app.vault.cachedRead(abstractFile);
      }
    }
    if (!rawText) {
      return { noteContext: null, sectionDisplay: precomputedSectionDisplay ?? "Note" };
    }

    const ctx = extractNoteContext({
      noteTitle: captured.noteTitle,
      noteText: rawText,
      selection: captured.text,
      startOffset: captured.startOffset,
      endOffset: captured.endOffset,
      startLine: captured.startLine,
      endLine: captured.endLine,
      maxContextChars: this.settings.maxContextChars,
    });
    return { noteContext: ctx.contextText, sectionDisplay: ctx.sectionDisplay };
  }

  private async runExplainInSidebar(captured: CapturedSelection): Promise<void> {
    this.hidePill();

    if (!hasAnyConfiguredKey(this.settings)) {
      new Notice("PlatoReader: No API key configured. Opening settings...");
      this.openPluginSettings();
      return;
    }

    await this.openSidebar();
    const { noteContext, sectionDisplay } = await this.resolveContextForSelection(captured);

    const entry: SidebarEntry = {
      id: makeId(),
      kind: "explain",
      createdAt: Date.now(),
      promptOrSelection: captured.text,
      noteTitle: captured.noteTitle,
      sourcePath: captured.sourcePath,
      sectionDisplay,
      noteContext,
      answerMarkdown: "",
      modelDisplay: "",
      isFallback: false,
    };

    if (this.currentSession.entries.length === 0) {
      this.currentSession.noteTitle = captured.noteTitle;
      this.currentSession.sourcePath = captured.sourcePath;
      this.currentSession.title = captured.text.slice(0, 72);
    }
    this.currentSession.entries.push(entry);
    await this.refreshOpenSidebars(true);

    const controller = new AbortController();
    this.sidebarControllers.set(entry.id, controller);

    try {
      const result = await this.aiService.explain({
        selection: captured.text,
        pageContext: noteContext,
        noteTitle: captured.noteTitle,
        simpler: false,
        settings: this.settings,
        signal: controller.signal,
      });
      entry.answerMarkdown = result.text;
      entry.modelDisplay = result.modelDisplay;
      entry.isFallback = result.fallbackUsed !== null;
      await this.persistCurrentSession();
    } catch (err) {
      entry.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.sidebarControllers.delete(entry.id);
    }
    await this.refreshOpenSidebars(true);
  }

  private async simplifySidebarEntry(entryId: string): Promise<void> {
    const entry = this.currentSession.entries.find((e) => e.id === entryId);
    if (!entry) return;

    this.sidebarControllers.get(entryId)?.abort();
    const controller = new AbortController();
    this.sidebarControllers.set(entryId, controller);

    entry.answerMarkdown = "";
    entry.error = undefined;
    await this.refreshOpenSidebars(false);

    try {
      const result = await this.aiService.explain({
        selection: entry.promptOrSelection,
        pageContext: entry.noteContext,
        noteTitle: entry.noteTitle,
        simpler: true,
        settings: this.settings,
        signal: controller.signal,
      });
      entry.answerMarkdown = result.text;
      entry.modelDisplay = result.modelDisplay;
      entry.isFallback = result.fallbackUsed !== null;
      await this.persistCurrentSession();
    } catch (err) {
      entry.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.sidebarControllers.delete(entryId);
    }
    await this.refreshOpenSidebars(false);
  }

  private stopSidebarEntry(entryId: string): void {
    const controller = this.sidebarControllers.get(entryId);
    if (controller) {
      controller.abort();
      this.sidebarControllers.delete(entryId);
    }
    const entry = this.currentSession.entries.find((e) => e.id === entryId);
    if (entry && !entry.answerMarkdown) {
      entry.error = "Stopped by user.";
      void this.refreshOpenSidebars(false);
    }
  }

  private async retrySidebarEntry(entryId: string, useNextModel: boolean): Promise<void> {
    const entry = this.currentSession.entries.find((e) => e.id === entryId);
    if (!entry) return;

    this.sidebarControllers.get(entryId)?.abort();
    if (useNextModel) {
      await this.cycleToNextModel();
    }

    const controller = new AbortController();
    this.sidebarControllers.set(entryId, controller);

    entry.answerMarkdown = "";
    entry.error = undefined;
    await this.refreshOpenSidebars(false);

    try {
      const result =
        entry.kind === "explain"
          ? await this.aiService.explain({
              selection: entry.promptOrSelection,
              pageContext: entry.noteContext,
              noteTitle: entry.noteTitle,
              simpler: false,
              settings: this.settings,
              signal: controller.signal,
            })
          : await this.aiService.chatInSidebar({
              message: entry.promptOrSelection,
              noteTitle: entry.noteTitle,
              noteContext: entry.noteContext,
              focusedSelection: entry.focusedSelection,
              recentEntries: this.currentSession.entries.filter((e) => e.id !== entry.id),
              settings: this.settings,
              signal: controller.signal,
            });

      entry.answerMarkdown = result.text;
      entry.modelDisplay = result.modelDisplay;
      entry.isFallback = result.fallbackUsed !== null;
      await this.persistCurrentSession();
    } catch (err) {
      entry.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.sidebarControllers.delete(entryId);
    }
    await this.refreshOpenSidebars(false);
  }

  private async selectPrimaryModel(provider: AIProvider, model: string): Promise<void> {
    const rest = (this.settings.modelChain ?? []).filter(
      (e) => !(e.provider === provider && e.model === model),
    );
    this.settings.modelChain = [{ provider, model }, ...rest];
    syncLegacyFieldsFromChain(this.settings);
    await this.saveSettings();
    for (const leaf of this.app.workspace.getLeavesOfType(PLATO_SIDEBAR_VIEW_TYPE)) {
      if (leaf.view instanceof PlatoSidebarView) {
        leaf.view.refreshModelSelector();
      }
    }
    new Notice(`PlatoReader: Switched to ${PROVIDERS[provider].shortDisplayName} • ${model}`);
  }

  private async cycleToNextModel(): Promise<void> {
    const choices = getOrderedModelCandidates(this.settings);
    if (choices.length <= 1) return;
    const next = choices[1];
    await this.selectPrimaryModel(next.provider, next.model);
  }

  private stopPopoverRequest(): void {
    this.requestCounter++;
    if (this.activePopoverController) {
      this.activePopoverController.abort();
      this.activePopoverController = null;
    }
    if (this.lastPopoverRequest) {
      const sel =
        this.lastPopoverRequest.captured?.text ?? this.lastPopoverRequest.questionText ?? "";
      if (sel) {
        this.popover.showError({ selection: sel, errorMessage: "Stopped by user." });
      }
    }
  }

  private rerunLastPopoverRequest(): void {
    const req = this.lastPopoverRequest;
    if (!req) return;
    if (req.mode === "explain" && req.captured) {
      void this.runExplainInPopover(
        req.captured,
        Boolean(req.simpler),
        req.precomputedContext,
        req.precomputedSectionDisplay,
      );
    } else if (req.mode === "quickAsk" && req.questionText) {
      void this.runQuickAsk(req.questionText);
    }
  }

  private async runSidebarChat(
    promptText: string,
    includeNoteContext = this.settings.enableNoteContext,
  ): Promise<void> {
    if (!hasAnyConfiguredKey(this.settings)) {
      new Notice("PlatoReader: No API key configured. Opening settings...");
      this.openPluginSettings();
      return;
    }

    const focused = includeNoteContext ? this.sidebarFocusedSelection : null;
    if (focused) {
      this.sidebarFocusedSelection = null;
      this.refreshSidebarFocusChips();
    }

    const file = this.getTargetMarkdownFile();
    const noteTitle = focused?.noteTitle || file?.basename || "Note";
    const sourcePath = focused?.sourcePath || file?.path || "";

    let noteContext: string | null = null;
    if (includeNoteContext) {
      if (focused) {
        const resolved = await this.resolveContextForSelection(focused);
        noteContext = resolved.noteContext;
      } else if (file) {
        const rawText = await this.readCurrentFileText(file);
        if (rawText.trim()) {
          const limit = Math.max(this.settings.maxContextChars, 6000);
          noteContext =
            rawText.length <= limit ? rawText.trim() : `${rawText.slice(0, limit).trim()}\n…`;
        }
      }
    }

    const priorEntries = [...this.currentSession.entries];
    const entry: SidebarEntry = {
      id: makeId(),
      kind: "chat",
      createdAt: Date.now(),
      promptOrSelection: promptText,
      focusedSelection: focused?.text,
      noteTitle,
      sourcePath,
      sectionDisplay: noteTitle,
      noteContext,
      answerMarkdown: "",
      modelDisplay: "",
      isFallback: false,
    };

    if (this.currentSession.entries.length === 0) {
      this.currentSession.noteTitle = noteTitle;
      this.currentSession.sourcePath = sourcePath;
      this.currentSession.title = (focused?.text || promptText).slice(0, 72);
    }
    this.currentSession.entries.push(entry);
    await this.refreshOpenSidebars(true);

    const controller = new AbortController();
    this.sidebarControllers.set(entry.id, controller);

    try {
      const result = await this.aiService.chatInSidebar({
        message: promptText,
        noteTitle,
        noteContext,
        focusedSelection: focused?.text,
        recentEntries: priorEntries,
        settings: this.settings,
        signal: controller.signal,
      });
      entry.answerMarkdown = result.text;
      entry.modelDisplay = result.modelDisplay;
      entry.isFallback = result.fallbackUsed !== null;
      await this.persistCurrentSession();
    } catch (err) {
      entry.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.sidebarControllers.delete(entry.id);
    }
    await this.refreshOpenSidebars(true);
  }

  private async readCurrentFileText(file: TFile): Promise<string> {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file?.path === file.path && view.getMode() === "source") {
        return view.editor.getValue();
      }
    }
    return this.app.vault.cachedRead(file);
  }

  private async runExplainInPopover(
    captured: CapturedSelection,
    simpler: boolean,
    precomputedContext?: string | null,
    precomputedSectionDisplay?: string,
  ): Promise<void> {
    this.hidePill();

    if (!hasAnyConfiguredKey(this.settings)) {
      new Notice("PlatoReader: No API key configured. Opening settings...");
      this.openPluginSettings();
      return;
    }

    this.activePopoverController?.abort();
    const controller = new AbortController();
    this.activePopoverController = controller;
    this.lastPopoverRequest = {
      mode: "explain",
      captured,
      simpler,
      precomputedContext,
      precomputedSectionDisplay,
    };

    const reqId = ++this.requestCounter;
    this.popover.showLoading({
      selection: captured.text,
      noteTitle: captured.noteTitle,
      sectionDisplay:
        precomputedSectionDisplay ?? (captured.startLine ? `Line ${captured.startLine}` : undefined),
      status: this.settings.enableNoteContext ? "Reading note context..." : "Explaining...",
      anchor: captured.anchor,
    });

    try {
      const { noteContext, sectionDisplay } = await this.resolveContextForSelection(
        captured,
        precomputedContext,
        precomputedSectionDisplay,
      );

      if (reqId !== this.requestCounter || controller.signal.aborted) return;
      this.popover.updateStatus(simpler ? "Simplifying..." : "Explaining...");

      const result = await this.aiService.explain({
        selection: captured.text,
        pageContext: noteContext,
        noteTitle: captured.noteTitle,
        simpler,
        settings: this.settings,
        signal: controller.signal,
      });

      if (reqId !== this.requestCounter || controller.signal.aborted) return;

      this.activePopover = {
        mode: "explain",
        selection: captured.text,
        noteTitle: captured.noteTitle,
        sourcePath: captured.sourcePath,
        sectionDisplay,
        noteContext,
        explanationMarkdown: result.text,
        doubtHistory: [],
        anchor: captured.anchor,
      };

      await this.popover.showExplanation({
        selection: captured.text,
        noteTitle: captured.noteTitle,
        sectionDisplay,
        sourcePath: captured.sourcePath,
        modelDisplay: result.modelDisplay,
        isFallback: result.fallbackUsed !== null,
        noteContext,
        explanationMarkdown: result.text,
      });
    } catch (err) {
      if (reqId !== this.requestCounter) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.popover.showError({ selection: captured.text, errorMessage: msg });
    }
  }

  private openQuickAsk(initialText?: string): void {
    this.hidePill();
    if (!hasAnyConfiguredKey(this.settings)) {
      new Notice("PlatoReader: No API key configured. Opening settings...");
      this.openPluginSettings();
      return;
    }

    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const primary = this.settings.modelChain[0] ?? {
      provider: this.settings.selectedProvider,
      model: PROVIDERS[this.settings.selectedProvider].defaultModel,
    };
    const modelDisplay = `${PROVIDERS[primary.provider].shortDisplayName} • ${primary.model}`;

    this.popover.showQuickAsk({
      modelDisplay,
      noteTitle: view?.file?.basename,
      initialText,
    });
  }

  private async runQuickAsk(questionText: string): Promise<void> {
    if (!hasAnyConfiguredKey(this.settings)) {
      this.openPluginSettings();
      return;
    }

    this.activePopoverController?.abort();
    const controller = new AbortController();
    this.activePopoverController = controller;
    this.lastPopoverRequest = {
      mode: "quickAsk",
      questionText,
    };

    const reqId = ++this.requestCounter;
    const file = this.getTargetMarkdownFile();
    const noteTitle = file?.basename ?? "Quick Ask";
    const sourcePath = file?.path ?? "";

    this.popover.showLoading({
      selection: questionText,
      noteTitle: "Quick Ask",
      status: "Thinking...",
    });

    try {
      let noteContext: string | null = null;
      if (this.settings.enableNoteContext && file) {
        const rawText = await this.readCurrentFileText(file);
        if (rawText.trim()) {
          noteContext = rawText.slice(0, this.settings.maxContextChars);
        }
      }

      const result = await this.aiService.askDirectQuestion({
        question: questionText,
        noteContext,
        settings: this.settings,
        signal: controller.signal,
      });
      if (reqId !== this.requestCounter || controller.signal.aborted) return;

      this.activePopover = {
        mode: "quickAsk",
        selection: questionText,
        noteTitle,
        sourcePath,
        sectionDisplay: "Quick Ask",
        noteContext,
        explanationMarkdown: result.text,
        doubtHistory: [],
      };

      await this.popover.showExplanation({
        selection: questionText,
        noteTitle: "Quick Ask",
        sectionDisplay: file?.basename,
        sourcePath,
        modelDisplay: result.modelDisplay,
        isFallback: result.fallbackUsed !== null,
        noteContext,
        explanationMarkdown: result.text,
      });
    } catch (err) {
      if (reqId !== this.requestCounter) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.popover.showError({ selection: questionText, errorMessage: msg });
    }
  }

  private async insertAnswerIntoNote(params: {
    selection: string;
    answerMarkdown: string;
    sourcePath?: string;
    label?: string;
  }): Promise<void> {
    const abstract = params.sourcePath
      ? this.app.vault.getAbstractFileByPath(params.sourcePath)
      : null;
    const file =
      abstract instanceof TFile ? abstract : this.getTargetMarkdownFile();
    if (!file) {
      new Notice("PlatoReader: Open a Markdown note first to insert.");
      return;
    }
    const preview = (params.label ?? params.selection).replace(/\s+/g, " ").trim();
    const title = preview.length > 48 ? `${preview.slice(0, 48)}…` : preview;
    await this.app.vault.process(file, (current) =>
      insertCollapsedCalloutBelowSelection({
        noteText: current,
        selection: params.selection,
        title: `Explanation: ${title}`,
        bodyMarkdown: params.answerMarkdown,
        calloutType: "NOTE",
      }),
    );
    new Notice(`Added collapsed explanation to "${file.basename}".`);
  }

  private openPluginSettings(): void {
    const settingApi = (this.app as unknown as {
      setting?: { open: () => void; openTabById: (id: string) => void };
    }).setting;
    if (settingApi) {
      settingApi.open();
      settingApi.openTabById(this.manifest.id);
    }
  }
}
