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

export function buildNoteImagesAiPrompt(
  noteTitle: string,
  markdownContent: string,
  maxNoteChars = 9500,
): string {
  let body = markdownContent;
  if (body.startsWith("---\n") || body.startsWith("---\r\n")) {
    const endIdx = body.indexOf("\n---", 3);
    if (endIdx !== -1) {
      body = body.slice(endIdx + 4);
    }
  }
  body = body
    .replace(/```visual-gallery[\s\S]*?```/gi, "")
    .replace(/!\[\[[^\]]+\]\]/g, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const clipped =
    body.length > maxNoteChars
      ? `${body.slice(0, maxNoteChars).trim()}\n\n[Note truncated]`
      : body;

  return [
    "Find the best educational images, diagrams, charts, flowcharts, maps, portraits, and UPSC/study visuals that would enhance these notes and make learning deeper and clearer. Show the best matching images in your output organized by each topic in my notes:",
    "",
    `Note: ${noteTitle}`,
    clipped,
  ].join("\n");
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
