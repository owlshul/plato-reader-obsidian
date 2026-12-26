import { Editor, FileView, MarkdownView, Menu, Notice, Platform, Plugin, TFile, requestUrl } from "obsidian";
import {
  PlatoAIService,
  RequestAbortedError,
  getOrderedModelCandidates,
  hasAnyConfiguredKey,
} from "./aiService";
import { extractNoteContext, insertCollapsedCalloutBelowSelection } from "./context";
import { ExplanationPopover } from "./explanationPopover";
import { FloatingExplainPill, SelectionAnchorRect } from "./floatingPill";
import { decorateMermaidDiagrams } from "./mermaidFullscreen";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
import { PlatoReaderSettingTab, type SettingsStepTab } from "./settingsTab";
import {
  PLATO_SIDEBAR_VIEW_TYPE,
  PlatoSidebarMode,
  PlatoSidebarView,
  SidebarQueryGroup,
  type AiModeCarouselSectionResolved,
} from "./sidebarView";
import { findCandidatesForSuggestion, rankCandidatesLocally } from "./visualImageSearch";
import {
  AIProvider,
  DEFAULT_AUTOFORMAT_PROMPT,
  DEFAULT_MERMAID_MINDMAP_PROMPT,
  DEFAULT_SELECTION_PILL_ITEMS,
  DoubtTurn,
  PROVIDERS,
  PlatoReaderSettings,
  SelectionPillItem,
  SidebarEntry,
  SidebarSession,
  buildChainFromLegacyFields,
  createDefaultSettings,
  syncLegacyFieldsFromChain,
} from "./types";
import {
  checkContentIntegrity,
  containsNotebookLmLatex,
  extractSectionForSelection,
  insertMermaidAfterSelection,
  insertMermaidAtTopOfNote,
  maskPreservedBlocks,
  normalizeNotebookLmLatex,
  restorePreservedBlocks,
  sanitizeMermaidDiagram,
  splitNoteIntoFormatChunks,
  unwrapFormattedMarkdown,
} from "./noteStudioHelpers";
import { analyzeNoteForVisuals } from "./visualConceptExtractor";
import { buildGoogleAiModeUrl } from "./visualQueryHelpers";
import {
  insertVisualsIntoMarkdown,
  hasAdjacentImageOrGallery,
  mergeSlideIntoAdjacentImageOrGallery,
  inferExtensionFromUrlOrMime,
  matchNoteHeadingForSection,
  slugifyFilename,
  type VisualInsertOperation,
} from "./visualInserter";
import {
  ImageZoomModal,
  attachNativeImageFallback,
  hasImageInDataTransfer,
  renderVisualGalleryBlock,
  resolveDroppedSlidesFromDataTransfer,
  saveDataImageUriToVault,
} from "./visualGallery";
import { cleanExtractedAiModeText, extractDroppedImageCandidates } from "./visualQueryHelpers";
import { VisualPreviewModal } from "./visualReviewModal";
import {
  DEFAULT_AI_MODE_PROMPT_TAGS,
  DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  DEFAULT_QUICK_IMAGE_TAGS,
  type GallerySlide,
  type HttpRequestFn,
  type ImageCandidate,
  type PlannedVisualItem,
  type VisualSearchConfig,
} from "./visualTypes";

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
  private settingTab: PlatoReaderSettingTab | null = null;
  private lastAutoformatBackup: { filePath: string; previousText: string } | null = null;
  private requestCounter = 0;
  private currentSession: SidebarSession = this.createEmptySession();
  private activePopoverController: AbortController | null = null;
  private lastPopoverRequest: {
    mode: "explain" | "quickAsk";
    captured?: CapturedSelection;
    simpler?: boolean;
    customActionItem?: SelectionPillItem;
    precomputedContext?: string | null;
    precomputedSectionDisplay?: string;
    questionText?: string;
  } | null = null;
  private isRunningVisualScan = false;
  private sidebarControllers = new Map<string, AbortController>();
  private mermaidObserver: MutationObserver | null = null;
  private mermaidScanRaf: number | null = null;
  private latexPasteTimers: number[] = [];

  private readonly visualHttp: HttpRequestFn = async ({ url, method = "GET", headers, body }) => {
    const res = await requestUrl({
      url,
      method,
      headers,
      body,
      throw: false,
    });
    let json: unknown = null;
    try {
      json = res.json;
    } catch {
      json = null;
    }
    return {
      status: res.status,
      text: res.text ?? "",
      json,
      arrayBuffer: res.arrayBuffer,
    };
  };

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
        getActiveNoteContent: async () => {
          const file = this.getTargetMarkdownFile();
          if (!file) return null;
          const content = await this.app.vault.read(file);
          return { title: file.basename, content };
        },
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
        onOpenSettings: (step?: SettingsStepTab) => {
          this.openPluginSettings(step);
        },
        onAutoformatActiveNote: (onProgress) => this.autoformatActiveNote(onProgress),
        onUndoLastAutoformat: () => this.undoLastAutoformat(),
        canUndoAutoformat: () => this.lastAutoformatBackup !== null,
        onGenerateWholeNoteFlowchart: () => this.generateWholeNoteFlowchart(),
        onGenerateSelectionFlowchart: () => this.generateFlowchartFromSidebarSelection(),
        getSettings: () => this.settings,
        getSearchConfig: () => this.buildVisualSearchConfig(),
        http: this.visualHttp,
        onInsertVisualCandidate: async (candidate, query, group) => {
          await this.insertQuickVisualCandidate(candidate, query, group);
        },
        onInsertAiTextToNote: async (aiText, queryHint) => {
          await this.insertAiModeTextIntoNote(aiText, queryHint);
        },
        onImportAiModeCarousels: async (sections) => {
          await this.importAiModeCarouselsToNote(sections);
        },
        onExtractNoteVisualGroups: async () => this.extractSidebarVisualGroups(),
        onOpenFullNoteIllustrator: async () => {
          await this.illustrateActiveNote(true);
        },
        onJumpToAnchor: async (group) => {
          await this.jumpToNoteSection(group);
        },
        onSaveQuickTags: async (tags) => {
          this.settings.visualQuickSearchTags = tags;
          await this.saveSettings();
        },
        onSaveAiModeTags: async (tags) => {
          this.settings.visualAiModePromptTags = tags;
          await this.saveSettings();
        },
        onTranscribeAudio: (audioBytes, mimeType) =>
          this.aiService.transcribeAudio(audioBytes, mimeType, this.settings),
      });
    });

    this.registerMarkdownCodeBlockProcessor("visual-gallery", (source, el, ctx) => {
      renderVisualGalleryBlock(this.app, source, el, ctx, this.settings.visualImageWidthPx);
    });

    this.registerMarkdownPostProcessor((el, ctx) => {
      const imgs = Array.from(el.querySelectorAll("img"));
      for (const img of imgs) {
        if (img.classList.contains("vni-gallery-img")) continue;
        const src = img.getAttribute("src") || "";
        if (/^https?:\/\//i.test(src)) {
          attachNativeImageFallback(img, src);
        }

        const dropHost = (img.closest(".image-embed") as HTMLElement | null) ?? img;
        if (dropHost.dataset.platoDropBound !== "1") {
          dropHost.dataset.platoDropBound = "1";

          dropHost.addEventListener("dragover", (e: DragEvent) => {
            if (!hasImageInDataTransfer(e.dataTransfer, true)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
            dropHost.classList.add("vni-img-drop-target");
          });
          dropHost.addEventListener("dragleave", (e: DragEvent) => {
            const related = e.relatedTarget as Node | null;
            if (related && dropHost.contains(related)) return;
            dropHost.classList.remove("vni-img-drop-target");
          });
          dropHost.addEventListener("drop", async (e: DragEvent) => {
            if (!hasImageInDataTransfer(e.dataTransfer, true)) return;
            e.preventDefault();
            e.stopPropagation();
            dropHost.classList.remove("vni-img-drop-target");

            const abstract = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
            if (!(abstract instanceof TFile)) return;
            const section = ctx.getSectionInfo(el);
            const hintLine = section?.lineStart ?? 0;
            const srcAttr = dropHost.getAttribute("src") || src;
            await this.mergeDroppedDataTransferIntoFile(
              abstract,
              hintLine,
              e.dataTransfer,
              this.extractSrcMatchHint(srcAttr, img),
              true,
            );
          });
        }

        if (img.dataset.platoZoomBound !== "1" && !img.closest(".markdown-source-view")) {
          img.dataset.platoZoomBound = "1";
          img.style.cursor = "zoom-in";
          img.addEventListener("click", (e: MouseEvent) => {
            if (e.defaultPrevented || e.metaKey || e.ctrlKey) return;
            const scope = img.closest(".markdown-rendered") ?? el;
            const allNoteImgs = Array.from(scope.querySelectorAll<HTMLImageElement>("img")).filter(
              (node) => !node.classList.contains("vni-gallery-img") && (node.currentSrc || node.getAttribute("src")),
            );
            const slides = (allNoteImgs.length > 0 ? allNoteImgs : [img]).map((node) => ({
              url: node.getAttribute("src") || node.currentSrc,
              title: node.getAttribute("alt") || undefined,
            }));
            const idx = Math.max(0, allNoteImgs.indexOf(img));
            const title =
              this.app.vault.getAbstractFileByPath(ctx.sourcePath)?.name?.replace(/\.md$/i, "") ||
              "Note Image";
            e.preventDefault();
            e.stopPropagation();
            new ImageZoomModal(this.app, slides, title, idx).open();
          });
        }
      }

      decorateMermaidDiagrams(this.app, el);
      this.scheduleMermaidScan();
    });

    // Support dropping an image onto an existing standalone image inside CM6 Live Preview
    let activeLivePreviewDropEl: HTMLElement | null = null;
    const clearLiveDropHighlight = () => {
      if (activeLivePreviewDropEl) {
        activeLivePreviewDropEl.classList.remove("vni-img-drop-target");
        activeLivePreviewDropEl = null;
      }
    };

    this.registerDomEvent(document, "dragover", (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || target.closest(".vni-gallery-card")) {
        clearLiveDropHighlight();
        return;
      }
      const inEditor = target.closest(".markdown-source-view.mod-cm6");
      const embedEl = (target.closest(".image-embed, img") as HTMLElement | null);
      if (!inEditor || !embedEl || !hasImageInDataTransfer(e.dataTransfer, true)) {
        clearLiveDropHighlight();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      if (activeLivePreviewDropEl && activeLivePreviewDropEl !== embedEl) {
        clearLiveDropHighlight();
      }
      activeLivePreviewDropEl = embedEl;
      embedEl.classList.add("vni-img-drop-target");
    });

    this.registerDomEvent(document, "dragleave", (e: DragEvent) => {
      if (!activeLivePreviewDropEl) return;
      const related = e.relatedTarget as Node | null;
      if (!related || !activeLivePreviewDropEl.contains(related)) {
        clearLiveDropHighlight();
      }
    });

    this.registerDomEvent(document, "drop", async (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      clearLiveDropHighlight();
      if (!target || target.closest(".vni-gallery-card")) return;
      const inEditor = target.closest(".markdown-source-view.mod-cm6");
      const embedEl = (target.closest(".image-embed, img") as HTMLElement | null);
      if (!inEditor || !embedEl || !hasImageInDataTransfer(e.dataTransfer, true)) return;

      const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
      const file = mdView?.file;
      if (!mdView || !file) return;

      e.preventDefault();
      e.stopPropagation();

      const imgEl = embedEl.tagName === "IMG" ? (embedEl as HTMLImageElement) : embedEl.querySelector("img");
      const rawSrc = embedEl.getAttribute("src") || imgEl?.getAttribute("src") || "";
      const dropPos = (mdView.editor as unknown as { posAtMouse?: (ev: MouseEvent) => { line: number } }).posAtMouse?.(e);
      const lineHint = dropPos?.line ?? mdView.editor.getCursor().line;
      await this.mergeDroppedDataTransferIntoFile(
        file,
        lineHint,
        e.dataTransfer,
        this.extractSrcMatchHint(rawSrc, imgEl),
        true,
      );
    });

    // Support dropping an image directly below an existing image / gallery on the editor canvas
    this.registerEvent(
      this.app.workspace.on("editor-drop", (evt, editor, info) => {
        if (evt.defaultPrevented || !info.file || !evt.dataTransfer) return;
        const targetEl = evt.target as HTMLElement | null;
        if (targetEl?.closest(".vni-gallery-card")) return;
        if (!hasImageInDataTransfer(evt.dataTransfer, false)) return;

        const dtSnapshot = evt.dataTransfer;
        const hasSyncFiles = Array.from(dtSnapshot.files || []).some(
          (f) => f.type.startsWith("image/") || /\.(?:png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(f.name),
        );
        const syncCandidates = extractDroppedImageCandidates({
          html: dtSnapshot.getData("text/html") || "",
          uriList: dtSnapshot.getData("text/uri-list") || "",
          plainText: dtSnapshot.getData("text/plain") || "",
          allowAnyHttpUrl: false,
        });
        const dataImageCandidates = syncCandidates.filter((c) => c.url.startsWith("data:image/"));
        const hasDataImage = dataImageCandidates.length > 0;
        if (!hasSyncFiles && syncCandidates.length === 0) return;

        const dropPos = (editor as unknown as { posAtMouse?: (ev: DragEvent) => { line: number } }).posAtMouse?.(evt);
        const dropLine = dropPos?.line ?? editor.getCursor().line;
        const adjacentToVisual = hasAdjacentImageOrGallery(editor.getValue(), dropLine);
        if (!adjacentToVisual && !hasDataImage) return;

        evt.preventDefault();
        const targetFile = info.file;
        if (adjacentToVisual) {
          void this.mergeDroppedDataTransferIntoFile(targetFile, dropLine, dtSnapshot, undefined, false);
          return;
        }
        void this.saveDataCandidatesAndInsert(targetFile.path, dataImageCandidates, (embeds, firstPath) => {
          const insertAt = dropPos ?? editor.getCursor();
          editor.replaceRange(`\n${embeds.join("\n")}\n`, {
            line: insertAt.line,
            ch: editor.getLine(insertAt.line).length,
          });
          new Notice(`Saved dropped image to "${firstPath}".`);
        });
      }),
    );

    // Prevent raw data:image/... strings from being pasted directly as multi-hundred-KB wikilinks/URIs
    this.registerEvent(
      this.app.workspace.on("editor-paste", (evt, editor, info) => {
        if (evt.defaultPrevented || !info.file || !evt.clipboardData) return;
        const dt = evt.clipboardData;
        if (dt.files && dt.files.length > 0) return;
        const plain = (dt.getData("text/plain") || "").trim();
        const html = dt.getData("text/html") || "";
        if (!/^data:image\//i.test(plain) && !/src=["']data:image\//i.test(html)) return;
        const dataImageCandidates = extractDroppedImageCandidates({
          html,
          uriList: "",
          plainText: plain,
          allowAnyHttpUrl: false,
        }).filter((c) => c.url.startsWith("data:image/"));
        if (dataImageCandidates.length === 0) return;
        evt.preventDefault();
        const targetFile = info.file;
        void this.saveDataCandidatesAndInsert(targetFile.path, dataImageCandidates, (embeds, firstPath) => {
          editor.replaceSelection(embeds.join("\n"));
          new Notice(`Saved pasted image to "${firstPath}".`);
        });
      }),
    );

    // Capture-phase paste listener runs BEFORE better-paste / CodeMirror so NotebookLM/ChatGPT
    // LaTeX delimiters (\[...\], [\text{...}\], \(...\)) still convert even when better-paste handles the paste.
    this.registerDomEvent(
      document,
      "paste",
      (evt: ClipboardEvent) => {
        const targetEl = evt.target as HTMLElement | null;
        if (!targetEl?.closest(".cm-editor")) return;
        const dt = evt.clipboardData;
        if (!dt || (dt.files && dt.files.length > 0)) return;
        const plain = dt.getData("text/plain") || "";
        const html = dt.getData("text/html") || "";
        if (!containsNotebookLmLatex(plain) && !containsNotebookLmLatex(html)) return;

        const targetFile = this.getTargetMarkdownFile();
        if (!targetFile) return;

        for (const t of this.latexPasteTimers) window.clearTimeout(t);
        this.latexPasteTimers = [140, 480].map((delayMs) =>
          window.setTimeout(() => {
            void this.applyLatexNormalizationToFile(targetFile);
          }, delayMs),
        );
      },
      true,
    );

    this.pill = new FloatingExplainPill(this.settings.selectionPillItems, (item: SelectionPillItem) => {
      const captured = this.captureActiveSelection() ?? this.pendingSelection;
      if (!captured) return;
      this.sidebarFocusedSelection = captured;
      if (item.type === "explain") {
        void this.handleExplainTrigger(captured);
      } else if (item.type === "flowchart") {
        void this.generateFlowchartForSelection(captured);
      } else if (item.type === "custom_prompt") {
        void this.handleExplainTrigger(captured, item);
      } else if (item.type === "images") {
        void this.openSidebarInMode("images", captured.text);
      } else if (item.type === "ai-mode") {
        void this.openSidebarInMode("ai-mode", captured.text);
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

    this.settingTab = new PlatoReaderSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);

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

    this.addCommand({
      id: "open-images-tab",
      name: "Search Visuals & Google Images (for selection)",
      callback: () => {
        const captured = this.captureActiveSelection();
        if (captured) this.sidebarFocusedSelection = captured;
        void this.openSidebarInMode("images", captured?.text ?? "");
      },
    });

    this.addCommand({
      id: "open-ai-mode-tab",
      name: "Search selection on Google AI Mode",
      callback: () => {
        const captured = this.captureActiveSelection();
        if (captured) this.sidebarFocusedSelection = captured;
        void this.openSidebarInMode("ai-mode", captured?.text ?? "");
      },
    });

    this.addCommand({
      id: "illustrate-note-visuals",
      name: "Auto-illustrate current note (AI Visuals)",
      callback: () => {
        void this.illustrateActiveNote(true);
      },
    });

    this.addCommand({
      id: "autoformat-note",
      name: "Autoformat active note (preserve all content)",
      callback: () => {
        void this.autoformatActiveNote().catch((err) => {
          new Notice(`Autoformat failed: ${err instanceof Error ? err.message : String(err)}`, 7000);
        });
      },
    });

    this.addCommand({
      id: "insert-note-mindmap",
      name: "Insert colorful Mermaid Mind Map at top of note",
      callback: () => {
        void this.generateWholeNoteFlowchart().catch((err) => {
          new Notice(`Mind Map failed: ${err instanceof Error ? err.message : String(err)}`, 7000);
        });
      },
    });

    this.addCommand({
      id: "flowchart-selected-topic",
      name: "Create Mermaid flowchart for selected heading or passage",
      callback: () => {
        const captured = this.captureActiveSelection();
        if (captured) {
          void this.generateFlowchartForSelection(captured);
        } else {
          new Notice("Select a heading or passage in your note first.");
        }
      },
    });

    this.addCommand({
      id: "convert-notebooklm-latex",
      name: "Convert NotebookLM / ChatGPT LaTeX (\\[...\\] -> $$...$$) in active note",
      callback: async () => {
        const file = this.getTargetMarkdownFile();
        if (!file) {
          new Notice("Open a Markdown note first.");
          return;
        }
        const changed = await this.applyLatexNormalizationToFile(file);
        new Notice(changed ? `Converted NotebookLM math in "${file.basename}".` : "No unconverted NotebookLM math found.");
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
        menu.addItem((item) => {
          item
            .setTitle("Flowchart Topic (Mermaid)")
            .setIcon("git-fork")
            .onClick(() => {
              const captured = this.captureActiveSelection();
              if (captured) {
                void this.generateFlowchartForSelection(captured);
              }
            });
        });
        menu.addItem((item) => {
          item
            .setTitle("Find Images (PlatoReader)")
            .setIcon("image")
            .onClick(() => {
              const captured = this.captureActiveSelection();
              if (captured) this.sidebarFocusedSelection = captured;
              void this.openSidebarInMode("images", sel);
            });
        });
        menu.addItem((item) => {
          item
            .setTitle("Google AI Mode (PlatoReader)")
            .setIcon("sparkles")
            .onClick(() => {
              const captured = this.captureActiveSelection();
              if (captured) this.sidebarFocusedSelection = captured;
              void this.openSidebarInMode("ai-mode", sel);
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
        const activeView = leaf?.view;
        if (
          (activeView instanceof MarkdownView ||
            (activeView instanceof FileView && activeView.getViewType() === "pacer")) &&
          activeView.file
        ) {
          this.lastMarkdownFile = activeView.file;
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

    this.syncDesktopPrintStyles();
    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        this.syncDesktopPrintStyles();
      }),
    );

    this.initMermaidFullscreenObserver();
  }

  private scheduleMermaidScan(): void {
    if (this.mermaidScanRaf !== null) return;
    this.mermaidScanRaf = window.requestAnimationFrame(() => {
      this.mermaidScanRaf = null;
      const root = this.app.workspace.containerEl ?? document.body;
      decorateMermaidDiagrams(this.app, root);
    });
  }

  private initMermaidFullscreenObserver(): void {
    const root = this.app.workspace.containerEl;
    if (!root || typeof MutationObserver === "undefined") return;
    this.scheduleMermaidScan();

    this.mermaidObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.addedNodes.length === 0) continue;
        for (let i = 0; i < m.addedNodes.length; i++) {
          const n = m.addedNodes[i];
          if (!(n instanceof HTMLElement || n instanceof SVGElement)) continue;
          if (
            n.classList?.contains("mermaid") ||
            (n instanceof SVGElement && Boolean(n.closest(".mermaid"))) ||
            (n instanceof HTMLElement && Boolean(n.querySelector(".mermaid")))
          ) {
            this.scheduleMermaidScan();
            return;
          }
        }
      }
    });
    this.mermaidObserver.observe(root, { childList: true, subtree: true });

    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.scheduleMermaidScan()),
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.scheduleMermaidScan()),
    );
  }

  private syncDesktopPrintStyles(): void {
    const id = "plato-readr-desktop-print";
    const existing = document.getElementById(id);
    const activeTheme = (this.app as unknown as { customCss?: { theme?: string } }).customCss?.theme;
    if (!Platform.isDesktopApp || activeTheme !== "Readr Sepia") {
      existing?.remove();
      return;
    }
    if (existing) return;
    const styleEl = document.createElement("style");
    styleEl.id = id;
    styleEl.textContent = `
@media print {
  @page {
    margin: 0 !important;
    background-color: #f1eadb !important;
  }
  html, body, body.theme-light, body.theme-dark, body.print, .print {
    background-color: #f1eadb !important;
    margin: 0 !important;
    padding: 0 !important;
    width: 100% !important;
    max-width: none !important;
    min-height: 100% !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
}`;
    document.head.appendChild(styleEl);
  }

  onunload(): void {
    document.getElementById("plato-readr-desktop-print")?.remove();
    if (this.mermaidScanRaf !== null) {
      window.cancelAnimationFrame(this.mermaidScanRaf);
      this.mermaidScanRaf = null;
    }
    this.mermaidObserver?.disconnect();
    this.mermaidObserver = null;
    document.querySelectorAll(".plato-mermaid-fs-btn").forEach((el) => el.remove());
    for (const t of this.latexPasteTimers) window.clearTimeout(t);
    this.latexPasteTimers = [];
    this.clearPillTimer();
    this.pill?.destroy();
    this.popover?.destroy();
  }

  hidePill(): void {
    this.clearPillTimer();
    this.pendingSelection = null;
    this.pill?.hide();
  }

  refreshFloatingPill(): void {
    this.pill?.setItems(this.settings.selectionPillItems);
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
      visualQuickSearchTags: Array.isArray(loaded?.visualQuickSearchTags)
        ? loaded.visualQuickSearchTags
        : [...DEFAULT_QUICK_IMAGE_TAGS],
      visualAiModePromptTags: Array.isArray(loaded?.visualAiModePromptTags)
        ? loaded.visualAiModePromptTags
        : DEFAULT_AI_MODE_PROMPT_TAGS.map((t) => ({ ...t })),
      selectionPillItems:
        Array.isArray(loaded?.selectionPillItems) && loaded.selectionPillItems.length > 0
          ? loaded.selectionPillItems.map((item) => ({ ...item }))
          : DEFAULT_SELECTION_PILL_ITEMS.map((item) => ({ ...item })),
    };

    if (!Array.isArray(loaded?.modelChain) || loaded.modelChain.length === 0) {
      this.settings.modelChain = buildChainFromLegacyFields(this.settings);
    } else {
      syncLegacyFieldsFromChain(this.settings);
    }

    let changed = false;
    if (!hasAnyConfiguredKey(this.settings)) {
      changed = Boolean(
        importFromPlatoReaderDesktop(this.settings, {
          overwritePrompts: !loaded,
        }),
      );
    }

    if (!this.settings.migratedVisualIllustrator) {
      const migrated = await this.tryMigrateVisualIllustratorData();
      this.settings.migratedVisualIllustrator = true;
      if (migrated || !loaded?.migratedVisualIllustrator) {
        changed = true;
      }
    }

    if (!this.settings.migratedFlowchartPill) {
      if (!this.settings.selectionPillItems.some((item) => item.type === "flowchart")) {
        const aiIdx = this.settings.selectionPillItems.findIndex((item) => item.type === "ai-mode");
        const insertIdx = aiIdx >= 0 ? aiIdx : this.settings.selectionPillItems.length;
        this.settings.selectionPillItems.splice(insertIdx, 0, {
          id: "builtin-flowchart",
          label: "Flowchart",
          type: "flowchart",
          enabled: true,
        });
      }
      this.settings.migratedFlowchartPill = true;
      changed = true;
    }

    if (!this.settings.migratedAdaptiveMindmapPrompt) {
      if (
        !this.settings.noteMermaidPrompt?.trim() ||
        this.settings.noteMermaidPrompt.includes("strictly **2 levels below root**") ||
        this.settings.noteMermaidPrompt.includes("flowchart TD") ||
        this.settings.noteMermaidPrompt.startsWith("Create ONE simple, vivid, exam-replicable") ||
        this.settings.noteMermaidPrompt.startsWith("Create ONE clean, centered, detailed yet compact Mermaid")
      ) {
        this.settings.noteMermaidPrompt = DEFAULT_MERMAID_MINDMAP_PROMPT;
      }
      this.settings.migratedMindmapPromptDefault = true;
      this.settings.migratedRadialMindmapPrompt = true;
      this.settings.migratedAdaptiveMindmapPrompt = true;
      changed = true;
    }

    if (!this.settings.migratedExamVisualPrompt) {
      if (
        !this.settings.visualNoteGenerateAiPrompt?.trim() ||
        this.settings.visualNoteGenerateAiPrompt.startsWith("Act as a subject specialist & visual educator.") ||
        this.settings.visualNoteGenerateAiPrompt.startsWith("Act as a subject specialist & visual storyteller.")
      ) {
        this.settings.visualNoteGenerateAiPrompt = DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT;
      }
      this.settings.migratedStoryGenerateVisualPrompt = true;
      this.settings.migratedExamVisualPrompt = true;
      changed = true;
    }

    if (changed) {
      await this.saveData(this.settings);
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
    const activeFileView = this.app.workspace.getActiveViewOfType(FileView);
    if (activeFileView?.getViewType() === "pacer" && activeFileView.file) {
      this.lastMarkdownFile = activeFileView.file;
      return activeFileView.file;
    }
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile && activeFile.extension === "md") {
      this.lastMarkdownFile = activeFile;
      return activeFile;
    }
    return this.lastMarkdownFile;
  }

  private async handleExplainTrigger(
    captured: CapturedSelection,
    customActionItem?: SelectionPillItem,
  ): Promise<void> {
    if (this.settings.displayMode === "sidebar") {
      await this.runExplainInSidebar(captured, customActionItem);
    } else {
      await this.runExplainInPopover(captured, false, undefined, undefined, customActionItem);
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
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const activeFileView = !mdView ? this.app.workspace.getActiveViewOfType(FileView) : null;
    const view =
      mdView ??
      (activeFileView && activeFileView.getViewType() === "pacer" ? activeFileView : null);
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
    const mode = view instanceof MarkdownView ? view.getMode() : "preview";

    if (view instanceof MarkdownView && mode === "source") {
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

  private async runExplainInSidebar(
    captured: CapturedSelection,
    customActionItem?: SelectionPillItem,
  ): Promise<void> {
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
      sectionDisplay: customActionItem?.label
        ? `${customActionItem.label} · ${sectionDisplay}`
        : sectionDisplay,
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
        customInstruction: customActionItem?.prompt,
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
        req.customActionItem,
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
    customActionItem?: SelectionPillItem,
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
      customActionItem,
      precomputedContext,
      precomputedSectionDisplay,
    };

    const actionLabel = customActionItem?.label?.trim();
    const reqId = ++this.requestCounter;
    this.popover.showLoading({
      selection: captured.text,
      noteTitle: captured.noteTitle,
      sectionDisplay:
        precomputedSectionDisplay ??
        (actionLabel
          ? actionLabel
          : captured.startLine
            ? `Line ${captured.startLine}`
            : undefined),
      status: this.settings.enableNoteContext
        ? "Reading note context..."
        : actionLabel
          ? `Running ${actionLabel}...`
          : "Explaining...",
      anchor: captured.anchor,
    });

    try {
      const { noteContext, sectionDisplay } = await this.resolveContextForSelection(
        captured,
        precomputedContext,
        precomputedSectionDisplay,
      );

      if (reqId !== this.requestCounter || controller.signal.aborted) return;
      this.popover.updateStatus(
        simpler ? "Simplifying..." : actionLabel ? `Running ${actionLabel}...` : "Explaining...",
      );

      const result = await this.aiService.explain({
        selection: captured.text,
        pageContext: noteContext,
        noteTitle: captured.noteTitle,
        simpler,
        customInstruction: customActionItem?.prompt,
        settings: this.settings,
        signal: controller.signal,
      });

      if (reqId !== this.requestCounter || controller.signal.aborted) return;

      const resolvedSection = actionLabel
        ? `${actionLabel} · ${sectionDisplay}`
        : sectionDisplay;

      this.activePopover = {
        mode: "explain",
        selection: captured.text,
        noteTitle: captured.noteTitle,
        sourcePath: captured.sourcePath,
        sectionDisplay: resolvedSection,
        noteContext,
        explanationMarkdown: result.text,
        doubtHistory: [],
        anchor: captured.anchor,
      };

      await this.popover.showExplanation({
        selection: captured.text,
        noteTitle: captured.noteTitle,
        sectionDisplay: resolvedSection,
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

  private openPluginSettings(step?: SettingsStepTab): void {
    if (step && this.settingTab) {
      this.settingTab.setStep(step);
    }
    const settingApi = (this.app as unknown as {
      setting?: { open: () => void; openTabById: (id: string) => void };
    }).setting;
    if (settingApi) {
      settingApi.open();
      settingApi.openTabById(this.manifest.id);
    }
  }

  private async flushActiveMarkdownViewIfEditing(file: TFile): Promise<void> {
    const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
    const matchingLeaf = mdLeaves.find((l) => (l.view as MarkdownView).file?.path === file.path);
    const mdView = matchingLeaf?.view as (MarkdownView & { save?: () => Promise<void> }) | undefined;
    if (mdView && mdView.getMode() === "source" && typeof mdView.save === "function") {
      try {
        await mdView.save();
      } catch {
        // Proceed with vault.process fallback even if view save hook is unavailable
      }
    }
  }

  private async replaceFileContentWithUndoSupport(file: TFile, nextContent: string): Promise<void> {
    await this.flushActiveMarkdownViewIfEditing(file);
    await this.app.vault.process(file, () => nextContent);
  }

  private async autoformatActiveNote(
    onProgress?: (statusText: string) => void,
  ): Promise<{ formattedChunks: number; wordRatio: number; noteTitle: string }> {
    const file = this.getTargetMarkdownFile();
    if (!file) {
      throw new Error("Open a Markdown note first to autoformat.");
    }
    if (!hasAnyConfiguredKey(this.settings)) {
      this.openPluginSettings("connect");
      throw new Error("Add an AI API key in Step 1 first.");
    }

    const rawText = await this.readCurrentFileText(file);
    if (!rawText.trim()) {
      throw new Error("This note is empty.");
    }

    const masked = maskPreservedBlocks(rawText);
    const chunks = splitNoteIntoFormatChunks(masked.body, 6000);
    if (chunks.length === 0) {
      throw new Error("No text content found to format.");
    }

    const systemPrompt = (this.settings.noteAutoformatPrompt ?? "").trim() || DEFAULT_AUTOFORMAT_PROMPT;
    const formattedParts: string[] = [];

    for (let i = 0; i < chunks.length; i++) {
      onProgress?.(
        chunks.length > 1
          ? `Formatting section ${i + 1} of ${chunks.length}...`
          : `Formatting "${file.basename}"...`,
      );
      const chunk = chunks[i];
      const userPrompt = [
        `Note Title: ${file.basename}`,
        chunks.length > 1 ? `Chunk ${i + 1} of ${chunks.length} (keep Markdown hierarchy consistent):` : "",
        `Text to format (keep ALL wording, facts & [[PLATO_BLOCK_...]] tokens intact):`,
        `"""\n${chunk}\n"""`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const res = await this.aiService.runDirectPrompt({
        systemPrompt,
        userPrompt,
        settings: this.settings,
        temperatureOverride: 0.15,
      });

      const cleanedChunk = unwrapFormattedMarkdown(res.text);
      const expectedTokensInChunk = (chunk.match(/\[\[PLATO_BLOCK_\d+\]\]/g) ?? []);
      const missingInChunk = expectedTokensInChunk.filter((t) => !cleanedChunk.includes(t));
      const chunkCheck = checkContentIntegrity(chunk, cleanedChunk, 0);

      if (missingInChunk.length > 0 || !chunkCheck.ok) {
        const pct = Math.round(chunkCheck.ratio * 100);
        throw new Error(
          `Safety check stopped autoformat because the AI dropped part of the text (${pct}% words kept, ${missingInChunk.length} preserved block(s) missing). Your note was NOT changed.`,
        );
      }

      formattedParts.push(cleanedChunk);
    }

    const combinedBody = formattedParts.join("\n\n");
    const overallIntegrity = checkContentIntegrity(masked.body, combinedBody, masked.blocks.length);
    if (!overallIntegrity.ok) {
      const pct = Math.round(overallIntegrity.ratio * 100);
      throw new Error(
        `Safety check stopped autoformat (${pct}% words retained). Your note was NOT modified.`,
      );
    }

    const { markdown: restoredMarkdown, missingBlockTokens } = restorePreservedBlocks(
      combinedBody,
      masked,
    );
    if (missingBlockTokens.length > 0) {
      throw new Error("Safety check caught a missing image/diagram block. Your note was NOT modified.");
    }
    const finalMarkdown = normalizeNotebookLmLatex(restoredMarkdown);

    this.lastAutoformatBackup = {
      filePath: file.path,
      previousText: rawText,
    };
    await this.replaceFileContentWithUndoSupport(file, finalMarkdown);
    new Notice(`Autoformatted "${file.basename}" (${Math.round(overallIntegrity.ratio * 100)}% content preserved).`);
    return {
      formattedChunks: chunks.length,
      wordRatio: overallIntegrity.ratio,
      noteTitle: file.basename,
    };
  }

  private async undoLastAutoformat(): Promise<boolean> {
    if (!this.lastAutoformatBackup) return false;
    const { filePath, previousText } = this.lastAutoformatBackup;
    const abstract = this.app.vault.getAbstractFileByPath(filePath);
    if (!(abstract instanceof TFile)) {
      new Notice("Original formatted file could not be found.");
      this.lastAutoformatBackup = null;
      return false;
    }
    await this.replaceFileContentWithUndoSupport(abstract, previousText);
    this.lastAutoformatBackup = null;
    new Notice(`Restored "${abstract.basename}" to pre-format text.`);
    return true;
  }

  private async generateWholeNoteFlowchart(): Promise<{ mermaidMarkdown: string; noteTitle: string }> {
    const file = this.getTargetMarkdownFile();
    if (!file) {
      throw new Error("Open a Markdown note first.");
    }
    if (!hasAnyConfiguredKey(this.settings)) {
      this.openPluginSettings("connect");
      throw new Error("Add an AI API key in Step 1 first.");
    }

    const rawText = await this.readCurrentFileText(file);
    const masked = maskPreservedBlocks(rawText);
    const cleanSource = masked.body.replace(/\[\[PLATO_BLOCK_\d+\]\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
    if (!cleanSource) {
      throw new Error("This note has no text content yet to map.");
    }

    const maxChars = 13500;
    const contentForPrompt =
      cleanSource.length > maxChars
        ? `${cleanSource.slice(0, maxChars)}\n\n[Note continues cleanly beyond preview]`
        : cleanSource;

    const systemPrompt = (this.settings.noteMermaidPrompt ?? "").trim() || DEFAULT_MERMAID_MINDMAP_PROMPT;
    const res = await this.aiService.runDirectPrompt({
      systemPrompt,
      userPrompt: `Note Title: ${file.basename}\n\nBuild one centered, radial Mermaid \`mindmap\` around a concise \`root(("..."))\` capturing the core concepts, arguments, thinkers/articles, and contrasts—adapting branch count and depth naturally to what the notes need:\n\n"""\n${contentForPrompt}\n"""`,
      settings: this.settings,
      temperatureOverride: 0.25,
    });

    const sanitized = sanitizeMermaidDiagram(res.text);
    if (!sanitized.valid) {
      throw new Error(sanitized.error || "Could not generate valid Mermaid syntax.");
    }

    await this.flushActiveMarkdownViewIfEditing(file);
    await this.app.vault.process(file, (current) =>
      insertMermaidAtTopOfNote(current, sanitized.fencedMarkdown),
    );
    this.scheduleMermaidScan();
    new Notice(`Inserted Mind Map at the top of "${file.basename}".`);
    return { mermaidMarkdown: sanitized.fencedMarkdown, noteTitle: file.basename };
  }

  private async generateFlowchartFromSidebarSelection(): Promise<{
    mermaidMarkdown: string;
    topicTitle: string;
    noteTitle: string;
  }> {
    const captured = this.captureActiveSelection() ?? this.sidebarFocusedSelection;
    if (!captured || !captured.text.trim()) {
      throw new Error("Highlight a heading or passage in your note first.");
    }
    return this.generateFlowchartForSelection(captured);
  }

  private async generateFlowchartForSelection(
    captured: CapturedSelection,
  ): Promise<{ mermaidMarkdown: string; topicTitle: string; noteTitle: string }> {
    this.hidePill();
    if (!hasAnyConfiguredKey(this.settings)) {
      new Notice("PlatoReader: No API key configured. Opening settings...");
      this.openPluginSettings("connect");
      throw new Error("No API key configured.");
    }

    const abstract = captured.sourcePath
      ? this.app.vault.getAbstractFileByPath(captured.sourcePath)
      : null;
    const file = abstract instanceof TFile ? abstract : this.getTargetMarkdownFile();
    if (!file) {
      throw new Error("Open a Markdown note first.");
    }

    const liveNoteText = await this.readCurrentFileText(file);
    const extracted = extractSectionForSelection({
      noteTitle: file.basename,
      noteText: liveNoteText,
      selection: captured.text,
      startLine: captured.startLine,
    });

    const statusNotice = new Notice(`Building Mermaid flowchart for "${extracted.title}"...`, 0);
    try {
      const systemPrompt = (this.settings.noteMermaidPrompt ?? "").trim() || DEFAULT_MERMAID_MINDMAP_PROMPT;
      const sourceBody = extracted.sectionText
        .replace(/```[\s\S]*?```/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 7500);

      const userPrompt = [
        `Note: ${file.basename}`,
        `Topic: ${extracted.title}`,
        `Selected line/heading: ${captured.text.trim()}`,
        `Create a centered, radial Mermaid mindmap (\`mindmap\` with \`root(("${extracted.title}"))\`) specifically for this topic, choosing whatever branches and depth fit the topic best (go deeper on rich sub-points, thinkers, or mechanisms; stay compact on simpler parts):`,
        `"""\n${sourceBody}\n"""`,
      ].join("\n\n");

      const res = await this.aiService.runDirectPrompt({
        systemPrompt,
        userPrompt,
        settings: this.settings,
        temperatureOverride: 0.25,
      });

      const sanitized = sanitizeMermaidDiagram(res.text);
      if (!sanitized.valid) {
        throw new Error(sanitized.error || "Generated Mermaid syntax was invalid.");
      }

      await this.flushActiveMarkdownViewIfEditing(file);
      await this.app.vault.process(file, (current) =>
        insertMermaidAfterSelection({
          noteText: current,
          selection: captured.text,
          fencedMermaid: sanitized.fencedMarkdown,
          headingLineIndex: extracted.isHeadingSelection ? extracted.headingLineIndex : null,
        }),
      );
      this.scheduleMermaidScan();
      new Notice(`Added "${extracted.title}" flowchart to "${file.basename}".`);
      return {
        mermaidMarkdown: sanitized.fencedMarkdown,
        topicTitle: extracted.title,
        noteTitle: file.basename,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Flowchart failed: ${msg}`, 7000);
      throw err;
    } finally {
      statusNotice.hide();
    }
  }

  refreshSidebarVisualTags(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(PLATO_SIDEBAR_VIEW_TYPE)) {
      if (leaf.view instanceof PlatoSidebarView) {
        leaf.view.refreshVisualTags();
      }
    }
  }

  async openSidebarInMode(mode: PlatoSidebarMode, queryText = ""): Promise<void> {
    const cleanQuery = queryText.trim();
    let launchedMobileDirect = false;
    if (!Platform.isDesktopApp && mode === "ai-mode" && cleanQuery) {
      window.open(
        buildGoogleAiModeUrl(cleanQuery.length > 2400 ? cleanQuery.slice(0, 2400) : cleanQuery),
        "_blank",
        "noopener,noreferrer",
      );
      launchedMobileDirect = true;
    }
    const view = await this.openSidebar();
    if (!view) return;
    if (cleanQuery) {
      view.openForSelection(queryText, mode, { skipMobileLaunch: launchedMobileDirect });
    } else {
      view.setMode(mode);
    }
  }

  private buildVisualSearchConfig(): VisualSearchConfig {
    return {
      enableWikipedia: this.settings.visualEnableWikipedia,
      enableWikimedia: this.settings.visualEnableWikimedia,
      enableDuckDuckGo: this.settings.visualEnableDuckDuckGo,
      enableOpenverse: this.settings.visualEnableOpenverse,
      enableBrave: this.settings.visualEnableBrave && Boolean(this.settings.visualBraveApiKey.trim()),
      braveApiKey: this.settings.visualBraveApiKey,
      enableSerper: this.settings.visualEnableSerper && Boolean(this.settings.visualSerperApiKey.trim()),
      serperApiKey: this.settings.visualSerperApiKey,
      enableSearxng: this.settings.visualEnableSearxng && Boolean(this.settings.visualSearxngUrl.trim()),
      searxngUrl: this.settings.visualSearxngUrl,
    };
  }

  private async tryMigrateVisualIllustratorData(): Promise<boolean> {
    try {
      const oldDataPath = ".obsidian/plugins/visual-note-illustrator/data.json";
      if (!(await this.app.vault.adapter.exists(oldDataPath))) return false;
      const raw = await this.app.vault.adapter.read(oldDataPath);
      const old = JSON.parse(raw) as Record<string, unknown>;
      if (!old || typeof old !== "object") return false;

      if (Array.isArray(old.quickSearchTags) && old.quickSearchTags.length > 0) {
        this.settings.visualQuickSearchTags = old.quickSearchTags.map((t) => String(t).trim()).filter(Boolean);
      }
      if (Array.isArray(old.aiModePromptTags) && old.aiModePromptTags.length > 0) {
        this.settings.visualAiModePromptTags = old.aiModePromptTags
          .map((t: unknown) => {
            const o = t as { label?: unknown; prompt?: unknown };
            return { label: String(o?.label ?? "").trim(), prompt: String(o?.prompt ?? "").trim() };
          })
          .filter((t) => t.label && t.prompt);
      }
      if (typeof old.imageWidthPx === "number") {
        this.settings.visualImageWidthPx = old.imageWidthPx;
      }
      if (typeof old.embedAsGallery === "boolean") {
        this.settings.visualEmbedAsGallery = old.embedAsGallery;
      }
      if (old.imageEmbedMode === "url" || old.imageEmbedMode === "download") {
        this.settings.visualEmbedMode = old.imageEmbedMode;
      }
      if (typeof old.attachmentsFolder === "string" && old.attachmentsFolder.trim()) {
        this.settings.visualAttachmentsFolder = old.attachmentsFolder.trim();
      }
      if (typeof old.maxImagesPerNote === "number") {
        this.settings.visualMaxImagesPerNote = old.maxImagesPerNote;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async extractSidebarVisualGroups(): Promise<SidebarQueryGroup[]> {
    const file = this.getTargetMarkdownFile();
    if (!file) {
      throw new Error("Open a Markdown note first.");
    }
    if (!hasAnyConfiguredKey(this.settings)) {
      throw new Error("Configure at least one AI API key in PlatoReader Settings first.");
    }
    const content = await this.app.vault.read(file);
    const suggestions = await analyzeNoteForVisuals({
      noteTitle: file.basename,
      markdownContent: content,
      maxImages: Math.min(6, Math.max(2, this.settings.visualMaxImagesPerNote)),
      settings: this.settings,
      aiService: this.aiService,
    });
    return suggestions.map((s) => ({
      concept: s.concept,
      query: s.primarySearchQuery || s.searchQueries[0] || s.concept,
      anchorHeading: s.anchorHeading,
      anchorSnippet: s.anchorSnippet,
      notePath: file.path,
    }));
  }

  private async jumpToNoteSection(group: SidebarQueryGroup): Promise<void> {
    const file = group.notePath
      ? (this.app.vault.getAbstractFileByPath(group.notePath) as TFile | null)
      : this.getTargetMarkdownFile();
    if (!file) return;

    const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
    let leaf = mdLeaves.find((l) => (l.view as MarkdownView).file?.path === file.path);
    if (!leaf) {
      leaf = mdLeaves[0] ?? this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
    }
    this.app.workspace.setActiveLeaf(leaf, { focus: true });

    const content = await this.app.vault.read(file);
    const lines = content.split(/\r?\n/);
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[*_`#=[\]()>-]/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    let matchLine = -1;
    if (group.anchorHeading) {
      const hNeedle = norm(group.anchorHeading);
      if (hNeedle) {
        matchLine = lines.findIndex((l) => {
          const ln = norm(l);
          return Boolean(ln && (ln === hNeedle || ln.includes(hNeedle)));
        });
      }
    }
    if (matchLine < 0 && group.anchorSnippet) {
      const sNeedle = norm(group.anchorSnippet).slice(0, 60);
      if (sNeedle.length >= 8) {
        matchLine = lines.findIndex((l) => norm(l).includes(sNeedle));
      }
    }
    if (matchLine < 0) return;

    const view = leaf.view;
    if (view instanceof MarkdownView && view.getMode() === "source") {
      const lineLen = lines[matchLine]?.length ?? 0;
      view.editor.setSelection({ line: matchLine, ch: 0 }, { line: matchLine, ch: lineLen });
      view.editor.scrollIntoView(
        { from: { line: Math.max(0, matchLine - 2), ch: 0 }, to: { line: matchLine + 2, ch: lineLen } },
        true,
      );
    } else {
      await leaf.openFile(file, { eState: { line: matchLine } });
    }
  }

  private async insertQuickVisualCandidate(
    candidate: ImageCandidate,
    query: string,
    group?: SidebarQueryGroup,
  ): Promise<void> {
    const targetFile =
      (group?.notePath ? (this.app.vault.getAbstractFileByPath(group.notePath) as TFile | null) : null) ??
      this.getTargetMarkdownFile();
    if (!targetFile) {
      new Notice("Open a Markdown note first to insert the image.");
      return;
    }

    const rawPrimaryUrl = (candidate.url || candidate.thumbnailUrl || "").trim();
    const useUrlOnly = this.settings.visualEmbedMode === "url";
    let vaultImagePath: string | undefined;
    let imageUrl: string | undefined;

    if (rawPrimaryUrl.startsWith("data:image/")) {
      const savedDataPath = await saveDataImageUriToVault(
        this.app,
        targetFile.path,
        rawPrimaryUrl,
        query || group?.concept || "ai-visual",
      );
      if (!savedDataPath) {
        new Notice("Could not decode inline image data.");
        return;
      }
      vaultImagePath = savedDataPath;
    } else if (useUrlOnly) {
      imageUrl = rawPrimaryUrl;
    } else {
      const noteSlug = slugifyFilename(targetFile.basename);
      const targetFolder = `${this.settings.visualAttachmentsFolder}/${noteSlug}`;
      await this.ensureFolder(targetFolder);
      const downloaded = await this.downloadImage(candidate.url, candidate.thumbnailUrl);
      const ext = inferExtensionFromUrlOrMime(candidate.url, candidate.mime);
      const slug = slugifyFilename(query);
      vaultImagePath = await this.uniquePath(`${targetFolder}/${slug}.${ext}`);
      await this.app.vault.adapter.writeBinary(vaultImagePath, downloaded);
    }

    const anchorHeading = group?.anchorHeading;
    const anchorText = group?.anchorSnippet ?? this.sidebarFocusedSelection?.text;
    await this.app.vault.process(targetFile, (current) => {
      const res = insertVisualsIntoMarkdown(current, [
        {
          concept: group?.concept ?? query,
          anchorHeading,
          anchorSnippet: anchorText,
          imageUrl,
          vaultImagePath,
          widthPx: this.settings.visualImageWidthPx,
          includeCaptions: false,
          includeSourceLinks: false,
          mergeAdjacent: true,
        },
      ]);
      return res.content;
    });

    new Notice(`Inserted image into "${targetFile.basename}".`);
  }

  private extractSrcMatchHint(rawSrc: string, imgEl?: HTMLImageElement | null): string | undefined {
    const clean = (rawSrc || "").trim();
    if (!clean) {
      return imgEl?.getAttribute("alt")?.trim() || undefined;
    }
    if (/^https?:\/\//i.test(clean)) return clean;
    if (/^(?:app|capacitor|file):\/\//i.test(clean)) {
      try {
        const pathname = decodeURIComponent(new URL(clean).pathname);
        return pathname.split("/").pop() || clean;
      } catch {
        return clean;
      }
    }
    return clean;
  }

  private async applyLatexNormalizationToFile(targetFile: TFile): Promise<boolean> {
    let appliedToLiveEditor = false;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (appliedToLiveEditor) return;
      if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== targetFile.path) return;
      const editor = leaf.view.editor;
      const current = editor.getValue();
      const converted = normalizeNotebookLmLatex(current);
      if (converted === current) return;

      const oldLines = current.replace(/\r\n/g, "\n").split("\n");
      const newLines = converted.split("\n");
      let firstDiff = 0;
      while (firstDiff < oldLines.length && firstDiff < newLines.length && oldLines[firstDiff] === newLines[firstDiff]) {
        firstDiff++;
      }
      let oldEnd = oldLines.length - 1;
      let newEnd = newLines.length - 1;
      while (oldEnd > firstDiff && newEnd > firstDiff && oldLines[oldEnd] === newLines[newEnd]) {
        oldEnd--;
        newEnd--;
      }
      const replacement = newLines.slice(firstDiff, newEnd + 1).join("\n");
      editor.replaceRange(
        replacement,
        { line: firstDiff, ch: 0 },
        { line: oldEnd, ch: (oldLines[oldEnd] ?? "").length },
      );
      appliedToLiveEditor = true;
    });

    if (appliedToLiveEditor) return true;

    let changedOnDisk = false;
    await this.app.vault.process(targetFile, (content) => {
      const converted = normalizeNotebookLmLatex(content);
      if (converted === content) return content;
      changedOnDisk = true;
      return converted;
    });
    return changedOnDisk;
  }

  private async saveDataCandidatesAndInsert(
    sourcePath: string,
    candidates: Array<{ url: string; title?: string }>,
    applyEmbeds: (embeds: string[], firstPath: string) => void,
  ): Promise<void> {
    const savedPaths: string[] = [];
    const width = Math.max(150, this.settings.visualImageWidthPx);
    for (const c of candidates) {
      const p = await saveDataImageUriToVault(this.app, sourcePath, c.url, c.title || "ai-visual");
      if (p) savedPaths.push(p);
    }
    if (savedPaths.length === 0) return;
    applyEmbeds(
      savedPaths.map((p) => `![[${p}|${width}]]`),
      savedPaths[0],
    );
  }

  private async mergeDroppedDataTransferIntoFile(
    file: TFile,
    lineHint: number,
    dt: DataTransfer | null,
    matchSrcHint: string | undefined,
    allowAnyHttpUrl: boolean,
  ): Promise<boolean> {
    const slides = await resolveDroppedSlidesFromDataTransfer(this.app, file.path, dt, allowAnyHttpUrl);
    if (slides.length === 0) return false;

    let resultAction: "appended" | "created" | undefined;
    let totalSlides = 0;

    await this.app.vault.process(file, (content) => {
      const merged = mergeSlideIntoAdjacentImageOrGallery(content, lineHint, slides, {
        defaultWidthPx: this.settings.visualImageWidthPx,
        matchSrcHint,
      });
      if (!merged.merged) return content;
      resultAction = merged.action;
      totalSlides = merged.totalSlides ?? 0;
      return merged.content;
    });

    if (resultAction === "created") {
      new Notice(`Combined into scrollable carousel (${totalSlides} slides).`);
      return true;
    }
    if (resultAction === "appended") {
      new Notice(`Added slide to carousel (${totalSlides} slides).`);
      return true;
    }
    return false;
  }

  private async insertAiModeTextIntoNote(aiText: string, queryHint?: string): Promise<void> {
    const targetFile = this.getTargetMarkdownFile();
    if (!targetFile) {
      new Notice("Open a Markdown note first to add the AI response.");
      return;
    }

    const anchorText = this.sidebarFocusedSelection?.text ?? this.pendingSelection?.text;
    const cleanedBody = cleanExtractedAiModeText(aiText, anchorText || queryHint);
    const preview = (anchorText || queryHint || "Google AI Mode")
      .replace(/^[#>*\s`-]+/, "")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const shortLabel = preview.length > 48 ? `${preview.slice(0, 48)}…` : preview;

    await this.app.vault.process(targetFile, (current) =>
      insertCollapsedCalloutBelowSelection({
        noteText: current,
        selection: anchorText ?? "",
        title: `Google AI Mode: ${shortLabel}`,
        bodyMarkdown: cleanedBody || aiText,
        calloutType: "INFO",
      }),
    );

    new Notice(`Added collapsed AI Mode note to "${targetFile.basename}".`);
  }

  private async importAiModeCarouselsToNote(
    sections: AiModeCarouselSectionResolved[],
  ): Promise<void> {
    const file = this.getTargetMarkdownFile();
    if (!file) {
      new Notice("Open a Markdown note first to arrange these carousels into it.");
      return;
    }

    const noteContent = await this.app.vault.read(file);
    const usedHeadings = new Set<string>();
    const plannedItems: PlannedVisualItem[] = sections
      .map((sec, idx) => {
        const cleanTitle = sec.sectionTitle
          .replace(/^(?:\d+[.)]\s*)?(?:Part\s+[IVX]+:\s*)?/i, "")
          .trim() || sec.sectionTitle;
        const anchor = matchNoteHeadingForSection(
          sec.sectionTitle,
          sec.summary,
          noteContent,
          usedHeadings,
        );
        if (anchor.anchorHeading) usedHeadings.add(anchor.anchorHeading);
        const candidates: ImageCandidate[] = sec.images.map((img, ii) => ({
          url: img.url,
          thumbnailUrl: img.thumbUrl || img.url,
          title: img.title || `${cleanTitle} (${ii + 1})`,
          source: "Google",
          sourcePageUrl: img.sourcePageUrl || undefined,
          width: 0,
          height: 0,
        }));

        return {
          suggestion: {
            id: `aimode-car-${idx + 1}`,
            concept: cleanTitle,
            relatedText: sec.summary || cleanTitle,
            anchorHeading: anchor.anchorHeading,
            anchorSnippet: anchor.anchorSnippet,
            visualObjective: sec.summary || cleanTitle,
            imageCategory: "AI MODE CAROUSEL",
            primarySearchQuery: cleanTitle,
            alternativeSearchQueries: [],
            searchQueries: [cleanTitle],
            preferredSources: ["Google"],
            placementInstruction: "",
            academicRelevance: sec.summary,
            historicalAccuracyRequirements: [],
            priority: "high" as const,
            caption: sec.summary || cleanTitle,
          },
          candidates,
          selectedIndex: 0,
          enabled: candidates.length > 0,
          caption: sec.summary || cleanTitle,
          widthPx: this.settings.visualImageWidthPx,
        };
      })
      .filter((it) => it.candidates.length > 0);

    if (plannedItems.length === 0) {
      new Notice("No carousel images found to arrange into your note.");
      return;
    }

    new VisualPreviewModal({
      app: this.app,
      items: plannedItems,
      defaultWidthPx: this.settings.visualImageWidthPx,
      embedMode: this.settings.visualEmbedMode,
      embedAsGallery: true,
      searchConfig: this.buildVisualSearchConfig(),
      http: this.visualHttp,
      onConfirm: async (selected, embedAsGallery) => {
        await this.downloadAndInsertVisuals(file, selected, embedAsGallery);
      },
    }).open();
  }

  private async illustrateActiveNote(showPreviewModal: boolean): Promise<void> {
    if (this.isRunningVisualScan) {
      new Notice("PlatoReader visual analysis is already running...");
      return;
    }

    const file = this.getTargetMarkdownFile();
    if (!file) {
      new Notice("Open a Markdown note first.");
      return;
    }
    if (!hasAnyConfiguredKey(this.settings)) {
      new Notice("PlatoReader: Configure an API key in Settings first.");
      this.openPluginSettings();
      return;
    }

    this.isRunningVisualScan = true;
    const loadingNotice = new Notice(`Analyzing "${file.basename}" for visual concepts...`, 0);

    try {
      const content = await this.app.vault.read(file);
      const suggestions = await analyzeNoteForVisuals({
        noteTitle: file.basename,
        markdownContent: content,
        maxImages: this.settings.visualMaxImagesPerNote,
        settings: this.settings,
        aiService: this.aiService,
      });

      loadingNotice.setMessage(`Searching images for ${suggestions.length} concept(s)...`);

      const searchConfig = this.buildVisualSearchConfig();
      const rawBatches = await Promise.all(
        suggestions.map((suggestion) =>
          findCandidatesForSuggestion(suggestion, searchConfig, this.visualHttp),
        ),
      );

      const plannedItems: PlannedVisualItem[] = [];
      const usedUrls = new Set<string>();
      for (let i = 0; i < suggestions.length; i++) {
        const suggestion = suggestions[i];
        const candidates = rankCandidatesLocally(suggestion, rawBatches[i], usedUrls);
        if (candidates[0]) {
          usedUrls.add(candidates[0].url.split("?")[0]);
        }
        plannedItems.push({
          suggestion,
          candidates,
          selectedIndex: 0,
          enabled: candidates.length > 0,
          caption: suggestion.caption,
          widthPx: this.settings.visualImageWidthPx,
          relevanceNote: suggestion.academicRelevance || undefined,
        });
      }

      loadingNotice.hide();

      if (showPreviewModal) {
        new VisualPreviewModal({
          app: this.app,
          items: plannedItems,
          defaultWidthPx: this.settings.visualImageWidthPx,
          embedMode: this.settings.visualEmbedMode,
          embedAsGallery: this.settings.visualEmbedAsGallery,
          searchConfig,
          http: this.visualHttp,
          onConfirm: async (selected, embedAsGallery) => {
            if (this.settings.visualEmbedAsGallery !== embedAsGallery) {
              this.settings.visualEmbedAsGallery = embedAsGallery;
              await this.saveSettings();
            }
            await this.downloadAndInsertVisuals(file, selected, embedAsGallery);
          },
        }).open();
      } else {
        const chosen = plannedItems.filter((it) => it.enabled && it.candidates[it.selectedIndex]);
        if (chosen.length === 0) {
          new Notice("No suitable images found for this note.");
          return;
        }
        await this.downloadAndInsertVisuals(file, chosen, this.settings.visualEmbedAsGallery);
      }
    } catch (err) {
      loadingNotice.hide();
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`PlatoReader Visuals: ${msg}`, 8000);
    } finally {
      this.isRunningVisualScan = false;
    }
  }

  private async downloadAndInsertVisuals(
    file: TFile,
    chosen: PlannedVisualItem[],
    embedAsGallery = this.settings.visualEmbedAsGallery,
  ): Promise<void> {
    const useUrlOnly = this.settings.visualEmbedMode === "url";
    const noteSlug = slugifyFilename(file.basename);
    const targetFolder = `${this.settings.visualAttachmentsFolder}/${noteSlug}`;
    if (!useUrlOnly) {
      await this.ensureFolder(targetFolder);
    }

    const operations: VisualInsertOperation[] = [];
    for (let i = 0; i < chosen.length; i++) {
      const item = chosen[i];
      const cand = item.candidates[item.selectedIndex];
      if (!cand) continue;

      const useGalleryForItem = embedAsGallery && item.candidates.length > 1;
      if (useUrlOnly) {
        const directUrl = cand.url || cand.thumbnailUrl;
        if (!directUrl) continue;
        const slides: GallerySlide[] | undefined = useGalleryForItem
          ? item.candidates
              .filter((c) => Boolean(c.url || c.thumbnailUrl))
              .map((c) => ({
                url: c.url || c.thumbnailUrl,
                thumbnailUrl: c.thumbnailUrl,
                sourcePageUrl: c.sourcePageUrl,
                source: c.source,
                title: c.title,
              }))
          : undefined;

        operations.push({
          concept: item.suggestion.concept,
          anchorHeading: item.suggestion.anchorHeading,
          anchorSnippet: item.suggestion.anchorSnippet,
          imageUrl: directUrl,
          gallerySlides: slides,
          activeIndex: item.selectedIndex,
          widthPx: item.widthPx,
          caption: item.caption,
          captionPrefix: this.settings.visualCaptionPrefix,
          includeCaptions: this.settings.visualIncludeCaptions,
          sourcePageUrl: cand.sourcePageUrl,
          includeSourceLinks: this.settings.visualIncludeSourceLinks,
        });
      } else if (useGalleryForItem) {
        const conceptSlug = slugifyFilename(item.suggestion.concept);
        const slides: GallerySlide[] = [];
        let mappedActiveIdx = 0;
        for (let ci = 0; ci < item.candidates.length; ci++) {
          const c = item.candidates[ci];
          try {
            const downloaded = await this.downloadImage(c.url, c.thumbnailUrl);
            const ext = inferExtensionFromUrlOrMime(c.url, c.mime);
            const vaultPath = await this.uniquePath(
              `${targetFolder}/${String(i + 1).padStart(2, "0")}-${conceptSlug}-${ci + 1}.${ext}`,
            );
            await this.app.vault.adapter.writeBinary(vaultPath, downloaded);
            if (ci === item.selectedIndex) mappedActiveIdx = slides.length;
            slides.push({
              url: vaultPath,
              sourcePageUrl: c.sourcePageUrl,
              source: c.source,
              title: c.title,
            });
          } catch {
            // Skip unreachable alternate
          }
        }
        if (slides.length === 0) {
          throw new Error(`Could not download images for "${item.suggestion.concept}".`);
        }
        operations.push({
          concept: item.suggestion.concept,
          anchorHeading: item.suggestion.anchorHeading,
          anchorSnippet: item.suggestion.anchorSnippet,
          vaultImagePath: slides[mappedActiveIdx]?.url ?? slides[0].url,
          gallerySlides: slides.length > 1 ? slides : undefined,
          activeIndex: mappedActiveIdx,
          widthPx: item.widthPx,
          caption: item.caption,
          captionPrefix: this.settings.visualCaptionPrefix,
          includeCaptions: this.settings.visualIncludeCaptions,
          sourcePageUrl: slides[mappedActiveIdx]?.sourcePageUrl ?? cand.sourcePageUrl,
          includeSourceLinks: this.settings.visualIncludeSourceLinks,
        });
      } else {
        const downloaded = await this.downloadImage(cand.url, cand.thumbnailUrl);
        const ext = inferExtensionFromUrlOrMime(cand.url, cand.mime);
        const conceptSlug = slugifyFilename(item.suggestion.concept);
        const vaultPath = await this.uniquePath(
          `${targetFolder}/${String(i + 1).padStart(2, "0")}-${conceptSlug}.${ext}`,
        );
        await this.app.vault.adapter.writeBinary(vaultPath, downloaded);
        operations.push({
          concept: item.suggestion.concept,
          anchorHeading: item.suggestion.anchorHeading,
          anchorSnippet: item.suggestion.anchorSnippet,
          vaultImagePath: vaultPath,
          widthPx: item.widthPx,
          caption: item.caption,
          captionPrefix: this.settings.visualCaptionPrefix,
          includeCaptions: this.settings.visualIncludeCaptions,
          sourcePageUrl: cand.sourcePageUrl,
          includeSourceLinks: this.settings.visualIncludeSourceLinks,
        });
      }
    }

    let insertedCount = 0;
    await this.app.vault.process(file, (current) => {
      const res = insertVisualsIntoMarkdown(current, operations);
      insertedCount = res.insertedCount;
      return res.content;
    });

    const modeNote = useUrlOnly ? " (via URL, 0 KB stored)" : "";
    new Notice(`Inserted ${insertedCount} visual(s) into "${file.basename}"${modeNote}.`);
  }

  private async downloadImage(primaryUrl: string, fallbackUrl: string): Promise<ArrayBuffer> {
    const headers = { "Api-User-Agent": "PlatoReader/2.0 (Obsidian Plugin)" };
    const res = await this.visualHttp({ url: primaryUrl, method: "GET", headers });
    if (res.status >= 200 && res.status < 300 && res.arrayBuffer.byteLength > 0) {
      return res.arrayBuffer;
    }
    if (fallbackUrl && fallbackUrl !== primaryUrl) {
      const fb = await this.visualHttp({ url: fallbackUrl, method: "GET", headers });
      if (fb.status >= 200 && fb.status < 300 && fb.arrayBuffer.byteLength > 0) {
        return fb.arrayBuffer;
      }
    }
    throw new Error(`Could not download image (HTTP ${res.status})`);
  }

  private async ensureFolder(folderPath: string): Promise<void> {
    const parts = folderPath.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(current))) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
  }

  private async uniquePath(desiredPath: string): Promise<string> {
    if (!(await this.app.vault.adapter.exists(desiredPath))) {
      return desiredPath;
    }
    const dot = desiredPath.lastIndexOf(".");
    const base = dot > 0 ? desiredPath.slice(0, dot) : desiredPath;
    const ext = dot > 0 ? desiredPath.slice(dot) : "";
    let counter = 2;
    while (await this.app.vault.adapter.exists(`${base}-${counter}${ext}`)) {
      counter++;
    }
    return `${base}-${counter}${ext}`;
  }
}
