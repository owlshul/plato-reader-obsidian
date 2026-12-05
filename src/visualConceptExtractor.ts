import type { PlatoAIService } from "./aiService";
import type { PlatoReaderSettings } from "./types";
import type { VisualConceptSuggestion, VisualPriority } from "./visualTypes";

function stripFrontmatterAndImages(markdown: string): string {
  let body = markdown;
  if (body.startsWith("---\n") || body.startsWith("---\r\n")) {
    const endIdx = body.indexOf("\n---", 3);
    if (endIdx !== -1) {
      body = body.slice(endIdx + 4);
    }
  }
  body = body.replace(/!\[\[[^\]]+\]\]/g, "");
  body = body.replace(/!\[[^\]]*\]\([^)]+\)/g, "");
  return body.trim();
}

export function extractJsonArray(rawText: string): unknown[] {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown[] }).items)) {
      return (parsed as { items: unknown[] }).items;
    }
  } catch {
    // Fallback: slice first [...] block
  }

  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start >= 0 && end > start) {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (Array.isArray(parsed)) return parsed;
  }

  throw new Error("AI did not return a valid JSON list of visual suggestions.");
}

function normalizePriority(val: unknown): VisualPriority {
  const lower = String(val ?? "").toLowerCase().trim();
  if (lower === "low") return "low";
  if (lower === "medium") return "medium";
  return "high";
}

function priorityRank(p: VisualPriority): number {
  if (p === "high") return 0;
  if (p === "medium") return 1;
  return 2;
}

function findContextExcerpt(markdownBody: string, anchorHeading?: string, relatedText?: string): string {
  const paragraphs = markdownBody
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (relatedText) {
    const needle = relatedText.slice(0, 48).toLowerCase();
    const hit = paragraphs.find((p) => p.toLowerCase().includes(needle));
    if (hit) return hit.slice(0, 700);
  }
  if (anchorHeading) {
    const hNeedle = anchorHeading.toLowerCase();
    const idx = paragraphs.findIndex((p) => p.toLowerCase().includes(hNeedle));
    if (idx >= 0) {
      return paragraphs.slice(idx, idx + 2).join("\n\n").slice(0, 700);
    }
  }
  return paragraphs[0]?.slice(0, 700) ?? "";
}

const STAGE1_SYSTEM_PROMPT = `ROLE: Visual Concept Planner for study notes.
Identify sections of the note that genuinely benefit from a visual image (diagram, chart, portrait, map, historical photograph, document) AND write natural, human Google-Images-style queries.

RULES:
1. Prefer conceptually rich diagrams, charts, mindmaps, portraits of people, historical photos, and clear maps — NEVER recommend generic stock clip-art or generic flags/emblems.
2. Write short, natural 3-6 word search queries (e.g. "basic structure doctrine infographic", "writs indian constitution chart", "antonio gramsci portrait").
3. Include exact verbatim "anchor_heading" (without # or ==) and "related_text" (verbatim phrase from the paragraph) so the image sits cleanly below the right section.
4. Pick 2 to 4 genuinely helpful visual moments.

OUTPUT FORMAT:
Return ONLY a valid JSON array. Every object MUST include:
{
  "concept": "",
  "related_text": "",
  "anchor_heading": "",
  "visual_objective": "",
  "image_category": "CONCEPTUAL DIAGRAMS | PORTRAITS | MAPS | HISTORICAL DOCUMENTS | POLITICAL CARTOONS AND POSTERS",
  "primary_search_query": "",
  "alternative_search_queries": ["", ""],
  "wikipedia_title": "",
  "preferred_sources": ["DuckDuckGo", "Wikimedia Commons"],
  "placement_instruction": "",
  "academic_relevance": "",
  "historical_accuracy_requirements": [],
  "priority": "high"
}`;

export async function analyzeNoteForVisuals(params: {
  noteTitle: string;
  markdownContent: string;
  maxImages: number;
  settings: PlatoReaderSettings;
  aiService: PlatoAIService;
  signal?: AbortSignal;
}): Promise<VisualConceptSuggestion[]> {
  const cleanBody = stripFrontmatterAndImages(params.markdownContent);
  if (!cleanBody || cleanBody.length < 40) {
    throw new Error("Note is too short to extract visual concepts from.");
  }

  const truncated =
    cleanBody.length > 14000
      ? `${cleanBody.slice(0, 14000)}\n\n[Note truncated for analysis]`
      : cleanBody;

  const userPrompt = [
    `Analyze the Obsidian note "${params.noteTitle}" and recommend at most ${params.maxImages} high-priority visual opportunities (fewer if fewer concepts are genuinely visual).`,
    "",
    "Note content:",
    "<<<NOTE>>>",
    truncated,
    "<<<END_NOTE>>>",
  ].join("\n");

  const res = await params.aiService.runPrompt({
    systemPrompt: STAGE1_SYSTEM_PROMPT,
    userPrompt,
    settings: params.settings,
    signal: params.signal,
  });

  const rawItems = extractJsonArray(res.text);
  const parsed: VisualConceptSuggestion[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i] as Record<string, unknown>;
    if (!item || typeof item !== "object") continue;

    const concept = String(item.concept ?? "").trim();
    const relatedText = String(item.related_text ?? item.anchorSnippet ?? "").trim();
    const anchorHeading =
      typeof (item.anchor_heading ?? item.anchorHeading) === "string"
        ? String(item.anchor_heading ?? item.anchorHeading)
            .replace(/^#+\s*/, "")
            .replace(/==|\*\*/g, "")
            .trim()
        : undefined;
    const visualObjective = String(item.visual_objective ?? concept).trim();
    const imageCategory = String(item.image_category ?? "CONCEPTUAL DIAGRAMS").trim();
    const primaryQuery = String(item.primary_search_query ?? "").trim();
    const altQueries = Array.isArray(item.alternative_search_queries)
      ? item.alternative_search_queries.map((q) => String(q).trim()).filter(Boolean)
      : [];
    const fallbackQueries = Array.isArray(item.searchQueries)
      ? item.searchQueries.map((q) => String(q).trim()).filter(Boolean)
      : [];

    const searchQueries = Array.from(
      new Set([primaryQuery, ...altQueries, ...fallbackQueries].filter(Boolean)),
    ).slice(0, 3);

    if (!concept || searchQueries.length === 0) continue;

    const wikipediaTitle =
      typeof (item.wikipedia_title ?? item.wikipediaTitle) === "string"
        ? String(item.wikipedia_title ?? item.wikipediaTitle).trim()
        : undefined;
    const preferredSources = Array.isArray(item.preferred_sources)
      ? item.preferred_sources.map((s) => String(s).trim()).filter(Boolean)
      : ["DuckDuckGo", "Wikimedia Commons"];
    const placementInstruction = String(item.placement_instruction ?? "").trim();
    const academicRelevance = String(item.academic_relevance ?? item.reason ?? "").trim();
    const historicalAccuracyRequirements = Array.isArray(item.historical_accuracy_requirements)
      ? item.historical_accuracy_requirements.map((r) => String(r).trim()).filter(Boolean)
      : [];
    const priority = normalizePriority(item.priority);

    parsed.push({
      id: `vis-${i + 1}`,
      concept,
      relatedText,
      anchorHeading: anchorHeading || undefined,
      anchorSnippet: relatedText || undefined,
      wikipediaTitle: wikipediaTitle || undefined,
      visualObjective,
      imageCategory,
      primarySearchQuery: primaryQuery || searchQueries[0],
      alternativeSearchQueries: altQueries,
      searchQueries,
      preferredSources,
      placementInstruction,
      academicRelevance,
      historicalAccuracyRequirements,
      priority,
      caption: academicRelevance || concept,
      contextExcerpt: findContextExcerpt(cleanBody, anchorHeading, relatedText),
    });
  }

  return parsed
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority))
    .slice(0, params.maxImages);
}
