export type ImageEmbedMode = "url" | "download";

export interface AiModePromptTag {
  label: string;
  prompt: string;
}

export type VisualCategory =
  | "HISTORICAL PHOTOGRAPHS"
  | "PORTRAITS"
  | "HISTORICAL DOCUMENTS"
  | "MAPS"
  | "POLITICAL CARTOONS AND POSTERS"
  | "CONCEPTUAL DIAGRAMS"
  | "CONTEMPORARY PHOTOGRAPHS";

export type VisualPriority = "high" | "medium" | "low";

export interface VisualConceptSuggestion {
  id: string;
  concept: string;
  relatedText: string;
  anchorHeading?: string;
  anchorSnippet?: string;
  wikipediaTitle?: string;
  visualObjective: string;
  imageCategory: string;
  primarySearchQuery: string;
  alternativeSearchQueries: string[];
  searchQueries: string[];
  preferredSources: string[];
  placementInstruction: string;
  academicRelevance: string;
  historicalAccuracyRequirements: string[];
  priority: VisualPriority;
  caption: string;
  contextExcerpt?: string;
}

export type ImageSourceName =
  | "Google"
  | "Wikipedia"
  | "Wikimedia"
  | "DuckDuckGo"
  | "Openverse"
  | "Serper"
  | "SearXNG"
  | "Brave";

export interface ImageCandidate {
  url: string;
  thumbnailUrl: string;
  title: string;
  source: ImageSourceName;
  sourcePageUrl?: string;
  width: number;
  height: number;
  mime?: string;
  description?: string;
  license?: string;
  attribution?: string;
}

export interface GallerySlide {
  url: string;
  thumbnailUrl?: string;
  sourcePageUrl?: string;
  source?: string;
  title?: string;
}

export interface VisualGalleryData {
  concept: string;
  caption?: string;
  captionPrefix?: string;
  widthPx: number;
  includeCaptions?: boolean;
  includeSourceLinks?: boolean;
  activeIndex: number;
  slides: GallerySlide[];
}

export interface PlannedVisualItem {
  suggestion: VisualConceptSuggestion;
  candidates: ImageCandidate[];
  selectedIndex: number;
  enabled: boolean;
  caption: string;
  widthPx: number;
  relevanceNote?: string;
}

export interface HttpResponse {
  status: number;
  text: string;
  json: unknown;
  arrayBuffer: ArrayBuffer;
}

export type HttpRequestFn = (params: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}) => Promise<HttpResponse>;

export interface VisualSearchConfig {
  enableWikipedia: boolean;
  enableWikimedia: boolean;
  enableDuckDuckGo: boolean;
  enableOpenverse: boolean;
  enableSerper: boolean;
  enableSearxng: boolean;
  searxngUrl: string;
  enableBrave: boolean;
  serperApiKey?: string;
  braveApiKey?: string;
}

export const DEFAULT_QUICK_IMAGE_TAGS: string[] = [
  "visual",
  "diagram",
  "flowchart",
  "portrait",
  "UPSC",
];

export const DEFAULT_NOTE_VISUALS_AI_PROMPT =
  "Find the best educational images, diagrams, charts, flowcharts, maps, portraits, and UPSC/study visuals that would enhance these notes and make learning deeper and clearer. Show the best matching images in your output organized by each topic in my notes:";

export const DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT =
  "Act as a subject specialist. Ignore Markdown headings—read and grasp the full topic first, verifying facts online. Smartly decide how many core visuals are truly needed (not one per heading) and briefly list Visual 1, 2, etc. No colorful bullet-card boxes and no forced fictional stories. Generate Visual 1 ONLY right now: a clean, uncluttered hand-drawn notebook diagram/model that visually explains how the concepts work & contrast—with brief labels around it and a clear core structure I can easily replicate in an exam. Wait for 'next':";

export const DEFAULT_AI_MODE_PROMPT_TAGS: AiModePromptTag[] = [
  { label: "ELI5", prompt: "explain simply like I am 5 with intuitive analogies" },
  { label: "Examples", prompt: "illustrate with concrete real-world examples and case studies" },
  { label: "Compare", prompt: "compare key points and differences clearly" },
  { label: "UPSC", prompt: "explain for UPSC Mains with key articles and scholars" },
  { label: "Bullets", prompt: "summarize in crisp high-yield bullet points" },
];
