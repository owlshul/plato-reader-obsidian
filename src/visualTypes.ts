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
  "Act as a subject specialist & visual storyteller. Ignore Markdown headings—read and deeply grasp the full topic first, verifying key facts online. Smartly decide how many visuals this note truly needs (e.g., 2-5 core scenes, not one per heading) and briefly list Visual 1, 2, etc. (what story/concept each explains). NEVER turn bullets into colorful text boxes. Generate Visual 1 ONLY right now: a clean hand-drawn notebook scene that explains the idea like a story—concrete metaphors, cause-and-effect action, and short labels around the sketch so the image alone builds vivid mental recall. Wait for 'next':";

export const DEFAULT_AI_MODE_PROMPT_TAGS: AiModePromptTag[] = [
  { label: "ELI5", prompt: "explain simply like I am 5 with intuitive analogies" },
  { label: "Examples", prompt: "illustrate with concrete real-world examples and case studies" },
  { label: "Compare", prompt: "compare key points and differences clearly" },
  { label: "UPSC", prompt: "explain for UPSC Mains with key articles and scholars" },
  { label: "Bullets", prompt: "summarize in crisp high-yield bullet points" },
];
