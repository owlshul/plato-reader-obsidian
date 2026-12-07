import type { GallerySlide, VisualGalleryData } from "./visualTypes";

export interface VisualInsertOperation {
  concept?: string;
  anchorHeading?: string;
  anchorSnippet?: string;
  vaultImagePath?: string;
  imageUrl?: string;
  gallerySlides?: GallerySlide[];
  activeIndex?: number;
  calloutTitle?: string;
  calloutBody?: string;
  calloutType?: "NOTE" | "INFO";
  widthPx: number;
  caption?: string;
  captionPrefix?: string;
  includeCaptions: boolean;
  sourcePageUrl?: string;
  includeSourceLinks?: boolean;
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[=*_`~#>\[\]]/g, "")
    .replace(/[^\w\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return normalizeForMatch(text)
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

export function slugifyFilename(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "image"
  );
}

export function inferExtensionFromUrlOrMime(url: string, mime?: string): string {
  if (mime) {
    if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
    if (mime.includes("png")) return "png";
    if (mime.includes("webp")) return "webp";
    if (mime.includes("gif")) return "gif";
  }
  const clean = url.split("?")[0].split("#")[0].toLowerCase();
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "jpg";
  if (clean.endsWith(".png")) return "png";
  if (clean.endsWith(".webp")) return "webp";
  if (clean.endsWith(".gif")) return "gif";
  return "jpg";
}

function sanitizeMarkdownImageUrl(url: string): string {
  return url
    .trim()
    .replace(/ /g, "%20")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E");
}

function sanitizeMarkdownAlt(text?: string): string {
  if (!text) return "";
  return text.replace(/[|[\]()\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

export function formatSingleImageQuote(op: {
  concept?: string;
  imageUrl?: string;
  vaultImagePath?: string;
  widthPx: number;
  caption?: string;
  captionPrefix?: string;
  includeCaptions: boolean;
  sourcePageUrl?: string;
  includeSourceLinks?: boolean;
}): string[] {
  const width = Math.max(150, op.widthPx);
  let embed = "";
  if (op.imageUrl?.trim()) {
    const safeUrl = sanitizeMarkdownImageUrl(op.imageUrl);
    const alt = sanitizeMarkdownAlt(op.concept);
    embed = alt ? `![${alt}|${width}](${safeUrl})` : `![|${width}](${safeUrl})`;
  } else if (op.vaultImagePath?.trim()) {
    embed = `![[${op.vaultImagePath.trim()}|${width}]]`;
  } else {
    return [];
  }

  const hasSource = Boolean(op.includeSourceLinks && op.sourcePageUrl?.trim());
  const sourceLink = hasSource ? `[Source ↗](${op.sourcePageUrl!.trim()})` : "";

  if (!op.includeCaptions || !op.caption?.trim()) {
    return hasSource ? [embed, `*${sourceLink}*`] : [embed];
  }
  const prefix = op.captionPrefix?.trim() ? `${op.captionPrefix.trim()} ` : "";
  const suffix = sourceLink ? ` · ${sourceLink}` : "";
  return [embed, `*${prefix}${op.caption.trim()}${suffix}*`];
}

function formatEmbedBlock(op: VisualInsertOperation): string[] {
  if (op.calloutBody?.trim()) {
    const kind = op.calloutType ?? "INFO";
    const title = (op.calloutTitle ?? "AI Note").replace(/[\r\n]+/g, " ").trim().slice(0, 72);
    const bodyLines = op.calloutBody
      .trim()
      .split(/\r?\n/)
      .map((l) => (l.trim() ? `> ${l}` : ">"));
    return [`> [!${kind}]- ${title}`, ...bodyLines];
  }

  const width = Math.max(150, op.widthPx);
  if (op.gallerySlides && op.gallerySlides.length > 1) {
    const prefix = op.captionPrefix?.trim() ? `${op.captionPrefix.trim()} ` : "";
    const fullCaption =
      op.includeCaptions && op.caption?.trim() ? `${prefix}${op.caption.trim()}` : undefined;
    const safeIdx = Math.max(
      0,
      Math.min(op.activeIndex ?? 0, op.gallerySlides.length - 1)
    );
    const data: VisualGalleryData = {
      concept: op.concept?.trim() || "Visual Study Aid",
      ...(fullCaption ? { caption: fullCaption } : {}),
      widthPx: width,
      activeIndex: safeIdx,
      includeSourceLinks: Boolean(op.includeSourceLinks),
      slides: op.gallerySlides.map((s) => ({
        url: s.url,
        ...(s.thumbnailUrl && s.thumbnailUrl !== s.url ? { thumbnailUrl: s.thumbnailUrl } : {}),
        ...(s.sourcePageUrl ? { sourcePageUrl: s.sourcePageUrl } : {}),
        ...(s.source ? { source: s.source } : {}),
        ...(s.title ? { title: s.title } : {}),
      })),
    };
    return ["```visual-gallery", JSON.stringify(data, null, 2), "```"];
  }

  return formatSingleImageQuote(op);
}

function isHorizontalRule(line: string): boolean {
  return /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);
}

function isHeadingLine(line: string): { isHeading: boolean; text: string } {
  const hashMatch = line.match(/^#{1,6}\s+(.+)$/);
  if (hashMatch) {
    return { isHeading: true, text: hashMatch[1] };
  }
  // Also recognize standalone bold or numbered bold subheadings common in study notes
  const boldMatch = line.match(/^\s*(?:\d+[.)]\s*)?(?:==)?\*\*([^*\n]{3,90})\*\*(?:==)?\s*:?\s*$/);
  if (boldMatch) {
    return { isHeading: true, text: boldMatch[1] };
  }
  return { isHeading: false, text: "" };
}

function findCodeAndFrontmatterMask(lines: string[]): boolean[] {
  const masked = new Array<boolean>(lines.length).fill(false);
  let i = 0;

  // Mask YAML frontmatter ONLY if line 0 is `---` and contents before closing `---` look like `key: value`
  if (lines[0]?.trim() === "---") {
    let closeIdx = -1;
    let looksLikeYaml = true;
    for (let k = 1; k < Math.min(lines.length, 40); k++) {
      const t = lines[k].trim();
      if (t === "---") {
        closeIdx = k;
        break;
      }
      if (t && !/^[a-zA-Z0-9_-]+\s*:/.test(t) && !t.startsWith("-") && !t.startsWith("#")) {
        looksLikeYaml = false;
        break;
      }
    }
    if (closeIdx > 0 && looksLikeYaml) {
      for (i = 0; i <= closeIdx; i++) {
        masked[i] = true;
      }
    }
  }

  let inFence = false;
  for (; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      masked[i] = true;
      continue;
    }
    if (inFence) {
      masked[i] = true;
    }
  }
  return masked;
}

function getLeadingSpaceWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4;
    else break;
  }
  return width;
}

/**
 * Advances from a matched line to the safe end of its paragraph, list, or table block
 * so an embedded image never breaks list indentation or splits a Markdown table.
 */
function advanceToSafeBlockEnd(lines: string[], masked: boolean[], startLine: number): number {
  let end = startLine;
  const isList = /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[startLine]);
  const isTable = /^\s*\|/.test(lines[startLine]);

  while (end + 1 < lines.length && !masked[end + 1]) {
    const nextLine = lines[end + 1];
    const nextTrim = nextLine.trim();
    if (!nextTrim) break;
    if (isHorizontalRule(nextLine)) break;
    if (isHeadingLine(nextLine).isHeading) break;
    if (isTable) {
      if (!nextTrim.startsWith("|")) break;
      end++;
      continue;
    }
    if (nextTrim.startsWith("|")) break;
    if (!isList && /^\s*(?:[-*+]|\d+[.)])\s+/.test(nextLine)) break;
    end++;
  }

  // Never insert an unindented `>` quote directly before 4+ space indented sub-bullets/continuations,
  // because terminating an outer list turns following 4-space lines into Markdown code blocks.
  while (end + 1 < lines.length) {
    let probe = end + 1;
    while (probe < lines.length && !lines[probe].trim()) {
      probe++;
    }
    if (
      probe < lines.length &&
      !masked[probe] &&
      !isHorizontalRule(lines[probe]) &&
      !isHeadingLine(lines[probe]).isHeading &&
      getLeadingSpaceWidth(lines[probe]) >= 4
    ) {
      end = probe;
      while (end + 1 < lines.length && !masked[end + 1] && lines[end + 1].trim()) {
        if (isHorizontalRule(lines[end + 1]) || isHeadingLine(lines[end + 1]).isHeading) {
          break;
        }
        end++;
      }
      continue;
    }
    break;
  }

  return end;
}

function findBestParagraphByTokens(
  lines: string[],
  masked: boolean[],
  queryText: string,
  minOverlapRatio: number,
  minMatchedWords: number
): number {
  const queryWords = Array.from(new Set(tokenize(queryText)));
  if (queryWords.length === 0) return -1;

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    if (masked[i]) continue;
    const t = lines[i].trim();
    if (!t || isHorizontalRule(t) || t.startsWith(">")) continue;

    // Score a 2-line window too in case a sentence wrapped across lines
    const windowText =
      i + 1 < lines.length && !masked[i + 1] && lines[i + 1].trim()
        ? `${lines[i]} ${lines[i + 1]}`
        : lines[i];
    const normWindow = normalizeForMatch(windowText);
    let hits = 0;
    for (const w of queryWords) {
      if (normWindow.includes(w)) hits++;
    }
    const ratio = hits / queryWords.length;
    if (hits >= minMatchedWords && ratio >= minOverlapRatio && hits > bestScore) {
      bestScore = hits;
      bestIdx = i;
    }
  }

  return bestIdx >= 0 ? advanceToSafeBlockEnd(lines, masked, bestIdx) : -1;
}

function findInsertionLineIndex(
  lines: string[],
  masked: boolean[],
  op: VisualInsertOperation
): number {
  // 1. Exact or near-exact snippet match
  if (op.anchorSnippet) {
    const rawLines = op.anchorSnippet
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    // For multi-line selections, match the final line first so we insert below the entire selected area
    if (rawLines.length > 1) {
      const lastLineNeedle = normalizeForMatch(rawLines[rawLines.length - 1]);
      if (lastLineNeedle.length >= 6) {
        for (let i = 0; i < lines.length; i++) {
          if (masked[i]) continue;
          const lineNorm = normalizeForMatch(lines[i]);
          if (!lineNorm || isHorizontalRule(lines[i])) continue;
          if (
            lineNorm.includes(lastLineNeedle) ||
            (lastLineNeedle.includes(lineNorm) && lineNorm.length >= 18)
          ) {
            return advanceToSafeBlockEnd(lines, masked, i);
          }
        }
      }
    }

    const needle = normalizeForMatch(op.anchorSnippet);
    if (needle.length >= 6) {
      // 1a. Substring match on single lines first so headings don't swallow following lines
      for (let i = 0; i < lines.length; i++) {
        if (masked[i]) continue;
        const lineNorm = normalizeForMatch(lines[i]);
        if (!lineNorm || isHorizontalRule(lines[i])) continue;
        if (
          lineNorm.includes(needle) ||
          (needle.includes(lineNorm) && lineNorm.length >= 18)
        ) {
          return advanceToSafeBlockEnd(lines, masked, i);
        }
      }

      // 1b. Adjacent 2-line wrapped paragraph match (skip heading/HR transitions)
      for (let i = 0; i < lines.length - 1; i++) {
        if (masked[i] || masked[i + 1]) continue;
        if (
          isHorizontalRule(lines[i]) ||
          isHorizontalRule(lines[i + 1]) ||
          isHeadingLine(lines[i]) ||
          isHeadingLine(lines[i + 1])
        ) {
          continue;
        }
        const twoLineNorm = normalizeForMatch(`${lines[i]} ${lines[i + 1]}`);
        if (twoLineNorm.includes(needle)) {
          return advanceToSafeBlockEnd(lines, masked, i + 1);
        }
      }

      // 1b. Fuzzy token-overlap match if AI slightly trimmed/rephrased related_text
      const fuzzyLine = findBestParagraphByTokens(lines, masked, op.anchorSnippet, 0.5, 3);
      if (fuzzyLine >= 0) {
        return fuzzyLine;
      }
    }
  }

  // 2. Match Markdown `#` heading OR bold/numbered subheading
  if (op.anchorHeading) {
    const targetHeading = normalizeForMatch(op.anchorHeading);
    if (targetHeading) {
      for (let i = 0; i < lines.length; i++) {
        if (masked[i]) continue;
        const h = isHeadingLine(lines[i]);
        if (!h.isHeading) continue;
        const headingNorm = normalizeForMatch(h.text);
        if (
          headingNorm === targetHeading ||
          headingNorm.includes(targetHeading) ||
          targetHeading.includes(headingNorm)
        ) {
          // Skip blank lines and `---` dividers right under the heading to land after its opening paragraph (or entire code fence)
          let cursor = i + 1;
          while (
            cursor < lines.length &&
            (!lines[cursor].trim() || isHorizontalRule(lines[cursor]))
          ) {
            cursor++;
          }
          if (cursor >= lines.length || isHeadingLine(lines[cursor]).isHeading) {
            return i;
          }
          if (masked[cursor]) {
            while (cursor < lines.length && masked[cursor]) {
              cursor++;
            }
            return Math.max(i, cursor - 1);
          }
          return advanceToSafeBlockEnd(lines, masked, cursor);
        }
      }
    }
  }

  // 3. Fallback: match concept keywords against the note before resorting to end-of-file
  if (op.concept) {
    const conceptLine = findBestParagraphByTokens(lines, masked, op.concept, 0.5, 2);
    if (conceptLine >= 0) {
      return conceptLine;
    }
  }

  return lines.length - 1;
}

/**
 * Inserts image embeds cleanly below matched sections without splitting paragraphs, lists, tables, or code blocks.
 */
export function insertVisualsIntoMarkdown(
  markdown: string,
  operations: VisualInsertOperation[]
): { content: string; insertedCount: number } {
  const lines = markdown.split(/\r?\n/);
  const masked = findCodeAndFrontmatterMask(lines);
  const fullTextLower = markdown.toLowerCase();

  const scheduled: Array<{ lineIndex: number; block: string[] }> = [];

  for (const op of operations) {
    if (op.calloutBody?.trim()) {
      const block = formatEmbedBlock(op);
      const lineIndex = findInsertionLineIndex(lines, masked, op);
      scheduled.push({ lineIndex, block });
      continue;
    }

    const checkTargets: string[] = [];
    if (op.gallerySlides && op.gallerySlides.length > 0) {
      for (const s of op.gallerySlides) {
        if (s.url) checkTargets.push(s.url, sanitizeMarkdownImageUrl(s.url));
      }
    }
    if (op.imageUrl?.trim()) {
      checkTargets.push(op.imageUrl.trim(), sanitizeMarkdownImageUrl(op.imageUrl));
    }
    if (op.vaultImagePath?.trim()) {
      checkTargets.push(op.vaultImagePath.trim());
    }
    if (checkTargets.length === 0) continue;
    if (checkTargets.some((t) => fullTextLower.includes(t.toLowerCase()))) {
      continue;
    }
    const block = formatEmbedBlock(op);
    if (block.length === 0) continue;
    const lineIndex = findInsertionLineIndex(lines, masked, op);
    scheduled.push({ lineIndex, block });
  }

  // Sort descending by lineIndex so earlier line indices never shift
  scheduled.sort((a, b) => b.lineIndex - a.lineIndex);

  for (const item of scheduled) {
    const insertAt = Math.min(item.lineIndex + 1, lines.length);
    // Normalize whitespace-only separator lines right at the boundary so clean empty lines frame the card
    if (insertAt > 0 && lines[insertAt - 1].trim() === "" && lines[insertAt - 1].length > 0) {
      lines[insertAt - 1] = "";
    }
    if (insertAt < lines.length && lines[insertAt].trim() === "" && lines[insertAt].length > 0) {
      lines[insertAt] = "";
    }

    const needsLeadingBlank =
      insertAt > 0 && lines[insertAt - 1].trim() !== "";
    const needsTrailingBlank =
      insertAt < lines.length && lines[insertAt].trim() !== "";

    const toSplice = [
      ...(needsLeadingBlank ? [""] : []),
      ...item.block,
      ...(needsTrailingBlank ? [""] : []),
    ];
    lines.splice(insertAt, 0, ...toSplice);
  }

  return {
    content: lines.join("\n"),
    insertedCount: scheduled.length,
  };
}

const OUTLINE_STOP_WORDS = new Set([
  "part",
  "unit",
  "chapter",
  "section",
  "module",
  "topic",
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "that",
  "this",
  "these",
  "those",
  "visual",
  "visuals",
  "chart",
  "charts",
  "diagram",
  "diagrams",
  "image",
  "images",
  "overview",
  "iii",
  "iv",
  "ii",
]);

function substantiveTokens(text: string): string[] {
  return tokenize(text).filter((t) => !OUTLINE_STOP_WORDS.has(t));
}

export function matchNoteHeadingForSection(
  sectionTitle: string,
  sectionSummary: string,
  noteMarkdown: string,
): { anchorHeading?: string; anchorSnippet?: string } {
  const lines = noteMarkdown.split(/\r?\n/);
  const masked = findCodeAndFrontmatterMask(lines);
  const titleTokens = substantiveTokens(sectionTitle);
  const summaryTokens = new Set(substantiveTokens(sectionSummary));
  if (titleTokens.length === 0 && summaryTokens.size === 0) {
    return {};
  }

  let bestHeading = "";
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    if (masked[i]) continue;
    const h = isHeadingLine(lines[i]);
    if (!h.isHeading) continue;

    const hTokens = new Set(substantiveTokens(h.text));
    if (hTokens.size === 0) continue;

    let overlap = 0;
    for (const t of titleTokens) {
      if (hTokens.has(t)) overlap += 1;
    }
    let sumOverlap = 0;
    for (const t of summaryTokens) {
      if (hTokens.has(t)) sumOverlap += 0.25;
    }
    if (overlap === 0 && sumOverlap < 0.75) continue;

    const isMdHeading = /^#{1,6}\s+/.test(lines[i]);
    const ratioBonus = titleTokens.length > 0 ? overlap / titleTokens.length : 0;
    const score = overlap + ratioBonus + sumOverlap + (isMdHeading ? 0.5 : 0);

    if (score > bestScore) {
      bestScore = score;
      bestHeading = h.text.replace(/==|\*\*/g, "").trim();
    }
  }

  if (bestHeading && bestScore >= 1.1) {
    return { anchorHeading: bestHeading };
  }

  // Fallback to matching a paragraph snippet if no heading matched closely
  const combinedQuery = `${sectionTitle} ${sectionSummary}`.trim();
  const qTokens = new Set(substantiveTokens(combinedQuery));
  let bestParaLine = -1;
  let bestParaHits = 1;
  for (let i = 0; i < lines.length; i++) {
    if (masked[i] || !lines[i].trim() || isHorizontalRule(lines[i])) continue;
    const pTokens = new Set(substantiveTokens(lines[i]));
    let hits = 0;
    for (const t of qTokens) {
      if (pTokens.has(t)) hits++;
    }
    if (hits > bestParaHits) {
      bestParaHits = hits;
      bestParaLine = i;
    }
  }
  if (bestParaLine >= 0) {
    const snippet = lines[bestParaLine].replace(/[#*_`>\[\]]/g, "").trim().slice(0, 90);
    if (snippet.length >= 12) {
      return { anchorSnippet: snippet };
    }
  }

  return {};
}
