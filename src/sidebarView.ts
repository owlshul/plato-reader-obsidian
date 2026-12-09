import { Component, ItemView, MarkdownRenderer, Notice, Platform, WorkspaceLeaf } from "obsidian";
import { AIProvider, PlatoReaderSettings, SidebarEntry, SidebarSession } from "./types";
import { findCandidatesForSuggestion, rankCandidatesLocally } from "./visualImageSearch";
import {
  WEBVIEW_NODE_TO_MD_SOURCE,
  buildCarouselSectionQuery,
  buildGoogleAiModeUrl,
  buildGoogleImagesUrl,
  buildNoteImagesAiPrompt,
  cleanExtractedAiModeText,
  cleanSelectionQuery,
  extractHdImageFromHtml,
  extractInstagramEmbedUrl,
  hasQueryFragment,
  isCroppedOrThumbUrl,
  toggleQueryFragment,
} from "./visualQueryHelpers";
import { QuickTagEditorModal, parseAiModeTagLines } from "./visualReviewModal";
import type {
  AiModePromptTag,
  HttpRequestFn,
  ImageCandidate,
  VisualConceptSuggestion,
  VisualSearchConfig,
} from "./visualTypes";

export const PLATO_SIDEBAR_VIEW_TYPE = "plato-reader-sidebar";

export type PlatoSidebarMode = "explain" | "images" | "ai-mode";

export interface SidebarFocusedSelection {
  text: string;
  sectionDisplay?: string;
}

export interface SidebarModelChoice {
  provider: AIProvider;
  model: string;
  label: string;
}

export interface AiModeCarouselImageResolved {
  url: string;
  thumbUrl: string;
  sourcePageUrl: string;
  title: string;
}

export interface AiModeCarouselSectionResolved {
  sectionTitle: string;
  summary: string;
  images: AiModeCarouselImageResolved[];
}

interface RawCarouselSection {
  sectionTitle: string;
  summary: string;
  images: Array<{ imageUrl: string; thumbUrl: string; sourcePageUrl: string; title: string }>;
}

const WEBVIEW_IMAGE_RESOLVER_SOURCE = `
function isBadOrCroppedUrl(u) {
  if (!u || u.startsWith("data:")) return true;
  if (/encrypted-tbn\\d*\\.gstatic\\.com|gstatic\\.com\\/images|google\\.com\\//i.test(u)) return true;
  if (/googleusercontent\\.com\\/.*(?:=[^/]*-c\\b|[?&]c=)/i.test(u)) return true;
  if (/[?&](?:crop=1|fit=crop|c=7)/i.test(u)) return true;
  if (/cdninstagram\\.com|fbcdn\\.net/i.test(u) && (/[?&]stp=c\\d+/i.test(u) || /\\/(?:s|p)\\d{2,4}x\\d{2,4}\\//i.test(u))) return true;
  return false;
}

function resolveBestFromSrcset(img) {
  const raw = img.getAttribute("srcset") || "";
  if (!raw) return "";
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  let bestUrl = "";
  let bestW = -1;
  for (const p of parts) {
    const [url, desc] = p.split(/\\s+/);
    if (!url || isBadOrCroppedUrl(url)) continue;
    const w = desc && desc.endsWith("w") ? parseInt(desc, 10) : 0;
    if (w >= bestW) { bestW = w; bestUrl = url; }
  }
  return bestUrl;
}

function decodeScriptEscapedUrl(u) {
  return u
    .replace(/\\\\u0026/gi, "&")
    .replace(/\\\\u003d/gi, "=")
    .replace(/\\\\x26/gi, "&")
    .replace(/\\\\x3d/gi, "=")
    .replace(/\\\\\\//g, "/");
}

function resolveFromScriptsByTbnid(token) {
  if (!token) return "";
  const scripts = document.querySelectorAll("script");
  for (const sc of scripts) {
    const txt = sc.textContent || "";
    const idx = txt.indexOf(token);
    if (idx < 0) continue;
    const slice = txt.slice(Math.max(0, idx - 1200), idx + 2400);
    const matches = Array.from(slice.matchAll(/\\["(https?:\\/\\/[^"\\\\]+(?:\\\\.[^"\\\\]+)*)",\\s*(\\d{2,5}),\\s*(\\d{2,5})\\]/g));
    let bestUrl = "";
    let bestArea = 0;
    for (const m of matches) {
      const cand = decodeScriptEscapedUrl(m[1]);
      if (isBadOrCroppedUrl(cand)) continue;
      const area = (parseInt(m[2], 10) || 0) * (parseInt(m[3], 10) || 0);
      if (area > bestArea) { bestArea = area; bestUrl = cand; }
    }
    if (bestUrl) return bestUrl;
  }
  return "";
}

function resolveFromScriptsByTitle(titleHint) {
  const cleanHint = (titleHint || "").replace(/\.{2,}$/, "").trim().slice(0, 36);
  if (cleanHint.length < 8) return "";
  const scripts = document.querySelectorAll("script");
  for (const sc of scripts) {
    const txt = sc.textContent || "";
    const tIdx = txt.indexOf(cleanHint);
    if (tIdx < 0) continue;
    const slice = txt.slice(Math.max(0, tIdx - 2400), tIdx + 1200);
    const matches = Array.from(slice.matchAll(/\\["(https?:\\/\\/[^"\\\\]+(?:\\\\.[^"\\\\]+)*)",\\s*(\\d{2,5}),\\s*(\\d{2,5})\\]/g));
    let bestUrl = "";
    let bestArea = 0;
    for (const m of matches) {
      const cand = decodeScriptEscapedUrl(m[1]);
      if (isBadOrCroppedUrl(cand)) continue;
      const area = (parseInt(m[2], 10) || 0) * (parseInt(m[3], 10) || 0);
      if (area > bestArea) { bestArea = area; bestUrl = cand; }
    }
    if (bestUrl) return bestUrl;
  }
  return "";
}

function resolveImgHdInfo(img) {
  const thumbUrl = img.currentSrc || img.src || "";
  const dataAttrUrl =
    img.getAttribute("data-src") ||
    img.getAttribute("data-iurl") ||
    img.getAttribute("data-ou") ||
    "";
  let altTitle = (img.getAttribute("alt") || img.getAttribute("aria-label") || "").trim();
  const cardScope = img.closest('[role="listitem"], figure, li, a');
  if (!altTitle && cardScope) {
    const txt = (cardScope.innerText || "").replace(/\\s+/g, " ").trim();
    if (txt.length >= 6 && txt.length <= 120) {
      altTitle = txt;
    }
  }
  const onGoogle = /google\\./i.test(location.hostname);
  const fromSrcset = resolveBestFromSrcset(img);
  const uncroppedSelf = !isBadOrCroppedUrl(dataAttrUrl)
    ? dataAttrUrl
    : !isBadOrCroppedUrl(thumbUrl)
      ? thumbUrl
      : "";

  if (!onGoogle) {
    return {
      imageUrl: fromSrcset || uncroppedSelf || thumbUrl,
      thumbUrl,
      sourcePageUrl: location.href,
      title: altTitle,
    };
  }

  let imgurlFromLink = "";
  let sourcePageUrl = "";
  let tbnidFromLink = "";

  const viewerScope =
    img.closest('[role="dialog"], [jsname="CGzTbd"], #Sva75c, #islsp, c-wiz, li, article, figure, a') ||
    img.parentElement;

  if (viewerScope) {
    const attrScopeUrl =
      viewerScope.getAttribute("data-iurl") ||
      viewerScope.getAttribute("data-ou") ||
      "";
    if (attrScopeUrl && !isBadOrCroppedUrl(attrScopeUrl)) imgurlFromLink = attrScopeUrl;

    const links = viewerScope.tagName === "A"
      ? [viewerScope]
      : Array.from(viewerScope.querySelectorAll("a[href]"));
    for (const a of links) {
      const href = a.href || "";
      if (!href) continue;
      try {
        const parsed = new URL(href);
        const imgurlParam = parsed.searchParams.get("imgurl");
        if (imgurlParam && !imgurlFromLink) imgurlFromLink = imgurlParam;
        const tbnParam = parsed.searchParams.get("tbnid");
        if (tbnParam && !tbnidFromLink) tbnidFromLink = tbnParam;
        const imgrefParam = parsed.searchParams.get("imgrefurl");
        if (imgrefParam && !sourcePageUrl) sourcePageUrl = imgrefParam;
        if (parsed.pathname === "/url" && !sourcePageUrl) {
          const unwrapped = parsed.searchParams.get("url") || parsed.searchParams.get("q");
          if (unwrapped && /^https?:\\/\\//i.test(unwrapped) && !/google\\.|gstatic\\./i.test(unwrapped)) {
            sourcePageUrl = unwrapped;
          }
        }
      } catch {}
      if (/^https?:\\/\\//i.test(href) && !/google\\.|gstatic\\./i.test(href) && !sourcePageUrl) {
        sourcePageUrl = href;
      }
    }
  }

  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
  const docEl = img.closest("[data-docid], [data-tbnid]");
  const tbnFromThumbMatch = thumbUrl.match(/tbn:(ANd9Gc[A-Za-z0-9_-]+)/);
  const tbnid =
    tbnidFromLink ||
    hashParams.get("imgrc") ||
    (docEl && (docEl.getAttribute("data-docid") || docEl.getAttribute("data-tbnid"))) ||
    (tbnFromThumbMatch ? tbnFromThumbMatch[1] : "");
  let scriptOriginalUrl = tbnid ? resolveFromScriptsByTbnid(tbnid) : "";
  if (!scriptOriginalUrl && tbnFromThumbMatch && tbnFromThumbMatch[1] !== tbnid) {
    scriptOriginalUrl = resolveFromScriptsByTbnid(tbnFromThumbMatch[1]);
  }
  if (!scriptOriginalUrl && altTitle) {
    scriptOriginalUrl = resolveFromScriptsByTitle(altTitle);
  }

  let viewerImgUrl = "";
  if (viewerScope) {
    const sibImgs = Array.from(viewerScope.querySelectorAll("img"));
    let bestNat = 0;
    for (const s of sibImgs) {
      const su = s.currentSrc || s.src || "";
      if (isBadOrCroppedUrl(su)) continue;
      const area = (s.naturalWidth || 0) * (s.naturalHeight || 0);
      if (area >= bestNat) { bestNat = area; viewerImgUrl = su; }
    }
  }

  const imageUrl =
    (imgurlFromLink && !isBadOrCroppedUrl(imgurlFromLink) ? imgurlFromLink : "") ||
    scriptOriginalUrl ||
    viewerImgUrl ||
    fromSrcset ||
    uncroppedSelf ||
    imgurlFromLink ||
    thumbUrl;

  return {
    imageUrl,
    thumbUrl,
    sourcePageUrl,
    title: altTitle,
  };
}
`;

const WEBVIEW_CAROUSEL_EXTRACTOR_SOURCE = `
function isVisualHeadingEl(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.closest("a, button, table, ul[role='list']")) return false;
  if (/^H[1-6]$/.test(el.tagName) || el.getAttribute("role") === "heading") return true;
  if (!/^(DIV|P|SPAN)$/.test(el.tagName)) return false;
  const txt = (el.innerText || "").replace(/\\s+/g, " ").trim();
  if (txt.length < 5 || txt.length > 155) return false;
  if (el.querySelector("img")) return false;
  const cs = window.getComputedStyle(el);
  const fs = parseFloat(cs.fontSize || "0");
  const fw = parseInt(cs.fontWeight || "400", 10) || (cs.fontWeight === "bold" ? 700 : 400);
  if (fs >= 16.5 && fw >= 500) return true;
  if (/^(?:\\d+[.)]\\s+|Part\\s+[IVX]+:)/i.test(txt) && fs >= 14.5 && fw >= 500) return true;
  return false;
}

function hasAnyHeadingDescendant(el) {
  if (el.querySelector("h1,h2,h3,h4,[role='heading']")) return true;
  const blocks = el.querySelectorAll("div, p");
  for (let i = 0; i < Math.min(blocks.length, 40); i++) {
    if (isVisualHeadingEl(blocks[i])) return true;
  }
  return false;
}

function extractCarouselSectionsFromRoot(root) {
  if (!root) return [];
  const allImgs = Array.from(root.querySelectorAll("img")).filter((img) => {
    const r = img.getBoundingClientRect();
    const src = img.currentSrc || img.src || "";
    if (r.width < 60 || r.height < 50) return false;
    if (/favicon|gstatic\\.com\\/images\\/branding|avatar/i.test(src)) return false;
    return Boolean(src);
  });
  if (allImgs.length === 0) return [];

  const groups = new Map();
  for (const img of allImgs) {
    let cur = img.parentElement;
    let chosen = cur || img;
    let steps = 0;
    while (cur && cur !== root && cur !== document.body && steps < 6) {
      if (hasAnyHeadingDescendant(cur)) break;
      const txtLen = (cur.innerText || "").trim().length;
      if (txtLen > 900) break;
      chosen = cur;
      cur = cur.parentElement;
      steps++;
    }
    if (!groups.has(chosen)) groups.set(chosen, []);
    groups.get(chosen).push(img);
  }

  // Gather candidate headings and summary paragraphs in DOM order inside root
  const headingNodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    if (isVisualHeadingEl(node)) {
      const t = (node.innerText || "").replace(/\\s+/g, " ").trim();
      const prev = headingNodes[headingNodes.length - 1];
      // Avoid parent + child wrapping the same heading string
      if (!prev || prev.text !== t || !prev.el.contains(node)) {
        headingNodes.push({ el: node, text: t });
      }
    }
    node = walker.nextNode();
  }

  const rawSections = [];
  for (const [groupEl, imgs] of groups.entries()) {
    // Only pick genuine carousels or substantial content images
    if (imgs.length === 0) continue;

    let matchedHeading = null;
    for (const h of headingNodes) {
      const pos = h.el.compareDocumentPosition(groupEl);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
        matchedHeading = h;
      }
    }

    let summary = "";
    if (matchedHeading) {
      const pCandidates = Array.from(root.querySelectorAll("p, div"));
      for (const p of pCandidates) {
        if (p.querySelector("img") || isVisualHeadingEl(p)) continue;
        const afterH = matchedHeading.el.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING;
        const beforeG = groupEl.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_PRECEDING;
        if (afterH && beforeG) {
          const t = (p.innerText || "").replace(/\\s+/g, " ").trim();
          if (t.length >= 25 && t.length <= 420 && t.length > summary.length) {
            summary = t;
          }
        }
      }
    }

    const seenImgKeys = new Set();
    const resolvedImgs = [];
    for (const img of imgs) {
      const info = resolveImgHdInfo(img);
      const key = (info.imageUrl || info.thumbUrl || "").slice(0, 120);
      if (!key || seenImgKeys.has(key)) continue;
      seenImgKeys.add(key);
      resolvedImgs.push({ ...info, _imgEl: img });
    }
    if (resolvedImgs.length === 0) continue;

    rawSections.push({
      sectionTitle: matchedHeading ? matchedHeading.text : "Visual Study Aid",
      summary,
      images: resolvedImgs,
    });
  }

  const merged = [];
  for (const sec of rawSections) {
    const prev = merged[merged.length - 1];
    if (prev && prev.sectionTitle === sec.sectionTitle) {
      const existing = new Set(prev.images.map((x) => x.imageUrl));
      for (const im of sec.images) {
        if (!existing.has(im.imageUrl)) prev.images.push(im);
      }
      if (!prev.summary && sec.summary) prev.summary = sec.summary;
    } else {
      merged.push(sec);
    }
  }
  return merged;
}

async function extractCarouselSectionsWithProbe(root) {
  const sections = extractCarouselSectionsFromRoot(root);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let probeCount = 0;

  for (const sec of sections) {
    let secProbes = 0;
    for (const item of sec.images) {
      if (probeCount >= 12 || secProbes >= 3) break;
      if (!isBadOrCroppedUrl(item.imageUrl)) continue;
      const imgEl = item._imgEl;
      if (!imgEl) continue;

      const interactiveParent = imgEl.closest('[jsaction], [role="button"], a[href*="/imgres"], a[href^="#"], button, [tabindex]');
      const plainAnchor = imgEl.closest("a[href]");
      if (plainAnchor && !interactiveParent) {
        // Avoid navigating the webview to external article pages during automated extraction
        continue;
      }
      const clickTarget = interactiveParent || imgEl;
      if (!clickTarget || typeof clickTarget.click !== "function") continue;

      probeCount++;
      secProbes++;
      try {
        const beforeSrcs = new Set(
          Array.from(document.querySelectorAll("img"))
            .map((i) => i.currentSrc || i.src || "")
            .filter((u) => /^https?:/i.test(u))
        );
        clickTarget.click();

        let bestUrl = "";
        let visitHref = item.sourcePageUrl || "";
        for (let tick = 0; tick < 6; tick++) {
          await sleep(70);
          const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [jsname="CGzTbd"], #Sva75c, #islsp'));
          const panel = dialogs[dialogs.length - 1] || document.body;
          const candImgs = Array.from(panel.querySelectorAll("img"));
          let bestArea = 0;
          for (const ci of candImgs) {
            const r = ci.getBoundingClientRect();
            if (r.width < 130 || r.height < 100) continue;
            const u = ci.currentSrc || ci.src || "";
            if (isBadOrCroppedUrl(u)) continue;
            if (panel === document.body && beforeSrcs.has(u)) continue;
            const area = (ci.naturalWidth || r.width) * (ci.naturalHeight || r.height);
            if (area >= bestArea) { bestArea = area; bestUrl = u; }
          }
          const links = Array.from(panel.querySelectorAll("a[href]"));
          for (const a of links) {
            const h = a.href || "";
            try {
              const p = new URL(h);
              const iu = p.searchParams.get("imgurl");
              if (iu && !isBadOrCroppedUrl(iu) && !bestUrl) bestUrl = iu;
              if (p.pathname === "/url" && !visitHref) {
                const u = p.searchParams.get("url") || p.searchParams.get("q");
                if (u && !/google\\.|gstatic\\./i.test(u)) visitHref = u;
              }
            } catch {}
            if (/^https?:\\/\\//i.test(h) && !/google\\.|gstatic\\./i.test(h) && !visitHref) visitHref = h;
          }
          if (bestUrl) break;
        }

        if (bestUrl) item.imageUrl = bestUrl;
        if (visitHref && !item.sourcePageUrl) item.sourcePageUrl = visitHref;

        const closeBtns = Array.from(
          document.querySelectorAll('[role="dialog"] button[aria-label*="Close" i], [role="dialog"] button[aria-label*="Back" i], button[aria-label*="Close" i], [role="button"][aria-label*="Close" i]')
        );
        for (const cb of closeBtns) {
          if (typeof cb.click === "function") cb.click();
        }
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
        await sleep(140);
      } catch {}
    }
  }

  return sections.map((sec) => ({
    sectionTitle: sec.sectionTitle,
    summary: sec.summary,
    images: sec.images.map(({ _imgEl, ...rest }) => rest),
  }));
}
`;

export interface SidebarQueryGroup {
  concept: string;
  query: string;
  anchorHeading?: string;
  anchorSnippet?: string;
  notePath?: string;
}

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  reload?: () => void;
  loadURL?: (url: string) => Promise<void> | void;
  executeJavaScript?: <T = unknown>(code: string, userGesture?: boolean) => Promise<T>;
}

export interface SidebarCallbacks {
  getSession: () => SidebarSession;
  getHistory: () => SidebarSession[];
  getActiveNoteTitle: () => string | null;
  getActiveNoteContent: () => Promise<{ title: string; content: string } | null>;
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
  // Unified Visuals & Google AI Mode callbacks
  getSettings: () => PlatoReaderSettings;
  getSearchConfig: () => VisualSearchConfig;
  http: HttpRequestFn;
  onInsertVisualCandidate: (
    candidate: ImageCandidate,
    query: string,
    group?: SidebarQueryGroup,
  ) => Promise<void>;
  onInsertAiTextToNote: (aiText: string, queryHint?: string) => Promise<void>;
  onImportAiModeCarousels: (sections: AiModeCarouselSectionResolved[]) => Promise<void>;
  onExtractNoteVisualGroups: () => Promise<SidebarQueryGroup[]>;
  onOpenFullNoteIllustrator: () => Promise<void>;
  onJumpToAnchor: (group: SidebarQueryGroup) => Promise<void>;
  onSaveQuickTags: (tags: string[]) => Promise<void>;
  onSaveAiModeTags: (tags: AiModePromptTag[]) => Promise<void>;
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
  private mode: PlatoSidebarMode = "explain";
  private imagesViewMode: "web" | "grid" = "web";
  private showingHistory = false;

  // Header
  private noteBadgeEl!: HTMLSpanElement;
  private modeExplainBtn!: HTMLButtonElement;
  private modeImagesBtn!: HTMLButtonElement;
  private modeAiBtn!: HTMLButtonElement;

  // Pane 1: Explain & Tutor
  private explainPaneEl!: HTMLDivElement;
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
  private contextQuickPillEl!: HTMLButtonElement;
  private modelQuickBadgeEl!: HTMLButtonElement;
  private explainToolsTrayEl!: HTMLDivElement;
  private explainToolsBtnEl!: HTMLButtonElement;
  private explainToolsOpen = false;
  private useNoteContext = true;

  // Pane 2: Unified Images / Google AI Mode
  private explorePaneEl!: HTMLDivElement;
  private exploreFocusChipEl!: HTMLDivElement;
  private exploreFocusChipLabelEl!: HTMLSpanElement;
  private exploreFocusChipTextEl!: HTMLDivElement;
  private searchInputEl!: HTMLInputElement;
  private searchGoBtnEl!: HTMLButtonElement;
  private searchMicBtnEl!: HTMLButtonElement;
  private exploreToolsBtnEl!: HTMLButtonElement;
  private exploreToolsTrayEl!: HTMLDivElement;
  private navTrayRowEl!: HTMLDivElement;
  private exploreToolsOpen = false;
  private imagesSubToggleEl!: HTMLDivElement;
  private imagesWebBtnEl!: HTMLButtonElement;
  private imagesGridBtnEl!: HTMLButtonElement;
  private autoIllustrateQuickBtnEl!: HTMLButtonElement;
  private browserNavGroupEl!: HTMLDivElement;
  private openExternalBtnEl!: HTMLButtonElement;
  private tagsRowEl!: HTMLDivElement;
  private aiCaptureActionsEl!: HTMLDivElement;
  private noteVisualsDrawerEl!: HTMLDivElement;
  private noteVisualsBodyEl!: HTMLDivElement;
  private noteVisualsStatusEl!: HTMLSpanElement;
  private googleWebPaneEl!: HTMLDivElement;
  private gridPaneEl!: HTMLDivElement;
  private webviewEl: ElectronWebviewElement | null = null;
  private webviewFailed = false;

  // Query state for Images / AI Mode
  private currentQuery = "";
  private isStagedAiMode = false;
  private pendingComposerPrompt: string | null = null;
  private pendingAutoMic = false;
  private activeGroup: SidebarQueryGroup | null = null;
  private noteGroups: SidebarQueryGroup[] = [];
  private searchNonce = 0;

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

    // ─── Unified Minimal Top Header ───
    const header = container.createDiv({ cls: "plato-sidebar-header" });
    const titleWrap = header.createDiv({ cls: "plato-sidebar-title-wrap" });
    titleWrap.createSpan({ cls: "plato-sidebar-title", text: "PlatoReader" });
    this.noteBadgeEl = titleWrap.createSpan({ cls: "plato-sidebar-note-badge" });

    const headerRight = header.createDiv({ cls: "plato-sidebar-header-actions" });

    const modeSeg = headerRight.createDiv({ cls: "plato-mode-seg", attr: { role: "tablist" } });
    this.modeExplainBtn = modeSeg.createEl("button", {
      cls: "plato-mode-tab is-active",
      text: "Explain",
      attr: { type: "button", title: "AI tutor & note chat" },
    });
    this.modeImagesBtn = modeSeg.createEl("button", {
      cls: "plato-mode-tab",
      text: "Images",
      attr: { type: "button", title: "Google Images, Wikimedia quick-pick & auto-illustrate" },
    });
    this.modeAiBtn = modeSeg.createEl("button", {
      cls: "plato-mode-tab",
      text: "AI Mode",
      attr: { type: "button", title: "Google AI Mode with prompt lenses & 1-click + Note" },
    });

    this.modeExplainBtn.addEventListener("click", () => this.switchPrimaryMode("explain"));
    this.modeImagesBtn.addEventListener("click", () => this.switchPrimaryMode("images"));
    this.modeAiBtn.addEventListener("click", () => this.switchPrimaryMode("ai-mode"));

    const settingsBtn = headerRight.createEl("button", {
      cls: "plato-action-btn plato-icon-btn",
      text: "⚙",
      attr: { type: "button", title: "PlatoReader settings", "aria-label": "Settings" },
    });
    settingsBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings();
    });

    // ─── Pane 1: Explain & Tutor ───
    this.explainPaneEl = container.createDiv({ cls: "plato-explain-pane" });

    this.threadContainerEl = this.explainPaneEl.createDiv({ cls: "plato-sidebar-thread" });
    this.historyContainerEl = this.explainPaneEl.createDiv({ cls: "plato-sidebar-history" });
    this.historyContainerEl.style.display = "none";

    const composer = this.explainPaneEl.createDiv({ cls: "plato-sidebar-composer plato-bottom-dock" });

    // Collapsible secondary tray for Model switcher & context checkbox (hidden at rest)
    this.explainToolsTrayEl = composer.createDiv({ cls: "plato-tools-tray" });
    this.explainToolsTrayEl.style.display = "none";
    const explainTrayRow = this.explainToolsTrayEl.createDiv({ cls: "plato-tray-row" });
    const ctxLabel = explainTrayRow.createEl("label", {
      cls: "plato-sidebar-context-toggle",
      attr: { title: "Uncheck to ask a general question without sending your note" },
    });
    this.useNoteContext = this.callbacks.getDefaultUseContext();
    this.useContextCheckboxEl = ctxLabel.createEl("input", { type: "checkbox" });
    this.useContextCheckboxEl.checked = this.useNoteContext;
    ctxLabel.createSpan({ text: "Note context" });

    const modelGroup = explainTrayRow.createDiv({ cls: "plato-sidebar-model-switcher" });
    this.modelSelectEl = modelGroup.createEl("select", {
      cls: "plato-inline-model-select",
      attr: { title: "Active AI model" },
    });
    this.modelSelectEl.addEventListener("change", () => {
      const [prov, mod] = this.modelSelectEl.value.split(":::");
      if (prov && mod) {
        this.callbacks.onSelectModel(prov as AIProvider, mod);
      }
      this.syncExplainQuickBadges();
    });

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

    // Symmetrical Input Row
    const explainInputRow = composer.createDiv({ cls: "plato-dock-input-row" });
    this.composerInputEl = explainInputRow.createEl("textarea", {
      cls: "plato-sidebar-input",
      attr: {
        rows: "1",
        placeholder: "Ask about the selected line or active note...",
      },
    });
    const autoResizeComposer = () => {
      this.composerInputEl.style.height = "auto";
      const next = Math.min(96, Math.max(30, this.composerInputEl.scrollHeight));
      this.composerInputEl.style.height = `${next}px`;
    };
    this.composerInputEl.addEventListener("input", autoResizeComposer);
    this.composerInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !Platform.isMobile) {
        e.preventDefault();
        this.submitComposer();
        this.composerInputEl.style.height = "30px";
      }
    });

    this.sendBtnEl = explainInputRow.createEl("button", {
      cls: "plato-icon-action-btn is-primary",
      attr: { type: "button", title: "Ask (Enter)", "aria-label": "Ask" },
    });
    this.sendBtnEl.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"></line><polyline points="5 12 12 5 19 12"></polyline></svg>`;
    this.sendBtnEl.addEventListener("click", () => {
      this.submitComposer();
      this.composerInputEl.style.height = "30px";
    });

    const setExplainToolsOpen = (open: boolean) => {
      this.explainToolsOpen = open;
      this.explainToolsTrayEl.style.display = open ? "flex" : "none";
      this.explainToolsBtnEl.toggleClass("is-active", open);
    };

    this.explainToolsBtnEl = explainInputRow.createEl("button", {
      cls: "plato-icon-action-btn",
      attr: { type: "button", title: "Model & context options", "aria-label": "Model & context options" },
    });
    this.explainToolsBtnEl.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line></svg>`;
    this.explainToolsBtnEl.addEventListener("click", () => {
      setExplainToolsOpen(!this.explainToolsOpen);
    });

    // Symmetrical 1-Line Quick Pills Strip
    const explainQuickRow = composer.createDiv({ cls: "plato-dock-quick-row" });
    const newBtn = explainQuickRow.createEl("button", {
      cls: "plato-chip-btn",
      text: "+ New",
      attr: { type: "button", title: "Start a new session" },
    });
    newBtn.addEventListener("click", () => {
      this.showingHistory = false;
      this.syncExplainVisibility();
      this.callbacks.onNewSession();
    });

    this.historyBtnEl = explainQuickRow.createEl("button", {
      cls: "plato-chip-btn",
      text: "History",
      attr: { type: "button", title: "View saved explanation & chat history" },
    });
    this.historyBtnEl.addEventListener("click", () => {
      this.showingHistory = !this.showingHistory;
      this.syncExplainVisibility();
      if (this.showingHistory) {
        this.renderHistory();
      }
    });

    this.contextQuickPillEl = explainQuickRow.createEl("button", {
      cls: "plato-chip-btn",
      text: "Context",
      attr: { type: "button", title: "Toggle sending active note context" },
    });
    this.contextQuickPillEl.addEventListener("click", () => {
      this.useNoteContext = !this.useNoteContext;
      this.useContextCheckboxEl.checked = this.useNoteContext;
      this.refreshFocusedSelection();
      this.syncExplainQuickBadges();
    });

    this.useContextCheckboxEl.addEventListener("change", () => {
      this.useNoteContext = this.useContextCheckboxEl.checked;
      this.refreshFocusedSelection();
      this.syncExplainQuickBadges();
    });

    this.modelQuickBadgeEl = explainQuickRow.createEl("button", {
      cls: "plato-chip-btn",
      text: "Model ▾",
      attr: { type: "button", title: "Switch active AI model" },
    });
    this.modelQuickBadgeEl.addEventListener("click", () => {
      setExplainToolsOpen(!this.explainToolsOpen);
    });

    this.refreshModelSelector();
    this.syncExplainQuickBadges();

    // ─── Pane 2: Unified Images & AI Mode Workspace (Content Top, Symmetrical Dock Bottom) ───
    this.explorePaneEl = container.createDiv({ cls: "plato-explore-pane" });
    this.explorePaneEl.style.display = "none";

    // Main Explore Stage sits cleanly at the top just like Explain's thread
    const stage = this.explorePaneEl.createDiv({ cls: "plato-explore-stage" });
    this.googleWebPaneEl = stage.createDiv({ cls: "plato-explore-web" });
    this.gridPaneEl = stage.createDiv({ cls: "plato-explore-grid" });

    const exploreDock = this.explorePaneEl.createDiv({ cls: "plato-explore-dock plato-bottom-dock" });

    // Collapsible secondary tray (browser nav, auto-illustrate topic scanner, review & insert)
    this.exploreToolsTrayEl = exploreDock.createDiv({ cls: "plato-tools-tray" });
    this.exploreToolsTrayEl.style.display = "none";

    this.navTrayRowEl = this.exploreToolsTrayEl.createDiv({ cls: "plato-tray-row" });
    this.browserNavGroupEl = this.navTrayRowEl.createDiv({ cls: "plato-browser-nav" });
    const backBtn = this.browserNavGroupEl.createEl("button", {
      text: "←",
      cls: "plato-nav-mini-btn",
      attr: { type: "button", title: "Back" },
    });
    const fwdBtn = this.browserNavGroupEl.createEl("button", {
      text: "→",
      cls: "plato-nav-mini-btn",
      attr: { type: "button", title: "Forward" },
    });
    const reloadBtn = this.browserNavGroupEl.createEl("button", {
      text: "↻",
      cls: "plato-nav-mini-btn",
      attr: { type: "button", title: "Reload page" },
    });
    this.openExternalBtnEl = this.browserNavGroupEl.createEl("button", {
      text: "↗ Open",
      cls: "plato-nav-mini-btn",
      attr: { type: "button", title: "Open in default browser" },
    });

    backBtn.addEventListener("click", () => {
      if (this.webviewEl?.canGoBack?.()) this.webviewEl.goBack?.();
    });
    fwdBtn.addEventListener("click", () => {
      if (this.webviewEl?.canGoForward?.()) this.webviewEl.goForward?.();
    });
    reloadBtn.addEventListener("click", () => {
      this.webviewEl?.reload?.();
    });
    this.openExternalBtnEl.addEventListener("click", () => {
      const q = this.resolveEffectiveQuery();
      const url =
        this.mode === "ai-mode" ? buildGoogleAiModeUrl(q) : buildGoogleImagesUrl(q);
      window.open(url, "_blank");
    });

    this.noteVisualsDrawerEl = this.exploreToolsTrayEl.createDiv({ cls: "plato-note-visuals-drawer" });
    const drawerHeader = this.noteVisualsDrawerEl.createDiv({ cls: "plato-nv-header" });
    drawerHeader.createSpan({ text: "Auto-illustrate", cls: "plato-nv-title" });
    this.noteVisualsStatusEl = drawerHeader.createSpan({ cls: "plato-nv-status" });

    const drawerBtns = drawerHeader.createDiv({ cls: "plato-nv-actions" });
    const scanTopicsBtn = drawerBtns.createEl("button", {
      text: "Find Topics",
      cls: "plato-action-btn",
      attr: { type: "button", title: "Extract key visual moments from the active note" },
    });
    const fullScanBtn = drawerBtns.createEl("button", {
      text: "Review & Insert",
      cls: "plato-action-btn",
      attr: { type: "button", title: "Scan full note & open visual review picker" },
    });

    this.noteVisualsBodyEl = this.noteVisualsDrawerEl.createDiv({ cls: "plato-nv-body" });

    scanTopicsBtn.addEventListener("click", async () => {
      await this.scanNoteVisualTopics();
    });

    fullScanBtn.addEventListener("click", async () => {
      fullScanBtn.disabled = true;
      try {
        await this.callbacks.onOpenFullNoteIllustrator();
      } finally {
        fullScanBtn.disabled = false;
      }
    });

    // Selected Text chip (mirrors Explain's focus chip cleanly at bottom)
    this.exploreFocusChipEl = exploreDock.createDiv({ cls: "plato-sidebar-focus-chip" });
    this.exploreFocusChipEl.style.display = "none";
    const exploreFocusHeader = this.exploreFocusChipEl.createDiv({ cls: "plato-sidebar-focus-header" });
    this.exploreFocusChipLabelEl = exploreFocusHeader.createSpan({ cls: "plato-sidebar-focus-label" });
    const exploreFocusClearBtn = exploreFocusHeader.createEl("button", {
      cls: "plato-sidebar-focus-clear",
      text: "✕",
      attr: { type: "button", title: "Remove selected text" },
    });
    exploreFocusClearBtn.addEventListener("click", () => {
      this.callbacks.onClearFocusedSelection();
      this.refreshFocusedSelection();
      this.renderTagsRow();
      if (this.isStagedAiMode && !this.searchInputEl.value.trim()) {
        this.isStagedAiMode = false;
        this.renderEmptyExploreState();
      }
    });
    this.exploreFocusChipTextEl = this.exploreFocusChipEl.createDiv({ cls: "plato-sidebar-focus-text" });

    // Symmetrical Input Row
    const searchRow = exploreDock.createDiv({ cls: "plato-dock-input-row" });
    this.searchInputEl = searchRow.createEl("input", {
      type: "text",
      placeholder: "Search images or highlight text...",
      cls: "plato-explore-input",
    });
    this.searchGoBtnEl = searchRow.createEl("button", {
      cls: "plato-icon-action-btn is-primary",
      attr: { type: "button", title: "Search", "aria-label": "Search" },
    });
    this.searchGoBtnEl.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`;

    this.searchMicBtnEl = searchRow.createEl("button", {
      cls: "plato-icon-action-btn is-mic",
      attr: {
        type: "button",
        title: "Enable microphone in Google AI Mode",
        "aria-label": "Enable microphone in Google AI Mode",
      },
    });
    this.searchMicBtnEl.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>`;
    this.searchMicBtnEl.addEventListener("click", () => {
      void this.triggerAiModeMicrophone();
    });

    const setExploreToolsOpen = (open: boolean) => {
      this.exploreToolsOpen = open;
      this.exploreToolsTrayEl.style.display = open ? "flex" : "none";
      this.exploreToolsBtnEl.toggleClass("is-active", open);
    };

    this.exploreToolsBtnEl = searchRow.createEl("button", {
      cls: "plato-icon-action-btn",
      attr: { type: "button", title: "Navigation & auto-illustrate tools", "aria-label": "More tools" },
    });
    this.exploreToolsBtnEl.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line></svg>`;
    this.exploreToolsBtnEl.addEventListener("click", () => {
      setExploreToolsOpen(!this.exploreToolsOpen);
    });

    const triggerSearchFromBar = () => {
      const effective = this.resolveEffectiveQuery();
      if (!effective && this.mode !== "ai-mode") return;
      this.activeGroup = null;
      this.runExploreSearch(effective);
    };

    this.searchGoBtnEl.addEventListener("click", triggerSearchFromBar);
    this.searchInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        triggerSearchFromBar();
      }
    });

    // Symmetrical 1-Line Quick Pills Strip
    const exploreQuickRow = exploreDock.createDiv({ cls: "plato-dock-quick-row" });

    this.imagesSubToggleEl = exploreQuickRow.createDiv({ cls: "plato-submode-seg" });
    this.imagesWebBtnEl = this.imagesSubToggleEl.createEl("button", {
      text: "Web",
      cls: "plato-submode-btn is-active",
      attr: { type: "button", title: "Interactive Google Images browser" },
    });
    this.imagesGridBtnEl = this.imagesSubToggleEl.createEl("button", {
      text: "Grid",
      cls: "plato-submode-btn",
      attr: { type: "button", title: "1-click insert from Wikimedia, Openverse & DuckDuckGo" },
    });

    this.autoIllustrateQuickBtnEl = exploreQuickRow.createEl("button", {
      text: "Auto",
      cls: "plato-chip-btn is-note-images-chip",
      attr: { type: "button", title: "Open Auto-illustrate tools & note topics" },
    });
    this.autoIllustrateQuickBtnEl.addEventListener("click", () => {
      const opening = !this.exploreToolsOpen;
      setExploreToolsOpen(opening);
      if (opening && this.noteGroups.length === 0) {
        void this.scanNoteVisualTopics();
      }
    });

    this.imagesWebBtnEl.addEventListener("click", () => {
      this.imagesViewMode = "web";
      this.syncExploreChrome();
      if (this.currentQuery.trim()) {
        this.loadGoogleWebview(this.currentQuery);
      }
    });
    this.imagesGridBtnEl.addEventListener("click", () => {
      this.imagesViewMode = "grid";
      this.syncExploreChrome();
      const q = this.resolveEffectiveQuery();
      if (q) {
        void this.loadQuickGrid(q, this.activeGroup ?? undefined);
      }
    });

    this.aiCaptureActionsEl = exploreQuickRow.createDiv({ cls: "plato-ai-capture-actions" });
    this.aiCaptureActionsEl.style.display = "none";
    const addAiNoteBtn = this.aiCaptureActionsEl.createEl("button", {
      text: "+ Note",
      cls: "plato-chip-btn is-note-images-chip",
      attr: { type: "button", title: "Insert collapsed below your selected text in the note" },
    });
    const addCarouselsBtn = this.aiCaptureActionsEl.createEl("button", {
      text: "+ Carousels",
      cls: "plato-chip-btn is-note-images-chip",
      attr: {
        type: "button",
        title: "Extract Google AI Mode image carousels by section and place them into your note",
      },
    });
    const copyAiBtn = this.aiCaptureActionsEl.createEl("button", {
      text: "Copy",
      cls: "plato-chip-btn",
      attr: { type: "button", title: "Copy highlighted or latest AI Mode answer" },
    });

    copyAiBtn.addEventListener("click", async () => {
      const text = await this.extractAiModeTextFromWebview();
      if (!text) {
        new Notice("Highlight or wait for an AI Mode answer first.");
        return;
      }
      await navigator.clipboard?.writeText(text);
      copyAiBtn.setText("✓");
      window.setTimeout(() => copyAiBtn.setText("Copy"), 1300);
    });

    addAiNoteBtn.addEventListener("click", async () => {
      addAiNoteBtn.disabled = true;
      try {
        let text = await this.extractAiModeTextFromWebview();
        if (!text && navigator.clipboard?.readText) {
          try {
            text = (await navigator.clipboard.readText()).trim();
          } catch {
            // Clipboard permission unavailable
          }
        }
        if (!text) {
          new Notice("Use + Note below the AI reply or highlight/copy the answer first.");
          return;
        }
        await this.callbacks.onInsertAiTextToNote(text, this.currentQuery);
        addAiNoteBtn.setText("✓");
        window.setTimeout(() => addAiNoteBtn.setText("+ Note"), 1500);
      } finally {
        addAiNoteBtn.disabled = false;
      }
    });

    addCarouselsBtn.addEventListener("click", async () => {
      addCarouselsBtn.disabled = true;
      const origText = addCarouselsBtn.getText();
      addCarouselsBtn.setText("...");
      try {
        const rawSections = await this.extractAiModeCarouselsFromWebview();
        await this.processImportedCarouselSections(rawSections);
      } finally {
        addCarouselsBtn.disabled = false;
        addCarouselsBtn.setText(origText);
      }
    });

    this.tagsRowEl = exploreQuickRow.createDiv({ cls: "plato-explore-tags-row" });

    this.renderEmptyExploreState();
    this.refreshActiveNoteBadge();
    this.refreshFocusedSelection();
    this.syncPrimaryModeVisibility();
    this.syncExploreChrome();
    await this.renderThread();
  }

  async onClose(): Promise<void> {
    this.renderComponent.unload();
    this.webviewEl = null;
  }

  // ─── Public API for Plugin Controller ───

  openForSelection(rawText: string, targetMode: PlatoSidebarMode): void {
    this.switchPrimaryMode(targetMode);
    if (targetMode === "explain") return;

    const fullClean = rawText.replace(/\s+/g, " ").trim();
    if (!fullClean) {
      this.isStagedAiMode = targetMode === "ai-mode";
      this.refreshFocusedSelection();
      this.syncExploreChrome();
      this.renderTagsRow();
      return;
    }

    if (targetMode === "ai-mode") {
      if (this.searchInputEl) this.searchInputEl.value = "";
      this.refreshFocusedSelection();
      this.stageAiModeQuery(fullClean);
      return;
    }

    const distilled = cleanSelectionQuery(rawText, "");
    this.isStagedAiMode = false;
    this.refreshFocusedSelection();
    if (this.searchInputEl) this.searchInputEl.value = distilled || fullClean;
    this.runExploreSearch(distilled || fullClean);
  }

  setMode(targetMode: PlatoSidebarMode): void {
    this.switchPrimaryMode(targetMode);
  }

  refreshVisualTags(): void {
    this.renderTagsRow();
  }

  refreshModelSelector(): void {
    if (!this.modelSelectEl) return;
    const choices = this.callbacks.getModelChoices();
    this.modelSelectEl.empty();
    if (choices.length === 0) {
      this.modelSelectEl.style.display = "none";
      this.syncExplainQuickBadges();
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
    this.syncExplainQuickBadges();
  }

  private syncExplainQuickBadges(): void {
    if (this.contextQuickPillEl) {
      this.contextQuickPillEl.setText(this.useNoteContext ? "Context ✓" : "No Context");
      this.contextQuickPillEl.toggleClass("is-active", this.useNoteContext);
    }
    if (this.modelQuickBadgeEl && this.modelSelectEl) {
      const selectedOpt = this.modelSelectEl.selectedOptions?.[0];
      const rawLabel = selectedOpt?.textContent?.trim() || "Model";
      const short = rawLabel.length > 16 ? `${rawLabel.slice(0, 15)}…` : rawLabel;
      this.modelQuickBadgeEl.setText(`${short} ▾`);
    }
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
    const focused = this.callbacks.getFocusedSelection();
    const hasFocused = Boolean(focused && focused.text.trim());
    const label =
      focused?.sectionDisplay ? `Selected (${focused.sectionDisplay})` : "Selected line";

    if (this.focusChipEl) {
      if (!this.useNoteContext || !hasFocused) {
        this.focusChipEl.style.display = "none";
        if (this.composerInputEl) {
          this.composerInputEl.placeholder = this.useNoteContext
            ? "Ask about the active note..."
            : "Ask a general question (no note context sent)...";
        }
      } else {
        this.focusChipLabelEl.setText(label);
        this.focusChipTextEl.setText(`“${focused!.text}”`);
        this.focusChipEl.style.display = "flex";
        if (this.composerInputEl) {
          this.composerInputEl.placeholder = "Ask a question about this selected line...";
        }
      }
    }

    if (this.exploreFocusChipEl) {
      if (!hasFocused) {
        this.exploreFocusChipEl.style.display = "none";
      } else {
        this.exploreFocusChipLabelEl.setText(label);
        this.exploreFocusChipTextEl.setText(`“${focused!.text}”`);
        this.exploreFocusChipEl.style.display = "flex";
      }
      this.syncExploreSearchPlaceholder(hasFocused);
    }
  }

  private syncExploreSearchPlaceholder(hasFocused = Boolean(this.callbacks.getFocusedSelection()?.text?.trim())): void {
    if (!this.searchInputEl) return;
    if (this.mode === "ai-mode") {
      this.searchInputEl.placeholder = hasFocused
        ? "Optional instruction or tap a lens below..."
        : "Ask Google AI Mode anything...";
    } else {
      this.searchInputEl.placeholder = hasFocused
        ? "Search images (or tap Go to search selection)..."
        : "Search images or highlight text...";
    }
  }

  showThreadView(): void {
    this.switchPrimaryMode("explain");
    if (this.showingHistory) {
      this.showingHistory = false;
      this.syncExplainVisibility();
    }
  }

  // ─── Internal Mode & Layout Sync ───

  private switchPrimaryMode(nextMode: PlatoSidebarMode): void {
    const prev = this.mode;
    this.mode = nextMode;
    this.syncPrimaryModeVisibility();
    this.syncExploreChrome();
    this.refreshFocusedSelection();
    this.renderTagsRow();

    if (nextMode === "explain") return;

    const focusedText = this.callbacks.getFocusedSelection()?.text.replace(/\s+/g, " ").trim() ?? "";
    const q = this.resolveEffectiveQuery();
    if (nextMode === "ai-mode") {
      if (prev !== "ai-mode") {
        if (focusedText && !this.webviewEl) {
          this.stageAiModeQuery(focusedText);
        } else if (q && !this.isStagedAiMode) {
          this.loadGoogleWebview(q);
        }
      } else {
        void this.injectAiModeNoteButtons();
      }
      return;
    }

    if (nextMode === "images") {
      const imgQuery = this.searchInputEl.value.trim() || (focusedText ? cleanSelectionQuery(focusedText, "") : q);
      if (imgQuery && !this.searchInputEl.value.trim()) {
        this.searchInputEl.value = imgQuery;
      }
      if (this.imagesViewMode === "grid") {
        if (imgQuery) void this.loadQuickGrid(imgQuery, this.activeGroup ?? undefined);
      } else if (imgQuery) {
        this.loadGoogleWebview(imgQuery);
      }
    }
  }

  private syncPrimaryModeVisibility(): void {
    if (!this.explainPaneEl || !this.explorePaneEl) return;
    const isExplain = this.mode === "explain";
    this.explainPaneEl.style.display = isExplain ? "flex" : "none";
    this.explorePaneEl.style.display = isExplain ? "none" : "flex";

    this.modeExplainBtn?.toggleClass("is-active", this.mode === "explain");
    this.modeImagesBtn?.toggleClass("is-active", this.mode === "images");
    this.modeAiBtn?.toggleClass("is-active", this.mode === "ai-mode");
  }

  private syncExploreChrome(): void {
    if (!this.explorePaneEl) return;
    const isAiMode = this.mode === "ai-mode";
    const showingWeb = isAiMode || this.imagesViewMode === "web";

    this.syncExploreSearchPlaceholder();
    const searchLabel = isAiMode ? "Ask Google AI Mode" : "Search Images";
    this.searchGoBtnEl.setAttribute("title", searchLabel);
    this.searchGoBtnEl.setAttribute("aria-label", searchLabel);
    if (this.searchMicBtnEl) {
      this.searchMicBtnEl.style.display = showingWeb ? "inline-flex" : "none";
    }

    this.imagesSubToggleEl.style.display = isAiMode ? "none" : "inline-flex";
    if (this.autoIllustrateQuickBtnEl) {
      this.autoIllustrateQuickBtnEl.style.display = isAiMode ? "none" : "inline-flex";
    }
    if (this.navTrayRowEl) {
      this.navTrayRowEl.style.display = showingWeb ? "flex" : "none";
    }
    this.imagesWebBtnEl.toggleClass("is-active", this.imagesViewMode === "web");
    this.imagesGridBtnEl.toggleClass("is-active", this.imagesViewMode === "grid");

    this.browserNavGroupEl.style.display = showingWeb ? "inline-flex" : "none";
    this.aiCaptureActionsEl.style.display = isAiMode ? "inline-flex" : "none";
    this.noteVisualsDrawerEl.style.display = isAiMode ? "none" : "flex";

    this.googleWebPaneEl.style.display = showingWeb ? "flex" : "none";
    this.gridPaneEl.style.display = !isAiMode && this.imagesViewMode === "grid" ? "flex" : "none";
  }

  private syncExplainVisibility(): void {
    if (!this.threadContainerEl || !this.historyContainerEl || !this.historyBtnEl) return;
    this.threadContainerEl.style.display = this.showingHistory ? "none" : "flex";
    this.historyContainerEl.style.display = this.showingHistory ? "flex" : "none";
    this.historyBtnEl.toggleClass("is-active", this.showingHistory);
  }

  // ─── Explore Search / Staged Queries / Tags ───

  private resolveEffectiveQuery(): string {
    const typed = this.searchInputEl ? this.searchInputEl.value.trim() : "";
    const focused = this.callbacks.getFocusedSelection()?.text.replace(/\s+/g, " ").trim() ?? "";

    if (this.mode === "ai-mode") {
      if (focused) {
        return typed ? `${focused} ${typed}` : focused;
      }
      return typed || this.currentQuery;
    }

    if (typed) return typed;
    if (focused) return cleanSelectionQuery(focused, "");
    return this.currentQuery;
  }

  private stageAiModeQuery(fullQuery: string): void {
    this.isStagedAiMode = true;
    this.activeGroup = null;
    this.currentQuery = fullQuery;
    this.renderTagsRow();

    this.googleWebPaneEl.empty();
    this.webviewEl = null;
    const box = this.googleWebPaneEl.createDiv({ cls: "plato-ai-staged-box" });
    box.createDiv({ cls: "plato-ai-staged-label", text: "Selected text ready for Google AI Mode" });
    const previewText = fullQuery.length > 260 ? `${fullQuery.slice(0, 260)}…` : fullQuery;
    box.createDiv({ cls: "plato-ai-staged-quote", text: previewText });
    box.createDiv({
      cls: "plato-ai-staged-hint",
      text: "Tap any prompt lens below (e.g. ELI5, Examples) or Search to ask Google AI Mode. Click ✕ below to clear selection.",
    });
    const askNowBtn = box.createEl("button", {
      text: "Search in Google AI Mode",
      cls: "mod-cta",
      attr: { type: "button" },
    });
    askNowBtn.addEventListener("click", () => {
      this.runExploreSearch(this.resolveEffectiveQuery() || fullQuery);
    });
  }

  private runExploreSearch(query: string, group?: SidebarQueryGroup): void {
    const clean = query.trim();
    if (!clean) return;
    this.isStagedAiMode = false;
    this.activeGroup = group ?? this.activeGroup;
    this.currentQuery = clean;
    this.renderTagsRow();

    if (this.mode === "ai-mode" || this.imagesViewMode === "web") {
      this.loadGoogleWebview(clean);
    } else {
      void this.loadQuickGrid(clean, group);
    }
  }

  private renderTagsRow(): void {
    if (!this.tagsRowEl) return;
    this.tagsRowEl.empty();
    const settings = this.callbacks.getSettings();
    const typed = this.searchInputEl ? this.searchInputEl.value.trim() : "";

    if (this.mode === "ai-mode") {
      const noteImagesBtn = this.tagsRowEl.createEl("button", {
        text: "Images",
        cls: "plato-chip-btn is-note-images-chip",
        attr: {
          type: "button",
          title:
            "Send your entire note to Google AI Mode to find helpful diagrams, charts, portraits & visuals",
        },
      });
      noteImagesBtn.addEventListener("click", async () => {
        noteImagesBtn.disabled = true;
        try {
          const active = await this.callbacks.getActiveNoteContent();
          if (!active || !active.content.trim()) {
            new Notice("Open a Markdown note first to find images for it.");
            return;
          }
          const maxNoteChars = Platform.isDesktopApp ? 9500 : 1950;
          const prompt = buildNoteImagesAiPrompt(active.title, active.content, maxNoteChars);
          new Notice(`Asking Google AI Mode for visuals matching "${active.title}"...`);
          this.submitPromptToGoogleAiMode(prompt);
        } finally {
          noteImagesBtn.disabled = false;
        }
      });

      const promptTags = settings.visualAiModePromptTags ?? [];
      for (const item of promptTags) {
        const active = hasQueryFragment(typed, item.prompt);
        const btn = this.tagsRowEl.createEl("button", {
          text: item.label,
          cls: `plato-chip-btn${active ? " is-active" : ""}`,
          attr: { type: "button", title: item.prompt },
        });
        btn.addEventListener("click", () => {
          const { next } = toggleQueryFragment(this.searchInputEl.value, item.prompt);
          this.searchInputEl.value = next;
          const full = this.resolveEffectiveQuery();
          if (full) this.runExploreSearch(full);
          else this.renderTagsRow();
        });
      }

      const editBtn = this.tagsRowEl.createEl("button", {
        text: "Edit",
        cls: "plato-chip-btn is-edit",
        attr: { type: "button", title: "Edit AI Mode prompt lenses" },
      });
      editBtn.addEventListener("click", () => {
        new QuickTagEditorModal({
          app: this.app,
          title: "Edit AI Mode Prompt Lenses",
          placeholder: "ELI5: explain simply like I am 5\nExamples: give concrete examples",
          initialTags: promptTags.map((t) => `${t.label}: ${t.prompt}`),
          onSave: async (lines) => {
            await this.callbacks.onSaveAiModeTags(parseAiModeTagLines(lines));
            this.renderTagsRow();
          },
        }).open();
      });
      return;
    }

    // Images mode quick filter tags
    const imageTags = settings.visualQuickSearchTags ?? [];
    const currentForActiveCheck = typed || this.resolveEffectiveQuery();
    for (const tag of imageTags) {
      const active = hasQueryFragment(currentForActiveCheck, tag);
      const btn = this.tagsRowEl.createEl("button", {
        text: tag,
        cls: `plato-chip-btn${active ? " is-active" : ""}`,
        attr: { type: "button", title: active ? `Remove "${tag}"` : `Add "${tag}"` },
      });
      btn.addEventListener("click", () => {
        const base = typed || this.resolveEffectiveQuery();
        const { next } = toggleQueryFragment(base, tag);
        this.searchInputEl.value = next;
        if (next) this.runExploreSearch(next, this.activeGroup ?? undefined);
        else this.renderTagsRow();
      });
    }

    const editBtn = this.tagsRowEl.createEl("button", {
      text: "Edit",
      cls: "plato-chip-btn is-edit",
      attr: { type: "button", title: "Edit image filter tags" },
    });
    editBtn.addEventListener("click", () => {
      new QuickTagEditorModal({
        app: this.app,
        title: "Edit Quick Image Tags",
        placeholder: "visual\ndiagram\nflowchart\nportrait\nUPSC",
        initialTags: imageTags,
        onSave: async (tags) => {
          await this.callbacks.onSaveQuickTags(tags);
          this.renderTagsRow();
        },
      }).open();
    });
  }

  private async scanNoteVisualTopics(): Promise<void> {
    this.noteVisualsStatusEl.setText("Analyzing note...");
    this.noteVisualsBodyEl.empty();
    try {
      const groups = await this.callbacks.onExtractNoteVisualGroups();
      this.noteGroups = groups;
      if (groups.length === 0) {
        this.noteVisualsStatusEl.setText("No visual topics found");
        return;
      }
      this.noteVisualsStatusEl.setText(`${groups.length} topics`);
      this.renderNoteTopicChips();
      this.activeGroup = groups[0];
      this.runExploreSearch(groups[0].query, groups[0]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.noteVisualsStatusEl.setText("Error");
      new Notice(`Visual topic scan failed: ${msg}`, 6000);
    }
  }

  private renderNoteTopicChips(): void {
    this.noteVisualsBodyEl.empty();
    if (this.noteGroups.length === 0) return;

    const list = this.noteVisualsBodyEl.createDiv({ cls: "plato-nv-chips" });
    for (const g of this.noteGroups) {
      const wrap = list.createDiv({
        cls: `plato-nv-chip${this.activeGroup?.concept === g.concept ? " is-active" : ""}`,
      });
      const topicBtn = wrap.createEl("button", {
        text: g.concept,
        cls: "plato-nv-chip-main",
        attr: { type: "button", title: `Search: "${g.query}"` },
      });
      topicBtn.addEventListener("click", () => {
        this.activeGroup = g;
        this.renderNoteTopicChips();
        if (this.searchInputEl) this.searchInputEl.value = g.query;
        this.runExploreSearch(g.query, g);
      });

      const jumpBtn = wrap.createEl("button", {
        text: "↵",
        cls: "plato-nv-chip-jump",
        attr: { type: "button", title: "Jump to this section in the note" },
      });
      jumpBtn.addEventListener("click", () => {
        void this.callbacks.onJumpToAnchor(g);
      });
    }
  }

  // ─── Google Webview + Injected Per-Reply "+ Note" Button ───

  private submitPromptToGoogleAiMode(prompt: string): void {
    const clean = prompt.trim();
    if (!clean) return;
    this.isStagedAiMode = false;
    this.currentQuery = clean;

    if (!Platform.isDesktopApp || clean.length <= 2400) {
      this.pendingComposerPrompt = null;
      this.loadGoogleWebview(clean.length > 2400 ? clean.slice(0, 2400) : clean);
      return;
    }

    // Long prompt (e.g. entire Markdown note): open Google AI Mode base page and submit via DOM
    this.pendingComposerPrompt = clean;
    this.loadGoogleWebview("", true);
  }

  private async trySubmitPendingComposerPrompt(): Promise<void> {
    const prompt = this.pendingComposerPrompt;
    if (!prompt || this.mode !== "ai-mode" || !this.webviewEl?.executeJavaScript) return;
    this.pendingComposerPrompt = null;

    const encodedPrompt = JSON.stringify(prompt);
    const script = `(() => {
      const promptText = ${encodedPrompt};
      let attempts = 0;
      const timer = window.setInterval(() => {
        attempts++;
        const input =
          document.querySelector('textarea[name="q"]') ||
          document.querySelector('textarea[aria-label*="Ask" i]') ||
          document.querySelector('textarea') ||
          document.querySelector('[contenteditable="true"][role="textbox"]') ||
          document.querySelector('div[contenteditable="true"]');

        if (input) {
          window.clearInterval(timer);
          input.focus();
          if (input.tagName === "TEXTAREA" || input.tagName === "INPUT") {
            const proto = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(input, promptText);
            else input.value = promptText;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
          } else {
            input.textContent = promptText;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }

          window.setTimeout(() => {
            const sendBtn =
              document.querySelector('button[aria-label*="Send" i]') ||
              document.querySelector('button[aria-label*="Ask" i]') ||
              document.querySelector('button[aria-label*="Search" i]') ||
              document.querySelector('button[type="submit"]');
            if (sendBtn && !sendBtn.disabled) {
              sendBtn.click();
            } else {
              input.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true })
              );
            }
          }, 180);
          return;
        }
        if (attempts >= 16) {
          window.clearInterval(timer);
        }
      }, 250);
    })()`;

    try {
      await this.webviewEl.executeJavaScript(script, true);
    } catch {
      // Fall back silently if webview navigated mid-execution
    }
  }

  private async tryTriggerPendingMic(): Promise<void> {
    if (!this.pendingAutoMic) return;
    this.pendingAutoMic = false;
    await this.activateGoogleWebviewMicrophone();
  }

  private async triggerAiModeMicrophone(): Promise<void> {
    if (!Platform.isDesktopApp) {
      const w = window as unknown as {
        SpeechRecognition?: new () => {
          lang: string;
          interimResults: boolean;
          onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
        };
        webkitSpeechRecognition?: new () => {
          lang: string;
          interimResults: boolean;
          onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
        };
      };
      const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
      if (SpeechRec) {
        const rec = new SpeechRec();
        rec.lang = "en-US";
        rec.interimResults = false;
        this.searchMicBtnEl?.addClass("is-listening");
        rec.onresult = (ev) => {
          const transcript = ev.results?.[0]?.[0]?.transcript?.trim() || "";
          if (transcript) {
            this.searchInputEl.value = transcript;
            this.submitPromptToGoogleAiMode(transcript);
          }
        };
        rec.onerror = () => this.searchMicBtnEl?.removeClass("is-listening");
        rec.onend = () => this.searchMicBtnEl?.removeClass("is-listening");
        rec.start();
        return;
      }
      this.loadGoogleWebview("", true);
      return;
    }

    if (!this.webviewEl || !this.googleWebPaneEl.contains(this.webviewEl) || this.isStagedAiMode) {
      this.isStagedAiMode = false;
      this.pendingAutoMic = true;
      this.loadGoogleWebview("", true);
      return;
    }

    await this.activateGoogleWebviewMicrophone();
  }

  private async activateGoogleWebviewMicrophone(): Promise<void> {
    if (!this.webviewEl?.executeJavaScript) return;
    this.webviewEl.focus();

    const script = `(() => {
      return new Promise((resolve) => {
        const selectors = [
          'button[aria-label*="voice" i]',
          'button[aria-label*="microphone" i]',
          'button[aria-label*="mic" i]',
          'button[aria-label*="speak" i]',
          '[role="button"][aria-label*="voice" i]',
          '[role="button"][aria-label*="microphone" i]',
          '[role="button"][aria-label*="speak" i]',
          '[data-tooltip*="voice" i]',
          '[data-tooltip*="microphone" i]',
          'div.XDyW0e[role="button"]',
          '[jsname="F7YDgf"]'
        ];

        const findMicButton = () => {
          for (const sel of selectors) {
            const matches = Array.from(document.querySelectorAll(sel));
            for (const el of matches) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return el;
            }
          }
          const inputs = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], input[name="q"]'));
          for (const inp of inputs) {
            const box = inp.closest('form, [role="search"], div');
            if (!box) continue;
            const btns = Array.from(box.querySelectorAll('button, [role="button"]'));
            for (const b of btns) {
              const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '')).toLowerCase();
              if (/voice|mic|speak|audio/.test(label)) {
                const r = b.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) return b;
              }
            }
          }
          return null;
        };

        let tries = 0;
        const poll = () => {
          tries++;
          const btn = findMicButton();
          if (btn) {
            btn.scrollIntoView({ block: 'nearest' });
            if (typeof btn.focus === 'function') btn.focus();
            btn.click();
            resolve({ clicked: true, label: btn.getAttribute('aria-label') || btn.className || 'mic' });
            return;
          }
          if (tries >= 10) {
            resolve({ clicked: false });
            return;
          }
          window.setTimeout(poll, 200);
        };
        poll();
      });
    })()`;

    try {
      const res = await this.webviewEl.executeJavaScript<{ clicked?: boolean }>(script, true);
      if (res?.clicked) {
        this.searchMicBtnEl?.addClass("is-listening");
        window.setTimeout(() => this.searchMicBtnEl?.removeClass("is-listening"), 3500);
      } else {
        new Notice("Microphone button not found on this Google page yet—tap once AI Mode finishes loading.");
      }
    } catch {
      new Notice("Could not activate microphone inside Google AI Mode.");
    }
  }

  private loadGoogleWebview(query: string, forceBaseAiUrl = false): void {
    const targetUrl =
      this.mode === "ai-mode"
        ? forceBaseAiUrl
          ? buildGoogleAiModeUrl("")
          : buildGoogleAiModeUrl(query)
        : buildGoogleImagesUrl(query);

    if (!Platform.isDesktopApp) {
      this.renderMobileGoogleFallback(targetUrl, query);
      return;
    }

    if (!this.webviewEl || !this.googleWebPaneEl.contains(this.webviewEl)) {
      this.googleWebPaneEl.empty();
      this.webviewFailed = false;
      const wv = document.createElement("webview") as ElectronWebviewElement;
      wv.className = "vni-sidebar-webview";
      wv.setAttribute("allowpopups", "");
      wv.setAttribute("partition", "persist:vni-google");
      wv.src = targetUrl;

      wv.addEventListener("did-finish-load", () => {
        if (this.mode === "ai-mode") {
          void this.trySubmitPendingComposerPrompt();
          void this.injectAiModeNoteButtons();
        }
        void this.tryTriggerPendingMic();
        void this.injectWebviewImageTools();
      });

      wv.addEventListener("did-navigate-in-page", () => {
        if (this.mode === "ai-mode") {
          void this.injectAiModeNoteButtons();
        }
        void this.injectWebviewImageTools();
      });

      wv.addEventListener("console-message", (evt: Event & { message?: string }) => {
        const msg = evt.message || "";
        if (msg.startsWith("__VNI_ADD_NOTE__:") && this.mode === "ai-mode") {
          try {
            const payload = JSON.parse(msg.slice("__VNI_ADD_NOTE__:".length)) as { text?: string };
            const cleaned = cleanExtractedAiModeText(payload.text || "", this.currentQuery);
            if (cleaned) {
              void this.callbacks.onInsertAiTextToNote(cleaned, this.currentQuery);
            }
          } catch {
            // Ignore malformed bridge payload
          }
          return;
        }

        if (msg.startsWith("__VNI_IMPORT_CAROUSELS__:") && this.mode === "ai-mode") {
          try {
            const rawSections = JSON.parse(
              msg.slice("__VNI_IMPORT_CAROUSELS__:".length),
            ) as RawCarouselSection[];
            void this.processImportedCarouselSections(rawSections);
          } catch {
            // Ignore malformed carousel payload
          }
          return;
        }

        if (msg.startsWith("__VNI_COPY_HD__:") || msg.startsWith("__VNI_INSERT_HD__:")) {
          const isInsert = msg.startsWith("__VNI_INSERT_HD__:");
          const rawJson = msg.slice(isInsert ? "__VNI_INSERT_HD__:".length : "__VNI_COPY_HD__:".length);
          try {
            const payload = JSON.parse(rawJson) as {
              imageUrl?: string;
              thumbUrl?: string;
              sourcePageUrl?: string;
              title?: string;
            };
            void this.handleWebviewImageAction(payload, isInsert);
          } catch {
            // Ignore malformed image bridge payload
          }
        }
      });

      wv.addEventListener("did-fail-load", (evt: Event & { errorCode?: number }) => {
        if (evt.errorCode === -3) return;
        this.webviewFailed = true;
        this.renderWebviewFallbackNotice(targetUrl, query);
      });

      this.googleWebPaneEl.appendChild(wv);
      this.webviewEl = wv;

      window.setTimeout(() => {
        if (
          this.webviewEl === wv &&
          typeof wv.loadURL !== "function" &&
          !this.webviewFailed
        ) {
          this.renderWebviewFallbackNotice(targetUrl, query);
        }
      }, 900);
      return;
    }

    this.webviewFailed = false;
    if (typeof this.webviewEl.loadURL === "function") {
      try {
        void this.webviewEl.loadURL(targetUrl);
        return;
      } catch {
        // Fall through
      }
    }
    this.webviewEl.src = targetUrl;
  }

  private async handleWebviewImageAction(
    payload: { imageUrl?: string; thumbUrl?: string; sourcePageUrl?: string; title?: string },
    insertToNote: boolean,
  ): Promise<void> {
    const bestUrl = await this.resolveBestHdImageUrl(payload);
    if (!bestUrl) {
      new Notice("Could not resolve an HD image URL for this item.");
      return;
    }

    if (!insertToNote) {
      await navigator.clipboard?.writeText(bestUrl);
      new Notice("Copied HD image URL to clipboard!");
      return;
    }

    await this.callbacks.onInsertVisualCandidate(
      {
        url: bestUrl,
        thumbnailUrl: payload.thumbUrl || bestUrl,
        title: payload.title || this.currentQuery || "Visual",
        source: "DuckDuckGo",
        sourcePageUrl: payload.sourcePageUrl,
        width: 0,
        height: 0,
      },
      payload.title || this.currentQuery || "Visual",
      this.activeGroup ?? undefined,
    );
  }

  private async resolveBestHdImageUrl(payload: {
    imageUrl?: string;
    thumbUrl?: string;
    sourcePageUrl?: string;
  }): Promise<string> {
    const raw = (payload.imageUrl || "").trim();
    const thumb = (payload.thumbUrl || "").trim();

    // Only fetch source page when Google didn't already give us a clean, uncropped HD URL
    const srcPage = (payload.sourcePageUrl || "").trim();
    if (srcPage && /^https?:\/\//i.test(srcPage) && isCroppedOrThumbUrl(raw)) {
      const instaEmbed = extractInstagramEmbedUrl(srcPage);
      const urlsToTry = instaEmbed ? [instaEmbed, srcPage] : [srcPage];
      for (const candidatePage of urlsToTry) {
        try {
          const res = await Promise.race([
            this.callbacks.http({
              url: candidatePage,
              method: "GET",
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
              },
            }),
            new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), 3500)),
          ]);
          if (res.status >= 200 && res.status < 400 && res.text) {
            const scraped = extractHdImageFromHtml(res.text, candidatePage);
            if (scraped && !isCroppedOrThumbUrl(scraped)) {
              return scraped;
            }
          }
        } catch {
          // Try next URL
        }
      }
    }

    if (raw && !raw.startsWith("data:")) return raw;
    if (thumb && !thumb.startsWith("data:")) return thumb;
    return raw || thumb;
  }

  private async runWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    });
    await Promise.all(runners);
    return results;
  }

  private async processImportedCarouselSections(rawSections: RawCarouselSection[]): Promise<void> {
    if (!rawSections || rawSections.length === 0) {
      new Notice("No image carousels found in this Google AI Mode response yet.");
      return;
    }

    const totalImgs = rawSections.reduce((acc, s) => acc + s.images.length, 0);
    const loading = new Notice(`Resolving HD URLs for ${totalImgs} carousel image(s)...`, 0);

    try {
      const resolvedSections: AiModeCarouselSectionResolved[] = await this.runWithConcurrency(
        rawSections,
        2,
        async (sec, sIdx) => {
          const rawItems = sec.images.slice(0, 8);
          const targetCount = Math.min(8, rawItems.length);
          const uncroppedSlides: AiModeCarouselImageResolved[] = [];
          const nonDataFallbacks: AiModeCarouselImageResolved[] = [];
          const seenKeys = new Set<string>();
          const missingTitleHints: string[] = [];

          const pushSlide = (list: AiModeCarouselImageResolved[], slide: AiModeCarouselImageResolved): void => {
            const key = slide.url.split("#")[0].trim();
            if (!key || seenKeys.has(key)) return;
            seenKeys.add(key);
            list.push(slide);
          };

          const probed = await this.runWithConcurrency(rawItems, 4, async (img) => {
            const best = await this.resolveBestHdImageUrl(img);
            return { img, best };
          });

          for (const { img, best } of probed) {
            const thumb = img.thumbUrl && !img.thumbUrl.startsWith("data:") ? img.thumbUrl : "";
            const title = (img.title || sec.sectionTitle || "").trim();
            if (best && !best.startsWith("data:") && !isCroppedOrThumbUrl(best)) {
              pushSlide(uncroppedSlides, {
                url: best,
                thumbUrl: thumb || best,
                sourcePageUrl: img.sourcePageUrl || "",
                title: title || sec.sectionTitle,
              });
            } else {
              if (title && title !== sec.sectionTitle && missingTitleHints.length < 2) {
                missingTitleHints.push(title.replace(/\.{2,}$/, "").trim());
              }
              if (best && !best.startsWith("data:")) {
                nonDataFallbacks.push({
                  url: best,
                  thumbUrl: thumb || best,
                  sourcePageUrl: img.sourcePageUrl || "",
                  title: title || sec.sectionTitle,
                });
              }
            }
          }

          // Batch 1 clean multi-provider visual search per section when Google AI Mode exposed
          // base64 data: thumbnails or cropped squares instead of direct uncropped URLs.
          if (uncroppedSlides.length < targetCount) {
            const sectionQuery = buildCarouselSectionQuery(sec.sectionTitle);
            if (sectionQuery.length >= 3) {
              const suggestion: VisualConceptSuggestion = {
                id: `carousel-sec-${sIdx}`,
                concept: sectionQuery,
                relatedText: sec.summary || sectionQuery,
                anchorHeading: sec.sectionTitle,
                visualObjective: `Visual diagram, chart, or study figure for ${sectionQuery}`,
                imageCategory: "CONCEPTUAL DIAGRAMS",
                primarySearchQuery: `${sectionQuery} diagram chart`,
                alternativeSearchQueries: [sectionQuery, ...missingTitleHints].filter(Boolean),
                searchQueries: [
                  `${sectionQuery} diagram chart`,
                  sectionQuery,
                  ...missingTitleHints,
                ].filter((q, i, arr) => q.length >= 3 && arr.indexOf(q) === i),
                preferredSources: ["DuckDuckGo", "Wikipedia", "Wikimedia"],
                placementInstruction: `Under ${sec.sectionTitle}`,
                academicRelevance: sec.summary || sectionQuery,
                historicalAccuracyRequirements: [],
                priority: "high",
                caption: sec.sectionTitle,
              };

              try {
                const rawCandidates = await findCandidatesForSuggestion(
                  suggestion,
                  this.callbacks.getSearchConfig(),
                  this.callbacks.http,
                );
                const ranked = rankCandidatesLocally(suggestion, rawCandidates, seenKeys);
                for (const c of ranked) {
                  if (uncroppedSlides.length >= targetCount) break;
                  if (!c.url || c.url.startsWith("data:") || isCroppedOrThumbUrl(c.url)) continue;
                  pushSlide(uncroppedSlides, {
                    url: c.url,
                    thumbUrl: c.thumbnailUrl || c.url,
                    sourcePageUrl: c.sourcePageUrl || "",
                    title: (c.title || sec.sectionTitle).trim(),
                  });
                }
              } catch {
                // Keep whatever already resolved
              }
            }
          }

          if (uncroppedSlides.length === 0 && nonDataFallbacks.length > 0) {
            for (const fb of nonDataFallbacks.slice(0, targetCount)) {
              pushSlide(uncroppedSlides, fb);
            }
          }

          return {
            sectionTitle: sec.sectionTitle,
            summary: sec.summary,
            images: uncroppedSlides.slice(0, 8),
          };
        },
      );

      loading.hide();
      await this.callbacks.onImportAiModeCarousels(
        resolvedSections.filter((s) => s.images.length > 0),
      );
    } catch (err) {
      loading.hide();
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Carousel import failed: ${msg}`, 6000);
    }
  }

  private async extractAiModeCarouselsFromWebview(): Promise<RawCarouselSection[]> {
    if (!this.webviewEl?.executeJavaScript) return [];
    try {
      const script = `(async () => {
        ${WEBVIEW_IMAGE_RESOLVER_SOURCE}
        ${WEBVIEW_CAROUSEL_EXTRACTOR_SOURCE}
        const root =
          document.querySelector('[data-container-id="ai-overview"]') ||
          document.querySelector('[role="main"]') ||
          document.querySelector('#search') ||
          document.body;
        return await extractCarouselSectionsWithProbe(root);
      })()`;
      const result = await this.webviewEl.executeJavaScript<RawCarouselSection[]>(script, false);
      return Array.isArray(result) ? result : [];
    } catch {
      return [];
    }
  }

  private async injectWebviewImageTools(): Promise<void> {
    if (!this.webviewEl?.executeJavaScript) return;
    try {
      const script = `(() => {
        if (window.__vniImageToolsInstalled) return;
        window.__vniImageToolsInstalled = true;

        ${WEBVIEW_IMAGE_RESOLVER_SOURCE}

        const bar = document.createElement("div");
        bar.setAttribute("data-vni-img-bar", "1");
        bar.style.cssText =
          "position:fixed;z-index:2147483647;display:none;align-items:center;gap:4px;padding:3px 6px;border-radius:999px;background:rgba(20,20,24,0.86);backdrop-filter:blur(6px);border:1px solid rgba(255,255,255,0.22);box-shadow:0 4px 12px rgba(0,0,0,0.3);pointer-events:auto;";

        const makeBtn = (label, title) => {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = label;
          b.title = title;
          b.style.cssText =
            "border:none;border-radius:999px;padding:3px 9px;font-size:11.5px;font-weight:600;cursor:pointer;background:rgba(255,255,255,0.14);color:#ffffff;line-height:1.3;";
          b.addEventListener("mouseenter", () => { b.style.background = "rgba(138,180,248,0.35)"; });
          b.addEventListener("mouseleave", () => { b.style.background = "rgba(255,255,255,0.14)"; });
          return b;
        };

        const copyBtn = makeBtn("HD URL", "Copy original HD image URL (auto-resolves from source if needed)");
        const insertBtn = makeBtn("+ Insert", "Insert crisp HD image directly into active note");
        bar.appendChild(copyBtn);
        bar.appendChild(insertBtn);
        document.body.appendChild(bar);

        let activeImg = null;
        let hideTimer = null;

        function positionBar(img) {
          const rect = img.getBoundingClientRect();
          if (rect.width < 110 || rect.height < 90 || rect.bottom < 0 || rect.top > window.innerHeight) {
            bar.style.display = "none";
            return;
          }
          bar.style.display = "inline-flex";
          const left = Math.max(8, Math.min(rect.right - bar.offsetWidth - 8, window.innerWidth - bar.offsetWidth - 8));
          const top = Math.max(8, rect.top + 8);
          bar.style.left = left + "px";
          bar.style.top = top + "px";
        }

        function trigger(channel, btn, origLabel, doneLabel) {
          if (!activeImg) return;
          const info = resolveImgHdInfo(activeImg);
          console.log(channel + JSON.stringify(info));
          btn.textContent = doneLabel;
          window.setTimeout(() => { btn.textContent = origLabel; }, 1400);
        }

        copyBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          trigger("__VNI_COPY_HD__:", copyBtn, "HD URL", "✓ Copied");
        });

        insertBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          trigger("__VNI_INSERT_HD__:", insertBtn, "+ Insert", "✓ Added");
        });

        bar.addEventListener("mouseenter", () => {
          if (hideTimer) { window.clearTimeout(hideTimer); hideTimer = null; }
        });
        bar.addEventListener("mouseleave", () => {
          hideTimer = window.setTimeout(() => { bar.style.display = "none"; }, 180);
        });

        document.addEventListener("mousemove", (e) => {
          if (e.target && bar.contains(e.target)) return;
          const els = document.elementsFromPoint ? document.elementsFromPoint(e.clientX, e.clientY) : [];
          const hitImg = els.find((el) => {
            if (el.tagName !== "IMG") return false;
            const r = el.getBoundingClientRect();
            return r.width >= 110 && r.height >= 90;
          });
          if (hitImg) {
            if (hideTimer) { window.clearTimeout(hideTimer); hideTimer = null; }
            activeImg = hitImg;
            positionBar(hitImg);
          } else if (!hideTimer && bar.style.display !== "none") {
            hideTimer = window.setTimeout(() => { bar.style.display = "none"; }, 180);
          }
        }, { passive: true });
      })()`;
      await this.webviewEl.executeJavaScript(script, false);
    } catch {
      // Page may still be loading
    }
  }

  private async extractAiModeTextFromWebview(): Promise<string> {
    if (!this.webviewEl?.executeJavaScript) return "";
    try {
      const script = `(() => {
        ${WEBVIEW_NODE_TO_MD_SOURCE}

        const sel = window.getSelection ? window.getSelection() : null;
        if (sel && !sel.isCollapsed && sel.toString().trim().length >= 10 && sel.rangeCount > 0) {
          const frag = sel.getRangeAt(0).cloneContents();
          const holder = document.createElement("div");
          holder.appendChild(frag);
          return nodeToMd(holder).replace(/\\n{3,}/g, "\\n\\n").trim();
        }

        const root =
          document.querySelector('[data-container-id="ai-overview"]') ||
          document.querySelector('[role="main"]') ||
          document.querySelector('#search') ||
          document.body;
        if (!root) return "";
        return nodeToMd(root).replace(/\\n{3,}/g, "\\n\\n").trim().slice(0, 12000);
      })()`;
      const result = await this.webviewEl.executeJavaScript<string>(script, false);
      if (typeof result !== "string" || !result.trim()) return "";
      return cleanExtractedAiModeText(result, this.currentQuery);
    } catch {
      return "";
    }
  }

  private async injectAiModeNoteButtons(): Promise<void> {
    if (this.mode !== "ai-mode" || !this.webviewEl?.executeJavaScript) return;
    try {
      const script = `(() => {
        ${WEBVIEW_NODE_TO_MD_SOURCE}
        ${WEBVIEW_IMAGE_RESOLVER_SOURCE}
        ${WEBVIEW_CAROUSEL_EXTRACTOR_SOURCE}

        const MAIN_SEL = '[role="main"], #search, body';
        const GOOD_SEL = 'button[aria-label*="Good response" i], button[aria-label*="Thumbs up" i], [role="button"][aria-label*="Good response" i], [role="button"][aria-label*="Thumbs up" i]';
        const COPY_SEL = 'button[aria-label*="Copy" i], [role="button"][aria-label*="Copy" i]';

        function findTurnRoot(bar, matchSel) {
          const mainRoot = document.querySelector(MAIN_SEL) || document.body;
          let cur = bar;
          let best = bar.parentElement || bar;
          while (cur && cur !== mainRoot && cur !== document.body) {
            const matches = cur.querySelectorAll(matchSel).length;
            if (matches === 1) {
              best = cur;
              cur = cur.parentElement;
            } else {
              break;
            }
          }
          return best;
        }

        function attachButtons() {
          const mainRoot = document.querySelector(MAIN_SEL) || document.body;
          if (!mainRoot) return;

          let anchors = Array.from(mainRoot.querySelectorAll(GOOD_SEL));
          let matchSel = GOOD_SEL;
          if (anchors.length === 0) {
            anchors = Array.from(mainRoot.querySelectorAll(COPY_SEL)).filter((el) => {
              const parent = el.parentElement;
              return parent && parent.querySelectorAll('button, [role="button"]').length >= 2;
            });
            matchSel = COPY_SEL;
          }

          for (const anchor of anchors) {
            const bar = anchor.parentElement;
            if (!bar || bar.querySelector('[data-vni-note-btn="1"]')) continue;

            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = "+ Note";
            btn.setAttribute("data-vni-note-btn", "1");
            btn.title = "Insert this AI response as a collapsed note below your selection";
            btn.style.cssText =
              "margin-left:6px;padding:3px 10px;border-radius:999px;border:1px solid rgba(138,180,248,0.45);background:rgba(138,180,248,0.14);color:inherit;font-size:12px;font-weight:500;line-height:1.4;cursor:pointer;display:inline-flex;align-items:center;vertical-align:middle;";

            btn.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              const turnRoot = findTurnRoot(bar, matchSel);
              const md = nodeToMd(turnRoot).replace(/\\n{3,}/g, "\\n\\n").trim();
              if (!md) return;
              console.log("__VNI_ADD_NOTE__:" + JSON.stringify({ text: md.slice(0, 12000) }));
              btn.textContent = "✓ Added";
              window.setTimeout(() => {
                btn.textContent = "+ Note";
              }, 1600);
            });

            bar.appendChild(btn);

            const turnRootForImgs = findTurnRoot(bar, matchSel);
            const hasImages = Array.from(turnRootForImgs.querySelectorAll("img")).some((im) => {
              const r = im.getBoundingClientRect();
              return r.width >= 60 && r.height >= 50;
            });

            if (hasImages && !bar.querySelector('[data-vni-carousels-btn="1"]')) {
              const carBtn = document.createElement("button");
              carBtn.type = "button";
              carBtn.textContent = "+ Carousels";
              carBtn.setAttribute("data-vni-carousels-btn", "1");
              carBtn.title = "Extract all image carousels from this reply by section and place into your note";
              carBtn.style.cssText =
                "margin-left:6px;padding:3px 10px;border-radius:999px;border:1px solid rgba(138,180,248,0.55);background:rgba(138,180,248,0.2);color:inherit;font-size:12px;font-weight:600;line-height:1.4;cursor:pointer;display:inline-flex;align-items:center;vertical-align:middle;";

              carBtn.addEventListener("click", async (e) => {
                e.preventDefault();
                e.stopPropagation();
                carBtn.textContent = "Resolving...";
                const tr = findTurnRoot(bar, matchSel);
                const sections = await extractCarouselSectionsWithProbe(tr);
                console.log("__VNI_IMPORT_CAROUSELS__:" + JSON.stringify(sections));
                carBtn.textContent = "✓ Opened";
                window.setTimeout(() => {
                  carBtn.textContent = "+ Carousels";
                }, 1600);
              });

              bar.appendChild(carBtn);
            }
          }
        }

        attachButtons();
        if (!window.__vniNoteButtonsObserver) {
          let timer = null;
          const obs = new MutationObserver(() => {
            if (timer) window.clearTimeout(timer);
            timer = window.setTimeout(attachButtons, 280);
          });
          obs.observe(document.body, { childList: true, subtree: true });
          window.__vniNoteButtonsObserver = obs;
        }
      })()`;
      await this.webviewEl.executeJavaScript(script, false);
    } catch {
      // Page may still be navigating
    }
  }

  private renderMobileGoogleFallback(url: string, query: string): void {
    this.googleWebPaneEl.empty();
    const box = this.googleWebPaneEl.createDiv({ cls: "plato-sidebar-empty" });
    box.createEl("div", {
      cls: "plato-sidebar-empty-desc",
      text: "iPadOS/iOS blocks embedding google.com inside an app panel directly.",
    });
    const openBtn = box.createEl("button", {
      text: `Open "${query}" on Google ↗`,
      cls: "mod-cta",
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => window.open(url, "_blank"));

    if (this.mode === "images") {
      const gridBtn = box.createEl("button", {
        text: "Use Quick Grid Instead",
        cls: "plato-action-btn",
        attr: { type: "button" },
      });
      gridBtn.addEventListener("click", () => {
        this.imagesViewMode = "grid";
        this.syncExploreChrome();
        void this.loadQuickGrid(query, this.activeGroup ?? undefined);
      });
    }
  }

  private renderWebviewFallbackNotice(url: string, query: string): void {
    this.googleWebPaneEl.empty();
    const box = this.googleWebPaneEl.createDiv({ cls: "plato-sidebar-empty" });
    box.createEl("div", {
      cls: "plato-sidebar-empty-desc",
      text: "Could not load Google webview directly in this window.",
    });
    const openBtn = box.createEl("button", {
      text: `Open "${query}" in Browser ↗`,
      cls: "mod-cta",
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => window.open(url, "_blank"));
  }

  private async loadQuickGrid(query: string, group?: SidebarQueryGroup): Promise<void> {
    const nonce = ++this.searchNonce;
    this.gridPaneEl.empty();
    this.gridPaneEl.createDiv({ cls: "plato-sidebar-empty-desc", text: `Searching images for "${query}"...` });

    const dummySuggestion: VisualConceptSuggestion = {
      id: "sidebar-quick",
      concept: group?.concept ?? query,
      relatedText: query,
      anchorHeading: group?.anchorHeading,
      anchorSnippet: group?.anchorSnippet,
      visualObjective: query,
      imageCategory: "CONCEPTUAL DIAGRAMS",
      primarySearchQuery: query,
      alternativeSearchQueries: [],
      searchQueries: [query],
      preferredSources: ["DuckDuckGo", "Wikimedia", "Wikipedia", "Openverse"],
      placementInstruction: "",
      academicRelevance: "",
      historicalAccuracyRequirements: [],
      priority: "high",
      caption: query,
    };

    try {
      const raw = await findCandidatesForSuggestion(
        dummySuggestion,
        this.callbacks.getSearchConfig(),
        this.callbacks.http,
      );
      if (nonce !== this.searchNonce) return;

      const ranked = rankCandidatesLocally(dummySuggestion, raw);
      this.gridPaneEl.empty();
      if (ranked.length === 0) {
        this.gridPaneEl.createDiv({
          cls: "plato-sidebar-empty-desc",
          text: `No images found for "${query}". Try shorter keywords or switch to Google.`,
        });
        return;
      }

      const grid = this.gridPaneEl.createDiv({ cls: "vni-sb-grid" });
      for (const cand of ranked.slice(0, 12)) {
        const card = grid.createDiv({ cls: "vni-sb-card" });
        const imgWrap = card.createDiv({ cls: "vni-sb-card-img-wrap" });
        const img = imgWrap.createEl("img", {
          cls: "vni-sb-card-img",
          attr: { src: cand.thumbnailUrl || cand.url, alt: cand.title || query, loading: "lazy" },
        });
        img.addEventListener("error", () => {
          if (cand.url && img.src !== cand.url) img.src = cand.url;
        });

        const footer = card.createDiv({ cls: "vni-sb-card-footer" });
        footer.createEl("span", { text: cand.source, cls: "vni-sb-card-src" });

        const insertBtn = footer.createEl("button", {
          text: "+ Insert",
          cls: "vni-sb-insert-btn",
          attr: { type: "button", title: "Insert below selection or note heading" },
        });
        insertBtn.addEventListener("click", async () => {
          insertBtn.disabled = true;
          insertBtn.setText("...");
          try {
            await this.callbacks.onInsertVisualCandidate(cand, query, group);
            insertBtn.setText("✓");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Insert failed: ${msg}`);
            insertBtn.disabled = false;
            insertBtn.setText("+ Insert");
          }
        });
      }
    } catch (err) {
      if (nonce !== this.searchNonce) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.gridPaneEl.empty();
      this.gridPaneEl.createDiv({ cls: "plato-sidebar-empty-desc", text: `Search error: ${msg}` });
    }
  }

  private renderEmptyExploreState(): void {
    this.googleWebPaneEl.empty();
    const box = this.googleWebPaneEl.createDiv({ cls: "plato-sidebar-empty" });
    box.createDiv({
      cls: "plato-sidebar-empty-title",
      text: "Images & Google AI Mode",
    });
    box.createDiv({
      cls: "plato-sidebar-empty-desc",
      text: "Highlight any text in your note or type in the bar below. Tap ⋯ Tools for browser controls and Auto-illustrate.",
    });

    this.gridPaneEl.empty();
    this.gridPaneEl.createDiv({
      cls: "plato-sidebar-empty-desc",
      text: "Search below or tap Auto to discover Wikimedia & web diagrams for your note.",
    });
  }

  // ─── Explain & Chat Logic (Unchanged Core PlatoReader Flow) ───

  private submitComposer(): void {
    const val = this.composerInputEl.value.trim();
    if (!val) {
      this.composerInputEl.focus();
      return;
    }
    this.composerInputEl.value = "";
    this.showingHistory = false;
    this.syncExplainVisibility();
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
        text: "Highlight any phrase in your Markdown note and click Explain, Images, or AI Mode — or ask a question below.",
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
        this.syncExplainVisibility();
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
