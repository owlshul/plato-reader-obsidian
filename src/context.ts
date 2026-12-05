import { NoteContextResult } from "./types";

interface HeadingEntry {
  level: number;
  title: string;
  offset: number;
}

function parseHeadings(text: string): HeadingEntry[] {
  const headings: HeadingEntry[] = [];
  const regex = /^(#{1,6})\s+(.+?)\s*$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    headings.push({
      level: match[1].length,
      title: match[2].replace(/\s+#+$/, "").trim(),
      offset: match.index,
    });
  }
  return headings;
}

function getHeadingBreadcrumb(headings: HeadingEntry[], offset: number): string[] {
  const stack: HeadingEntry[] = [];
  for (const h of headings) {
    if (h.offset > offset) break;
    while (stack.length > 0 && stack[stack.length - 1].level >= h.level) {
      stack.pop();
    }
    stack.push(h);
  }
  return stack.map((h) => h.title);
}

/**
 * Finds the best match offset of a rendered/plain selection inside raw Markdown text.
 */
export function findSelectionOffsetsInMarkdown(
  noteText: string,
  selection: string,
): { start: number; end: number } | null {
  const trimmed = selection.trim();
  if (!trimmed) return null;

  const exactIdx = noteText.indexOf(trimmed);
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + trimmed.length };
  }

  // For multi-line selections, find start of first line and end of last line
  const rawLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (rawLines.length > 1) {
    const firstRange = findSelectionOffsetsInMarkdown(noteText, rawLines[0]);
    const tailText = firstRange ? noteText.slice(firstRange.start) : noteText;
    const lastRange = findSelectionOffsetsInMarkdown(tailText, rawLines[rawLines.length - 1]);
    if (lastRange) {
      const tailOffset = firstRange ? firstRange.start : 0;
      return {
        start: firstRange ? firstRange.start : tailOffset + lastRange.start,
        end: tailOffset + lastRange.end,
      };
    }
  }

  // Fallback: match first few significant words across markdown syntax/whitespace differences
  const words = trimmed
    .split(/\s+/)
    .map((w) => w.replace(/^[`*_~[\]()>"'“”‘’]+|[`*_~[\]()<>"'“”‘’.,;:!?]+$/g, ""))
    .filter((w) => w.length >= 3);

  if (words.length >= 2) {
    const escaped = words.slice(0, 5).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(escaped.join("[\\s\\S]{0,40}?"), "i");
    const m = pattern.exec(noteText);
    if (m) {
      return { start: m.index, end: m.index + m[0].length };
    }
  }

  // Single-word case-insensitive fallback
  if (words.length === 1) {
    const escaped = words[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`\\b${escaped}\\b`, "i").exec(noteText);
    if (m) {
      return { start: m.index, end: m.index + m[0].length };
    }
  }

  return null;
}

export function extractNoteContext(params: {
  noteTitle: string;
  noteText: string;
  selection: string;
  startOffset?: number;
  endOffset?: number;
  startLine?: number; // 1-based
  endLine?: number; // 1-based
  maxContextChars?: number;
}): NoteContextResult {
  const maxChars = Math.max(600, params.maxContextChars ?? 4500);
  const text = params.noteText;

  let start = params.startOffset;
  let end = params.endOffset;
  if (start === undefined || end === undefined) {
    const found = findSelectionOffsetsInMarkdown(text, params.selection);
    if (found) {
      start = found.start;
      end = found.end;
    }
  }

  const headings = parseHeadings(text);
  let sectionBreadcrumb: string[] = [];
  let lineLabel = "";

  if (start !== undefined && end !== undefined) {
    sectionBreadcrumb = getHeadingBreadcrumb(headings, start);
    const startLine = params.startLine ?? text.slice(0, start).split("\n").length;
    const endLine = params.endLine ?? text.slice(0, end).split("\n").length;
    lineLabel = startLine === endLine ? `Line ${startLine}` : `Lines ${startLine}–${endLine}`;
  } else if (params.startLine !== undefined) {
    const endLine = params.endLine ?? params.startLine;
    lineLabel =
      params.startLine === endLine
        ? `Line ${params.startLine}`
        : `Lines ${params.startLine}–${endLine}`;
  }

  const sectionDisplay =
    sectionBreadcrumb.length > 0 && lineLabel
      ? `${sectionBreadcrumb[sectionBreadcrumb.length - 1]} · ${lineLabel}`
      : sectionBreadcrumb.length > 0
        ? sectionBreadcrumb[sectionBreadcrumb.length - 1]
        : lineLabel || "Note";

  // Extract a clean paragraph-aligned slice centered around the selection
  let contextSlice: string;
  if (text.length <= maxChars) {
    contextSlice = text.trim();
  } else if (start !== undefined && end !== undefined) {
    const selLen = end - start;
    const budget = Math.max(400, maxChars - selLen);
    const beforeBudget = Math.floor(budget * 0.55);
    const afterBudget = budget - beforeBudget;

    let sliceStart = Math.max(0, start - beforeBudget);
    let sliceEnd = Math.min(text.length, end + afterBudget);

    // Snap outward/inward to newline boundaries for readability
    if (sliceStart > 0) {
      const nl = text.indexOf("\n", sliceStart);
      if (nl !== -1 && nl < start) {
        sliceStart = nl + 1;
      }
    }
    if (sliceEnd < text.length) {
      const nl = text.lastIndexOf("\n", sliceEnd);
      if (nl !== -1 && nl > end) {
        sliceEnd = nl;
      }
    }

    const core = text.slice(sliceStart, sliceEnd).trim();
    const prefix = sliceStart > 0 ? "…\n" : "";
    const suffix = sliceEnd < text.length ? "\n…" : "";
    contextSlice = `${prefix}${core}${suffix}`;
  } else {
    contextSlice = `${text.slice(0, maxChars).trim()}\n…`;
  }

  // Prepend active heading path if the note was truncated before the section heading
  const headerLines: string[] = [`Note: ${params.noteTitle}`];
  if (sectionBreadcrumb.length > 0) {
    const breadcrumbText = sectionBreadcrumb.join(" > ");
    if (!contextSlice.includes(sectionBreadcrumb[sectionBreadcrumb.length - 1])) {
      headerLines.push(`Section: ${breadcrumbText}`);
    }
  }

  return {
    noteTitle: params.noteTitle,
    sectionDisplay,
    contextText: `${headerLines.join("\n")}\n\n${contextSlice}`.trim(),
  };
}

/**
 * Formats an AI response as a collapsed Obsidian callout (`> [!NOTE]- ...`)
 * and inserts it safely below the selected passage without splitting lists or code fences.
 */
export function insertCollapsedCalloutBelowSelection(params: {
  noteText: string;
  selection: string;
  title: string;
  bodyMarkdown: string;
  calloutType?: "NOTE" | "INFO";
}): string {
  const lines = params.noteText.split(/\r?\n/);
  const found = findSelectionOffsetsInMarkdown(params.noteText, params.selection);

  let targetLine = lines.length - 1;
  if (found) {
    targetLine = params.noteText.slice(0, found.end).split(/\r?\n/).length - 1;
  }

  // If selection landed inside a fenced code block, advance past its closing fence
  let inFence = false;
  for (let i = 0; i <= targetLine && i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      inFence = !inFence;
    }
  }
  while (inFence && targetLine + 1 < lines.length) {
    targetLine++;
    const t = lines[targetLine].trim();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      inFence = false;
    }
  }

  // Advance past any remaining lines of the same paragraph and 4+ space indented child bullets
  while (targetLine + 1 < lines.length && lines[targetLine + 1].trim()) {
    const nextTrim = lines[targetLine + 1].trim();
    if (/^#{1,6}\s+/.test(nextTrim) || /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(nextTrim)) break;
    targetLine++;
  }
  while (targetLine + 1 < lines.length) {
    let probe = targetLine + 1;
    while (probe < lines.length && !lines[probe].trim()) probe++;
    if (probe < lines.length && /^\s{4,}\S/.test(lines[probe]) && !lines[probe].trim().startsWith(">")) {
      targetLine = probe;
      while (targetLine + 1 < lines.length && lines[targetLine + 1].trim()) targetLine++;
      continue;
    }
    break;
  }

  const cleanTitle = params.title.replace(/[\r\n]+/g, " ").trim().slice(0, 72) || "Explanation";
  const calloutKind = params.calloutType ?? "NOTE";
  const bodyLines = params.bodyMarkdown
    .trim()
    .split(/\r?\n/)
    .map((l) => (l.trim() ? `> ${l}` : ">"));

  const block = [`> [!${calloutKind}]- ${cleanTitle}`, ...bodyLines];
  const insertAt = Math.min(targetLine + 1, lines.length);
  const needsLeadingBlank = insertAt > 0 && lines[insertAt - 1].trim() !== "";
  const needsTrailingBlank = insertAt < lines.length && lines[insertAt].trim() !== "";

  lines.splice(
    insertAt,
    0,
    ...(needsLeadingBlank ? [""] : []),
    ...block,
    ...(needsTrailingBlank ? [""] : []),
  );

  return lines.join("\n");
}
