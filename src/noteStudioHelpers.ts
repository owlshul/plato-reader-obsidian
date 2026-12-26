import { findSelectionOffsetsInMarkdown } from "./context";

export interface MaskedMarkdownBlocks {
  frontmatter: string;
  body: string;
  blocks: string[];
}

export interface ContentIntegrityResult {
  ok: boolean;
  originalWords: number;
  formattedWords: number;
  ratio: number;
  missingBlockTokens: string[];
}

export interface ExtractedTopicSection {
  title: string;
  isHeadingSelection: boolean;
  headingLineIndex: number | null;
  sectionText: string;
}

export interface SanitizedMermaidResult {
  valid: boolean;
  code: string;
  fencedMarkdown: string;
  error?: string;
}

const MERMAID_HEADER_RE =
  /^(?:flowchart|graph|mindmap|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|timeline)\b/i;

const MERMAID_LIGHT_INIT =
  "%%{init: {'theme': 'base', 'themeVariables': {'background': 'transparent', 'fontFamily': 'inherit', 'primaryColor': '#ebe3d6', 'primaryTextColor': '#3d3544', 'primaryBorderColor': '#c4b49f', 'lineColor': '#574c5c', 'textColor': '#3d3544', 'edgeLabelBackground': '#f4eee5'}}}%%";

/**
 * Separates YAML frontmatter and masks fenced blocks + standalone image embeds
 * so auto-formatting never alters metadata, galleries, diagrams, or links.
 */
export function maskPreservedBlocks(markdown: string): MaskedMarkdownBlocks {
  let working = markdown.replace(/\r\n/g, "\n");
  let frontmatter = "";

  if (working.startsWith("---\n")) {
    const fmMatch = working.match(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/);
    if (fmMatch) {
      frontmatter = fmMatch[0];
      working = working.slice(frontmatter.length);
    }
  }

  const blocks: string[] = [];
  const stash = (raw: string): string => {
    const token = `[[PLATO_BLOCK_${blocks.length}]]`;
    blocks.push(raw);
    return token;
  };

  // Preserve visual-gallery, mermaid, and other fenced code blocks verbatim
  const lines = working.split("\n");
  const outLines: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      const markerLen = fenceMatch[1].length;
      const closeRe = new RegExp(`^\\s*${markerChar}{${markerLen},}\\s*$`);
      let end = i + 1;
      while (end < lines.length && !closeRe.test(lines[end])) {
        end++;
      }
      if (end < lines.length) {
        const block = lines.slice(i, end + 1).join("\n");
        outLines.push(stash(block));
        i = end + 1;
        continue;
      }
    }

    const trimmed = line.trim();
    if (/^(?:!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)|<img\b[^>]*>)$/i.test(trimmed)) {
      outLines.push(stash(line));
      i++;
      continue;
    }

    outLines.push(line);
    i++;
  }

  return {
    frontmatter,
    body: outLines.join("\n"),
    blocks,
  };
}

/**
 * Restores frontmatter and masked [[PLATO_BLOCK_i]] placeholders in formatted text.
 */
export function restorePreservedBlocks(
  formattedBody: string,
  masked: MaskedMarkdownBlocks,
): { markdown: string; missingBlockTokens: string[] } {
  const missingBlockTokens: string[] = [];
  let restored = formattedBody.replace(/\r\n/g, "\n").trim();

  for (let i = 0; i < masked.blocks.length; i++) {
    const token = `[[PLATO_BLOCK_${i}]]`;
    if (restored.includes(token)) {
      restored = restored.split(token).join(masked.blocks[i]);
    } else {
      missingBlockTokens.push(token);
    }
  }

  if (masked.frontmatter) {
    const fmTrimmed = masked.frontmatter.replace(/\n+$/, "");
    restored = restored ? `${fmTrimmed}\n\n${restored}` : fmTrimmed;
  }

  return { markdown: restored, missingBlockTokens };
}

const STRIPPED_OPEN_LATEX_RE =
  /\[(?=\s*\\(?:text|textbf|textit|mathrm|mathbf|frac|sqrt|sum|int|prod|left|right|rightarrow|longrightarrow|leftarrow|leftrightarrow|uparrow|downarrow|le|ge|approx|neq|times|div|cdot)\b)/i;

export function containsNotebookLmLatex(text: string): boolean {
  if (!text) return false;
  return text.includes("\\[") || text.includes("\\(") || STRIPPED_OPEN_LATEX_RE.test(text);
}

/**
 * Converts NotebookLM / ChatGPT LaTeX delimiters (`\[...\]`, `[\text{...}\]`,
 * and `\(...\)`) into Obsidian-compatible MathJax (`$$...$$` and `$...$`),
 * leaving code blocks and inline code spans untouched.
 */
export function normalizeNotebookLmLatex(markdown: string): string {
  if (!containsNotebookLmLatex(markdown)) {
    return markdown;
  }

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const codeTokens: string[] = [];
  const stashCode = (raw: string): string => {
    const tok = `\u0000PLATO_CODE_${codeTokens.length}\u0000`;
    codeTokens.push(raw);
    return tok;
  };

  // Mask fenced code blocks first
  const outLines: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const fence = lines[i].match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const ch = fence[1][0];
      const len = fence[1].length;
      const closeRe = new RegExp(`^\\s*${ch}{${len},}\\s*$`);
      let end = i + 1;
      while (end < lines.length && !closeRe.test(lines[end])) end++;
      const block = lines.slice(i, Math.min(lines.length, end + 1)).join("\n");
      outLines.push(stashCode(block));
      i = end + 1;
      continue;
    }
    // Mask inline code spans on non-fenced lines
    outLines.push(lines[i].replace(/`+[^`\n]*`+/g, (m) => stashCode(m)));
    i++;
  }

  let working = outLines.join("\n");

  // Recover stripped opening backslash before display math (e.g. `[\text{...}\]` -> `\[\text{...}\]`)
  working = working.replace(
    /\[(?=\s*\\(?:text|textbf|textit|mathrm|mathbf|frac|sqrt|sum|int|prod|left|right|rightarrow|longrightarrow|leftarrow|leftrightarrow|uparrow|downarrow|le|ge|approx|neq|times|div|cdot)\b)([^\n]*?)\\\]/g,
    "\\[$1\\]",
  );

  // 1. Convert inline \(...\) -> $...$ (trim inner whitespace so Obsidian parses it cleanly)
  working = working.replace(/\\\(([^\n]*?)\\\)/g, (full, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return full;
    return `$${trimmed}$`;
  });

  // 2. Convert display \[...\] -> $$...$$ cleanly on standalone indented lines
  const transformedLines: string[] = [];
  const splitWorking = working.split("\n");

  const getChildIndent = (line: string): string => {
    const bqMatch = line.match(/^((?:\s*>\s*)+)/);
    if (bqMatch) return bqMatch[1];
    const listMatch = line.match(/^(\s*)(?:[-*+]|\d+[.)])\s+/);
    if (listMatch) return `${listMatch[1]}    `;
    const wsMatch = line.match(/^(\s*)/);
    return wsMatch ? wsMatch[1] : "";
  };

  for (let li = 0; li < splitWorking.length; li++) {
    let curLine = splitWorking[li];
    if (!curLine.includes("\\[")) {
      transformedLines.push(curLine);
      continue;
    }

    // Check if \[...\] spans multiple lines starting on curLine
    const startIdx = curLine.indexOf("\\[");
    let endLineIdx = li;
    let endColIdx = curLine.indexOf("\\]", startIdx + 2);
    while (endColIdx === -1 && endLineIdx + 1 < splitWorking.length && endLineIdx - li < 20) {
      endLineIdx++;
      endColIdx = splitWorking[endLineIdx].indexOf("\\]");
    }

    if (endColIdx === -1) {
      transformedLines.push(curLine);
      continue;
    }

    const beforeText = curLine.slice(0, startIdx);
    const childIndent = getChildIndent(curLine);
    let mathInner = "";
    let afterText = "";

    if (endLineIdx === li) {
      mathInner = curLine.slice(startIdx + 2, endColIdx).trim();
      afterText = curLine.slice(endColIdx + 2).trim();
    } else {
      const pieces = [curLine.slice(startIdx + 2)];
      for (let k = li + 1; k < endLineIdx; k++) pieces.push(splitWorking[k]);
      pieces.push(splitWorking[endLineIdx].slice(0, endColIdx));
      mathInner = pieces.join("\n").trim();
      afterText = splitWorking[endLineIdx].slice(endColIdx + 2).trim();
      li = endLineIdx;
    }

    const onlyPrefix = /^[\s>]*$/.test(beforeText);
    if (onlyPrefix) {
      const prefix = beforeText;
      transformedLines.push(`${prefix}$$`);
      for (const ml of mathInner.split("\n")) {
        transformedLines.push(`${prefix}${ml.trimEnd()}`);
      }
      transformedLines.push(`${prefix}$$`);
      if (afterText) {
        transformedLines.push(`${prefix}${afterText}`);
      }
    } else {
      transformedLines.push(beforeText.trimEnd());
      transformedLines.push(`${childIndent}$$`);
      for (const ml of mathInner.split("\n")) {
        transformedLines.push(`${childIndent}${ml.trimEnd()}`);
      }
      transformedLines.push(`${childIndent}$$`);
      if (afterText) {
        transformedLines.push(`${childIndent}${afterText}`);
      }
    }
  }

  let restored = transformedLines.join("\n");
  for (let idx = 0; idx < codeTokens.length; idx++) {
    restored = restored.split(`\u0000PLATO_CODE_${idx}\u0000`).join(codeTokens[idx]);
  }
  return restored;
}

/**
 * Splits long note bodies along blank lines or headings so each AI format pass
 * stays safely below model output token limits without truncating content.
 */
export function splitNoteIntoFormatChunks(body: string, maxChunkChars = 6000): string[] {
  const clean = body.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= maxChunkChars) return [clean];

  const blocks = clean.split(/\n{2,}/);
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const block of blocks) {
    const trimmedBlock = block.trim();
    if (!trimmedBlock) continue;

    // Hard-split unusually long single blocks line by line
    if (trimmedBlock.length > maxChunkChars) {
      if (current.length > 0) {
        chunks.push(current.join("\n\n"));
        current = [];
        currentLen = 0;
      }
      const subLines = trimmedBlock.split("\n");
      let lineBuf: string[] = [];
      let lineLen = 0;
      for (const l of subLines) {
        const add = lineBuf.length === 0 ? l.length : l.length + 1;
        if (lineLen + add > maxChunkChars && lineBuf.length > 0) {
          chunks.push(lineBuf.join("\n"));
          lineBuf = [l];
          lineLen = l.length;
        } else {
          lineBuf.push(l);
          lineLen += add;
        }
      }
      if (lineBuf.length > 0) chunks.push(lineBuf.join("\n"));
      continue;
    }

    const added = current.length === 0 ? trimmedBlock.length : trimmedBlock.length + 2;
    if (currentLen + added > maxChunkChars && current.length > 0) {
      chunks.push(current.join("\n\n"));
      current = [trimmedBlock];
      currentLen = trimmedBlock.length;
    } else {
      current.push(trimmedBlock);
      currentLen += added;
    }
  }

  if (current.length > 0) {
    chunks.push(current.join("\n\n"));
  }

  return chunks;
}

function tokenizePlainWords(markdownBody: string): string[] {
  return markdownBody
    .replace(/\[\[PLATO_BLOCK_\d+\]\]/g, " ")
    .replace(/`{1,3}[^`\n]*`{1,3}/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_~>`|\[\]()\-+=!]/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => /[a-z0-9\u0900-\u097f]/i.test(w));
}

/**
 * Verifies that auto-formatting preserved words and placeholder tokens
 * instead of summarizing, deleting, or truncating the user's notes.
 */
export function checkContentIntegrity(
  originalMaskedBody: string,
  formattedBody: string,
  expectedBlocks: number,
): ContentIntegrityResult {
  const origWords = tokenizePlainWords(originalMaskedBody);
  const fmtWords = tokenizePlainWords(formattedBody);
  const missingBlockTokens: string[] = [];

  for (let i = 0; i < expectedBlocks; i++) {
    const token = `[[PLATO_BLOCK_${i}]]`;
    if (!formattedBody.includes(token)) {
      missingBlockTokens.push(token);
    }
  }

  const ratio = origWords.length === 0 ? 1 : fmtWords.length / origWords.length;
  const wordCountOk = origWords.length < 15 ? fmtWords.length >= Math.max(1, origWords.length - 3) : ratio >= 0.84;

  return {
    ok: missingBlockTokens.length === 0 && wordCountOk,
    originalWords: origWords.length,
    formattedWords: fmtWords.length,
    ratio,
    missingBlockTokens,
  };
}

/**
 * Removes any outer code fence accidentally emitted by AI around formatted Markdown.
 */
export function unwrapFormattedMarkdown(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return (m ? m[1] : trimmed).trim();
}

/**
 * Resolves the active topic/section for a selection: if the user selected a heading line,
 * captures the entire section under that heading down to the next same/higher heading.
 */
export function extractSectionForSelection(params: {
  noteTitle: string;
  noteText: string;
  selection: string;
  startLine?: number;
}): ExtractedTopicSection {
  const lines = params.noteText.replace(/\r\n/g, "\n").split("\n");
  let startLineIdx =
    params.startLine !== undefined ? Math.max(0, Math.min(params.startLine - 1, lines.length - 1)) : -1;

  if (startLineIdx < 0) {
    const found = findSelectionOffsetsInMarkdown(params.noteText, params.selection);
    if (found) {
      startLineIdx = params.noteText.slice(0, found.start).split(/\r?\n/).length - 1;
    }
  }

  if (startLineIdx >= 0 && startLineIdx < lines.length) {
    const headingMatch = lines[startLineIdx].match(/^(#{1,6})\s+(.+?)\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingTitle = headingMatch[2].replace(/\s+#+$/, "").trim();
      let endIdx = lines.length - 1;
      for (let i = startLineIdx + 1; i < lines.length; i++) {
        const nextH = lines[i].match(/^(#{1,6})\s+/);
        if (nextH && nextH[1].length <= level) {
          endIdx = i - 1;
          break;
        }
      }
      const sectionBody = lines.slice(startLineIdx, endIdx + 1).join("\n").trim();
      return {
        title: headingTitle || params.noteTitle,
        isHeadingSelection: true,
        headingLineIndex: startLineIdx,
        sectionText: sectionBody,
      };
    }

    // If selection is a non-heading passage, include enclosing heading + surrounding lines for meaning
    let enclosingHeadingIdx: number | null = null;
    let enclosingTitle = params.noteTitle;
    let enclosingLevel = 6;
    for (let i = startLineIdx; i >= 0; i--) {
      const hm = lines[i].match(/^(#{1,6})\s+(.+?)\s*$/);
      if (hm) {
        enclosingHeadingIdx = i;
        enclosingLevel = hm[1].length;
        enclosingTitle = hm[2].replace(/\s+#+$/, "").trim();
        break;
      }
    }

    let sectionEndIdx = lines.length - 1;
    if (enclosingHeadingIdx !== null) {
      for (let i = enclosingHeadingIdx + 1; i < lines.length; i++) {
        const nextH = lines[i].match(/^(#{1,6})\s+/);
        if (nextH && nextH[1].length <= enclosingLevel) {
          sectionEndIdx = i - 1;
          break;
        }
      }
    }

    const sectionSlice =
      enclosingHeadingIdx !== null
        ? lines.slice(enclosingHeadingIdx, sectionEndIdx + 1).join("\n").trim()
        : params.selection.trim();

    const clippedContext =
      sectionSlice.length <= 5500
        ? sectionSlice
        : `${enclosingTitle ? `Topic: ${enclosingTitle}\n\n` : ""}${params.selection.trim()}`;

    return {
      title: enclosingTitle || params.noteTitle,
      isHeadingSelection: false,
      headingLineIndex: null,
      sectionText: clippedContext,
    };
  }

  return {
    title: params.noteTitle,
    isHeadingSelection: false,
    headingLineIndex: null,
    sectionText: params.selection.trim(),
  };
}

function sanitizeMindmapLabel(raw: string, stripParens = false): string {
  let text = raw
    .trim()
    .replace(/^"+|"+$/g, "")
    .replace(/[*_`]/g, "")
    .replace(/"/g, "'")
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/[{}]/g, "")
    .replace(/[<>]/g, " ")
    .replace(/;/g, ",");
  if (stripParens) {
    text = text.replace(/\(/g, " - ").replace(/\)/g, " ");
  }
  return text.replace(/\s+/g, " ").replace(/^[-:\s]+|[-:\s]+$/g, "").trim() || "Topic";
}

function extractMindmapRawLabel(trimmedLine: string): string {
  const withoutBullet = trimmedLine.replace(/^[-*+]\s+/, "").trim();
  const idShapes = [
    /^[A-Za-z_][A-Za-z0-9_-]*\s*\(\((.+)\)\)\s*$/,
    /^[A-Za-z_][A-Za-z0-9_-]*\s*\["(.+)"\]\s*$/,
    /^[A-Za-z_][A-Za-z0-9_-]*\s*\[(.+)\]\s*$/,
    /^[A-Za-z_][A-Za-z0-9_-]*\s*\("(.+)"\)\s*$/,
    /^[A-Za-z_][A-Za-z0-9_-]*\s*\((.+)\)\s*$/,
    /^[A-Za-z_][A-Za-z0-9_-]*\s*\{\{?(.+?)\}?\}\s*$/,
  ];
  for (const re of idShapes) {
    const m = withoutBullet.match(re);
    if (m) return m[1];
  }
  return withoutBullet;
}

function normalizeMindmapLines(rawLines: string[]): string[] {
  const nodeEntries: Array<{ indent: number; label: string }> = [];

  for (const rawLine of rawLines) {
    const expanded = rawLine.replace(/\t/g, "  ");
    const indent = expanded.match(/^ */)?.[0].length ?? 0;
    const trim = expanded.trim();
    if (!trim || trim.startsWith("%%") || /^mindmap\b/i.test(trim)) continue;
    // Skip accidentally mixed flowchart syntax or icon directives that break mindmap parser
    if (
      /^(?:classDef\s|class\s|style\s|subgraph\s|linkStyle\s|direction\s|::icon\(|end\s*$)/i.test(trim) ||
      /(?:-->|-.->|==>|---)/.test(trim)
    ) {
      continue;
    }
    const cleanBody = trim.replace(/::icon\([^)]*\)/gi, "").replace(/:::[A-Za-z0-9_-]+/g, "").trim();
    if (!cleanBody) continue;
    const rawLabel = extractMindmapRawLabel(cleanBody);
    const label = sanitizeMindmapLabel(rawLabel, nodeEntries.length === 0);
    if (label) {
      nodeEntries.push({ indent, label });
    }
  }

  if (nodeEntries.length === 0) return [];

  const out: string[] = ["mindmap"];
  const root = nodeEntries[0];
  out.push(`  root(("${root.label}"))`);

  const indentStack: number[] = [root.indent];
  for (let i = 1; i < nodeEntries.length; i++) {
    const entry = nodeEntries[i];
    const col = entry.indent;

    while (indentStack.length > 1 && col < indentStack[indentStack.length - 1]) {
      indentStack.pop();
    }
    if (col > indentStack[indentStack.length - 1]) {
      indentStack.push(col);
    }

    const depth = Math.max(1, indentStack.length - 1);
    out.push(`${"  ".repeat(depth + 1)}n${i}["${entry.label}"]`);
  }

  return out;
}

/**
 * Extracts, normalizes, quotes risky labels, and validates a Mermaid diagram block.
 */
export function sanitizeMermaidDiagram(rawOutput: string): SanitizedMermaidResult {
  const trimmed = rawOutput.trim();
  const fencedMatch = trimmed.match(/```(?:mermaid)?\s*\n([\s\S]*?)```/i);
  let body = (fencedMatch ? fencedMatch[1] : trimmed).trim();

  // Drop stray prose lines before the first %%{init or Mermaid diagram declaration
  const rawLines = body.split(/\r?\n/);
  let startIdx = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const t = rawLines[i].trim();
    if (!t) continue;
    if (t.startsWith("%%{init") || MERMAID_HEADER_RE.test(t)) {
      startIdx = i;
      break;
    }
  }
  const slicedLines = rawLines.slice(startIdx);
  body = slicedLines.join("\n").trim();

  if (!body) {
    return { valid: false, code: "", fencedMarkdown: "", error: "AI returned an empty diagram." };
  }

  // Verify a diagram header exists (ignoring leading %%{init...}%% lines)
  const checkLines = slicedLines.map((l) => l.trim()).filter(Boolean);
  const headerLine = checkLines.find((l) => !l.startsWith("%%"));
  if (!headerLine || !MERMAID_HEADER_RE.test(headerLine)) {
    return {
      valid: false,
      code: body,
      fencedMarkdown: "",
      error: "Output did not start with a valid Mermaid diagram type (flowchart / mindmap).",
    };
  }

  const isMindmap = /^mindmap\b/i.test(headerLine);
  if (isMindmap) {
    const normalized = normalizeMindmapLines(slicedLines);
    if (normalized.length < 2) {
      return { valid: false, code: body, fencedMarkdown: "", error: "Mindmap had no valid nodes." };
    }
    const cleanMindmap = normalized.join("\n");
    return {
      valid: true,
      code: cleanMindmap,
      fencedMarkdown: ["```mermaid", cleanMindmap, "```"].join("\n"),
    };
  }

  // Normalize flowchart double-double quotes & unquoted labels with risky punctuation
  const fixedLines = slicedLines.map((rawLine) => {
    const trim = rawLine.trim();
    if (!trim || trim.startsWith("%%") || /^(?:classDef|class|style|subgraph|end|linkStyle)\b/i.test(trim)) {
      return rawLine;
    }
    let line = rawLine.replace(/\[""+([^\]"\n]*)""+\]/g, '["$1"]');
    line = line.replace(/(\b[A-Za-z0-9_]+)\[([^\]"\n]+)\]/g, (_m, id: string, inner: string) => {
      if (/[():;<>]/.test(inner)) {
        const cleanInner = inner.replace(/"/g, "'").trim();
        return `${id}["${cleanInner}"]`;
      }
      return `${id}[${inner}]`;
    });
    return line;
  });

  body = fixedLines.join("\n").trim();
  if (!checkLines[0]?.startsWith("%%{init")) {
    body = `${MERMAID_LIGHT_INIT}\n${body}`;
  }

  return {
    valid: true,
    code: body,
    fencedMarkdown: ["```mermaid", body, "```"].join("\n"),
  };
}

/**
 * Inserts a whole-note Mermaid flowchart at the very top of content (right below YAML frontmatter).
 */
export function insertMermaidAtTopOfNote(noteText: string, fencedMermaid: string): string {
  const normalized = noteText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let insertLine = 0;

  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === "---" || t === "...") {
        insertLine = i + 1;
        break;
      }
    }
  }

  // Advance past immediate blank lines after frontmatter
  while (insertLine < lines.length && lines[insertLine].trim() === "") {
    insertLine++;
  }

  const blockLines = fencedMermaid.trim().split("\n");
  const before = lines.slice(0, insertLine);
  const after = lines.slice(insertLine);
  while (before.length > 0 && before[before.length - 1].trim() === "") {
    before.pop();
  }
  while (after.length > 0 && after[0].trim() === "") {
    after.shift();
  }

  const out: string[] = [];
  if (before.length > 0) {
    out.push(...before, "");
  }
  out.push(...blockLines);
  if (after.length > 0) {
    out.push("", ...after);
  }
  return out.join("\n");
}

/**
 * Inserts a topic Mermaid diagram immediately below a selected heading (or below a selected passage).
 */
export function insertMermaidAfterSelection(params: {
  noteText: string;
  selection: string;
  fencedMermaid: string;
  headingLineIndex?: number | null;
}): string {
  const normalized = params.noteText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let targetLine = -1;

  if (
    params.headingLineIndex !== undefined &&
    params.headingLineIndex !== null &&
    params.headingLineIndex >= 0 &&
    params.headingLineIndex < lines.length
  ) {
    targetLine = params.headingLineIndex;
  } else {
    const found = findSelectionOffsetsInMarkdown(normalized, params.selection);
    if (found) {
      targetLine = normalized.slice(0, found.end).split("\n").length - 1;
      // If selection isn't a heading, walk past any remaining lines of the same paragraph
      if (!/^#{1,6}\s+/.test(lines[targetLine]?.trim() ?? "")) {
        while (targetLine + 1 < lines.length && lines[targetLine + 1].trim()) {
          const nextTrim = lines[targetLine + 1].trim();
          if (/^#{1,6}\s+/.test(nextTrim) || /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(nextTrim)) break;
          targetLine++;
        }
      }
    }
  }

  if (targetLine < 0) {
    return insertMermaidAtTopOfNote(normalized, params.fencedMermaid);
  }

  const insertAt = Math.min(targetLine + 1, lines.length);
  const blockLines = params.fencedMermaid.trim().split("\n");
  const needsLeadingBlank = insertAt > 0 && lines[insertAt - 1].trim() !== "";
  const needsTrailingBlank = insertAt < lines.length && lines[insertAt].trim() !== "";

  lines.splice(
    insertAt,
    0,
    ...(needsLeadingBlank ? [""] : []),
    ...blockLines,
    ...(needsTrailingBlank ? [""] : []),
  );

  return lines.join("\n");
}
