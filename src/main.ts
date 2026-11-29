import { Editor, MarkdownView, Menu, Notice, Platform, Plugin, TFile, requestUrl } from "obsidian";
import { PlatoAIService, hasAnyConfiguredKey } from "./aiService";
import { extractNoteContext } from "./context";
import { ExplanationPopover } from "./explanationPopover";
import { FloatingExplainPill, SelectionAnchorRect } from "./floatingPill";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
import { PlatoReaderSettingTab } from "./settingsTab";
import {
  DoubtTurn,
  PROVIDERS,
  PlatoReaderSettings,
  createDefaultSettings,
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

interface ActiveSessionState {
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

export default class PlatoReaderPlugin extends Plugin {
  settings: PlatoReaderSettings = createDefaultSettings();
  aiService!: PlatoAIService;

  private pill!: FloatingExplainPill;
  private popover!: ExplanationPopover;
  private pillTimer: number | null = null;
  private pendingSelection: CapturedSelection | null = null;
  private activeSession: ActiveSessionState | null = null;
  private requestCounter = 0;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.aiService = new PlatoAIService(async (params) => {
      const response = await requestUrl({
        url: params.url,
        method: params.method,
        headers: params.headers,
        body: params.body,
        throw: false,
      });
      return {
        status: response.status,
        json: response.json,
        text: response.text,
      };
    });

    this.pill = new FloatingExplainPill(() => {
      const captured = this.captureActiveSelection() ?? this.pendingSelection;
      if (captured) {
        void this.runExplain(captured, false);
      }
    });

    this.popover = new ExplanationPopover(this.app, this.settings.defaultPinned, {
      onRequestSimpler: () => {
        if (!this.activeSession) return;
        if (this.activeSession.mode === "quickAsk") {
          void this.runQuickAsk(this.activeSession.selection);
          return;
        }
        const captured: CapturedSelection = {
          text: this.activeSession.selection,
          noteTitle: this.activeSession.noteTitle,
          sourcePath: this.activeSession.sourcePath,
          noteText: this.activeSession.noteContext ?? "",
          anchor: this.activeSession.anchor,
        };
        void this.runExplain(captured, true, this.activeSession.noteContext, this.activeSession.sectionDisplay);
      },
      onSubmitDoubt: async (doubtText: string) => {
        if (!this.activeSession) {
          throw new Error("No active explanation context found.");
        }
        const res = await this.aiService.answerDoubt({
          selection: this.activeSession.selection,
          pageContext: this.activeSession.noteContext,
          previousExplanation: this.activeSession.explanationMarkdown,
          doubtHistory: this.activeSession.doubtHistory,
          doubt: doubtText,
          settings: this.settings,
        });
        let answer = res.text;
        if (res.fallbackUsed) {
          answer += `\n\n*(Answered via fallback: ${res.fallbackUsed})*`;
        }
        this.activeSession.doubtHistory.push({ question: doubtText, answer });
        return answer;
      },
      onSubmitQuickQuestion: (questionText: string) => {
        void this.runQuickAsk(questionText);
      },
      onOpenSettings: () => {
        this.openPluginSettings();
      },
    });

    this.addSettingTab(new PlatoReaderSettingTab(this.app, this));

    this.addRibbonIcon("book-open", "PlatoReader: Explain selection / Quick Ask", () => {
      const captured = this.captureActiveSelection();
      if (captured) {
        void this.runExplain(captured, false);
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
          void this.runExplain(captured, false);
        } else {
          this.openQuickAsk();
        }
      },
    });

    this.addCommand({
      id: "quick-ask",
      name: "Quick Ask",
      callback: () => {
        this.openQuickAsk();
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
                void this.runExplain(captured, false);
              }
            });
        });
      }),
    );

    // Selection monitoring across Editor (Live Preview / Source), Reading View, and iPad touch handles
    const scheduleEvaluation = () => this.scheduleSelectionCheck();

    this.registerDomEvent(document, "mouseup", (e: MouseEvent) => {
      if (this.pill.containsTarget(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest(".plato-popover")) return;
      scheduleEvaluation();
    });

    this.registerDomEvent(
      document,
      "touchend",
      (e: TouchEvent) => {
        if (this.pill.containsTarget(e.target)) return;
        if ((e.target as HTMLElement | null)?.closest(".plato-popover")) return;
        scheduleEvaluation();
      },
      { passive: true },
    );

    this.registerDomEvent(document, "keyup", (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest(".plato-popover")) return;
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
        if (anchorEl?.closest(".plato-popover, .plato-floating-pill")) {
          return;
        }
      }

      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        // Defer check slightly so CM6 internal DOM updates don't flicker the pill
        window.setTimeout(() => {
          if (!this.captureActiveSelection()) {
            this.hidePill();
          }
        }, 50);
        return;
      }

      // On iPad/touch, dragging selection handles updates selection via selectionchange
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
      this.app.workspace.on("active-leaf-change", () => {
        this.hidePill();
      }),
    );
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
    };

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

  private clearPillTimer(): void {
    if (this.pillTimer !== null) {
      window.clearTimeout(this.pillTimer);
      this.pillTimer = null;
    }
  }

  private isTouchDevice(): boolean {
    return Platform.isMobile || Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  }

  private scheduleSelectionCheck(): void {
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
        this.pill.show(captured.anchor, this.isTouchDevice());
      } else {
        this.hidePill();
      }
    }, delay);
  }

  private captureActiveSelection(): CapturedSelection | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return null;

    // Ignore selections inside the PlatoReader popover itself
    const domSel = window.getSelection();
    if (domSel && domSel.anchorNode) {
      const anchorEl =
        domSel.anchorNode instanceof Element ? domSel.anchorNode : domSel.anchorNode.parentElement;
      if (anchorEl?.closest(".plato-popover, .plato-floating-pill")) {
        return null;
      }
    }

    const file = view.file;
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

    // Reading View ("preview")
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
      noteText: "", // Loaded asynchronously via vault.cachedRead if empty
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
      cm?: { coordsAtPos?: (pos: number) => { left: number; right: number; top: number; bottom: number } | null };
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

  private async runExplain(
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

    const reqId = ++this.requestCounter;
    this.popover.showLoading({
      selection: captured.text,
      noteTitle: captured.noteTitle,
      sectionDisplay: precomputedSectionDisplay ?? (captured.startLine ? `Line ${captured.startLine}` : undefined),
      status: this.settings.enableNoteContext ? "Reading note context..." : "Explaining...",
      anchor: captured.anchor,
    });

    try {
      let noteContext: string | null = precomputedContext ?? null;
      let sectionDisplay = precomputedSectionDisplay ?? "Note";

      if (this.settings.enableNoteContext && precomputedContext === undefined) {
        let rawText = captured.noteText;
        if (!rawText && captured.sourcePath) {
          const abstractFile = this.app.vault.getAbstractFileByPath(captured.sourcePath);
          if (abstractFile instanceof TFile) {
            rawText = await this.app.vault.cachedRead(abstractFile);
          }
        }
        if (rawText) {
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
          noteContext = ctx.contextText;
          sectionDisplay = ctx.sectionDisplay;
        }
      } else if (!this.settings.enableNoteContext) {
        noteContext = null;
      }

      if (reqId !== this.requestCounter) return;
      this.popover.updateStatus(simpler ? "Simplifying..." : "Explaining...");

      const result = await this.aiService.explain({
        selection: captured.text,
        pageContext: noteContext,
        noteTitle: captured.noteTitle,
        simpler,
        settings: this.settings,
      });

      if (reqId !== this.requestCounter) return;

      this.activeSession = {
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
    const provider = this.settings.selectedProvider;
    const model = this.settings.selectedModels[provider] || PROVIDERS[provider].defaultModel;
    const modelDisplay = `${PROVIDERS[provider].shortDisplayName} • ${model}`;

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

    const reqId = ++this.requestCounter;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const noteTitle = view?.file?.basename ?? "Quick Ask";
    const sourcePath = view?.file?.path ?? "";

    this.popover.showLoading({
      selection: questionText,
      noteTitle: "Quick Ask",
      status: "Thinking...",
    });

    try {
      let noteContext: string | null = null;
      if (this.settings.enableNoteContext && view?.file) {
        const rawText =
          view.getMode() === "source"
            ? view.editor.getValue()
            : await this.app.vault.cachedRead(view.file);
        if (rawText.trim()) {
          noteContext = rawText.slice(0, this.settings.maxContextChars);
        }
      }

      const result = await this.aiService.askDirectQuestion({
        question: questionText,
        noteContext,
        settings: this.settings,
      });
      if (reqId !== this.requestCounter) return;

      this.activeSession = {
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
        sectionDisplay: view?.file?.basename,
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
