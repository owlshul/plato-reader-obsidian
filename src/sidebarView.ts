import { Component, ItemView, MarkdownRenderer, Notice, Platform, WorkspaceLeaf, setIcon } from "obsidian";
import { AIProvider, PlatoReaderSettings, SidebarEntry, SidebarSession } from "./types";
import { findCandidatesForSuggestion, rankCandidatesLocally } from "./visualImageSearch";
import {
  GEMINI_WEB_APP_URL,
  WEBVIEW_NODE_TO_MD_SOURCE,
  buildCarouselSectionQuery,
  buildGoogleAiModeUrl,
  buildGoogleImagesUrl,
  buildNoteChunkMessage,
  buildNoteImagesAiPrompt,
  cleanExtractedAiModeText,
  cleanSelectionQuery,
  extractHdImageFromHtml,
  extractInstagramEmbedUrl,
  hasQueryFragment,
  hasRegisteredWebViewer,
  isCroppedOrThumbUrl,
  splitNoteIntoPromptParts,
  toggleQueryFragment,
} from "./visualQueryHelpers";
import { QuickTagEditorModal, parseAiModeTagLines } from "./visualReviewModal";
import {
  DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  DEFAULT_NOTE_VISUALS_AI_PROMPT,
} from "./visualTypes";
import type {
  AiModePromptTag,
  HttpRequestFn,
  ImageCandidate,
  VisualConceptSuggestion,
  VisualSearchConfig,
} from "./visualTypes";

export const PLATO_SIDEBAR_VIEW_TYPE = "plato-reader-sidebar";

export type PlatoSidebarMode = "explain" | "images" | "ai-mode" | "tools";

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

function extractTbnToken(u, img) {
  if (img && img.closest) {
    const docEl = img.closest("[data-docid], [data-tbnid]");
    const attrId = docEl && (docEl.getAttribute("data-docid") || docEl.getAttribute("data-tbnid"));
    if (attrId) return attrId;
  }
  const m = (u || "").match(/tbn:(ANd9Gc[A-Za-z0-9_-]+)/);
  return m ? m[1] : "";
}

function resolveFromScriptsByTitle(titleHint) {
  const cleanHint = (titleHint || "").replace(/\.{2,}$/, "").trim().slice(0, 48);
  if (cleanHint.length < 18) return "";
  const scripts = document.querySelectorAll("script");
  for (const sc of scripts) {
    const txt = sc.textContent || "";
    const tIdx = txt.indexOf(cleanHint);
    if (tIdx < 0) continue;
    const winStart = Math.max(0, tIdx - 600);
    const slice = txt.slice(winStart, tIdx + 600);
    const relTarget = tIdx - winStart;
    const matches = Array.from(slice.matchAll(/\\["(https?:\\/\\/[^"\\\\]+(?:\\\\.[^"\\\\]+)*)",\\s*(\\d{2,5}),\\s*(\\d{2,5})\\]/g));
    let bestUrl = "";
    let bestDist = Infinity;
    for (const m of matches) {
      const cand = decodeScriptEscapedUrl(m[1]);
      if (isBadOrCroppedUrl(cand)) continue;
      const dist = Math.abs((m.index || 0) - relTarget);
      if (dist < bestDist) { bestDist = dist; bestUrl = cand; }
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
  if (el.closest('a, button, table, [role="list"], [role="listitem"], figure, [role="dialog"], [aria-modal="true"]')) return false;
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
    const inCard = Boolean(img.closest('[role="list"], [role="listitem"], figure'));
    if (r.width < (inCard ? 40 : 60) || r.height < (inCard ? 40 : 50)) return false;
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
    for (let idx = 0; idx < imgs.length; idx++) {
      const img = imgs[idx];
      const info = resolveImgHdInfo(img);
      const tbn = extractTbnToken(info.thumbUrl || info.imageUrl, img);
      let key = (tbn || info.imageUrl || info.thumbUrl || "").slice(0, 120);
      if (key.startsWith("data:")) key = "data::" + idx;
      if (!key || seenImgKeys.has(key)) continue;
      seenImgKeys.add(key);
      resolvedImgs.push({ ...info, tbn, _imgEl: img });
    }
    if (resolvedImgs.length === 0) continue;

    const cardCount = groupEl.querySelectorAll('[role="listitem"], figure').length;
    rawSections.push({
      sectionTitle: matchedHeading ? matchedHeading.text : "Visual Study Aid",
      summary,
      expectedCount: Math.max(resolvedImgs.length, cardCount),
      images: resolvedImgs,
      _groupEls: [groupEl],
    });
  }

  const merged = [];
  for (const sec of rawSections) {
    const prev = merged[merged.length - 1];
    if (prev && prev.sectionTitle === sec.sectionTitle) {
      const existing = new Set(prev.images.map((x) => x.tbn || x.imageUrl));
      for (const im of sec.images) {
        const k = im.tbn || im.imageUrl;
        if (!existing.has(k)) prev.images.push(im);
      }
      prev.expectedCount = Math.max(prev.expectedCount || 0, prev.images.length);
      if (sec._groupEls) prev._groupEls = [...(prev._groupEls || []), ...sec._groupEls];
      if (!prev.summary && sec.summary) prev.summary = sec.summary;
    } else {
      merged.push(sec);
    }
  }
  return merged;
}

async function extractCarouselSectionsWithProbe(root) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (root) {
    const scrollers = Array.from(root.querySelectorAll('[role="list"], [style*="overflow"]')).filter((el) => {
      return el.scrollWidth > el.clientWidth + 40;
    });
    if (scrollers.length > 0) {
      const saved = scrollers.map((el) => [el, el.scrollLeft]);
      for (const el of scrollers) {
        el.scrollLeft = Math.floor(el.scrollWidth * 0.5);
      }
      await sleep(70);
      for (const el of scrollers) {
        el.scrollLeft = el.scrollWidth;
      }
      await sleep(90);
      for (const [el, prevLeft] of saved) {
        el.scrollLeft = prevLeft;
      }
      await sleep(40);
    }
  }

  const sections = extractCarouselSectionsFromRoot(root);
  if (!sections.length) return [];
  const carouselGroupEls = sections.flatMap((s) => s._groupEls || []);
  const isInCarouselGroup = (el) => !!(el && carouselGroupEls.some((g) => g === el || g.contains(el)));
  const viewerSel = '[role="dialog"], [aria-modal="true"], [jsname="CGzTbd"], #Sva75c, #islsp';

  const isElemVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 10 && r.height >= 10;
  };

  const findViewerPanel = (beforeImgEls) => {
    const candidates = Array.from(document.querySelectorAll(viewerSel));
    for (let i = candidates.length - 1; i >= 0; i--) {
      const el = candidates[i];
      if (!isElemVisible(el)) continue;
      if (root && (el === root || el.contains(root))) continue;
      if (isInCarouselGroup(el) || carouselGroupEls.some((g) => el.contains(g))) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 140 && r.height >= 120) return el;
    }
    if (beforeImgEls) {
      const imgs = Array.from(document.querySelectorAll("img"));
      for (const im of imgs) {
        if (beforeImgEls.has(im) || !isElemVisible(im) || isInCarouselGroup(im)) continue;
        const r = im.getBoundingClientRect();
        if (r.width >= 180 && r.height >= 140) {
          const holder = im.closest('[role="dialog"], [aria-modal="true"], [role="region"], article, section');
          if (holder && holder !== root && !holder.contains(root) && !carouselGroupEls.some((g) => holder.contains(g))) {
            return holder;
          }
          return im.parentElement?.parentElement || document.body;
        }
      }
    }
    return null;
  };

  const normKey = (u) => {
    if (!u) return "";
    return u.split("#")[0].replace(/[?&](?:w|h|sz|s)=\\d+/gi, "").trim();
  };

  const inspectViewerSlide = (panel, beforeSrcs, staleViewerUrl) => {
    const scope = panel || document.body;
    const imgs = Array.from(scope.querySelectorAll("img"));
    const vw = window.innerWidth || 1000;
    const vh = window.innerHeight || 800;

    let bestHdImg = null;
    let bestHdUrl = "";
    let bestHdScore = -1;
    let bestPreviewImg = null;
    let bestPreviewUrl = "";
    let bestPreviewScore = -1;

    for (const ci of imgs) {
      if (!isElemVisible(ci)) continue;
      const r = ci.getBoundingClientRect();
      if (r.width < 120 || r.height < 90) continue;
      const inView = r.right > 24 && r.left < vw - 24 && r.bottom > 24 && r.top < vh - 24;
      if (!inView && scope === document.body) continue;

      const u = ci.currentSrc || ci.src || "";
      if (!u || /favicon|gstatic\\.com\\/images\\/branding|avatar/i.test(u)) continue;
      if (staleViewerUrl && u === staleViewerUrl && scope !== document.body) continue;
      if (scope === document.body && beforeSrcs && beforeSrcs.has(u)) continue;

      const visW = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const visH = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const area = (ci.naturalWidth || r.width) * (ci.naturalHeight || r.height);
      const score = (inView ? 10000000 : 0) + visW * visH * 10 + area;

      if (score > bestPreviewScore) {
        bestPreviewScore = score;
        bestPreviewImg = ci;
        bestPreviewUrl = u;
      }
      if (!isBadOrCroppedUrl(u) && score > bestHdScore) {
        bestHdScore = score;
        bestHdImg = ci;
        bestHdUrl = u;
      }
    }

    const activeImg = bestHdImg || bestPreviewImg;
    const resolved = activeImg ? resolveImgHdInfo(activeImg) : { imageUrl: "", thumbUrl: "", sourcePageUrl: "", title: "" };
    let imageUrl = bestHdUrl || (!isBadOrCroppedUrl(resolved.imageUrl) ? resolved.imageUrl : "") || resolved.imageUrl || "";
    let sourcePageUrl = resolved.sourcePageUrl || "";
    let title = resolved.title || (activeImg ? (activeImg.getAttribute("alt") || "").replace(/\\s+/g, " ").trim() : "");
    const tbn = activeImg ? extractTbnToken(bestPreviewUrl || resolved.thumbUrl || imageUrl, activeImg) : "";

    const slideScope = (activeImg && activeImg.closest('[role="listitem"], [aria-roledescription="slide"], figure, c-wiz')) || scope;
    const scanScopes = slideScope !== scope ? [slideScope, scope] : [scope];
    for (const sc of scanScopes) {
      const links = Array.from(sc.querySelectorAll("a[href]"));
      for (const a of links) {
        if (!isElemVisible(a) && sc === scope) continue;
        const h = a.href || "";
        if (!h) continue;
        try {
          const p = new URL(h);
          const iu = p.searchParams.get("imgurl");
          if (iu && !isBadOrCroppedUrl(iu) && (!imageUrl || isBadOrCroppedUrl(imageUrl))) imageUrl = iu;
          if (!sourcePageUrl) {
            const ref = p.searchParams.get("imgrefurl");
            if (ref && /^https?:\\/\\//i.test(ref)) sourcePageUrl = ref;
            if (p.pathname === "/url") {
              const u = p.searchParams.get("url") || p.searchParams.get("q");
              if (u && /^https?:\\/\\//i.test(u) && !/google\\.|gstatic\\./i.test(u)) sourcePageUrl = u;
            }
          }
        } catch {}
        if (!sourcePageUrl && /^https?:\\/\\//i.test(h) && !/google\\.|gstatic\\./i.test(h)) {
          sourcePageUrl = h;
        }
      }
      if (!title) {
        const heading = sc.querySelector('h1, h2, h3, [role="heading"], a[href] span');
        const t = heading ? (heading.innerText || "").replace(/\\s+/g, " ").trim() : "";
        if (t && t.length >= 3 && t.length <= 160 && !/^(?:visit|open|copy|share|close|next|previous|image)$/i.test(t)) {
          title = t;
        }
      }
    }

    const previewUrl = bestPreviewUrl || resolved.thumbUrl || "";
    const sig = (bestHdUrl || (!isBadOrCroppedUrl(imageUrl) ? imageUrl : "") || previewUrl) + "|" + (title || "");
    return {
      imageUrl: imageUrl || previewUrl || "",
      thumbUrl: previewUrl || imageUrl || "",
      sourcePageUrl,
      title,
      tbn,
      previewUrl,
      isHd: Boolean(imageUrl && !isBadOrCroppedUrl(imageUrl)),
      sig,
    };
  };

  const findNextButton = (panel) => {
    const nextSel = [
      'button[aria-label*="Next" i]',
      '[role="button"][aria-label*="Next" i]',
      'button[title*="Next" i]',
      '[aria-label*="Next image" i]',
      '[aria-label*="Next result" i]',
      '[aria-label*="Next slide" i]',
    ].join(", ");
    const scopes = panel && panel !== document.body ? [panel, document] : [document];
    for (let si = 0; si < scopes.length; si++) {
      const sc = scopes[si];
      const btns = Array.from(sc.querySelectorAll(nextSel));
      for (const b of btns) {
        if (!isElemVisible(b)) continue;
        if (b.disabled || b.getAttribute("aria-disabled") === "true") continue;
        if (isInCarouselGroup(b) || b.closest('[role="list"]')) continue;
        if (si === 1 && root && root.contains(b)) {
          const inViewer = Boolean(b.closest(viewerSel));
          const adjacentList = Boolean(b.parentElement && Array.from(b.parentElement.children).some((ch) => ch !== b && (ch.getAttribute("role") === "list" || ch.querySelector('[role="list"]'))));
          if (!inViewer && adjacentList) continue;
        }
        const label = ((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "")).toLowerCase();
        if (/prev|previous|back|close/.test(label)) continue;
        return b;
      }
    }
    return null;
  };

  const closeViewer = async (activePanel) => {
    const closeSel = [
      '[role="dialog"] button[aria-label*="Close" i]',
      '[role="dialog"] button[aria-label*="Back" i]',
      '[aria-modal="true"] button[aria-label*="Close" i]',
      '[aria-modal="true"] button[aria-label*="Back" i]',
      'button[aria-label*="Close" i]',
      '[role="button"][aria-label*="Close" i]',
    ].join(", ");
    for (let attempt = 0; attempt < 3; attempt++) {
      const closeBtns = Array.from(document.querySelectorAll(closeSel));
      for (const cb of closeBtns) {
        if (isInCarouselGroup(cb)) continue;
        if (root && root.contains(cb) && !cb.closest(viewerSel) && !(activePanel && activePanel !== document.body && activePanel.contains(cb))) {
          continue;
        }
        if (isElemVisible(cb) && typeof cb.click === "function") cb.click();
      }
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      for (let t = 0; t < 8; t++) {
        await sleep(60);
        if (!findViewerPanel(null)) {
          await sleep(80);
          return;
        }
      }
    }
  };

  const triggerArrowRight = (panel) => {
    const target = (panel && panel !== document.body ? panel : null) || document.activeElement || document.body;
    const ev = { key: "ArrowRight", code: "ArrowRight", keyCode: 39, which: 39, bubbles: true, cancelable: true };
    target.dispatchEvent(new KeyboardEvent("keydown", ev));
    target.dispatchEvent(new KeyboardEvent("keyup", ev));
    document.dispatchEvent(new KeyboardEvent("keydown", ev));
  };

  const openCardInViewer = async (imgEl, prevUrl) => {
    if (!imgEl || !imgEl.isConnected) return null;
    const interactiveParent = imgEl.closest('[jsaction], [role="button"], a[href*="/imgres"], a[href*="#imgrc"], button, [tabindex]');
    const plainAnchor = imgEl.closest("a[href]");
    if (plainAnchor && !interactiveParent && /^https?:/i.test(plainAnchor.href || "") && !/google\\./i.test(plainAnchor.href || "")) {
      return null;
    }
    const clickTarget = interactiveParent || imgEl;
    if (!clickTarget || typeof clickTarget.click !== "function") return null;

    await closeViewer(null);
    const beforeImgEls = new Set(Array.from(document.querySelectorAll("img")));
    const beforeSrcs = new Set(
      Array.from(beforeImgEls)
        .map((i) => i.currentSrc || i.src || "")
        .filter((u) => /^https?:/i.test(u))
    );

    if (typeof clickTarget.scrollIntoView === "function") {
      clickTarget.scrollIntoView({ block: "center", inline: "center" });
      await sleep(55);
    }
    clickTarget.click();

    let panel = null;
    let firstSlide = null;
    for (let tick = 0; tick < 10; tick++) {
      await sleep(75);
      panel = findViewerPanel(beforeImgEls);
      if (!panel) continue;
      firstSlide = inspectViewerSlide(panel, beforeSrcs, prevUrl);
      if (firstSlide.isHd) break;
    }
    if (!panel) {
      await closeViewer(null);
      return null;
    }
    return { panel, firstSlide: firstSlide || inspectViewerSlide(panel, beforeSrcs, prevUrl), beforeImgEls, beforeSrcs };
  };

  let prevSectionLastViewerUrl = "";

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx];
    const nextSec = sIdx + 1 < sections.length ? sections[sIdx + 1] : null;
    const nextSecUrls = new Set();
    const nextSecTbns = new Set();
    if (nextSec) {
      for (const ni of nextSec.images) {
        if (ni.imageUrl) nextSecUrls.add(normKey(ni.imageUrl));
        if (ni.thumbUrl) nextSecUrls.add(normKey(ni.thumbUrl));
        if (ni.tbn) nextSecTbns.add(ni.tbn);
      }
    }

    const walked = [];
    const seenKeys = new Set();
    const walkedTbns = new Set();
    const clickedCardIndices = new Set();

    try {
      let opened = null;
      let firstCardIdx = -1;
      for (let ci = 0; ci < sec.images.length; ci++) {
        clickedCardIndices.add(ci);
        opened = await openCardInViewer(sec.images[ci]._imgEl, prevSectionLastViewerUrl);
        if (opened) {
          firstCardIdx = ci;
          break;
        }
      }

      if (opened) {
        let lastSig = "";
        let activeViewerPanel = opened.panel;
        const sectionCap = Math.min(12, Math.max((sec.expectedCount || sec.images.length) + 2, sec.images.length + 2, 10));
        const minStepForNextSec = sec.images.length <= 1 ? 1 : sec.images.length;

        for (let step = 0; step < sectionCap; step++) {
          let curSlide = null;
          if (step === 0) {
            curSlide = opened.firstSlide;
          } else {
            const curPanel = findViewerPanel(opened.beforeImgEls) || activeViewerPanel;
            if (!curPanel) break;
            activeViewerPanel = curPanel;
            const nextBtn = findNextButton(curPanel);
            if (nextBtn) {
              nextBtn.click();
            } else {
              triggerArrowRight(curPanel);
            }

            let transitioned = false;
            for (let tick = 0; tick < 11; tick++) {
              await sleep(75);
              const activePanel = findViewerPanel(opened.beforeImgEls) || activeViewerPanel;
              if (!activePanel) break;
              const probe = inspectViewerSlide(activePanel, opened.beforeSrcs, "");
              if ((probe.imageUrl || probe.previewUrl) && probe.sig !== lastSig) {
                transitioned = true;
                curSlide = probe;
                if (probe.isHd) break;
              }
            }
            if (!transitioned || !curSlide) break;
          }

          const key = normKey(curSlide.tbn || curSlide.imageUrl || curSlide.previewUrl);
          if (step >= 1 && key && seenKeys.has(key)) break;

          if (nextSec && step >= minStepForNextSec) {
            const hitNextUrl = (curSlide.imageUrl && nextSecUrls.has(normKey(curSlide.imageUrl)))
              || (curSlide.thumbUrl && nextSecUrls.has(normKey(curSlide.thumbUrl)));
            const hitNextTbn = curSlide.tbn && nextSecTbns.has(curSlide.tbn);
            if (hitNextUrl || hitNextTbn) break;
          }

          if (curSlide.imageUrl || curSlide.thumbUrl) {
            const fallbackOrig = sec.images[step];
            const finalUrl = !isBadOrCroppedUrl(curSlide.imageUrl)
              ? curSlide.imageUrl
              : (fallbackOrig && !isBadOrCroppedUrl(fallbackOrig.imageUrl) ? fallbackOrig.imageUrl : curSlide.imageUrl);
            const finalThumb = curSlide.thumbUrl || (fallbackOrig ? fallbackOrig.thumbUrl : "") || finalUrl;
            const finalSource = curSlide.sourcePageUrl || (fallbackOrig ? fallbackOrig.sourcePageUrl : "") || "";
            const finalTitle = curSlide.title || (fallbackOrig ? fallbackOrig.title : "") || sec.sectionTitle;

            if (key) seenKeys.add(key);
            if (normKey(finalUrl)) seenKeys.add(normKey(finalUrl));
            if (curSlide.tbn) walkedTbns.add(curSlide.tbn);
            prevSectionLastViewerUrl = curSlide.previewUrl || finalUrl || prevSectionLastViewerUrl;
            walked.push({
              imageUrl: finalUrl,
              thumbUrl: finalThumb,
              sourcePageUrl: finalSource,
              title: finalTitle,
            });
            lastSig = curSlide.sig;
          } else {
            break;
          }
        }

        await closeViewer(activeViewerPanel);
      }

      if (walked.length < sec.images.length) {
        for (let ci = 0; ci < sec.images.length; ci++) {
          if (walked.length >= 12) break;
          if (clickedCardIndices.has(ci)) continue;
          const orig = sec.images[ci];
          const origKey = normKey(orig.tbn || orig.imageUrl || orig.thumbUrl);
          if ((orig.tbn && walkedTbns.has(orig.tbn)) || (origKey && seenKeys.has(origKey))) continue;
          clickedCardIndices.add(ci);
          const single = await openCardInViewer(orig._imgEl, prevSectionLastViewerUrl);
          if (single && single.firstSlide && (single.firstSlide.imageUrl || single.firstSlide.thumbUrl)) {
            const sl = single.firstSlide;
            const sKey = normKey(sl.tbn || sl.imageUrl || sl.previewUrl);
            const urlKey = normKey(sl.imageUrl);
            if ((!sKey || !seenKeys.has(sKey)) && (!urlKey || !seenKeys.has(urlKey))) {
              const finalUrl = !isBadOrCroppedUrl(sl.imageUrl)
                ? sl.imageUrl
                : (!isBadOrCroppedUrl(orig.imageUrl) ? orig.imageUrl : sl.imageUrl);
              const finalThumb = sl.thumbUrl || orig.thumbUrl || finalUrl;
              const finalSource = sl.sourcePageUrl || orig.sourcePageUrl || "";
              const finalTitle = sl.title || orig.title || sec.sectionTitle;
              if (sKey) seenKeys.add(sKey);
              if (normKey(finalUrl)) seenKeys.add(normKey(finalUrl));
              if (sl.tbn) walkedTbns.add(sl.tbn);
              if (orig.tbn) walkedTbns.add(orig.tbn);
              prevSectionLastViewerUrl = sl.previewUrl || finalUrl || prevSectionLastViewerUrl;
              walked.push({
                imageUrl: finalUrl,
                thumbUrl: finalThumb,
                sourcePageUrl: finalSource,
                title: finalTitle,
              });
            }
          }
          await closeViewer(single ? single.panel : null);
        }
      }

      if (walked.length > 0) {
        const mergedImgs = [...walked];
        const walkedKeys = new Set(walked.map((w) => normKey(w.imageUrl || w.thumbUrl)).filter(Boolean));
        for (const orig of sec.images) {
          const ok = normKey(orig.imageUrl || orig.thumbUrl);
          if (!orig.imageUrl || (orig.imageUrl.startsWith("data:") && (!orig.thumbUrl || orig.thumbUrl.startsWith("data:")))) continue;
          if (ok && walkedKeys.has(ok)) continue;
          if (ok) walkedKeys.add(ok);
          mergedImgs.push({
            imageUrl: orig.imageUrl,
            thumbUrl: orig.thumbUrl,
            sourcePageUrl: orig.sourcePageUrl,
            title: orig.title,
          });
        }
        sec.images = mergedImgs;
      }
    } catch {}
  }

  return sections.map((sec) => ({
    sectionTitle: sec.sectionTitle,
    summary: sec.summary,
    images: sec.images.map(({ _imgEl, tbn, ...rest }) => rest),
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
  onOpenSettings: (step?: "connect" | "explain" | "visuals") => void;
  // Note Autoformat & Mermaid Mind Map callbacks
  onAutoformatActiveNote: (
    onProgress?: (statusText: string) => void,
  ) => Promise<{ formattedChunks: number; wordRatio: number; noteTitle: string }>;
  onUndoLastAutoformat: () => Promise<boolean>;
  canUndoAutoformat: () => boolean;
  onGenerateWholeNoteFlowchart: () => Promise<{ mermaidMarkdown: string; noteTitle: string }>;
  onGenerateSelectionFlowchart: () => Promise<{
    mermaidMarkdown: string;
    topicTitle: string;
    noteTitle: string;
  }>;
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
  onTranscribeAudio: (audioBytes: ArrayBuffer, mimeType: string) => Promise<string>;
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
  private headerEl!: HTMLDivElement;
  private tabUnderstandBtn!: HTMLButtonElement;
  private tabVisualsBtn!: HTMLButtonElement;
  private tabToolsBtn!: HTMLButtonElement;
  private headerNewBtn!: HTMLButtonElement;
  private understandEngine: "fast" | "google" = "fast";

  // Main shared stage (keeps webview alive cleanly across switches)
  private mainStageEl!: HTMLDivElement;
  private threadContainerEl!: HTMLDivElement;
  private historyContainerEl!: HTMLDivElement;
  private googleWebPaneEl!: HTMLDivElement;
  private gridPaneEl!: HTMLDivElement;
  private toolsPaneEl!: HTMLDivElement;
  private toolsNoteBadgeEl!: HTMLDivElement;
  private toolsFormatStatusEl!: HTMLDivElement;
  private toolsUndoBtnEl!: HTMLButtonElement;
  private toolsMapStatusEl!: HTMLDivElement;
  private toolsMapPreviewEl!: HTMLDivElement;
  private lastGeneratedMermaidMd = "";
  private webFloatBarEl!: HTMLDivElement;
  private chunkStepperBarEl!: HTMLDivElement;
  private noteChunkQueue: {
    kind: "find" | "generate";
    noteTitle: string;
    parts: string[];
    nextIndex: number;
    instruction: string;
  } | null = null;

  // Dock 1: Understand (Fast AI + Google Web synthesis)
  private understandDockEl!: HTMLDivElement;
  private understandToolsTrayEl!: HTMLDivElement;
  private understandNavSectionEl!: HTMLDivElement;
  private understandPageNavGroupEl!: HTMLDivElement;
  private understandModelSectionEl!: HTMLDivElement;
  private understandLensesRowEl!: HTMLDivElement;
  private understandToolsBtnEl!: HTMLButtonElement;
  private understandToolsOpen = false;
  private engineFastBtnEl!: HTMLButtonElement;
  private engineGoogleBtnEl!: HTMLButtonElement;
  private historyBtnEl!: HTMLButtonElement;
  private focusChipEl!: HTMLDivElement;
  private focusChipLabelEl!: HTMLSpanElement;
  private focusChipTextEl!: HTMLDivElement;
  private composerInputEl!: HTMLTextAreaElement;
  private explainMicBtnEl!: HTMLButtonElement;
  private sendBtnEl!: HTMLButtonElement;
  private modelSelectEl!: HTMLSelectElement;
  private useContextCheckboxEl!: HTMLInputElement;
  private useNoteContext = true;

  // Dock 2: Visuals (Grid + Google Images + Auto-illustrate)
  private visualsDockEl!: HTMLDivElement;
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
  private imagesWebBtnEl!: HTMLButtonElement;
  private imagesGridBtnEl!: HTMLButtonElement;
  private autoIllustrateQuickBtnEl!: HTMLButtonElement;
  private browserNavGroupEl!: HTMLDivElement;
  private tagsRowEl!: HTMLDivElement;
  private noteVisualsDrawerEl!: HTMLDivElement;
  private noteVisualsBodyEl!: HTMLDivElement;
  private noteVisualsStatusEl!: HTMLSpanElement;
  private webviewEl: ElectronWebviewElement | null = null;
  private webviewFailed = false;
  private mobileWebLeaf: WorkspaceLeaf | null = null;

  // Voice recording state
  private activeRecorder: MediaRecorder | null = null;
  private activeMicStream: MediaStream | null = null;
  private recordingTarget: "explain" | "explore" | null = null;
  private recordedChunks: BlobPart[] = [];

  // Query state for Images / AI Mode
  private currentQuery = "";
  private isStagedAiMode = false;
  private pendingComposerPrompt: string | null = null;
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

    const micSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>`;
    const plusSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
    const gearSvg = `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`;
    const navSvg = {
      back: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>`,
      fwd: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>`,
      reload: `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>`,
      ext: `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>`,
      copy: `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
      notePlus: `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="12" y1="18" x2="12" y2="12"></line><line x1="9" y1="15" x2="15" y2="15"></line></svg>`,
      gallery: `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`,
    };

    // ─── Ultra-Slim 3-Tab Header: Understand | Visuals | Tools + New & Settings Icons ───
    this.headerEl = container.createDiv({ cls: "plato-sidebar-header" });
    const modeSeg = this.headerEl.createDiv({ cls: "plato-mode-seg", attr: { role: "tablist" } });
    this.tabUnderstandBtn = modeSeg.createEl("button", {
      cls: "plato-mode-tab is-active",
      text: "Understand",
      attr: { type: "button", title: "AI explanations and Google AI Mode" },
    });
    this.tabVisualsBtn = modeSeg.createEl("button", {
      cls: "plato-mode-tab",
      text: "Visuals",
      attr: { type: "button", title: "Find, browse, and organize diagrams" },
    });
    this.tabToolsBtn = modeSeg.createEl("button", {
      cls: "plato-mode-tab",
      text: "Tools",
      attr: { type: "button", title: "Autoformat notes and generate Mermaid Mind Maps" },
    });

    this.tabUnderstandBtn.addEventListener("click", () => {
      this.switchPrimaryMode(this.understandEngine === "google" ? "ai-mode" : "explain");
    });
    this.tabVisualsBtn.addEventListener("click", () => {
      this.switchPrimaryMode("images");
    });
    this.tabToolsBtn.addEventListener("click", () => {
      this.switchPrimaryMode("tools");
    });

    const headerActions = this.headerEl.createDiv({ cls: "plato-header-actions" });
    this.headerNewBtn = headerActions.createEl("button", {
      cls: "plato-header-icon-btn",
      attr: { type: "button", title: "New session", "aria-label": "New session" },
    });
    this.headerNewBtn.innerHTML = plusSvg;
    this.headerNewBtn.addEventListener("click", () => {
      if (this.mode === "tools") {
        this.toolsFormatStatusEl?.setText("");
        this.toolsMapStatusEl?.setText("");
        this.lastGeneratedMermaidMd = "";
        this.toolsMapPreviewEl?.empty();
        if (this.toolsMapPreviewEl) this.toolsMapPreviewEl.style.display = "none";
        return;
      }
      if (this.mode === "images") {
        this.searchInputEl.value = "";
        this.currentQuery = "";
        this.activeGroup = null;
        this.webviewEl = null;
        this.renderEmptyExploreState();
        this.renderTagsRow();
        return;
      }
      if (this.mode === "ai-mode") {
        this.composerInputEl.value = "";
        this.currentQuery = "";
        this.webviewEl = null;
        this.isStagedAiMode = false;
        this.noteChunkQueue = null;
        this.renderEmptyExploreState();
        return;
      }
      this.showingHistory = false;
      this.syncExplainVisibility();
      this.callbacks.onNewSession();
    });

    const settingsBtn = headerActions.createEl("button", {
      cls: "plato-header-icon-btn",
      attr: { type: "button", title: "PlatoReader settings", "aria-label": "Settings" },
    });
    settingsBtn.innerHTML = gearSvg;
    settingsBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings();
    });

    // ─── Unified Full-Height Stage (85%+ Canvas) ───
    this.mainStageEl = container.createDiv({ cls: "plato-main-stage" });

    this.threadContainerEl = this.mainStageEl.createDiv({ cls: "plato-sidebar-thread" });
    this.historyContainerEl = this.mainStageEl.createDiv({ cls: "plato-sidebar-history" });
    this.historyContainerEl.style.display = "none";

    this.googleWebPaneEl = this.mainStageEl.createDiv({ cls: "plato-explore-web" });
    this.googleWebPaneEl.style.display = "none";
    this.gridPaneEl = this.mainStageEl.createDiv({ cls: "plato-explore-grid" });
    this.gridPaneEl.style.display = "none";
    this.toolsPaneEl = this.mainStageEl.createDiv({ cls: "plato-tools-pane" });
    this.toolsPaneEl.style.display = "none";
    this.buildToolsPane();

    // Contextual floating capture bar (lives ON the Google AI Mode reply surface)
    this.chunkStepperBarEl = this.mainStageEl.createDiv({ cls: "plato-chunk-bar" });
    this.chunkStepperBarEl.style.display = "none";
    this.webFloatBarEl = this.mainStageEl.createDiv({ cls: "plato-web-float-bar" });
    this.webFloatBarEl.style.display = "none";
    const addAiNoteFloatBtn = this.webFloatBarEl.createEl("button", {
      cls: "plato-float-chip-btn",
      attr: { type: "button", title: "Insert AI answer into note" },
    });
    addAiNoteFloatBtn.innerHTML = `${navSvg.notePlus}<span>Note</span>`;
    const addCarouselsFloatBtn = this.webFloatBarEl.createEl("button", {
      cls: "plato-float-chip-btn",
      attr: { type: "button", title: "Import Google AI Mode carousels by section" },
    });
    addCarouselsFloatBtn.innerHTML = `${navSvg.gallery}<span>Carousels</span>`;
    const copyAiFloatBtn = this.webFloatBarEl.createEl("button", {
      cls: "plato-float-chip-btn",
      attr: { type: "button", title: "Copy highlighted or latest AI Mode answer" },
    });
    copyAiFloatBtn.innerHTML = `${navSvg.copy}`;

    copyAiFloatBtn.addEventListener("click", async () => {
      const text = await this.extractAiModeTextFromWebview();
      if (!text) {
        new Notice("Highlight or wait for an AI Mode answer first.");
        return;
      }
      await navigator.clipboard?.writeText(text);
      copyAiFloatBtn.setText("Copied");
      window.setTimeout(() => {
        copyAiFloatBtn.innerHTML = `${navSvg.copy}`;
      }, 1300);
    });

    addAiNoteFloatBtn.addEventListener("click", async () => {
      addAiNoteFloatBtn.disabled = true;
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
          new Notice("Use + Note on the reply or highlight the answer first.");
          return;
        }
        await this.callbacks.onInsertAiTextToNote(text, this.currentQuery);
        addAiNoteFloatBtn.setText("Added");
        window.setTimeout(() => {
          addAiNoteFloatBtn.innerHTML = `${navSvg.notePlus}<span>Note</span>`;
        }, 1400);
      } finally {
        addAiNoteFloatBtn.disabled = false;
      }
    });

    addCarouselsFloatBtn.addEventListener("click", async () => {
      addCarouselsFloatBtn.disabled = true;
      addCarouselsFloatBtn.setText("Importing...");
      try {
        const rawSections = await this.extractAiModeCarouselsFromWebview();
        await this.processImportedCarouselSections(rawSections);
      } finally {
        addCarouselsFloatBtn.disabled = false;
        addCarouselsFloatBtn.innerHTML = `${navSvg.gallery}<span>Carousels</span>`;
      }
    });

    const wireNavStrip = (parentGroup: HTMLElement) => {
      const bBack = parentGroup.createEl("button", {
        cls: "plato-nav-mini-btn",
        attr: { type: "button", title: "Back", "aria-label": "Back" },
      });
      bBack.innerHTML = navSvg.back;
      const bFwd = parentGroup.createEl("button", {
        cls: "plato-nav-mini-btn",
        attr: { type: "button", title: "Forward", "aria-label": "Forward" },
      });
      bFwd.innerHTML = navSvg.fwd;
      const bReload = parentGroup.createEl("button", {
        cls: "plato-nav-mini-btn",
        attr: { type: "button", title: "Reload", "aria-label": "Reload" },
      });
      bReload.innerHTML = navSvg.reload;
      const bExt = parentGroup.createEl("button", {
        cls: "plato-nav-mini-btn",
        attr: { type: "button", title: "Open in browser", "aria-label": "Open in browser" },
      });
      bExt.innerHTML = navSvg.ext;

      bBack.addEventListener("click", () => {
        if (this.webviewEl?.canGoBack?.()) this.webviewEl.goBack?.();
      });
      bFwd.addEventListener("click", () => {
        if (this.webviewEl?.canGoForward?.()) this.webviewEl.goForward?.();
      });
      bReload.addEventListener("click", () => {
        this.webviewEl?.reload?.();
      });
      bExt.addEventListener("click", () => {
        const q = this.resolveEffectiveQuery();
        const url =
          this.mode === "ai-mode" ? buildGoogleAiModeUrl(q) : buildGoogleImagesUrl(q);
        void this.openUrlInWebViewerOrBrowser(url, "tab");
      });
    };

    // ─── Symmetrical Dock 1: Understand (Fast AI + Google Web) ───
    this.understandDockEl = container.createDiv({ cls: "plato-sidebar-composer plato-bottom-dock" });

    this.understandToolsTrayEl = this.understandDockEl.createDiv({ cls: "plato-tools-tray" });
    this.understandToolsTrayEl.style.display = "none";

    const lensesSection = this.understandToolsTrayEl.createDiv({ cls: "plato-tray-section" });
    lensesSection.createSpan({ cls: "plato-tray-label", text: "Lenses & Quick Prompts" });
    this.understandLensesRowEl = lensesSection.createDiv({ cls: "plato-tray-chips" });

    this.understandModelSectionEl = this.understandToolsTrayEl.createDiv({ cls: "plato-tray-section" });
    this.understandModelSectionEl.createSpan({ cls: "plato-tray-label", text: "Model & Context" });
    const explainTrayRow = this.understandModelSectionEl.createDiv({ cls: "plato-tray-row" });
    const ctxLabel = explainTrayRow.createEl("label", {
      cls: "plato-sidebar-context-toggle",
      attr: { title: "Include active note context with your question" },
    });
    this.useNoteContext = this.callbacks.getDefaultUseContext();
    this.useContextCheckboxEl = ctxLabel.createEl("input", { type: "checkbox" });
    this.useContextCheckboxEl.checked = this.useNoteContext;
    ctxLabel.createSpan({ text: "Use note context" });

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
    this.useContextCheckboxEl.addEventListener("change", () => {
      this.useNoteContext = this.useContextCheckboxEl.checked;
      this.refreshFocusedSelection();
      this.syncExplainQuickBadges();
    });

    this.understandNavSectionEl = this.understandToolsTrayEl.createDiv({ cls: "plato-tray-section" });
    const uNavRow = this.understandNavSectionEl.createDiv({ cls: "plato-tray-row" });
    uNavRow.createSpan({ cls: "plato-tray-label", text: "Browser" });
    this.understandPageNavGroupEl = uNavRow.createDiv({ cls: "plato-browser-nav" });
    wireNavStrip(this.understandPageNavGroupEl);

    this.focusChipEl = this.understandDockEl.createDiv({ cls: "plato-sidebar-focus-chip" });
    this.focusChipEl.style.display = "none";
    const focusHeader = this.focusChipEl.createDiv({ cls: "plato-sidebar-focus-header" });
    this.focusChipLabelEl = focusHeader.createSpan({ cls: "plato-sidebar-focus-label" });
    const clearFocusBtn = focusHeader.createEl("button", {
      cls: "plato-sidebar-focus-clear",
      text: "x",
      attr: { type: "button", title: "Clear focused selection" },
    });
    clearFocusBtn.addEventListener("click", () => {
      this.callbacks.onClearFocusedSelection();
      this.refreshFocusedSelection();
      this.renderTagsRow();
    });
    this.focusChipTextEl = this.focusChipEl.createDiv({ cls: "plato-sidebar-focus-text" });

    const understandPill = this.understandDockEl.createDiv({ cls: "plato-input-pill" });
    this.composerInputEl = understandPill.createEl("textarea", {
      cls: "plato-pill-textarea",
      attr: {
        rows: "1",
        placeholder: "Ask about the selected line or note...",
      },
    });
    const autoResizeComposer = () => {
      this.composerInputEl.style.height = "auto";
      const next = Math.min(96, Math.max(26, this.composerInputEl.scrollHeight));
      this.composerInputEl.style.height = `${next}px`;
    };
    this.composerInputEl.addEventListener("input", autoResizeComposer);
    this.composerInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !Platform.isMobile) {
        e.preventDefault();
        this.submitComposer();
        this.composerInputEl.style.height = "26px";
      }
    });

    this.explainMicBtnEl = understandPill.createEl("button", {
      cls: "plato-pill-icon-btn",
      attr: { type: "button", title: "Voice input", "aria-label": "Voice input" },
    });
    this.explainMicBtnEl.innerHTML = micSvg;
    this.explainMicBtnEl.addEventListener("click", () => {
      void this.toggleVoiceRecording("explain");
    });

    this.sendBtnEl = understandPill.createEl("button", {
      cls: "plato-pill-icon-btn is-primary",
      attr: { type: "button", title: "Ask (Enter)", "aria-label": "Ask" },
    });
    this.sendBtnEl.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"></line><polyline points="5 12 12 5 19 12"></polyline></svg>`;
    this.sendBtnEl.addEventListener("click", () => {
      this.submitComposer();
      this.composerInputEl.style.height = "26px";
    });

    const understandFooter = this.understandDockEl.createDiv({ cls: "plato-dock-footer" });
    const engineSeg = understandFooter.createDiv({ cls: "plato-submode-seg" });
    this.engineFastBtnEl = engineSeg.createEl("button", {
      text: "Fast AI",
      cls: "plato-submode-btn is-active",
      attr: { type: "button", title: "Instant AI tutor using configured models" },
    });
    this.engineGoogleBtnEl = engineSeg.createEl("button", {
      text: "Google Web",
      cls: "plato-submode-btn",
      attr: { type: "button", title: "Google AI Mode web synthesis & carousels" },
    });

    this.engineFastBtnEl.addEventListener("click", () => {
      this.understandEngine = "fast";
      this.switchPrimaryMode("explain");
    });
    this.engineGoogleBtnEl.addEventListener("click", () => {
      this.understandEngine = "google";
      this.switchPrimaryMode("ai-mode");
    });

    const understandRight = understandFooter.createDiv({ cls: "plato-dock-footer-group" });
    this.historyBtnEl = understandRight.createEl("button", {
      cls: "plato-footer-btn",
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

    const setUnderstandToolsOpen = (open: boolean) => {
      this.understandToolsOpen = open;
      this.understandToolsTrayEl.style.display = open ? "flex" : "none";
      this.understandToolsBtnEl.toggleClass("is-active", open);
    };

    this.understandToolsBtnEl = understandRight.createEl("button", {
      cls: "plato-footer-btn",
      text: "Options",
      attr: { type: "button", title: "Lenses, model & context options" },
    });
    this.understandToolsBtnEl.addEventListener("click", () => {
      setUnderstandToolsOpen(!this.understandToolsOpen);
    });

    this.refreshModelSelector();
    this.syncExplainQuickBadges();

    // ─── Symmetrical Dock 2: Visuals (Grid + Google Images + Auto-illustrate) ───
    this.visualsDockEl = container.createDiv({ cls: "plato-explore-dock plato-bottom-dock" });
    this.visualsDockEl.style.display = "none";

    this.exploreToolsTrayEl = this.visualsDockEl.createDiv({ cls: "plato-tools-tray" });
    this.exploreToolsTrayEl.style.display = "none";

    const filtersSection = this.exploreToolsTrayEl.createDiv({ cls: "plato-tray-section" });
    filtersSection.createSpan({ cls: "plato-tray-label", text: "Image Filters" });
    this.tagsRowEl = filtersSection.createDiv({ cls: "plato-tray-chips" });

    this.noteVisualsDrawerEl = this.exploreToolsTrayEl.createDiv({ cls: "plato-tray-section" });
    const nvHeader = this.noteVisualsDrawerEl.createDiv({ cls: "plato-nv-header" });
    nvHeader.createSpan({ text: "Auto-illustrate", cls: "plato-tray-label" });
    this.noteVisualsStatusEl = nvHeader.createSpan({ cls: "plato-nv-status" });
    const drawerBtns = nvHeader.createDiv({ cls: "plato-nv-actions" });
    const aiFindVisualsBtn = drawerBtns.createEl("button", {
      text: "Find Visuals",
      cls: "plato-footer-btn is-accent",
      attr: {
        type: "button",
        title: "Send your entire note to Google AI Mode to find helpful diagrams, charts & visuals",
      },
    });
    const aiGenerateVisualsBtn = drawerBtns.createEl("button", {
      text: "Generate Visuals",
      cls: "plato-footer-btn",
      attr: {
        type: "button",
        title: "Send your entire note to Google AI Mode to generate hand-drawn sketch-note visuals section by section",
      },
    });
    const scanTopicsBtn = drawerBtns.createEl("button", {
      text: "Topics",
      cls: "plato-footer-btn",
      attr: { type: "button", title: "Extract key visual moments from the active note" },
    });
    const fullScanBtn = drawerBtns.createEl("button", {
      text: "Review",
      cls: "plato-footer-btn",
      attr: { type: "button", title: "Scan full note & open visual review picker" },
    });
    this.noteVisualsBodyEl = this.noteVisualsDrawerEl.createDiv({ cls: "plato-nv-body" });

    aiFindVisualsBtn.addEventListener("click", () => {
      void this.triggerNoteAiVisualPrompt("find", aiFindVisualsBtn);
    });
    aiGenerateVisualsBtn.addEventListener("click", () => {
      void this.triggerNoteAiVisualPrompt("generate", aiGenerateVisualsBtn);
    });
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

    this.navTrayRowEl = this.exploreToolsTrayEl.createDiv({ cls: "plato-tray-section" });
    const navTopRow = this.navTrayRowEl.createDiv({ cls: "plato-tray-row" });
    navTopRow.createSpan({ text: "Browser", cls: "plato-tray-label" });
    this.browserNavGroupEl = navTopRow.createDiv({ cls: "plato-browser-nav" });
    wireNavStrip(this.browserNavGroupEl);

    this.exploreFocusChipEl = this.visualsDockEl.createDiv({ cls: "plato-sidebar-focus-chip" });
    this.exploreFocusChipEl.style.display = "none";
    const exploreFocusHeader = this.exploreFocusChipEl.createDiv({ cls: "plato-sidebar-focus-header" });
    this.exploreFocusChipLabelEl = exploreFocusHeader.createSpan({ cls: "plato-sidebar-focus-label" });
    const exploreFocusClearBtn = exploreFocusHeader.createEl("button", {
      cls: "plato-sidebar-focus-clear",
      text: "x",
      attr: { type: "button", title: "Remove selected text" },
    });
    exploreFocusClearBtn.addEventListener("click", () => {
      this.callbacks.onClearFocusedSelection();
      this.refreshFocusedSelection();
      this.renderTagsRow();
    });
    this.exploreFocusChipTextEl = this.exploreFocusChipEl.createDiv({ cls: "plato-sidebar-focus-text" });

    const visualsPill = this.visualsDockEl.createDiv({ cls: "plato-input-pill" });
    this.searchInputEl = visualsPill.createEl("input", {
      type: "text",
      placeholder: "Search diagrams, charts, or maps...",
      cls: "plato-pill-input",
    });

    this.searchMicBtnEl = visualsPill.createEl("button", {
      cls: "plato-pill-icon-btn",
      attr: { type: "button", title: "Voice search", "aria-label": "Voice search" },
    });
    this.searchMicBtnEl.innerHTML = micSvg;
    this.searchMicBtnEl.addEventListener("click", () => {
      void this.toggleVoiceRecording("explore");
    });

    this.searchGoBtnEl = visualsPill.createEl("button", {
      cls: "plato-pill-icon-btn is-primary",
      attr: { type: "button", title: "Search images", "aria-label": "Search images" },
    });
    this.searchGoBtnEl.innerHTML =
      `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`;

    const triggerVisualSearch = () => {
      const effective = this.resolveEffectiveQuery();
      if (!effective) return;
      this.activeGroup = null;
      this.runExploreSearch(effective);
    };

    this.searchGoBtnEl.addEventListener("click", triggerVisualSearch);
    this.searchInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        triggerVisualSearch();
      }
    });

    const visualsFooter = this.visualsDockEl.createDiv({ cls: "plato-dock-footer" });
    const visualsLeft = visualsFooter.createDiv({ cls: "plato-dock-footer-group" });
    const imagesSubToggle = visualsLeft.createDiv({ cls: "plato-submode-seg" });
    this.imagesWebBtnEl = imagesSubToggle.createEl("button", {
      text: "Web",
      cls: "plato-submode-btn is-active",
      attr: { type: "button", title: "Google Images browser" },
    });
    this.imagesGridBtnEl = imagesSubToggle.createEl("button", {
      text: "Grid",
      cls: "plato-submode-btn",
      attr: { type: "button", title: "Quick Wikimedia & Web image grid" },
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

    const setExploreToolsOpen = (open: boolean) => {
      this.exploreToolsOpen = open;
      this.exploreToolsTrayEl.style.display = open ? "flex" : "none";
      this.exploreToolsBtnEl.toggleClass("is-active", open);
    };

    const visualsRight = visualsFooter.createDiv({ cls: "plato-dock-footer-group" });
    this.autoIllustrateQuickBtnEl = visualsRight.createEl("button", {
      text: "Auto-illustrate",
      cls: "plato-footer-btn",
      attr: { type: "button", title: "Scan note for visual topics" },
    });
    this.autoIllustrateQuickBtnEl.addEventListener("click", () => {
      setExploreToolsOpen(true);
      if (this.noteGroups.length === 0) {
        void this.scanNoteVisualTopics();
      }
    });

    this.exploreToolsBtnEl = visualsRight.createEl("button", {
      cls: "plato-footer-btn",
      text: "Filters",
      attr: { type: "button", title: "Show image filters & browser tools" },
    });
    this.exploreToolsBtnEl.addEventListener("click", () => {
      setExploreToolsOpen(!this.exploreToolsOpen);
    });

    this.renderEmptyExploreState();
    this.refreshActiveNoteBadge();
    this.refreshFocusedSelection();
    this.renderTagsRow();
    this.syncPrimaryModeVisibility();
    this.syncExploreChrome();
    await this.renderThread();
  }

  async onClose(): Promise<void> {
    this.stopActiveMicStream();
    this.renderComponent.unload();
    this.webviewEl = null;
  }

  // ─── Public API for Plugin Controller ───

  openForSelection(
    rawText: string,
    targetMode: PlatoSidebarMode,
    options: { skipMobileLaunch?: boolean } = {},
  ): void {
    this.switchPrimaryMode(targetMode, false);
    if (targetMode === "explain") return;

    const fullClean = rawText.replace(/\s+/g, " ").trim();
    if (!fullClean) {
      this.isStagedAiMode = false;
      this.refreshFocusedSelection();
      this.syncExploreChrome();
      this.renderTagsRow();
      return;
    }

    if (targetMode === "ai-mode") {
      if (this.composerInputEl) this.composerInputEl.value = "";
      this.refreshFocusedSelection();
      this.submitPromptToGoogleAiMode(fullClean, !options.skipMobileLaunch);
      return;
    }

    const distilled = cleanSelectionQuery(rawText, "");
    this.isStagedAiMode = false;
    this.refreshFocusedSelection();
    if (this.searchInputEl) this.searchInputEl.value = distilled || fullClean;
    this.runExploreSearch(distilled || fullClean, undefined, !options.skipMobileLaunch);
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
    if (!this.understandToolsBtnEl) return;
    if (this.mode === "ai-mode") {
      this.understandToolsBtnEl.setText("Lenses ▾");
      return;
    }
    const selectedOpt = this.modelSelectEl?.selectedOptions?.[0];
    const rawLabel = selectedOpt?.textContent?.trim() || "Options";
    const short = rawLabel.length > 14 ? `${rawLabel.slice(0, 13)}…` : rawLabel;
    this.understandToolsBtnEl.setText(`${short} ▾`);
  }

  refreshActiveNoteBadge(): void {
    if (!this.headerEl) return;
    const noteTitle = this.callbacks.getActiveNoteTitle();
    this.headerEl.setAttribute(
      "title",
      noteTitle ? `PlatoReader · ${noteTitle}` : "PlatoReader",
    );
    this.refreshToolsState();
  }

  refreshFocusedSelection(): void {
    const focused = this.callbacks.getFocusedSelection();
    const hasFocused = Boolean(focused && focused.text.trim());
    const label =
      focused?.sectionDisplay ? `Selected (${focused.sectionDisplay})` : "Selected line";

    if (this.focusChipEl) {
      const showOnUnderstand = hasFocused && (this.mode === "ai-mode" || this.useNoteContext);
      if (!showOnUnderstand) {
        this.focusChipEl.style.display = "none";
      } else {
        this.focusChipLabelEl.setText(label);
        this.focusChipTextEl.setText(`"${focused!.text}"`);
        this.focusChipEl.style.display = "flex";
      }
      if (this.composerInputEl) {
        if (this.mode === "ai-mode") {
          this.composerInputEl.placeholder = hasFocused
            ? "Add instruction or choose a lens, then press Enter..."
            : "Ask Google AI Mode anything...";
        } else {
          this.composerInputEl.placeholder = !this.useNoteContext
            ? "Ask a general question (note context off)..."
            : hasFocused
              ? "Ask about the selected line..."
              : "Ask about the active note...";
        }
      }
    }

    if (this.exploreFocusChipEl) {
      if (!hasFocused) {
        this.exploreFocusChipEl.style.display = "none";
      } else {
        this.exploreFocusChipLabelEl.setText(label);
        this.exploreFocusChipTextEl.setText(`"${focused!.text}"`);
        this.exploreFocusChipEl.style.display = "flex";
      }
      this.syncExploreSearchPlaceholder(hasFocused);
    }
  }

  private syncExploreSearchPlaceholder(hasFocused = Boolean(this.callbacks.getFocusedSelection()?.text?.trim())): void {
    if (!this.searchInputEl) return;
    this.searchInputEl.placeholder = hasFocused
      ? "Search visuals (or tap Search for selection)..."
      : "Search diagrams, charts, or maps...";
  }

  showThreadView(): void {
    this.understandEngine = "fast";
    this.switchPrimaryMode("explain");
    if (this.showingHistory) {
      this.showingHistory = false;
      this.syncExplainVisibility();
    }
  }

  // ─── Internal Mode & Layout Sync ───

  private switchPrimaryMode(nextMode: PlatoSidebarMode, autoRunSelection = true): void {
    const prev = this.mode;
    this.mode = nextMode;
    if (nextMode === "explain") this.understandEngine = "fast";
    else if (nextMode === "ai-mode") this.understandEngine = "google";

    this.syncPrimaryModeVisibility();
    this.syncExploreChrome();
    this.syncExplainQuickBadges();
    this.refreshFocusedSelection();
    this.renderTagsRow();

    if (nextMode === "explain") return;
    if (nextMode === "tools") {
      this.refreshToolsState();
      return;
    }

    const focusedText = this.callbacks.getFocusedSelection()?.text.replace(/\s+/g, " ").trim() ?? "";
    const q = this.resolveEffectiveQuery();
    if (nextMode === "ai-mode") {
      if (prev !== "ai-mode") {
        const alreadyAiWeb = Boolean(this.webviewEl && this.webviewEl.src?.includes("udm=50"));
        if (autoRunSelection && focusedText && !alreadyAiWeb) {
          this.submitPromptToGoogleAiMode(focusedText, true);
        } else if (autoRunSelection && q && !this.isStagedAiMode && !alreadyAiWeb) {
          this.loadGoogleWebview(q, false, true);
        } else if (!alreadyAiWeb) {
          this.webviewEl = null;
          this.renderEmptyExploreState();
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
      } else if (!this.webviewEl || this.webviewEl.src?.includes("udm=50")) {
        this.webviewEl = null;
        this.renderEmptyExploreState();
      }
    }
  }

  private syncPrimaryModeVisibility(): void {
    if (!this.mainStageEl || !this.understandDockEl || !this.visualsDockEl) return;
    const isVisuals = this.mode === "images";
    const isGoogleAi = this.mode === "ai-mode";
    const isTools = this.mode === "tools";

    this.understandDockEl.style.display = !isVisuals && !isTools ? "flex" : "none";
    this.visualsDockEl.style.display = isVisuals ? "flex" : "none";
    if (this.toolsPaneEl) {
      this.toolsPaneEl.style.display = isTools ? "flex" : "none";
    }

    this.tabUnderstandBtn?.toggleClass("is-active", !isVisuals && !isTools);
    this.tabVisualsBtn?.toggleClass("is-active", isVisuals);
    this.tabToolsBtn?.toggleClass("is-active", isTools);
    this.engineFastBtnEl?.toggleClass("is-active", !isGoogleAi);
    this.engineGoogleBtnEl?.toggleClass("is-active", isGoogleAi);

    if (this.headerNewBtn) {
      this.headerNewBtn.setAttribute(
        "title",
        isTools
          ? "Clear status"
          : isVisuals
            ? "Reset visuals search"
            : isGoogleAi
              ? "Reset Google AI Mode"
              : "New explanation session",
      );
    }
    if (this.historyBtnEl) {
      this.historyBtnEl.style.display = isGoogleAi ? "none" : "inline-flex";
    }
    if (this.understandModelSectionEl) {
      this.understandModelSectionEl.style.display = isGoogleAi ? "none" : "flex";
    }
    if (this.understandNavSectionEl) {
      this.understandNavSectionEl.style.display = isGoogleAi ? "flex" : "none";
    }

    this.syncExplainVisibility();
    this.syncWebFloatBarVisibility();
  }

  private syncWebFloatBarVisibility(): void {
    if (this.webFloatBarEl) {
      const show = this.mode === "ai-mode" && !this.isStagedAiMode && Boolean(this.webviewEl);
      this.webFloatBarEl.style.display = show ? "inline-flex" : "none";
    }
    this.renderNoteChunkStepperBar();
  }

  private renderNoteChunkStepperBar(): void {
    if (!this.chunkStepperBarEl) return;
    const q = this.noteChunkQueue;
    const show = Boolean(
      q &&
        q.nextIndex < q.parts.length &&
        this.mode === "ai-mode" &&
        !this.isStagedAiMode,
    );
    if (!show || !q) {
      this.chunkStepperBarEl.style.display = "none";
      this.chunkStepperBarEl.empty();
      return;
    }

    this.chunkStepperBarEl.empty();
    const sentCount = q.nextIndex;
    const total = q.parts.length;
    const isFinalPart = sentCount === total - 1;

    this.chunkStepperBarEl.createSpan({
      cls: "plato-chunk-status",
      text: `Part ${sentCount}/${total}`,
    });

    const nextLabel = isFinalPart
      ? `Send ${total}/${total} + ${q.kind === "generate" ? "Visual 1" : "Find"}`
      : `Send Part ${sentCount + 1}/${total}`;
    const sendNextBtn = this.chunkStepperBarEl.createEl("button", {
      text: nextLabel,
      cls: "plato-chunk-btn is-primary",
      attr: {
        type: "button",
        title: isFinalPart
          ? "Send the final part and run the visual instruction"
          : "Send the next part of your note into this Google AI chat",
      },
    });
    sendNextBtn.addEventListener("click", () => {
      void this.advanceNoteChunkQueue(false, sendNextBtn);
    });

    const runNowBtn = this.chunkStepperBarEl.createEl("button", {
      text: q.kind === "generate" ? "Generate Visual 1" : "Find Visuals",
      cls: "plato-chunk-btn",
      attr: {
        type: "button",
        title: `Stop sending remaining parts and run now using Parts 1–${sentCount}`,
      },
    });
    runNowBtn.addEventListener("click", () => {
      void this.advanceNoteChunkQueue(true, runNowBtn);
    });

    const closeBtn = this.chunkStepperBarEl.createEl("button", {
      text: "×",
      cls: "plato-chunk-close",
      attr: { type: "button", title: "Dismiss note-part sender", "aria-label": "Dismiss" },
    });
    closeBtn.addEventListener("click", () => {
      this.noteChunkQueue = null;
      this.renderNoteChunkStepperBar();
    });

    this.chunkStepperBarEl.style.display = "inline-flex";
  }

  private async advanceNoteChunkQueue(
    earlyTrigger: boolean,
    btn?: HTMLButtonElement,
  ): Promise<void> {
    const q = this.noteChunkQueue;
    if (!q || q.nextIndex >= q.parts.length) {
      this.noteChunkQueue = null;
      this.renderNoteChunkStepperBar();
      return;
    }

    if (btn) btn.disabled = true;
    try {
      const partIdx = q.nextIndex;
      const total = q.parts.length;
      const prompt = earlyTrigger
        ? buildNoteChunkMessage({
            kind: q.kind,
            noteTitle: q.noteTitle,
            partIndex: partIdx,
            totalParts: total,
            instruction: q.instruction,
            earlyTrigger: true,
          })
        : buildNoteChunkMessage({
            kind: q.kind,
            noteTitle: q.noteTitle,
            partIndex: partIdx,
            totalParts: total,
            chunkText: q.parts[partIdx],
            instruction: q.instruction,
          });

      let sentInWebview = false;
      if (Platform.isDesktopApp && this.webviewEl?.executeJavaScript) {
        sentInWebview = await this.submitFollowUpInOpenWebview(prompt);
      }
      if (!sentInWebview) {
        await navigator.clipboard?.writeText(prompt);
        new Notice(
          earlyTrigger
            ? `Copied ${q.kind === "generate" ? "Generate Visual 1" : "Find Visuals"} prompt — paste into Google AI Mode.`
            : `Copied Part ${partIdx + 1}/${total} — paste into Google AI Mode.`,
          4500,
        );
      } else {
        new Notice(
          earlyTrigger
            ? `Sent ${q.kind === "generate" ? "Generate Visual 1" : "Find Visuals"} using Parts 1–${partIdx}.`
            : partIdx + 1 === total
              ? `Sent Final Part ${total}/${total} + ${q.kind === "generate" ? "Visual 1" : "Find Visuals"} prompt.`
              : `Sent Part ${partIdx + 1}/${total} — wait for reply, then click Send Part ${partIdx + 2}/${total}.`,
        );
      }

      if (earlyTrigger || partIdx + 1 >= total) {
        this.noteChunkQueue = null;
      } else {
        q.nextIndex = partIdx + 1;
      }
      this.renderNoteChunkStepperBar();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  private syncExploreChrome(): void {
    if (!this.mainStageEl) return;
    const isVisuals = this.mode === "images";
    const isAiMode = this.mode === "ai-mode";
    const showingWeb = isAiMode || (isVisuals && this.imagesViewMode === "web");

    this.syncExploreSearchPlaceholder();
    if (this.navTrayRowEl) {
      this.navTrayRowEl.style.display = isVisuals && this.imagesViewMode === "web" ? "flex" : "none";
    }
    if (this.exploreToolsBtnEl) {
      this.exploreToolsBtnEl.setText("Filters ▾");
    }
    this.imagesWebBtnEl?.toggleClass("is-active", this.imagesViewMode === "web");
    this.imagesGridBtnEl?.toggleClass("is-active", this.imagesViewMode === "grid");

    if (this.noteVisualsDrawerEl) {
      this.noteVisualsDrawerEl.style.display = isVisuals ? "flex" : "none";
    }

    this.googleWebPaneEl.style.display = showingWeb ? "flex" : "none";
    this.gridPaneEl.style.display = isVisuals && this.imagesViewMode === "grid" ? "flex" : "none";
    if (this.toolsPaneEl) {
      this.toolsPaneEl.style.display = this.mode === "tools" ? "flex" : "none";
    }
    this.syncWebFloatBarVisibility();
  }

  private syncExplainVisibility(): void {
    if (!this.threadContainerEl || !this.historyContainerEl || !this.historyBtnEl) return;
    if (this.mode !== "explain") {
      this.threadContainerEl.style.display = "none";
      this.historyContainerEl.style.display = "none";
      return;
    }
    this.threadContainerEl.style.display = this.showingHistory ? "none" : "flex";
    this.historyContainerEl.style.display = this.showingHistory ? "flex" : "none";
    this.historyBtnEl.toggleClass("is-active", this.showingHistory);
  }

  // ─── Explore Search / Staged Queries / Tags ───

  private resolveEffectiveQuery(): string {
    const typed =
      this.mode === "ai-mode"
        ? (this.composerInputEl?.value.trim() ?? "")
        : (this.searchInputEl?.value.trim() ?? "");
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

  private runExploreSearch(
    query: string,
    group?: SidebarQueryGroup,
    autoLaunchMobile = true,
  ): void {
    const clean = query.trim();
    if (!clean) return;
    this.isStagedAiMode = false;
    this.activeGroup = group ?? this.activeGroup;
    this.currentQuery = clean;
    this.renderTagsRow();

    if (this.mode === "ai-mode" || this.imagesViewMode === "web") {
      this.loadGoogleWebview(clean, false, autoLaunchMobile);
    } else {
      void this.loadQuickGrid(clean, group);
    }
  }

  private renderTagsRow(): void {
    const settings = this.callbacks.getSettings();

    // Always render Understand prompt lenses in Understand's menu
    if (this.understandLensesRowEl) {
      this.understandLensesRowEl.empty();
      const typed = this.composerInputEl ? this.composerInputEl.value.trim() : "";

      const noteActionSpecs: Array<{ kind: "find" | "generate"; text: string; title: string }> = [
        {
          kind: "find",
          text: "Find Visuals for Note",
          title: "Send your entire note to Google AI Mode to find helpful diagrams, charts & visuals",
        },
        {
          kind: "generate",
          text: "Generate Visuals for Note",
          title: "Send your entire note to Google AI Mode to generate hand-drawn study visuals section by section",
        },
      ];
      for (const spec of noteActionSpecs) {
        const noteBtn = this.understandLensesRowEl.createEl("button", {
          text: spec.text,
          cls: "plato-chip-btn is-note-images-chip",
          attr: { type: "button", title: spec.title },
        });
        noteBtn.addEventListener("click", () => {
          void this.triggerNoteAiVisualPrompt(spec.kind, noteBtn);
        });
      }

      const promptTags = settings.visualAiModePromptTags ?? [];
      for (const item of promptTags) {
        const active = hasQueryFragment(typed, item.prompt);
        const btn = this.understandLensesRowEl.createEl("button", {
          text: item.label,
          cls: `plato-chip-btn${active ? " is-active" : ""}`,
          attr: { type: "button", title: item.prompt },
        });
        btn.addEventListener("click", () => {
          const { next } = toggleQueryFragment(this.composerInputEl.value, item.prompt);
          this.composerInputEl.value = next;
          if (this.mode === "ai-mode") {
            const full = this.resolveEffectiveQuery();
            if (full) this.runExploreSearch(full);
            else this.renderTagsRow();
          } else if (next.trim()) {
            this.submitComposer();
          } else {
            this.renderTagsRow();
          }
        });
      }

      const editLensesBtn = this.understandLensesRowEl.createEl("button", {
        text: "Edit",
        cls: "plato-chip-btn is-edit",
        attr: { type: "button", title: "Edit prompt lenses" },
      });
      editLensesBtn.addEventListener("click", () => {
        new QuickTagEditorModal({
          app: this.app,
          title: "Edit Prompt Lenses",
          placeholder: "ELI5: explain simply like I am 5\nExamples: give concrete examples",
          initialTags: promptTags.map((t) => `${t.label}: ${t.prompt}`),
          onSave: async (lines) => {
            await this.callbacks.onSaveAiModeTags(parseAiModeTagLines(lines));
            this.renderTagsRow();
          },
        }).open();
      });
    }

    // Visuals filter tags
    if (!this.tagsRowEl) return;
    this.tagsRowEl.empty();
    const visualTyped = this.searchInputEl ? this.searchInputEl.value.trim() : "";
    const imageTags = settings.visualQuickSearchTags ?? [];
    const currentForActiveCheck = visualTyped || this.resolveEffectiveQuery();
    for (const tag of imageTags) {
      const active = hasQueryFragment(currentForActiveCheck, tag);
      const btn = this.tagsRowEl.createEl("button", {
        text: tag,
        cls: `plato-chip-btn${active ? " is-active" : ""}`,
        attr: { type: "button", title: active ? `Remove "${tag}"` : `Add "${tag}"` },
      });
      btn.addEventListener("click", () => {
        const base = visualTyped || this.resolveEffectiveQuery();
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

  private submitPromptToGoogleAiMode(
    prompt: string,
    autoLaunchMobile = true,
    overrideBaseUrl?: string,
  ): void {
    const clean = prompt.trim();
    if (!clean) return;
    this.isStagedAiMode = false;
    this.currentQuery = clean;

    if (overrideBaseUrl) {
      if (!Platform.isDesktopApp) {
        this.pendingComposerPrompt = null;
        void navigator.clipboard?.writeText(clean).catch(() => undefined);
        new Notice("Full note prompt copied — paste it into Gemini!", 5000);
        this.loadGoogleWebview("", true, autoLaunchMobile, overrideBaseUrl);
        return;
      }
      this.pendingComposerPrompt = clean;
      this.loadGoogleWebview("", true, autoLaunchMobile, overrideBaseUrl);
      return;
    }

    if (!Platform.isDesktopApp || clean.length <= 2400) {
      this.pendingComposerPrompt = null;
      this.loadGoogleWebview(
        clean.length > 2400 ? clean.slice(0, 2400) : clean,
        false,
        autoLaunchMobile,
      );
      return;
    }

    // Long prompt (e.g. entire Markdown note): open Google AI Mode base page and submit via DOM
    this.pendingComposerPrompt = clean;
    this.loadGoogleWebview("", true, autoLaunchMobile);
  }

  private buildWebviewComposerScript(prompt: string, maxAttempts: number): string {
    const encodedPrompt = JSON.stringify(prompt);
    return `(() => new Promise((resolve) => {
      const promptText = ${encodedPrompt};
      let attempts = 0;
      const pickVisibleComposer = () => {
        const candidates = Array.from(
          document.querySelectorAll(
            'rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"], [aria-label*="Enter a prompt" i], [aria-label*="Ask Gemini" i], textarea[name="q"], textarea[aria-label*="Ask" i], textarea[aria-label*="follow" i], textarea, [contenteditable="true"][role="textbox"], div[contenteditable="true"]'
          )
        ).filter((el) => {
          const cs = window.getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width >= 80 && r.height >= 16;
        });
        if (candidates.length === 0) return null;
        // Prefer bottom-most follow-up composer ("Ask anything" / "Enter a prompt") over top search bar
        candidates.sort((a, b) => {
          const aLbl = ((a.getAttribute("aria-label") || "") + " " + (a.getAttribute("placeholder") || "")).toLowerCase();
          const bLbl = ((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("placeholder") || "")).toLowerCase();
          const aFollow = /enter a prompt|gemini|ask|follow|anything|message/.test(aLbl) ? 1 : 0;
          const bFollow = /enter a prompt|gemini|ask|follow|anything|message/.test(bLbl) ? 1 : 0;
          if (aFollow !== bFollow) return bFollow - aFollow;
          return b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom;
        });
        return candidates[0];
      };

      const findSendBtn = (input) => {
        const btnSel = 'button.send-button, button[aria-label*="Send message" i], button[aria-label*="Send" i], button[mattooltip*="Send" i], button[aria-label*="Ask" i], button[aria-label*="Submit" i], button[aria-label*="Search" i], button[type="submit"]';
        const scope = input.closest("form, rich-textarea, .input-area, .text-input-field") || input.parentElement?.parentElement?.parentElement || document;
        const localBtns = Array.from(scope.querySelectorAll(btnSel)).filter((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true" && b.getBoundingClientRect().width > 0);
        if (localBtns.length > 0) return localBtns[localBtns.length - 1];
        const allBtns = Array.from(document.querySelectorAll(btnSel)).filter((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true" && b.getBoundingClientRect().width > 0);
        allBtns.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
        return allBtns[0] || null;
      };

      const timer = window.setInterval(() => {
        attempts++;
        const input = pickVisibleComposer();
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
            try {
              input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptText }));
            } catch {
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
            input.dispatchEvent(new Event("change", { bubbles: true }));
          }

          window.setTimeout(() => {
            const sendBtn = findSendBtn(input);
            if (sendBtn && !sendBtn.disabled) {
              sendBtn.click();
            } else {
              input.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true })
              );
            }
            resolve(true);
          }, 180);
          return;
        }
        if (attempts >= ${maxAttempts}) {
          window.clearInterval(timer);
          resolve(false);
        }
      }, 220);
    }))()`;
  }

  private async trySubmitPendingComposerPrompt(): Promise<void> {
    const prompt = this.pendingComposerPrompt;
    if (!prompt || this.mode !== "ai-mode" || !this.webviewEl?.executeJavaScript) return;
    this.pendingComposerPrompt = null;

    try {
      await this.webviewEl.executeJavaScript(this.buildWebviewComposerScript(prompt, 28), true);
    } catch {
      // Fall back silently if webview navigated mid-execution
    }
  }

  private async submitFollowUpInOpenWebview(prompt: string): Promise<boolean> {
    if (!this.webviewEl?.executeJavaScript) return false;
    try {
      const ok = await this.webviewEl.executeJavaScript(
        this.buildWebviewComposerScript(prompt, 3),
        true,
      );
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  private stopActiveMicStream(): void {
    try {
      if (this.activeRecorder && this.activeRecorder.state !== "inactive") {
        this.activeRecorder.stop();
      }
    } catch {
      // Ignore already stopped recorder
    }
    this.activeMicStream?.getTracks().forEach((t) => t.stop());
    this.activeRecorder = null;
    this.activeMicStream = null;
    this.recordingTarget = null;
    this.recordedChunks = [];
    this.explainMicBtnEl?.removeClass("is-recording");
    this.searchMicBtnEl?.removeClass("is-recording");
  }

  private async toggleVoiceRecording(target: "explain" | "explore"): Promise<void> {
    const activeBtn = target === "explain" ? this.explainMicBtnEl : this.searchMicBtnEl;
    const inputEl = target === "explain" ? this.composerInputEl : this.searchInputEl;

    // Clicking while already recording stops and transcribes
    if (this.activeRecorder && this.recordingTarget === target) {
      this.activeRecorder.stop();
      return;
    }

    // Stop any recording on the other pane first
    if (this.activeRecorder) {
      this.stopActiveMicStream();
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      new Notice("Microphone recording is unavailable in this environment.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
      const mimeType =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      this.activeMicStream = stream;
      this.activeRecorder = recorder;
      this.recordingTarget = target;
      this.recordedChunks = [];

      const origPlaceholder = inputEl.placeholder;
      inputEl.placeholder = "Listening… tap mic again to stop";
      activeBtn.addClass("is-recording");

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.recordedChunks.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const chunks = [...this.recordedChunks];
        const actualMime = recorder.mimeType || mimeType || "audio/webm";
        stream.getTracks().forEach((t) => t.stop());
        this.activeRecorder = null;
        this.activeMicStream = null;
        this.recordingTarget = null;
        this.recordedChunks = [];
        activeBtn.removeClass("is-recording");

        if (chunks.length === 0) {
          inputEl.placeholder = origPlaceholder;
          return;
        }

        const blob = new Blob(chunks, { type: actualMime });
        if (blob.size < 400) {
          inputEl.placeholder = origPlaceholder;
          new Notice("Recording too short — hold or speak a bit longer.");
          return;
        }

        inputEl.placeholder = "Transcribing…";
        activeBtn.disabled = true;
        try {
          const buf = await blob.arrayBuffer();
          const transcript = (await this.callbacks.onTranscribeAudio(buf, actualMime)).trim();
          inputEl.placeholder = origPlaceholder;
          if (!transcript) {
            new Notice("Could not hear clear speech.");
            return;
          }
          inputEl.value = transcript;
          if (target === "explain") {
            this.submitComposer();
          } else {
            this.activeGroup = null;
            const queryToRun = this.resolveEffectiveQuery() || transcript;
            if (this.mode === "ai-mode") {
              this.submitPromptToGoogleAiMode(queryToRun);
            } else {
              this.runExploreSearch(queryToRun);
            }
          }
        } catch (err) {
          inputEl.placeholder = origPlaceholder;
          const msg = err instanceof Error ? err.message : String(err);
          new Notice(msg, 5000);
        } finally {
          activeBtn.disabled = false;
        }
      };

      recorder.start(250);
    } catch (err) {
      this.stopActiveMicStream();
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Microphone permission needed: ${msg}`, 5000);
    }
  }

  private loadGoogleWebview(
    query: string,
    forceBaseAiUrl = false,
    autoLaunchMobile = false,
    overrideBaseUrl?: string,
  ): void {
    const targetUrl =
      overrideBaseUrl ||
      (this.mode === "ai-mode"
        ? forceBaseAiUrl
          ? buildGoogleAiModeUrl("")
          : buildGoogleAiModeUrl(query)
        : buildGoogleImagesUrl(query));

    if (!Platform.isDesktopApp) {
      if (autoLaunchMobile && (query.trim() || overrideBaseUrl)) {
        this.openExternalUrlViaLinkOrWindow(targetUrl);
      }
      this.renderMobileGoogleFallback(targetUrl, overrideBaseUrl ? "" : query);
      return;
    }

    if (!this.webviewEl || !this.googleWebPaneEl.contains(this.webviewEl)) {
      this.googleWebPaneEl.empty();
      this.webviewFailed = false;
      const wv = document.createElement("webview") as ElectronWebviewElement;
      wv.className = "vni-sidebar-webview";
      wv.setAttribute("allowpopups", "");
      wv.setAttribute("allow", "microphone *");
      wv.setAttribute("partition", "persist:vni-google");
      wv.src = targetUrl;

      wv.addEventListener("permissionrequest", (evt: Event & { permission?: string; request?: { allow?: () => void } }) => {
        if (evt.permission === "media" || evt.permission === "microphone" || evt.permission === "audioCapture") {
          evt.request?.allow?.();
        }
      });

      wv.addEventListener("did-finish-load", () => {
        if (this.mode === "ai-mode") {
          void this.trySubmitPendingComposerPrompt();
          void this.injectAiModeNoteButtons();
        }
        this.syncWebFloatBarVisibility();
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
          const finalSlides: AiModeCarouselImageResolved[] = [];
          const seenKeys = new Set<string>();

          const pushSlide = (slide: AiModeCarouselImageResolved): void => {
            const key = slide.url.split("#")[0].trim();
            if (!key || key.startsWith("data:") || seenKeys.has(key)) return;
            seenKeys.add(key);
            finalSlides.push(slide);
          };

          const probed = await this.runWithConcurrency(rawItems, 4, async (img) => {
            const best = await this.resolveBestHdImageUrl(img);
            return { img, best };
          });

          // Keep strictly the exact Google AI Mode carousel images resolved above (never swap with DuckDuckGo/Bing)
          for (const { img, best } of probed) {
            const thumb = img.thumbUrl && !img.thumbUrl.startsWith("data:") ? img.thumbUrl : "";
            const chosenUrl =
              (best && !best.startsWith("data:") ? best : "") ||
              (img.imageUrl && !img.imageUrl.startsWith("data:") ? img.imageUrl : "") ||
              thumb;
            if (!chosenUrl) continue;
            const title = (img.title || sec.sectionTitle || "").trim();
            pushSlide({
              url: chosenUrl,
              thumbUrl: thumb || chosenUrl,
              sourcePageUrl: img.sourcePageUrl || "",
              title: title || sec.sectionTitle,
            });
          }

          return {
            sectionTitle: sec.sectionTitle,
            summary: sec.summary,
            images: finalSlides.slice(0, 8),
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
        const mainRoot = document.querySelector('[role="main"]') || document.querySelector('#search') || document.body;
        const barAnchors = Array.from(mainRoot.querySelectorAll('button[aria-label*="Good response" i], button[aria-label*="Thumbs up" i], [role="button"][aria-label*="Good response" i]'));
        let turnRoot = null;
        if (barAnchors.length > 0) {
          let cur = barAnchors[barAnchors.length - 1];
          let best = cur.parentElement || cur;
          while (cur && cur !== mainRoot && cur !== document.body) {
            if (cur.querySelectorAll('button[aria-label*="Good response" i], button[aria-label*="Thumbs up" i], [role="button"][aria-label*="Good response" i]').length === 1) {
              best = cur;
              cur = cur.parentElement;
            } else {
              break;
            }
          }
          turnRoot = best;
        }
        const root =
          turnRoot ||
          document.querySelector('[data-container-id="ai-overview"]') ||
          mainRoot;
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

        async function toSessionDataUrl(img, candidateUrl) {
          const url = candidateUrl || img.currentSrc || img.src || "";
          if (!url || url.startsWith("data:")) return url;
          try {
            const resp = await fetch(url, { credentials: "include" });
            if (resp.ok) {
              const blob = await resp.blob();
              if (blob && blob.size > 64) {
                return await new Promise((res) => {
                  const fr = new FileReader();
                  fr.onloadend = () => res(typeof fr.result === "string" ? fr.result : "");
                  fr.onerror = () => res("");
                  fr.readAsDataURL(blob);
                });
              }
            }
          } catch {}
          try {
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              const canvas = document.createElement("canvas");
              canvas.width = img.naturalWidth;
              canvas.height = img.naturalHeight;
              const ctx2d = canvas.getContext("2d");
              if (ctx2d) {
                ctx2d.drawImage(img, 0, 0);
                return canvas.toDataURL("image/jpeg", 0.94);
              }
            }
          } catch {}
          return "";
        }

        async function trigger(channel, btn, origLabel, doneLabel) {
          if (!activeImg) return;
          const imgSnapshot = activeImg;
          const info = resolveImgHdInfo(imgSnapshot);
          const candidate = info.imageUrl || info.thumbUrl || "";
          const needsSessionCapture =
            channel === "__VNI_INSERT_HD__:" &&
            (candidate.startsWith("blob:") ||
              (/gemini\\.google\\.com/i.test(location.hostname) && !candidate.startsWith("data:")));
          if (needsSessionCapture) {
            btn.textContent = "Saving...";
            const captured = await toSessionDataUrl(imgSnapshot, candidate);
            if (captured && captured.startsWith("data:image/")) {
              info.imageUrl = captured;
              info.thumbUrl = "";
            }
          }
          console.log(channel + JSON.stringify(info));
          btn.textContent = doneLabel;
          window.setTimeout(() => { btn.textContent = origLabel; }, 1400);
        }

        copyBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          void trigger("__VNI_COPY_HD__:", copyBtn, "HD URL", "✓ Copied");
        });

        insertBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          void trigger("__VNI_INSERT_HD__:", insertBtn, "+ Insert", "✓ Added");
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

        const MAIN_SEL = '[role="main"], main, #search, body';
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

  private canUseWebViewerLeaf(): boolean {
    return Platform.isDesktopApp && hasRegisteredWebViewer(this.app);
  }

  private openExternalUrlViaLinkOrWindow(url: string): void {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  private async openUrlInWebViewerOrBrowser(
    url: string,
    placement: "tab" | "split" = "tab",
  ): Promise<void> {
    if (!this.canUseWebViewerLeaf()) {
      this.openExternalUrlViaLinkOrWindow(url);
      return;
    }

    let leaf: WorkspaceLeaf | null = null;
    let createdNew = false;
    try {
      const existing =
        placement === "tab" &&
        this.mobileWebLeaf &&
        Boolean((this.mobileWebLeaf as unknown as { parent?: unknown }).parent) &&
        this.mobileWebLeaf.view?.getViewType?.() === "webviewer"
          ? this.mobileWebLeaf
          : null;

      if (existing) {
        leaf = existing;
      } else {
        leaf = this.app.workspace.getLeaf(placement);
        createdNew = true;
      }

      await leaf.setViewState({
        type: "webviewer",
        state: { url, navigate: true },
        active: true,
      });

      const hasEmptyError = Boolean(leaf.view?.containerEl?.querySelector?.(".empty-state"));
      if (leaf.view?.getViewType?.() !== "webviewer" || hasEmptyError) {
        if (createdNew) leaf.detach();
        this.mobileWebLeaf = null;
        this.openExternalUrlViaLinkOrWindow(url);
        return;
      }

      this.mobileWebLeaf = leaf;
      this.app.workspace.revealLeaf(leaf);
    } catch {
      if (leaf && createdNew) {
        try {
          leaf.detach();
        } catch {
          // Ignore cleanup errors
        }
      }
      this.openExternalUrlViaLinkOrWindow(url);
    }
  }

  private renderMobileGoogleFallback(url: string, query: string): void {
    this.googleWebPaneEl.empty();
    const box = this.googleWebPaneEl.createDiv({ cls: "plato-sidebar-empty" });
    const webViewerLeafAvailable = this.canUseWebViewerLeaf();
    const cleanQuery = query.trim();
    const shortQuery =
      cleanQuery.length > 40 ? `${cleanQuery.slice(0, 37).trim()}...` : cleanQuery;

    box.createEl("div", {
      cls: "plato-sidebar-empty-title",
      text: this.mode === "ai-mode" ? "Google AI Mode" : "Google Images",
    });

    box.createEl("div", {
      cls: "plato-sidebar-empty-desc",
      text: webViewerLeafAvailable
        ? "Open Google inside an Obsidian tab or split pane next to your notes (Google blocks embedding inside custom plugin panes directly)."
        : "iPadOS/Android blocks embedding google.com inside custom plugin panes. Tap below to open directly.",
    });

    const actions = box.createDiv({ cls: "plato-mobile-web-actions" });

    if (webViewerLeafAvailable) {
      const openBtn = actions.createEl("button", {
        text: shortQuery ? `Open "${shortQuery}" in Web Viewer` : "Open in Web Viewer",
        cls: "mod-cta",
        attr: { type: "button" },
      });
      openBtn.addEventListener("click", () => {
        void this.openUrlInWebViewerOrBrowser(url, "tab");
      });

      const splitBtn = actions.createEl("button", {
        text: "Open Side-by-Side",
        cls: "plato-action-btn",
        attr: { type: "button" },
      });
      splitBtn.addEventListener("click", () => {
        void this.openUrlInWebViewerOrBrowser(url, "split");
      });
    } else {
      const openBtn = actions.createEl("button", {
        text: shortQuery ? `Open "${shortQuery}" in Browser` : "Open in Browser",
        cls: "mod-cta",
        attr: { type: "button" },
      });
      openBtn.addEventListener("click", () => {
        this.openExternalUrlViaLinkOrWindow(url);
      });
    }

    if (this.mode === "images") {
      const gridBtn = actions.createEl("button", {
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
    const cleanQuery = query.trim();
    const shortQuery =
      cleanQuery.length > 40 ? `${cleanQuery.slice(0, 37).trim()}...` : cleanQuery;
    box.createEl("div", {
      cls: "plato-sidebar-empty-desc",
      text: "Could not load Google webview directly in this window.",
    });
    const actions = box.createDiv({ cls: "plato-mobile-web-actions" });
    const openBtn = actions.createEl("button", {
      text: this.canUseWebViewerLeaf()
        ? `Open "${shortQuery || "Google"}" in Web Viewer`
        : `Open "${shortQuery || "Google"}" in Browser`,
      cls: "mod-cta",
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => {
      void this.openUrlInWebViewerOrBrowser(url, "tab");
    });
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
    this.syncWebFloatBarVisibility();
    this.googleWebPaneEl.empty();
    const box = this.googleWebPaneEl.createDiv({ cls: "plato-sidebar-empty" });
    box.createDiv({
      cls: "plato-sidebar-empty-title",
      text: this.mode === "ai-mode" ? "Google AI Mode" : "Visual Search",
    });
    box.createDiv({
      cls: "plato-sidebar-empty-desc",
      text:
        this.mode === "ai-mode"
          ? "Type or speak a question below, or open Options for prompt lenses."
          : "Highlight text or search below for diagrams, or click Auto-illustrate.",
    });

    if (this.mode === "images") {
      const emptyActions = box.createDiv({ cls: "plato-nv-empty-actions" });
      const emptyButtons: Array<{ kind: "find" | "generate"; text: string; title: string }> = [
        {
          kind: "find",
          text: "Find Visuals for Note",
          title: "Ask Google AI Mode to find section diagrams & charts for the active note",
        },
        {
          kind: "generate",
          text: "Generate Visuals for Note",
          title: "Ask Google AI Mode to grasp the note, recommend how many visuals you need, and draw an exam-friendly Visual 1 (reply 'next' for more)",
        },
      ];
      for (const spec of emptyButtons) {
        const actionBtn = emptyActions.createEl("button", {
          text: spec.text,
          cls: "plato-chip-btn is-note-images-chip",
          attr: { type: "button", title: spec.title },
        });
        actionBtn.addEventListener("click", () => {
          void this.triggerNoteAiVisualPrompt(spec.kind, actionBtn);
        });
      }
    }

    this.gridPaneEl.empty();
    this.gridPaneEl.createDiv({
      cls: "plato-sidebar-empty-desc",
      text: "Search below or click Auto-illustrate to find Wikimedia and web diagrams.",
    });
  }

  // ─── Tools Tab: Autoformat & Mermaid Mind Maps ───

  private buildToolsPane(): void {
    this.toolsPaneEl.empty();

    this.toolsNoteBadgeEl = this.toolsPaneEl.createDiv({ cls: "plato-tools-note-pill" });

    // Card 1: Autoformat Note
    const formatCard = this.toolsPaneEl.createDiv({ cls: "plato-tools-card" });
    const formatHead = formatCard.createDiv({ cls: "plato-tools-card-head" });
    const formatTitleWrap = formatHead.createDiv({ cls: "plato-tools-card-title" });
    const formatIcon = formatTitleWrap.createSpan({ cls: "plato-tools-card-icon" });
    setIcon(formatIcon, "align-left");
    formatTitleWrap.createSpan({ text: "Autoformat Note" });
    const formatPromptBtn = formatHead.createEl("button", {
      cls: "plato-tools-link-btn",
      text: "Prompt",
      attr: { type: "button", title: "Edit Autoformat prompt in Settings" },
    });
    formatPromptBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings("visuals");
    });

    formatCard.createEl("p", {
      cls: "plato-tools-card-desc",
      text: "Clean up pasted or unformatted text into clear Markdown headings, lists & bold terms without removing any content or embeds.",
    });

    const formatBtns = formatCard.createDiv({ cls: "plato-tools-card-actions" });
    const autoformatBtn = formatBtns.createEl("button", {
      cls: "plato-action-btn is-primary",
      attr: { type: "button" },
    });
    const autoformatIcon = autoformatBtn.createSpan({ cls: "plato-tools-btn-icon" });
    setIcon(autoformatIcon, "wand-2");
    const autoformatLabel = autoformatBtn.createSpan({ text: "Autoformat Note" });

    this.toolsUndoBtnEl = formatBtns.createEl("button", {
      cls: "plato-action-btn",
      text: "Undo Format",
      attr: { type: "button", title: "Restore note text from before the last autoformat" },
    });

    this.toolsFormatStatusEl = formatCard.createDiv({ cls: "plato-tools-status" });

    autoformatBtn.addEventListener("click", async () => {
      autoformatBtn.disabled = true;
      autoformatLabel.setText("Formatting...");
      this.toolsFormatStatusEl.removeClass("is-error", "is-ok");
      this.toolsFormatStatusEl.setText("Reading active note...");
      try {
        const res = await this.callbacks.onAutoformatActiveNote((status) => {
          this.toolsFormatStatusEl.setText(status);
        });
        const pct = Math.round(res.wordRatio * 100);
        this.toolsFormatStatusEl.addClass("is-ok");
        this.toolsFormatStatusEl.setText(
          `Formatted "${res.noteTitle}" (${pct}% words retained · Ctrl/Cmd+Z or Undo works).`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.toolsFormatStatusEl.addClass("is-error");
        this.toolsFormatStatusEl.setText(msg);
      } finally {
        autoformatBtn.disabled = false;
        autoformatLabel.setText("Autoformat Note");
        this.refreshToolsState();
      }
    });

    this.toolsUndoBtnEl.addEventListener("click", async () => {
      const ok = await this.callbacks.onUndoLastAutoformat();
      if (ok) {
        this.toolsFormatStatusEl.removeClass("is-error");
        this.toolsFormatStatusEl.addClass("is-ok");
        this.toolsFormatStatusEl.setText("Restored note text before last format.");
      }
      this.refreshToolsState();
    });

    // Card 2: Colorful Mermaid Mind Map / Flowchart
    const mapCard = this.toolsPaneEl.createDiv({ cls: "plato-tools-card" });
    const mapHead = mapCard.createDiv({ cls: "plato-tools-card-head" });
    const mapTitleWrap = mapHead.createDiv({ cls: "plato-tools-card-title" });
    const mapIcon = mapTitleWrap.createSpan({ cls: "plato-tools-card-icon" });
    setIcon(mapIcon, "git-fork");
    mapTitleWrap.createSpan({ text: "Mermaid Mind Map" });
    const mapPromptBtn = mapHead.createEl("button", {
      cls: "plato-tools-link-btn",
      text: "Prompt",
      attr: { type: "button", title: "Edit Mind Map / Flowchart prompt in Settings" },
    });
    mapPromptBtn.addEventListener("click", () => {
      this.callbacks.onOpenSettings("visuals");
    });

    mapCard.createEl("p", {
      cls: "plato-tools-card-desc",
      text: "Build a colorful, exam-replicable conceptual flowchart showing key arguments, thinkers & links, inserted right at the top of your note.",
    });

    const mapBtns = mapCard.createDiv({ cls: "plato-tools-card-actions" });
    const wholeMapBtn = mapBtns.createEl("button", {
      cls: "plato-action-btn is-primary",
      attr: { type: "button" },
    });
    const wholeMapIcon = wholeMapBtn.createSpan({ cls: "plato-tools-btn-icon" });
    setIcon(wholeMapIcon, "network");
    const wholeMapLabel = wholeMapBtn.createSpan({ text: "Insert Mind Map at Top" });

    const topicMapBtn = mapBtns.createEl("button", {
      cls: "plato-action-btn",
      text: "Flowchart Selection",
      attr: { type: "button", title: "Select a heading or passage in your note first" },
    });

    this.toolsMapStatusEl = mapCard.createDiv({ cls: "plato-tools-status" });
    this.toolsMapPreviewEl = mapCard.createDiv({ cls: "plato-tools-mermaid-preview" });
    this.toolsMapPreviewEl.style.display = "none";

    const renderMapPreview = async (mermaidMd: string) => {
      this.lastGeneratedMermaidMd = mermaidMd;
      this.toolsMapPreviewEl.empty();
      if (!mermaidMd) {
        this.toolsMapPreviewEl.style.display = "none";
        return;
      }
      this.toolsMapPreviewEl.style.display = "block";
      await MarkdownRenderer.render(
        this.app,
        mermaidMd,
        this.toolsMapPreviewEl,
        "",
        this.renderComponent,
      );
    };

    wholeMapBtn.addEventListener("click", async () => {
      wholeMapBtn.disabled = true;
      wholeMapLabel.setText("Generating...");
      this.toolsMapStatusEl.removeClass("is-error", "is-ok");
      this.toolsMapStatusEl.setText("Synthesizing whole-note conceptual Mind Map...");
      try {
        const res = await this.callbacks.onGenerateWholeNoteFlowchart();
        this.toolsMapStatusEl.addClass("is-ok");
        this.toolsMapStatusEl.setText(`Inserted Mind Map at top of "${res.noteTitle}".`);
        await renderMapPreview(res.mermaidMarkdown);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.toolsMapStatusEl.addClass("is-error");
        this.toolsMapStatusEl.setText(msg);
      } finally {
        wholeMapBtn.disabled = false;
        wholeMapLabel.setText("Insert Mind Map at Top");
      }
    });

    topicMapBtn.addEventListener("click", async () => {
      topicMapBtn.disabled = true;
      topicMapBtn.setText("Generating...");
      this.toolsMapStatusEl.removeClass("is-error", "is-ok");
      this.toolsMapStatusEl.setText("Generating topic flowchart for selection...");
      try {
        const res = await this.callbacks.onGenerateSelectionFlowchart();
        this.toolsMapStatusEl.addClass("is-ok");
        this.toolsMapStatusEl.setText(`Inserted flowchart for "${res.topicTitle}" into "${res.noteTitle}".`);
        await renderMapPreview(res.mermaidMarkdown);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.toolsMapStatusEl.addClass("is-error");
        this.toolsMapStatusEl.setText(msg);
      } finally {
        topicMapBtn.disabled = false;
        topicMapBtn.setText("Flowchart Selection");
      }
    });

    this.refreshToolsState();
  }

  refreshToolsState(): void {
    if (!this.toolsPaneEl) return;
    const title = this.callbacks.getActiveNoteTitle();
    if (this.toolsNoteBadgeEl) {
      this.toolsNoteBadgeEl.setText(title ? `Active note: ${title}` : "Open a Markdown note to use Tools");
    }
    if (this.toolsUndoBtnEl) {
      const canUndo = this.callbacks.canUndoAutoformat();
      this.toolsUndoBtnEl.disabled = !canUndo;
      this.toolsUndoBtnEl.style.display = canUndo ? "inline-flex" : "none";
    }
    if (this.lastGeneratedMermaidMd && this.toolsMapPreviewEl && this.toolsMapPreviewEl.childElementCount === 0) {
      this.toolsMapPreviewEl.style.display = "block";
    }
  }

  private async triggerNoteAiVisualPrompt(
    kind: "find" | "generate",
    btn?: HTMLButtonElement,
  ): Promise<void> {
    if (btn) btn.disabled = true;
    try {
      const active = await this.callbacks.getActiveNoteContent();
      if (!active || !active.content.trim()) {
        new Notice(
          kind === "generate"
            ? "Open a Markdown note first to generate visuals for it."
            : "Open a Markdown note first to find images for it.",
        );
        return;
      }
      const settings = this.callbacks.getSettings();
      const useGeminiForGenerate =
        kind === "generate" && settings.visualGenerateEngine !== "google_ai";
      const targetBaseUrl = useGeminiForGenerate ? GEMINI_WEB_APP_URL : undefined;
      const customPrompt =
        kind === "generate" ? settings.visualNoteGenerateAiPrompt : settings.visualNoteAiPrompt;
      const defaultPrompt =
        kind === "generate" ? DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT : DEFAULT_NOTE_VISUALS_AI_PROMPT;
      const effectiveInstruction = (customPrompt ?? "").trim() || defaultPrompt;
      const mobileOverhead = effectiveInstruction.length + active.title.length + 140;
      const chunkLimit = useGeminiForGenerate
        ? 28000
        : Platform.isDesktopApp
          ? 7200
          : Math.max(950, 2320 - mobileOverhead);
      const parts = splitNoteIntoPromptParts(active.content, chunkLimit);

      if (parts.length <= 1) {
        this.noteChunkQueue = null;
        const singlePrompt = buildNoteChunkMessage({
          kind,
          noteTitle: active.title,
          partIndex: 0,
          totalParts: 1,
          chunkText: parts[0] || "",
          instruction: effectiveInstruction,
        });
        new Notice(
          useGeminiForGenerate
            ? `Sending "${active.title}" to Gemini to draw Visual 1...`
            : kind === "generate"
              ? `Asking Google AI Mode to plan visuals & draw Visual 1 for "${active.title}"...`
              : `Asking Google AI Mode for visuals matching "${active.title}"...`,
        );
        this.understandEngine = "google";
        this.switchPrimaryMode("ai-mode", false);
        this.submitPromptToGoogleAiMode(singlePrompt, true, targetBaseUrl);
        return;
      }

      this.noteChunkQueue = {
        kind,
        noteTitle: active.title,
        parts,
        nextIndex: 1,
        instruction: effectiveInstruction,
      };
      const part1Prompt = buildNoteChunkMessage({
        kind,
        noteTitle: active.title,
        partIndex: 0,
        totalParts: parts.length,
        chunkText: parts[0],
        instruction: effectiveInstruction,
      });
      new Notice(
        `Note split into ${parts.length} parts — sending Part 1/${parts.length}. Use the top bar to send Part 2 or generate Visual 1 anytime.`,
        5000,
      );
      this.understandEngine = "google";
      this.switchPrimaryMode("ai-mode", false);
      this.submitPromptToGoogleAiMode(part1Prompt, true, targetBaseUrl);
      this.renderNoteChunkStepperBar();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ─── Understand Submit & Thread ───

  private submitComposer(): void {
    const val = this.composerInputEl.value.trim();
    if (this.mode === "ai-mode") {
      const effective = this.resolveEffectiveQuery();
      if (!effective) {
        this.composerInputEl.focus();
        return;
      }
      this.composerInputEl.value = "";
      this.submitPromptToGoogleAiMode(effective);
      return;
    }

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
