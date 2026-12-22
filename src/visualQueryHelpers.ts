import { DEFAULT_NOTE_VISUALS_AI_PROMPT } from "./visualTypes";

export const GEMINI_WEB_APP_URL = "https://gemini.google.com/app";

export function cleanSelectionQuery(rawSelection: string, suffixWord = ""): string {
  const cleaned = rawSelection
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[\[[^\]]+\]\]/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/==/g, "")
    .replace(/[*_`~#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";
  const clipped = cleaned.length > 260 ? cleaned.slice(0, 260).replace(/\s+\S*$/, "").trim() : cleaned;
  const suffix = suffixWord.trim();
  if (!suffix) return clipped;
  if (new RegExp(`\\b${suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(clipped)) {
    return clipped;
  }
  return `${clipped} ${suffix}`.trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasQueryFragment(query: string, fragment: string): boolean {
  const f = fragment.trim();
  if (!f || !query.trim()) return false;
  const rx = new RegExp(`(?:^|\\s)${escapeRegExp(f)}(?=$|\\s)`, "i");
  return rx.test(query);
}

export function toggleQueryFragment(
  query: string,
  fragment: string,
): { next: string; added: boolean } {
  const q = query.trim();
  const f = fragment.trim();
  if (!f) return { next: q, added: false };
  if (hasQueryFragment(q, f)) {
    const rx = new RegExp(`(?:^|\\s)${escapeRegExp(f)}(?=$|\\s)`, "gi");
    const removed = q.replace(rx, " ").replace(/\s+/g, " ").trim();
    return { next: removed, added: false };
  }
  return { next: q ? `${q} ${f}` : f, added: true };
}

export function cleanExtractedAiModeText(raw: string, echoedPrompt?: string): string {
  let text = raw
    .replace(/\[Highlight start\]\s*/gi, "")
    .replace(/\s*\[Highlight end\]/gi, "");

  // If multiple turns exist, keep only the latest AI Mode reply body
  const replyMatches = Array.from(text.matchAll(/AI Mode reply for[^\n:]*:\s*/gi));
  if (replyMatches.length > 0) {
    const last = replyMatches[replyMatches.length - 1];
    text = text.slice((last.index ?? 0) + last[0].length);
  } else {
    const convIdx = text.lastIndexOf("AI Mode conversation:");
    if (convIdx >= 0) {
      text = text.slice(convIdx + "AI Mode conversation:".length);
    }
  }

  // Strip echoed user prompt if Google's turn container included it at the top
  if (echoedPrompt) {
    const promptNorm = echoedPrompt
      .replace(/[#*_`>\[\]]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    const lines = text.trimStart().split(/\r?\n/);
    if (lines.length > 1 && promptNorm.length >= 20) {
      const firstLineNorm = lines[0]
        .replace(/[#*_`>\[\]]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (
        firstLineNorm.length >= 16 &&
        (promptNorm.includes(firstLineNorm) || firstLineNorm.includes(promptNorm.slice(0, 48)))
      ) {
        text = lines.slice(1).join("\n");
      }
    }
  }

  // Strip trailing Google footer / action bar boilerplate
  const footerMarkers = [
    /AI can make mistakes[^\n]*/i,
    /Copied to clipboard/i,
    /Good response\s*Bad response/i,
    /Skip to previous prompt/i,
    /Transcribing\.\.\./i,
  ];
  for (const marker of footerMarkers) {
    const m = marker.exec(text);
    if (m && m.index !== undefined && m.index > 0) {
      text = text.slice(0, m.index);
    }
  }

  text = text.replace(
    /^(?:Open sidebar|New thread|See your Search history|Personalization|Connected Content Apps|Settings|Copied|Copy|Edit)\s*/gim,
    "",
  );

  return text.replace(/\n{3,}/g, "\n\n").trim();
}

function extractMarkdownOutlineLines(markdownTail: string): string[] {
  const lines = markdownTail.split(/\r?\n/);
  const outline: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;

    const hashMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hashMatch) {
      const hashes = hashMatch[1];
      const title = hashMatch[2].replace(/==|\*\*|__/g, "").replace(/\s+/g, " ").trim();
      if (title) outline.push(`${hashes} ${title}`);
      continue;
    }

    const boldHeadingMatch = trimmed.match(
      /^(?:\d+[.)]\s*)?(?:==)?\*\*([^*\n]{3,85})\*\*(?:==)?\s*:?\s*$/,
    );
    if (boldHeadingMatch) {
      const title = boldHeadingMatch[1].replace(/\s+/g, " ").trim();
      if (title) outline.push(`- ${title}`);
    }
  }

  return outline;
}

function stripNoteVisualAndFrontmatter(markdownContent: string): string {
  let body = markdownContent;
  if (body.startsWith("---\n") || body.startsWith("---\r\n")) {
    const endIdx = body.indexOf("\n---", 3);
    if (endIdx !== -1) {
      body = body.slice(endIdx + 4);
    }
  }
  return body
    .replace(/```visual-gallery[\s\S]*?```/gi, "")
    .replace(/!\[\[[^\]]+\]\]/g, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function splitNoteIntoPromptParts(
  markdownContent: string,
  maxChunkChars = 7200,
): string[] {
  const body = stripNoteVisualAndFrontmatter(markdownContent);
  if (!body) return [];
  const cap = Math.max(400, maxChunkChars);
  if (body.length <= cap) return [body];

  const parts: string[] = [];
  let cursor = 0;

  while (cursor < body.length) {
    if (body.length - cursor <= cap) {
      const tail = body.slice(cursor).trim();
      if (tail) parts.push(tail);
      break;
    }

    const windowText = body.slice(cursor, cursor + cap);
    let cutRel = -1;

    // 1. Prefer splitting cleanly right before a Markdown heading in the second half of the window
    const minHeadingPos = Math.floor(cap * 0.45);
    let searchPos = windowText.length;
    while (searchPos > minHeadingPos) {
      const idx = windowText.lastIndexOf("\n#", searchPos);
      if (idx < minHeadingPos) break;
      if (/^\n#{1,6}\s+/.test(windowText.slice(idx))) {
        cutRel = idx;
        break;
      }
      searchPos = idx - 1;
    }

    // 2. Otherwise prefer paragraph break, then single newline
    if (cutRel < 0) {
      const paraIdx = windowText.lastIndexOf("\n\n");
      if (paraIdx >= Math.floor(cap * 0.5)) {
        cutRel = paraIdx;
      } else {
        const nlIdx = windowText.lastIndexOf("\n");
        if (nlIdx >= Math.floor(cap * 0.55)) {
          cutRel = nlIdx;
        } else {
          const spIdx = windowText.lastIndexOf(" ");
          cutRel = spIdx >= Math.floor(cap * 0.7) ? spIdx : cap;
        }
      }
    }

    const piece = body.slice(cursor, cursor + cutRel).trim();
    if (piece) parts.push(piece);
    cursor += Math.max(1, cutRel);
    while (cursor < body.length && (body[cursor] === "\n" || body[cursor] === " ")) {
      cursor++;
    }
  }

  return parts;
}

export function buildNoteChunkMessage(params: {
  kind: "find" | "generate";
  noteTitle: string;
  partIndex: number;
  totalParts: number;
  chunkText?: string;
  instruction: string;
  earlyTrigger?: boolean;
}): string {
  const { kind, noteTitle, partIndex, totalParts, chunkText = "", instruction, earlyTrigger } = params;
  const cleanInst = instruction.trim();

  if (earlyTrigger) {
    return [
      `Stop waiting for remaining parts. Using ALL parts of "${noteTitle}" shared so far (${partIndex}/${totalParts}), now proceed:`,
      cleanInst,
    ].join("\n\n");
  }

  if (totalParts <= 1) {
    return [
      cleanInst,
      "",
      `Note: ${noteTitle}`,
      chunkText,
    ].join("\n");
  }

  const partNum = partIndex + 1;
  if (partIndex === 0) {
    return [
      `I am sending my note "${noteTitle}" in ${totalParts} parts so you read the full content without truncation (${kind === "generate" ? "visual generation" : "visual search"} will come after I finish sending the parts).`,
      `Read Part 1 of ${totalParts} below and reply ONLY: "Got Part 1 — ready for Part 2" (do not generate anything yet):`,
      "",
      `[Part 1/${totalParts}]`,
      chunkText,
    ].join("\n");
  }

  if (partNum < totalParts) {
    return [
      `[Part ${partNum}/${totalParts} of "${noteTitle}"]`,
      chunkText,
      "",
      `Read Part ${partNum} and reply ONLY: "Got Part ${partNum} — ready for Part ${partNum + 1}" (keep waiting, do not generate anything yet).`,
    ].join("\n");
  }

  return [
    `[Final Part ${totalParts}/${totalParts} of "${noteTitle}"]`,
    chunkText,
    "",
    `You now have the COMPLETE note "${noteTitle}" across all ${totalParts} parts above. Using everything shared so far:`,
    cleanInst,
  ].join("\n");
}

export function buildNoteImagesAiPrompt(
  noteTitle: string,
  markdownContent: string,
  maxNoteChars = 9500,
  customInstruction?: string,
  defaultInstruction: string = DEFAULT_NOTE_VISUALS_AI_PROMPT,
): string {
  const body = stripNoteVisualAndFrontmatter(markdownContent);

  let clipped = body;
  if (body.length > maxNoteChars) {
    const markerHeader = "\n\n[Remaining Note Outline:]\n";
    const maxOutlineChars = Math.max(120, Math.floor(maxNoteChars * 0.35));

    const buildCappedOutline = (tail: string, limitChars: number): string => {
      const items = extractMarkdownOutlineLines(tail);
      if (items.length === 0) return "";
      const kept: string[] = [];
      let len = markerHeader.length;
      for (const item of items) {
        const add = kept.length === 0 ? item.length : item.length + 1;
        if (len + add > limitChars) break;
        kept.push(item);
        len += add;
      }
      if (kept.length === 0) return "";
      const more = kept.length < items.length ? "\n..." : "";
      const block = `${markerHeader}${kept.join("\n")}${more}`;
      return block.length <= limitChars ? block : block.slice(0, limitChars);
    };

    // Pass 1: estimate split point to budget exact room for remaining headings
    const initialGuess = Math.max(150, maxNoteChars - maxOutlineChars);
    const estOutline = buildCappedOutline(body.slice(initialGuess), maxOutlineChars);
    const proseBudget = estOutline
      ? Math.max(150, maxNoteChars - estOutline.length)
      : Math.max(150, maxNoteChars - 20);

    // Snap prose cut cleanly to a newline boundary when possible
    let cutIdx = proseBudget;
    const lastNl = body.lastIndexOf("\n", proseBudget);
    if (lastNl > Math.floor(proseBudget * 0.5)) {
      cutIdx = lastNl;
    }

    // Pass 2: recompute remaining outline strictly from cutIdx onwards within remaining budget
    const finalOutlineBudget = Math.max(0, maxNoteChars - cutIdx);
    const finalOutline = buildCappedOutline(body.slice(cutIdx), finalOutlineBudget);
    clipped = finalOutline
      ? `${body.slice(0, cutIdx).trimEnd()}${finalOutline}`
      : `${body.slice(0, proseBudget).trimEnd()}\n\n[Note truncated]`;
  }

  const instruction = (customInstruction ?? "").trim() || defaultInstruction;

  return [
    instruction,
    "",
    `Note: ${noteTitle}`,
    clipped,
  ].join("\n");
}

export function decodeHtmlEntitiesMinimal(str: string): string {
  return str
    .replace(/&amp;/gi, "&")
    .replace(/&#x26;/gi, "&")
    .replace(/&#38;/g, "&")
    .replace(/&quot;/gi, '"')
    .replace(/\\u0026/gi, "&")
    .replace(/\\\//g, "/");
}

export function extractOriginalUrlFromGoogleScripts(
  scriptsText: string,
  tbnid?: string,
  titleHint?: string,
): string | null {
  if (!scriptsText) return null;
  let searchSlice = scriptsText;
  if (tbnid && tbnid.trim()) {
    const idx = scriptsText.indexOf(tbnid.trim());
    if (idx < 0) {
      if (!titleHint) return null;
    } else {
      searchSlice = scriptsText.slice(Math.max(0, idx - 600), idx + 1800);
    }
  }
  if (searchSlice === scriptsText && titleHint) {
    const cleanHint = titleHint.replace(/\.{2,}$/, "").trim().slice(0, 36);
    if (cleanHint.length < 8) return null;
    const tIdx = scriptsText.indexOf(cleanHint);
    if (tIdx < 0) return null;
    searchSlice = scriptsText.slice(Math.max(0, tIdx - 2200), tIdx + 800);
  }

  // Google AF_initDataCallback image entries look like ["https://example.com/pic.jpg",height,width]
  const matches = Array.from(
    searchSlice.matchAll(/\["(https?:\/\/[^"\\]+(?:\\.[^"\\]+)*)",\s*(\d{2,5}),\s*(\d{2,5})\]/g),
  );
  let bestUrl: string | null = null;
  let bestArea = 0;

  for (const m of matches) {
    const candidate = decodeHtmlEntitiesMinimal(m[1]).trim();
    const h = Number.parseInt(m[2], 10) || 0;
    const w = Number.parseInt(m[3], 10) || 0;
    if (isCroppedOrThumbUrl(candidate)) {
      continue;
    }
    const area = w * h;
    if (area > bestArea) {
      bestArea = area;
      bestUrl = candidate;
    }
  }
  return bestUrl;
}

export function isCroppedOrThumbUrl(url: string): boolean {
  const u = (url || "").trim();
  if (!u || u.startsWith("data:")) return true;
  if (/encrypted-tbn\d*\.gstatic\.com|gstatic\.com\/images|google\.com\//i.test(u)) return true;
  if (/googleusercontent\.com\/.*(?:=[^/]*-c\b|[?&]c=)/i.test(u)) return true;
  if (/[?&](?:crop=1|fit=crop|c=7|w=\d{2,3}&h=\d{2,3}&crop)/i.test(u)) return true;
  // Meta / Instagram CDN cropped link previews (e.g. stp=c0.180.1080.1080a or /s640x640/)
  if (/cdninstagram\.com|fbcdn\.net/i.test(u) && (/[?&]stp=c\d+/i.test(u) || /\/(?:s|p)\d{2,4}x\d{2,4}\//i.test(u))) {
    return true;
  }
  return false;
}

export function extractInstagramEmbedUrl(pageUrl: string): string | null {
  const m = /instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i.exec(pageUrl || "");
  if (!m?.[1]) return null;
  return `https://www.instagram.com/p/${m[1]}/embed/captioned/`;
}

function pickBestFromSrcsetString(srcset: string): string | null {
  if (!srcset) return null;
  const parts = srcset
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let bestUrl: string | null = null;
  let bestW = -1;
  for (const part of parts) {
    const [rawUrl, desc] = part.split(/\s+/);
    if (!rawUrl) continue;
    const decoded = decodeHtmlEntitiesMinimal(rawUrl).trim();
    if (isCroppedOrThumbUrl(decoded)) continue;
    const w = desc && desc.endsWith("w") ? Number.parseInt(desc, 10) || 0 : 0;
    if (w >= bestW) {
      bestW = w;
      bestUrl = decoded;
    }
  }
  return bestUrl;
}

export function extractHdImageFromHtml(html: string, pageUrl = ""): string | null {
  if (!html) return null;

  // 1. Instagram /embed/ EmbeddedMediaImage (highest uncropped fidelity in embed HTML)
  const embedImgMatches = Array.from(
    html.matchAll(/<img[^>]*class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]*>/gi),
  );
  for (const tagMatch of embedImgMatches) {
    const tag = tagMatch[0];
    const srcsetMatch = /\bsrcset=["']([^"']+)["']/i.exec(tag);
    if (srcsetMatch?.[1]) {
      const best = pickBestFromSrcsetString(srcsetMatch[1]);
      if (best) return best;
    }
    const srcMatch = /\bsrc=["']([^"']+)["']/i.exec(tag);
    if (srcMatch?.[1]) {
      const candidate = decodeHtmlEntitiesMinimal(srcMatch[1]).trim();
      if (/^https?:\/\//i.test(candidate) && !isCroppedOrThumbUrl(candidate)) {
        return candidate;
      }
    }
  }

  // 2. Instagram uncropped full-resolution JSON URLs (before cropped og:image)
  const jsonPatterns = [
    /"image_versions2"\s*:\s*\{\s*"candidates"\s*:\s*\[\s*\{\s*[^}]*?"url"\s*:\s*"(https?:[^"]+)"/gi,
    /"display_url"\s*:\s*"(https?:[^"]+)"/gi,
    /"original_image"\s*:\s*\{\s*"url"\s*:\s*"(https?:[^"]+)"/gi,
  ];
  for (const rx of jsonPatterns) {
    for (const m of html.matchAll(rx)) {
      if (!m?.[1]) continue;
      const cand = decodeHtmlEntitiesMinimal(m[1]).trim();
      if (!isCroppedOrThumbUrl(cand)) return cand;
    }
  }

  // 3. Standard OpenGraph / Twitter card image meta tags (only uncropped first, else cropped fallback)
  let fallbackMeta: string | null = null;
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image:secure_url|og:image|twitter:image:src|twitter:image)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image:secure_url|og:image|twitter:image:src|twitter:image)["']/i,
  ];
  for (const rx of metaPatterns) {
    const m = rx.exec(html);
    if (m?.[1]) {
      let raw = decodeHtmlEntitiesMinimal(m[1]).trim();
      if (raw.startsWith("//")) raw = `https:${raw}`;
      else if (raw.startsWith("/") && pageUrl) {
        try {
          raw = new URL(raw, pageUrl).toString();
        } catch {
          // keep raw
        }
      }
      if (/^https?:\/\//i.test(raw)) {
        if (!isCroppedOrThumbUrl(raw)) return raw;
        if (!fallbackMeta) fallbackMeta = raw;
      }
    }
  }

  return fallbackMeta;
}

export function buildGoogleImagesUrl(query: string): string {
  return `https://www.google.com/search?udm=2&q=${encodeURIComponent(query.trim())}`;
}

export function buildGoogleAiModeUrl(query: string): string {
  const q = query.trim();
  return q
    ? `https://www.google.com/search?udm=50&q=${encodeURIComponent(q)}`
    : "https://www.google.com/search?udm=50";
}

export interface SvgSize {
  width: number;
  height: number;
}

export function parseSvgNaturalSize(
  viewBoxAttr: string | null | undefined,
  widthAttr: string | null | undefined,
  heightAttr: string | null | undefined,
  fallbackRect?: SvgSize | null,
): SvgSize {
  if (viewBoxAttr) {
    const parts = viewBoxAttr
      .trim()
      .split(/[\s,]+/)
      .map((n) => Number.parseFloat(n));
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
  }

  const w = widthAttr ? Number.parseFloat(widthAttr) : NaN;
  const h = heightAttr ? Number.parseFloat(heightAttr) : NaN;
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && !String(widthAttr).includes("%")) {
    return { width: w, height: h };
  }

  if (fallbackRect && fallbackRect.width > 0 && fallbackRect.height > 0) {
    return { width: fallbackRect.width, height: fallbackRect.height };
  }

  return { width: 800, height: 500 };
}

export function hasRegisteredWebViewer(app: unknown): boolean {
  const appAny = app as {
    internalPlugins?: {
      getPluginById?: (id: string) => { enabled?: boolean } | undefined;
    };
    viewRegistry?: {
      getViewCreatorByType?: (type: string) => unknown;
      viewByType?: Record<string, unknown>;
    };
  } | null;
  if (!appAny) return false;
  const enabled = Boolean(appAny.internalPlugins?.getPluginById?.("webviewer")?.enabled);
  if (!enabled) return false;
  const creator =
    appAny.viewRegistry?.getViewCreatorByType?.("webviewer") ??
    appAny.viewRegistry?.viewByType?.["webviewer"];
  return typeof creator === "function";
}

export const WEBVIEW_NODE_TO_MD_SOURCE = `
function nodeToMd(node) {
  if (!node) return "";
  if (node.nodeType === 3) {
    return node.nodeValue.replace(/\\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const tag = node.tagName;
  if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH|NAV|HEADER|FOOTER|BUTTON|INPUT|TEXTAREA)$/.test(tag)) {
    return "";
  }
  if (node.getAttribute && (node.getAttribute("aria-hidden") === "true" || node.getAttribute("data-vni-note-btn") === "1")) {
    return "";
  }

  if (tag === "BR") return "\\n";
  if (tag === "HR") return "\\n---\\n";

  if (tag === "TABLE") {
    const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th, td")).map((cell) =>
        Array.from(cell.childNodes).map(nodeToMd).join("").replace(/\\s+/g, " ").replace(/\\|/g, "\\\\|").trim()
      )
    ).filter((r) => r.length > 0);
    if (rows.length === 0) return "";
    const colCount = Math.max(...rows.map((r) => r.length));
    const pad = (r) => Array.from({ length: colCount }, (_, i) => r[i] || "");
    const head = pad(rows[0]);
    const sep = head.map(() => "---");
    const lines = [
      "| " + head.join(" | ") + " |",
      "| " + sep.join(" | ") + " |",
      ...rows.slice(1).map((r) => "| " + pad(r).join(" | ") + " |"),
    ];
    return "\\n\\n" + lines.join("\\n") + "\\n\\n";
  }

  const stripOuterBold = (s) => s.replace(/^\\*\\*(.+)\\*\\*$/, "$1").trim();

  const inner = Array.from(node.childNodes).map(nodeToMd).join("");
  const trimmed = inner.trim();
  if (!trimmed) return "";

  const role = node.getAttribute ? node.getAttribute("role") : "";
  if (/^H[1-6]$/.test(tag) || role === "heading") {
    const rawLevel = /^H[1-6]$/.test(tag)
      ? Number(tag[1])
      : Number(node.getAttribute("aria-level") || "2");
    const lvl = Math.min(6, Math.max(1, Number.isFinite(rawLevel) ? rawLevel : 2));
    return "\\n\\n" + "#".repeat(lvl) + " " + stripOuterBold(trimmed) + "\\n\\n";
  }

  if ((tag === "DIV" || tag === "P" || tag === "SPAN") && window.getComputedStyle) {
    const singleLine = !trimmed.includes("\\n") && trimmed.length >= 3 && trimmed.length <= 140;
    const inSpecial = node.closest && node.closest("table, ul, ol, li, pre, code");
    if (singleLine && !inSpecial) {
      const cs = window.getComputedStyle(node);
      const fontSize = parseFloat(cs.fontSize || "0");
      const fontWeight = parseInt(cs.fontWeight || "400", 10) || (cs.fontWeight === "bold" ? 700 : 400);
      const isBlockLike = cs.display === "block" || cs.display === "flex" || cs.display === "grid" || tag === "DIV" || tag === "P";
      if (isBlockLike && fontSize >= 21) {
        return "\\n\\n# " + stripOuterBold(trimmed) + "\\n\\n";
      }
      if (isBlockLike && fontSize >= 17.5 && fontWeight >= 500) {
        return "\\n\\n## " + stripOuterBold(trimmed) + "\\n\\n";
      }
      if (isBlockLike && fontSize >= 15.5 && fontWeight >= 600) {
        return "\\n\\n### " + stripOuterBold(trimmed) + "\\n\\n";
      }
    }
  }

  if (tag === "STRONG" || tag === "B") return "**" + trimmed + "**";
  if (tag === "EM" || tag === "I") return "*" + trimmed + "*";
  if (tag === "CODE") return "\`" + trimmed + "\`";
  if (tag === "PRE") return "\\n\\n\`\`\`\\n" + trimmed + "\\n\`\`\`\\n\\n";
  if (tag === "LI") {
    const parentTag = node.parentElement ? node.parentElement.tagName : "UL";
    const prefix = parentTag === "OL" ? "1. " : "- ";
    return "\\n" + prefix + trimmed.replace(/\\n+/g, " ");
  }
  if (tag === "UL" || tag === "OL") return "\\n" + inner.trim() + "\\n";
  if (tag === "P" || tag === "BLOCKQUOTE") return "\\n\\n" + trimmed + "\\n\\n";
  if (tag === "DIV" || tag === "SECTION" || tag === "ARTICLE") {
    return "\\n" + trimmed + "\\n";
  }
  return inner;
}
`;

export function buildCarouselSectionQuery(sectionTitle: string): string {
  const cleaned = (sectionTitle || "")
    .replace(/^\d+\s*[.)]\s*/, "")
    .replace(/^(?:Part\s+[IVXLC0-9]+|Unit\s+\d+[A-Za-z]?)\s*[:-]\s*/i, "")
    .replace(/\(\s*(?:Unit|Part|Section|Module)\s+[^)]+\)/gi, "")
    .replace(/[^\w\s&/()-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || sectionTitle.trim();
}

export interface DroppedImageCandidate {
  url: string;
  sourcePageUrl?: string;
  title?: string;
}

function unwrapGoogleImageRedirect(rawUrl: string): { imgUrl?: string; sourcePageUrl?: string } {
  try {
    const parsed = new URL(rawUrl);
    if (/google\./i.test(parsed.hostname)) {
      const imgurl = parsed.searchParams.get("imgurl");
      const imgref = parsed.searchParams.get("imgrefurl");
      if (imgurl && /^https?:\/\//i.test(imgurl)) {
        return { imgUrl: imgurl, sourcePageUrl: imgref && /^https?:\/\//i.test(imgref) ? imgref : undefined };
      }
      if (parsed.pathname === "/url") {
        const unwrapped = parsed.searchParams.get("url") || parsed.searchParams.get("q");
        if (unwrapped && /^https?:\/\//i.test(unwrapped)) {
          return { sourcePageUrl: unwrapped };
        }
      }
    }
  } catch {
    // Ignore malformed URLs
  }
  return {};
}

function isLikelyImageUrl(url: string): boolean {
  const clean = url.trim();
  if (!/^https?:\/\//i.test(clean) && !clean.startsWith("data:image/")) return false;
  if (clean.startsWith("data:image/")) return true;
  if (/\.(?:png|jpe?g|webp|gif|svg|avif|bmp)(?:$|[?#])/i.test(clean)) return true;
  if (/(?:googleusercontent\.com|fbcdn\.net|cdninstagram\.com|upload\.wikimedia\.org|images\.unsplash\.com|pbs\.twimg\.com|i\.imgur\.com|bing\.com\/th\?id=|wp-content\/uploads)/i.test(clean)) {
    return true;
  }
  return false;
}

export function extractDroppedImageCandidates(input: {
  html?: string;
  uriList?: string;
  plainText?: string;
  allowAnyHttpUrl?: boolean;
}): DroppedImageCandidate[] {
  const results: DroppedImageCandidate[] = [];
  const seen = new Set<string>();

  const push = (cand: DroppedImageCandidate) => {
    const cleanUrl = (cand.url || "").trim();
    if (!cleanUrl || seen.has(cleanUrl)) return;
    if (/favicon|gstatic\.com\/images\/branding|\/pixel\./i.test(cleanUrl)) return;
    seen.add(cleanUrl);
    results.push({ ...cand, url: cleanUrl });
  };

  const html = (input.html || "").trim();
  if (html) {
    let pageHref: string | undefined;
    const aMatch = /<a\b[^>]+href=["']([^"']+)["']/i.exec(html);
    if (aMatch?.[1]) {
      const rawHref = decodeHtmlEntitiesMinimal(aMatch[1]).trim();
      const unwrapped = unwrapGoogleImageRedirect(rawHref);
      if (unwrapped.imgUrl) {
        pageHref = unwrapped.sourcePageUrl;
        push({ url: unwrapped.imgUrl, sourcePageUrl: pageHref });
      } else if (/^https?:\/\//i.test(rawHref) && !/google\./i.test(rawHref)) {
        pageHref = rawHref;
      }
    }

    const imgTagRx = /<img\b([^>]*)>/gi;
    for (const m of html.matchAll(imgTagRx)) {
      const attrs = m[1] || "";
      const readAttr = (name: string): string => {
        const rx = new RegExp(`\\b${name}=["']([^"']+)["']`, "i");
        const found = rx.exec(attrs);
        return found?.[1] ? decodeHtmlEntitiesMinimal(found[1]).trim() : "";
      };
      const rawSrc = readAttr("data-iurl") || readAttr("data-src") || readAttr("src");
      const alt = readAttr("alt").replace(/\s+/g, " ").trim();
      if (!rawSrc) continue;
      if (/^https?:\/\//i.test(rawSrc) || rawSrc.startsWith("data:image/")) {
        // Prefer unwrapped non-data URL when both google redirect & data thumb appear in HTML
        if (rawSrc.startsWith("data:image/") && results.some((r) => /^https?:\/\//i.test(r.url))) {
          continue;
        }
        push({
          url: rawSrc,
          ...(pageHref ? { sourcePageUrl: pageHref } : {}),
          ...(alt ? { title: alt } : {}),
        });
      }
    }
  }

  const rawTextLines = `${input.uriList || ""}\n${input.plainText || ""}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

  for (const line of rawTextLines) {
    const mdImg = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(line);
    if (mdImg) {
      const alt = (mdImg[1] || "").split("|")[0].trim();
      push({ url: mdImg[2].trim(), ...(alt ? { title: alt } : {}) });
      continue;
    }

    const wikiImg = /^!\[\[([^|\]]+)(?:\|([^\]]+))?\]\]$/.exec(line);
    if (wikiImg && /\.(?:png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(wikiImg[1].trim())) {
      push({ url: wikiImg[1].trim() });
      continue;
    }

    if (/^https?:\/\//i.test(line) && !/\s/.test(line)) {
      const unwrapped = unwrapGoogleImageRedirect(line);
      if (unwrapped.imgUrl) {
        push({ url: unwrapped.imgUrl, sourcePageUrl: unwrapped.sourcePageUrl });
        continue;
      }
      if (/google\.[^/]+\/search\b/i.test(line)) continue;
      if (input.allowAnyHttpUrl || isLikelyImageUrl(line)) {
        push({ url: line });
      }
    }
  }

  return results;
}
