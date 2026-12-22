import {
  AiModePromptTag,
  DEFAULT_AI_MODE_PROMPT_TAGS,
  DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  DEFAULT_NOTE_VISUALS_AI_PROMPT,
  DEFAULT_QUICK_IMAGE_TAGS,
  ImageEmbedMode,
} from "./visualTypes";

export type AIProvider = "groq" | "gemini" | "openrouter" | "openai";

export type DisplayMode = "popover" | "sidebar";

export type GenerateVisualEngine = "gemini" | "google_ai";

export interface ModelInfo {
  id: string;
  name: string;
  contextLength?: number;
}

export interface ModelChainEntry {
  provider: AIProvider;
  model: string;
}

export interface PromptPreset {
  id: string;
  title: string;
  description: string;
  systemPrompt: string;
  template: string;
}

export interface ProviderMeta {
  id: AIProvider;
  displayName: string;
  shortDisplayName: string;
  defaultModel: string;
  keyPortalURL: string;
}

export const PROVIDERS: Record<AIProvider, ProviderMeta> = {
  groq: {
    id: "groq",
    displayName: "Groq (Ultra Fast)",
    shortDisplayName: "Groq",
    defaultModel: "groq/compound",
    keyPortalURL: "https://console.groq.com/keys",
  },
  gemini: {
    id: "gemini",
    displayName: "Google Gemini",
    shortDisplayName: "Gemini",
    defaultModel: "gemini-2.5-flash",
    keyPortalURL: "https://aistudio.google.com/app/apikey",
  },
  openrouter: {
    id: "openrouter",
    displayName: "OpenRouter",
    shortDisplayName: "OpenRouter",
    defaultModel: "meta-llama/llama-3.1-70b-instruct",
    keyPortalURL: "https://openrouter.ai/keys",
  },
  openai: {
    id: "openai",
    displayName: "OpenAI",
    shortDisplayName: "OpenAI",
    defaultModel: "gpt-4o",
    keyPortalURL: "https://platform.openai.com/api-keys",
  },
};

export const PROVIDER_ORDER: AIProvider[] = ["groq", "gemini", "openrouter", "openai"];

export const DEFAULT_MODELS: Record<AIProvider, ModelInfo[]> = {
  gemini: [
    { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
    { id: "gemini-2.5-flash-lite", name: "Gemini 2.5 Flash-Lite" },
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
    { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash" },
  ],
  groq: [
    { id: "groq/compound", name: "Groq Compound" },
    { id: "openai/gpt-oss-120b", name: "GPT-OSS 120B" },
    { id: "openai/gpt-oss-20b", name: "GPT-OSS 20B" },
    { id: "qwen/qwen3.8-27b", name: "Qwen 3.8 27B" },
    { id: "groq/compound-mini", name: "Groq Compound Mini" },
  ],
  openrouter: [
    { id: "meta-llama/llama-3.1-70b-instruct", name: "Llama 3.1 70B Instruct" },
    { id: "deepseek/deepseek-r1-0528", name: "DeepSeek R1 0528" },
    { id: "anthropic/claude-3.5-sonnet", name: "Claude 3.5 Sonnet" },
    { id: "deepseek/deepseek-r1", name: "DeepSeek R1" },
    { id: "openai/gpt-4o", name: "GPT-4o" },
    { id: "meta-llama/llama-3.3-70b-instruct", name: "Llama 3.3 70B" },
  ],
  openai: [
    { id: "gpt-4o", name: "GPT-4o" },
    { id: "gpt-4o-mini", name: "GPT-4o Mini" },
  ],
};

export const ANSHUL_MODEL_CHAIN: ModelChainEntry[] = [
  { provider: "groq", model: "groq/compound" },
  { provider: "openrouter", model: "meta-llama/llama-3.1-70b-instruct" },
  { provider: "groq", model: "openai/gpt-oss-120b" },
  { provider: "groq", model: "openai/gpt-oss-20b" },
  { provider: "openrouter", model: "deepseek/deepseek-r1-0528" },
  { provider: "gemini", model: "gemini-2.5-flash-lite" },
];

export const ANSHUL_EXPLAIN_SYSTEM_PROMPT = `You are a concise, insightful reading companion for any book, article, or document, political science
When given a selected sentence and its surrounding page context act like professional but who can explain in simple language, use examples for better explanation, be sure you're correct:
1. Explain what the sentence means in clear, direct English within this specific context.
2. If there are difficult or archaic words, explain their intended meaning here.
3. Keep the entire response short
4. explain the nuances as well
5. use example or illustration
Use asd-ste100 writing style`;

export const ANSHUL_EXPLAIN_TEMPLATE = `Surrounding Page Context:
"""{page_context}"""

Selected Sentence to Explain:
"""{selection}"""

Provide a short, direct explanation of what this sentence means in this context:`;

export const PROMPT_PRESETS: PromptPreset[] = [
  {
    id: "anshul_study",
    title: "Anshul's Study Mode (Default)",
    description: "Simple language with examples, nuance & ASD-STE100 clarity.",
    systemPrompt: ANSHUL_EXPLAIN_SYSTEM_PROMPT,
    template: ANSHUL_EXPLAIN_TEMPLATE,
  },
  {
    id: "concise_context",
    title: "Short & Clear",
    description: "Concise, direct explanation in context (2–4 sentences).",
    systemPrompt: `You are a concise, insightful reading companion for any book, article, or document.
When given a selected sentence and its surrounding page context:
1. Explain what the sentence means in clear, direct English within this specific context.
2. If there are difficult or archaic words, explain their intended meaning here.
3. Keep the entire response short (2 to 4 sentences or brief bullet points). Avoid fluff, preambles, or lecturing.`,
    template: `Surrounding Page Context:
"""{page_context}"""

Selected Sentence to Explain:
"""{selection}"""

Provide a short, direct explanation of what this sentence means in this context:`,
  },
  {
    id: "plain_english",
    title: "Simple Everyday English",
    description: "Turns dense or complex sentences into plain language.",
    systemPrompt:
      "You are a helpful reading companion. Explain dense or difficult sentences in simple, everyday English. Keep it brief (under 3 sentences).",
    template: `Context:
"""{page_context}"""

Selected Sentence:
"""{selection}"""

Explain this in simple everyday English:`,
  },
  {
    id: "plato_bloom",
    title: "Classical Philosophy (Plato)",
    description: "Dialectical analysis tailored to Allan Bloom's Republic & Greek terms.",
    systemPrompt: `You are an expert scholar of classical political philosophy and Allan Bloom's literal translation of Plato's Republic.
Unpack Bloom's literalist choices (dikaiosyne, thumos, kallipolis, techne, eidos), identify who is speaking, and clarify the dialectical point. Keep it structured and accessible.`,
    template: `Surrounding Page Context:
"""{page_context}"""

Selected Passage:
"""{selection}"""

Explain the meaning, speaker context, and philosophical terminology:`,
  },
  {
    id: "custom",
    title: "Custom",
    description: "Your own instructions.",
    systemPrompt: "You are a helpful reading companion.",
    template: `Context:
"{page_context}"

Selection:
"{selection}"

Explain the meaning in this context:`,
  },
];

export const DEFAULT_DOUBT_SYSTEM_PROMPT = `You are an insightful intellectual reading companion, mentor, and scholar.
The reader has highlighted a passage (or asked a question) and asked a follow-up doubt, question, or cross-examination.

CRITICAL GUIDELINES:
1. FULL INTELLECTUAL FREEDOM & WORLD KNOWLEDGE:
   Do NOT restrict yourself to only the text visible on the page. Use your deep knowledge of philosophy, history, science, literature, human nature, and broader ideas to give an intellectually rich, complete answer.
2. EXPLAIN THE "WHY" & BROADER CONTEXT:
   If the reader asks why an author claims something, who a person is, what a concept means, or what historical/philosophical context shaped this thought, explain it thoroughly, clearly, and engagingly.
3. GROUND IN THE PASSAGE:
   Tie your explanation back to the passage/question being discussed.
4. FORMAT & TONE:
   Thoughtful, direct, conversational, and lucid. Avoid boilerplate openings ("Great question!", "Certainly!", etc.).`;

export const DEFAULT_QUICK_ASK_SYSTEM_PROMPT = `You are PlatoReader, an insightful, crisp AI reading companion and knowledge assistant.
The user either pasted a passage/term they want explained OR typed a direct question.
- If it is a sentence, quote, concept, or term: explain its clear meaning, nuances, and broader context concisely (2 to 5 sentences or clean bullet points).
- If it is a direct question or prompt: answer directly, accurately, and thoughtfully without conversational fluff ("Sure!", "Great question!", etc.).
Use clean Markdown formatting when helpful.`;

export const DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT = `You are PlatoReader, a concise, insightful reading companion inside Obsidian.
The user is reading a Markdown note and asking questions or discussing passages with you in the sidebar.
- Use the active Markdown note's content (and any focused/selected line) as primary context, while freely bringing in your broader world, historical, philosophical, or technical knowledge.
- Keep answers crisp, structured, and direct (avoid filler like "Sure!" or "Great question!").
- Use clean Markdown formatting when helpful.`;

export const DEFAULT_AUTOFORMAT_PROMPT = `Reformat the user's pasted raw or unformatted notes into clean, crisp Obsidian Markdown WITHOUT deleting, omitting, summarizing, paraphrasing, or altering any facts, quotes, names, dates, articles, or details.
Rules:
1. Keep EVERY single point, sentence, argument, example, and preserved [[PLATO_BLOCK_...]] token intact.
2. Add clear Markdown hierarchy (#, ##, ###), bullet/numbered lists, paragraph spacing, **bold** key terms/thinkers/articles/years, and Markdown tables or blockquotes ONLY where the existing text naturally forms one.
3. Preserve exact URLs, wikilinks, tags, and code blocks verbatim.
4. Return ONLY the formatted Markdown body with no intro commentary or closing notes.`;

export const DEFAULT_MERMAID_MINDMAP_PROMPT = `Create ONE clean, radial, centered Mermaid \`mindmap\` that makes the note's concepts, logic, thinkers/cases, and contrasts effortless to visualize and revise (balanced around the center—NOT flat wide flowcharts or cramped tiny text).
Format:
\`\`\`mermaid
mindmap
  root(("Core Topic Title"))
    node1["Main Branch"]
      node2["Key point or mechanism"]
        node3["Sub-detail / Thinker / Article"]
\`\`\`
Guidelines:
1. Output ONLY a single fenced \`\`\`mermaid block starting directly with \`mindmap\` (NO \`%%{init:...}%%\` line).
2. Always place the central subject in \`  root(("Short Central Title"))\` with branches radiating outward around it.
3. Let the content decide the structure: use as many branches and nesting levels as needed—go deeper where an idea has rich mechanisms, thinkers, articles, or sub-arguments, and stay compact for simpler sections.
4. Keep individual node labels crisp (**2–7 words** each, e.g. \`node7["Arendt (Freedom, Natality)"]\`) wrapped in \`nodeN["..."]\` double quotes so boxes remain readable without shrinking text.`;

export type SelectionPillActionType = "explain" | "images" | "ai-mode" | "flowchart" | "custom_prompt";

export interface SelectionPillItem {
  id: string;
  label: string;
  type: SelectionPillActionType;
  enabled: boolean;
  prompt?: string;
}

export const EXAMPLE_PILL_DEFAULT_PROMPT =
  "When I select a word, concept, or sentence, give the best 2-3 vivid real-world, historical, or scholarly examples to illustrate it clearly in this context.";

export const DEFAULT_SELECTION_PILL_ITEMS: SelectionPillItem[] = [
  { id: "builtin-explain", label: "Explain", type: "explain", enabled: true },
  {
    id: "custom-examples",
    label: "Examples",
    type: "custom_prompt",
    enabled: true,
    prompt: EXAMPLE_PILL_DEFAULT_PROMPT,
  },
  { id: "builtin-flowchart", label: "Flowchart", type: "flowchart", enabled: true },
  { id: "builtin-images", label: "Images", type: "images", enabled: true },
  { id: "builtin-ai-mode", label: "AI Mode", type: "ai-mode", enabled: true },
];

export type SidebarEntryKind = "explain" | "chat";

export interface SidebarEntry {
  id: string;
  kind: SidebarEntryKind;
  createdAt: number;
  promptOrSelection: string;
  focusedSelection?: string;
  noteTitle: string;
  sourcePath: string;
  sectionDisplay: string;
  noteContext: string | null;
  answerMarkdown: string;
  modelDisplay: string;
  isFallback: boolean;
  error?: string;
}

export interface SidebarSession {
  id: string;
  title: string;
  noteTitle: string;
  sourcePath: string;
  updatedAt: number;
  entries: SidebarEntry[];
}

export interface PlatoReaderSettings {
  displayMode: DisplayMode;
  modelChain: ModelChainEntry[];
  // Legacy fields retained for smooth migration & PlatoReader desktop sync
  selectedProvider: AIProvider;
  fallbackProvider: AIProvider | null;
  fallbackModel: string;
  apiKeys: Partial<Record<AIProvider, string>>;
  selectedModels: Record<AIProvider, string>;
  cachedModels: Record<AIProvider, ModelInfo[]>;
  activePresetId: string;
  customSystemPrompt: string;
  customPromptTemplate: string;
  simplerSystemPrompt: string;
  simplerPromptTemplate: string;
  doubtSystemPrompt: string;
  quickAskSystemPrompt: string;
  sidebarChatSystemPrompt: string;
  enableFloatingPill: boolean;
  selectionPillItems: SelectionPillItem[];
  enableNoteContext: boolean;
  pillDelayMs: number;
  maxContextChars: number;
  temperature: number;
  defaultPinned: boolean;
  history: SidebarSession[];
  // Integrated Visuals & Google Search settings
  visualEmbedMode: ImageEmbedMode;
  visualEmbedAsGallery: boolean;
  visualImageWidthPx: number;
  visualMaxImagesPerNote: number;
  visualAttachmentsFolder: string;
  visualIncludeCaptions: boolean;
  visualIncludeSourceLinks: boolean;
  visualCaptionPrefix: string;
  visualQuickSearchSuffix: string;
  visualQuickSearchTags: string[];
  visualAiModePromptTags: AiModePromptTag[];
  visualNoteAiPrompt: string;
  visualNoteGenerateAiPrompt: string;
  visualGenerateEngine: GenerateVisualEngine;
  noteAutoformatPrompt: string;
  noteMermaidPrompt: string;
  migratedFlowchartPill?: boolean;
  migratedMindmapPromptDefault?: boolean;
  migratedRadialMindmapPrompt?: boolean;
  migratedAdaptiveMindmapPrompt?: boolean;
  migratedStoryGenerateVisualPrompt?: boolean;
  migratedExamVisualPrompt?: boolean;
  visualEnableWikipedia: boolean;
  visualEnableWikimedia: boolean;
  visualEnableDuckDuckGo: boolean;
  visualEnableOpenverse: boolean;
  visualEnableBrave: boolean;
  visualBraveApiKey: string;
  visualEnableSerper: boolean;
  visualSerperApiKey: string;
  visualEnableSearxng: boolean;
  visualSearxngUrl: string;
  migratedVisualIllustrator?: boolean;
}

export function createDefaultSettings(): PlatoReaderSettings {
  const defaultPreset = PROMPT_PRESETS[0];
  const simplerPreset = PROMPT_PRESETS.find((p) => p.id === "plain_english") ?? PROMPT_PRESETS[1];
  return {
    displayMode: "popover",
    modelChain: ANSHUL_MODEL_CHAIN.map((e) => ({ ...e })),
    selectedProvider: "groq",
    fallbackProvider: "openrouter",
    fallbackModel: "meta-llama/llama-3.1-70b-instruct",
    apiKeys: {},
    selectedModels: {
      groq: "groq/compound",
      gemini: "gemini-2.5-flash",
      openrouter: "meta-llama/llama-3.1-70b-instruct",
      openai: "gpt-4o",
    },
    cachedModels: {
      groq: [...DEFAULT_MODELS.groq],
      gemini: [...DEFAULT_MODELS.gemini],
      openrouter: [...DEFAULT_MODELS.openrouter],
      openai: [...DEFAULT_MODELS.openai],
    },
    activePresetId: defaultPreset.id,
    customSystemPrompt: defaultPreset.systemPrompt,
    customPromptTemplate: defaultPreset.template,
    simplerSystemPrompt: simplerPreset.systemPrompt,
    simplerPromptTemplate: simplerPreset.template,
    doubtSystemPrompt: DEFAULT_DOUBT_SYSTEM_PROMPT,
    quickAskSystemPrompt: DEFAULT_QUICK_ASK_SYSTEM_PROMPT,
    sidebarChatSystemPrompt: DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT,
    enableFloatingPill: true,
    selectionPillItems: DEFAULT_SELECTION_PILL_ITEMS.map((item) => ({ ...item })),
    enableNoteContext: true,
    pillDelayMs: 300,
    maxContextChars: 4500,
    temperature: 0.3,
    defaultPinned: true,
    history: [],
    visualEmbedMode: "url",
    visualEmbedAsGallery: true,
    visualImageWidthPx: 420,
    visualMaxImagesPerNote: 5,
    visualAttachmentsFolder: "attachments/visuals",
    visualIncludeCaptions: true,
    visualIncludeSourceLinks: true,
    visualCaptionPrefix: "Figure:",
    visualQuickSearchSuffix: "visual",
    visualQuickSearchTags: [...DEFAULT_QUICK_IMAGE_TAGS],
    visualAiModePromptTags: DEFAULT_AI_MODE_PROMPT_TAGS.map((t) => ({ ...t })),
    visualNoteAiPrompt: DEFAULT_NOTE_VISUALS_AI_PROMPT,
    visualNoteGenerateAiPrompt: DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
    visualGenerateEngine: "gemini",
    noteAutoformatPrompt: DEFAULT_AUTOFORMAT_PROMPT,
    noteMermaidPrompt: DEFAULT_MERMAID_MINDMAP_PROMPT,
    visualEnableWikipedia: true,
    visualEnableWikimedia: true,
    visualEnableDuckDuckGo: true,
    visualEnableOpenverse: true,
    visualEnableBrave: false,
    visualBraveApiKey: "",
    visualEnableSerper: false,
    visualSerperApiKey: "",
    visualEnableSearxng: false,
    visualSearxngUrl: "",
  };
}

/**
 * Applies Anshul's curated prompts, model fallback hierarchy, and visual presets
 * onto an existing settings object while keeping the user's saved API keys & chat history.
 */
export function applyAnshulConfig(settings: PlatoReaderSettings): void {
  const fresh = createDefaultSettings();
  settings.displayMode = fresh.displayMode;
  settings.modelChain = fresh.modelChain;
  settings.selectedProvider = fresh.selectedProvider;
  settings.fallbackProvider = fresh.fallbackProvider;
  settings.fallbackModel = fresh.fallbackModel;
  settings.selectedModels = { ...fresh.selectedModels };
  for (const p of PROVIDER_ORDER) {
    if (!Array.isArray(settings.cachedModels[p]) || settings.cachedModels[p].length === 0) {
      settings.cachedModels[p] = [...fresh.cachedModels[p]];
    }
  }
  settings.activePresetId = fresh.activePresetId;
  settings.customSystemPrompt = fresh.customSystemPrompt;
  settings.customPromptTemplate = fresh.customPromptTemplate;
  settings.simplerSystemPrompt = fresh.simplerSystemPrompt;
  settings.simplerPromptTemplate = fresh.simplerPromptTemplate;
  settings.doubtSystemPrompt = fresh.doubtSystemPrompt;
  settings.quickAskSystemPrompt = fresh.quickAskSystemPrompt;
  settings.sidebarChatSystemPrompt = fresh.sidebarChatSystemPrompt;
  settings.enableFloatingPill = fresh.enableFloatingPill;
  settings.selectionPillItems = fresh.selectionPillItems.map((item) => ({ ...item }));
  settings.enableNoteContext = fresh.enableNoteContext;
  settings.pillDelayMs = fresh.pillDelayMs;
  settings.maxContextChars = fresh.maxContextChars;
  settings.temperature = fresh.temperature;
  settings.defaultPinned = fresh.defaultPinned;
  settings.visualEmbedMode = fresh.visualEmbedMode;
  settings.visualEmbedAsGallery = fresh.visualEmbedAsGallery;
  settings.visualImageWidthPx = fresh.visualImageWidthPx;
  settings.visualMaxImagesPerNote = fresh.visualMaxImagesPerNote;
  settings.visualAttachmentsFolder = fresh.visualAttachmentsFolder;
  settings.visualIncludeCaptions = fresh.visualIncludeCaptions;
  settings.visualIncludeSourceLinks = fresh.visualIncludeSourceLinks;
  settings.visualCaptionPrefix = fresh.visualCaptionPrefix;
  settings.visualQuickSearchSuffix = fresh.visualQuickSearchSuffix;
  settings.visualQuickSearchTags = [...fresh.visualQuickSearchTags];
  settings.visualAiModePromptTags = fresh.visualAiModePromptTags.map((t) => ({ ...t }));
  settings.visualNoteAiPrompt = fresh.visualNoteAiPrompt;
  settings.visualNoteGenerateAiPrompt = fresh.visualNoteGenerateAiPrompt;
  settings.visualGenerateEngine = fresh.visualGenerateEngine;
  settings.noteAutoformatPrompt = fresh.noteAutoformatPrompt;
  settings.noteMermaidPrompt = fresh.noteMermaidPrompt;
  syncLegacyFieldsFromChain(settings);
}

export function syncLegacyFieldsFromChain(settings: PlatoReaderSettings): void {
  if (settings.modelChain.length === 0) {
    settings.modelChain = [{ provider: "groq", model: PROVIDERS.groq.defaultModel }];
  }
  const primary = settings.modelChain[0];
  settings.selectedProvider = primary.provider;
  settings.selectedModels[primary.provider] = primary.model;

  if (settings.modelChain.length > 1) {
    settings.fallbackProvider = settings.modelChain[1].provider;
    settings.fallbackModel = settings.modelChain[1].model;
  } else {
    settings.fallbackProvider = null;
  }
}

export function buildChainFromLegacyFields(settings: PlatoReaderSettings): ModelChainEntry[] {
  const chain: ModelChainEntry[] = [];
  const primaryProvider = settings.selectedProvider;
  const primaryModel =
    settings.selectedModels[primaryProvider] || PROVIDERS[primaryProvider].defaultModel;
  chain.push({ provider: primaryProvider, model: primaryModel });

  if (settings.fallbackProvider) {
    const fbModel =
      settings.fallbackModel?.trim() ||
      settings.selectedModels[settings.fallbackProvider] ||
      PROVIDERS[settings.fallbackProvider].defaultModel;
    if (
      settings.fallbackProvider !== primaryProvider ||
      fbModel !== primaryModel
    ) {
      chain.push({ provider: settings.fallbackProvider, model: fbModel });
    }
  }
  return chain;
}

export interface DoubtTurn {
  question: string;
  answer: string;
}

export interface NoteContextResult {
  noteTitle: string;
  sectionDisplay: string;
  contextText: string;
}
