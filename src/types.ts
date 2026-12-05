import {
  AiModePromptTag,
  DEFAULT_AI_MODE_PROMPT_TAGS,
  DEFAULT_QUICK_IMAGE_TAGS,
  ImageEmbedMode,
} from "./visualTypes";

export type AIProvider = "groq" | "gemini" | "openrouter" | "openai";

export type DisplayMode = "popover" | "sidebar";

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
    defaultModel: "openai/gpt-oss-120b",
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
    defaultModel: "deepseek/deepseek-r1-0528",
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
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
    { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash" },
  ],
  groq: [
    { id: "openai/gpt-oss-120b", name: "GPT-OSS 120B" },
    { id: "openai/gpt-oss-20b", name: "GPT-OSS 20B" },
    { id: "qwen/qwen3.8-27b", name: "Qwen 3.8 27B" },
    { id: "groq/compound", name: "Groq Compound" },
    { id: "groq/compound-mini", name: "Groq Compound Mini" },
  ],
  openrouter: [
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

export const PROMPT_PRESETS: PromptPreset[] = [
  {
    id: "concise_context",
    title: "Short & Clear (Default)",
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
  const simplerPreset = PROMPT_PRESETS[1];
  return {
    displayMode: "popover",
    modelChain: [
      { provider: "groq", model: PROVIDERS.groq.defaultModel },
      { provider: "openrouter", model: "deepseek/deepseek-r1-0528" },
    ],
    selectedProvider: "groq",
    fallbackProvider: "openrouter",
    fallbackModel: "deepseek/deepseek-r1-0528",
    apiKeys: {},
    selectedModels: {
      groq: PROVIDERS.groq.defaultModel,
      gemini: PROVIDERS.gemini.defaultModel,
      openrouter: PROVIDERS.openrouter.defaultModel,
      openai: PROVIDERS.openai.defaultModel,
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
    enableNoteContext: true,
    pillDelayMs: 300,
    maxContextChars: 4500,
    temperature: 0.3,
    defaultPinned: true,
    history: [],
    visualEmbedMode: "url",
    visualEmbedAsGallery: true,
    visualImageWidthPx: 420,
    visualMaxImagesPerNote: 4,
    visualAttachmentsFolder: "attachments/visuals",
    visualIncludeCaptions: true,
    visualIncludeSourceLinks: true,
    visualCaptionPrefix: "Figure:",
    visualQuickSearchSuffix: "visual",
    visualQuickSearchTags: [...DEFAULT_QUICK_IMAGE_TAGS],
    visualAiModePromptTags: DEFAULT_AI_MODE_PROMPT_TAGS.map((t) => ({ ...t })),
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
