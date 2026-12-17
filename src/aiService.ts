import {
  AIProvider,
  DEFAULT_DOUBT_SYSTEM_PROMPT,
  DEFAULT_QUICK_ASK_SYSTEM_PROMPT,
  DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT,
  DoubtTurn,
  ModelChainEntry,
  ModelInfo,
  PROMPT_PRESETS,
  PROVIDERS,
  PROVIDER_ORDER,
  PlatoReaderSettings,
  SidebarEntry,
  buildChainFromLegacyFields,
} from "./types";

export class RequestAbortedError extends Error {
  constructor(message = "Stopped by user.") {
    super(message);
    this.name = "RequestAbortedError";
  }
}

export interface HttpResponseData {
  status: number;
  json: unknown;
  text: string;
}

export type HttpRequester = (params: {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | ArrayBuffer;
  signal?: AbortSignal;
}) => Promise<HttpResponseData>;

export function buildMultipartAudioBody(
  boundary: string,
  fields: Record<string, string>,
  audioBytes: ArrayBuffer,
  fileName: string,
  mimeType: string,
): ArrayBuffer {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];

  for (const [key, val] of Object.entries(fields)) {
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`,
      ),
    );
  }

  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
    ),
  );
  chunks.push(new Uint8Array(audioBytes));
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out.buffer;
}

function arrayBufferToBase64Chunked(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 8192;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface OrderedModelCandidate {
  provider: AIProvider;
  model: string;
  key: string;
  label: string;
  isPrimary: boolean;
}

export interface ExplainResult {
  text: string;
  modelDisplay: string;
  fallbackUsed: string | null;
}

export function resolveActivePrompts(
  settings: PlatoReaderSettings,
  simpler = false,
): { systemPrompt: string; template: string } {
  if (simpler) {
    const simplerPreset =
      PROMPT_PRESETS.find((p) => p.id === "plain_english") ?? PROMPT_PRESETS[1];
    return {
      systemPrompt: settings.simplerSystemPrompt.trim() || simplerPreset.systemPrompt,
      template: settings.simplerPromptTemplate.trim() || simplerPreset.template,
    };
  }

  if (settings.activePresetId === "custom") {
    const fallbackPreset = PROMPT_PRESETS[0];
    return {
      systemPrompt: settings.customSystemPrompt.trim() || fallbackPreset.systemPrompt,
      template: settings.customPromptTemplate.trim() || fallbackPreset.template,
    };
  }

  const preset = PROMPT_PRESETS.find((p) => p.id === settings.activePresetId) ?? PROMPT_PRESETS[0];
  return {
    systemPrompt: preset.systemPrompt,
    template: preset.template,
  };
}

export function buildCustomActionPrompts(instruction: string): {
  systemPrompt: string;
  template: string;
} {
  const clean = instruction.trim() || "Explain this clearly with helpful examples.";
  return {
    systemPrompt: `You are PlatoReader, a concise, insightful AI reading companion inside Obsidian.
Follow the reader's custom button instruction carefully using the selected text, its surrounding note context, and your own knowledge.
Custom instruction:
${clean}`,
    template: `Surrounding Note Context:
"""{page_context}"""

Selected Text:
"""{selection}"""

Follow this instruction directly:
${clean}`,
  };
}

export function renderPromptTemplate(
  template: string,
  vars: { selection: string; pageContext: string | null; noteTitle?: string },
): string {
  const cleanContext =
    vars.pageContext && vars.pageContext.trim().length > 0
      ? vars.pageContext.trim()
      : "[Note context extraction was disabled or unavailable]";

  return template
    .replace(/\{selection\}/g, vars.selection)
    .replace(/\{page_context\}/g, cleanContext)
    .replace(/\{note_context\}/g, cleanContext)
    .replace(/\{note_title\}/g, vars.noteTitle ?? "Note");
}

export function getEffectiveKey(settings: PlatoReaderSettings, provider: AIProvider): string {
  return (settings.apiKeys[provider] ?? "").trim();
}

export function getEffectiveModelChain(settings: PlatoReaderSettings): ModelChainEntry[] {
  if (Array.isArray(settings.modelChain) && settings.modelChain.length > 0) {
    return settings.modelChain;
  }
  return buildChainFromLegacyFields(settings);
}

export function hasAnyConfiguredKey(settings: PlatoReaderSettings): boolean {
  return PROVIDER_ORDER.some((p) => getEffectiveKey(settings, p).length > 0);
}

export function getOrderedModelCandidates(
  settings: PlatoReaderSettings,
): OrderedModelCandidate[] {
  const configuredChain = getEffectiveModelChain(settings);
  const candidates: OrderedModelCandidate[] = [];

  const addCandidate = (provider: AIProvider, model: string, key: string, isPrimary: boolean) => {
    const cleanModel = model.trim() || PROVIDERS[provider].defaultModel;
    if (!key) return;
    if (!candidates.some((c) => c.provider === provider && c.model === cleanModel)) {
      candidates.push({
        provider,
        model: cleanModel,
        key,
        label: `${PROVIDERS[provider].shortDisplayName} • ${cleanModel}`,
        isPrimary,
      });
    }
  };

  configuredChain.forEach((entry, idx) => {
    const key = getEffectiveKey(settings, entry.provider);
    if (key) {
      addCandidate(entry.provider, entry.model, key, idx === 0);
    }
  });

  for (const provider of PROVIDER_ORDER) {
    const key = getEffectiveKey(settings, provider);
    if (!key) continue;
    const model = settings.selectedModels[provider] || PROVIDERS[provider].defaultModel;
    addCandidate(provider, model, key, candidates.length === 0);
  }

  return candidates;
}

export class PlatoAIService {
  private readonly requester: HttpRequester;

  constructor(requester: HttpRequester) {
    this.requester = requester;
  }

  async explain(params: {
    selection: string;
    pageContext: string | null;
    noteTitle?: string;
    simpler?: boolean;
    customInstruction?: string;
    settings: PlatoReaderSettings;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    const { systemPrompt, template } =
      params.customInstruction?.trim() && !params.simpler
        ? buildCustomActionPrompts(params.customInstruction)
        : resolveActivePrompts(params.settings, Boolean(params.simpler));
    const userPrompt = renderPromptTemplate(template, {
      selection: params.selection,
      pageContext: params.pageContext,
      noteTitle: params.noteTitle,
    });

    return this.executeWithFallback({
      settings: params.settings,
      systemPrompt,
      userPrompt,
      signal: params.signal,
    });
  }

  async runPrompt(params: {
    systemPrompt: string;
    userPrompt: string;
    settings: PlatoReaderSettings;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    return this.executeWithFallback(params);
  }

  async answerDoubt(params: {
    selection: string;
    pageContext: string | null;
    previousExplanation: string;
    doubtHistory: DoubtTurn[];
    doubt: string;
    settings: PlatoReaderSettings;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    const systemPrompt =
      params.settings.doubtSystemPrompt.trim() || DEFAULT_DOUBT_SYSTEM_PROMPT;
    const cleanContext = params.pageContext?.trim() ?? "";

    let userPrompt = `Original Passage / Topic:\n"""${params.selection}"""\n\nPrevious Explanation:\n"""${params.previousExplanation}"""`;
    if (cleanContext.length > 0) {
      userPrompt += `\n\nSurrounding Note Context:\n"""${cleanContext}"""`;
    }
    if (params.doubtHistory.length > 0) {
      const recent = params.doubtHistory.slice(-4);
      const historyText = recent
        .map((turn) => `Q: ${turn.question}\nA: ${turn.answer}`)
        .join("\n\n");
      userPrompt += `\n\nEarlier Follow-Up Discussion:\n${historyText}`;
    }
    userPrompt += `\n\nReader's Doubt / Cross-Question:\n"""${params.doubt}"""\n\nAnswer the reader's doubt directly, combining your intelligence and context:`;

    return this.executeWithFallback({
      settings: params.settings,
      systemPrompt,
      userPrompt,
      signal: params.signal,
    });
  }

  async askDirectQuestion(params: {
    question: string;
    noteContext?: string | null;
    settings: PlatoReaderSettings;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    const systemPrompt =
      params.settings.quickAskSystemPrompt.trim() || DEFAULT_QUICK_ASK_SYSTEM_PROMPT;
    const ctx = params.noteContext?.trim() ?? "";
    let userPrompt = `User Input / Question:\n"""${params.question}"""`;
    if (ctx.length > 0) {
      userPrompt += `\n\nActive Note Context (use if relevant):\n"""${ctx}"""`;
    }
    userPrompt += `\n\nRespond directly and clearly:`;

    return this.executeWithFallback({
      settings: params.settings,
      systemPrompt,
      userPrompt,
      signal: params.signal,
    });
  }

  async chatInSidebar(params: {
    message: string;
    noteTitle: string;
    noteContext: string | null;
    focusedSelection?: string | null;
    recentEntries: SidebarEntry[];
    settings: PlatoReaderSettings;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    const systemPrompt =
      params.settings.sidebarChatSystemPrompt.trim() || DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT;

    const parts: string[] = [];
    if (params.noteContext && params.noteContext.trim().length > 0) {
      parts.push(
        `Active Markdown Note (${params.noteTitle}):\n"""${params.noteContext.trim()}"""`,
      );
    }

    if (params.focusedSelection && params.focusedSelection.trim().length > 0) {
      parts.push(`Focused / Selected Line in Note:\n"""${params.focusedSelection.trim()}"""`);
    }

    const recent = params.recentEntries.filter((e) => !e.error && e.answerMarkdown.trim()).slice(-6);
    if (recent.length > 0) {
      const threadText = recent
        .map((e) => {
          const prefix = e.kind === "explain" ? "Highlighted Passage" : "User";
          const focusNote = e.focusedSelection ? ` (regarding "${e.focusedSelection}")` : "";
          return `${prefix}${focusNote}: ${e.promptOrSelection}\nAssistant: ${e.answerMarkdown}`;
        })
        .join("\n\n");
      parts.push(`Recent Sidebar Thread:\n${threadText}`);
    }

    parts.push(`User Prompt:\n"""${params.message}"""\n\nReply directly and clearly:`);

    return this.executeWithFallback({
      settings: params.settings,
      systemPrompt,
      userPrompt: parts.join("\n\n"),
      signal: params.signal,
    });
  }

  /**
   * Executes an arbitrary single-turn formatting or diagram prompt across the configured fallback chain.
   */
  async runDirectPrompt(params: {
    systemPrompt: string;
    userPrompt: string;
    settings: PlatoReaderSettings;
    temperatureOverride?: number;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    return this.executeWithFallback({
      settings: params.settings,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      temperatureOverride: params.temperatureOverride,
      signal: params.signal,
    });
  }

  async fetchModels(provider: AIProvider, apiKey: string): Promise<ModelInfo[]> {
    const cleanKey = apiKey.trim();
    if (!cleanKey) {
      throw new Error(`No API key configured for ${PROVIDERS[provider].displayName}.`);
    }

    switch (provider) {
      case "gemini":
        return this.fetchGeminiModels(cleanKey);
      case "groq":
        return this.fetchOpenAIStyleModels(
          "https://api.groq.com/openai/v1/models",
          cleanKey,
          "Groq",
          (item) => {
            const id = String(item.id ?? "");
            if (!id || id.startsWith("whisper")) return null;
            return {
              id,
              name: id.replace(/\//g, " • "),
              contextLength: typeof item.context_window === "number" ? item.context_window : undefined,
            };
          },
        );
      case "openrouter":
        return this.fetchOpenRouterModels(cleanKey);
      case "openai":
        return this.fetchOpenAIStyleModels(
          "https://api.openai.com/v1/models",
          cleanKey,
          "OpenAI",
          (item) => {
            const id = String(item.id ?? "");
            if (
              !id ||
              (!id.startsWith("gpt-") &&
                !id.startsWith("o1") &&
                !id.startsWith("o3") &&
                !id.startsWith("o4"))
            ) {
              return null;
            }
            return { id, name: id };
          },
        );
    }
  }

  private async executeWithFallback(params: {
    settings: PlatoReaderSettings;
    systemPrompt: string;
    userPrompt: string;
    temperatureOverride?: number;
    signal?: AbortSignal;
  }): Promise<ExplainResult> {
    const { settings, systemPrompt, userPrompt, temperatureOverride, signal } = params;
    const candidates = getOrderedModelCandidates(settings);

    if (candidates.length === 0) {
      throw new Error(
        "No API key configured for any provider in your fallback hierarchy. Open PlatoReader settings to add or import keys.",
      );
    }

    let firstError: Error | null = null;
    for (const candidate of candidates) {
      if (signal?.aborted) {
        throw new RequestAbortedError();
      }
      try {
        const text = await this.callProvider({
          provider: candidate.provider,
          model: candidate.model,
          apiKey: candidate.key,
          systemPrompt,
          userPrompt,
          temperature: temperatureOverride ?? settings.temperature,
          signal,
        });
        return {
          text,
          modelDisplay: candidate.isPrimary ? candidate.label : `${candidate.label} [Fallback]`,
          fallbackUsed: candidate.isPrimary
            ? null
            : `${PROVIDERS[candidate.provider].shortDisplayName} (${candidate.model})`,
        };
      } catch (err) {
        if (err instanceof RequestAbortedError || signal?.aborted) {
          throw err instanceof RequestAbortedError ? err : new RequestAbortedError();
        }
        if (!firstError) {
          firstError = err instanceof Error ? err : new Error(String(err));
        }
      }
    }

    throw firstError ?? new Error("All configured AI providers in the fallback chain failed.");
  }

  private async callProvider(params: {
    provider: AIProvider;
    model: string;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    temperature: number;
    signal?: AbortSignal;
  }): Promise<string> {
    switch (params.provider) {
      case "gemini":
        return this.callGemini(params);
      case "groq":
        return this.callOpenAICompatible({
          url: "https://api.groq.com/openai/v1/chat/completions",
          providerName: "Groq",
          extraHeaders: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
          },
          ...params,
        });
      case "openrouter":
        return this.callOpenAICompatible({
          url: "https://openrouter.ai/api/v1/chat/completions",
          providerName: "OpenRouter",
          extraHeaders: {
            "HTTP-Referer": "https://github.com/owlshul/plato-reader-obsidian",
            "X-Title": "PlatoReader Obsidian",
          },
          ...params,
        });
      case "openai":
        return this.callOpenAICompatible({
          url: "https://api.openai.com/v1/chat/completions",
          providerName: "OpenAI",
          ...params,
        });
    }
  }

  private async callGemini(params: {
    model: string;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    temperature: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      params.model,
    )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

    const res = await this.requester({
      url: endpoint,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: params.userPrompt }] }],
        generationConfig: { temperature: params.temperature },
      }),
      signal: params.signal,
    });

    const data = this.parseJsonObject(res);
    if (res.status !== 200) {
      const msg = this.extractApiErrorMessage(data) ?? `Gemini returned HTTP ${res.status}`;
      throw new Error(`Gemini Error (${res.status}): ${msg}`);
    }

    const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
    const first = candidates[0] as Record<string, unknown> | undefined;
    const content = first?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const text = (parts[0] as Record<string, unknown> | undefined)?.text;
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("Could not extract text from Gemini response.");
    }
    return text.trim();
  }

  private async callOpenAICompatible(params: {
    url: string;
    providerName: string;
    model: string;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    temperature: number;
    extraHeaders?: Record<string, string>;
    signal?: AbortSignal;
  }): Promise<string> {
    const res = await this.requester({
      url: params.url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
        ...(params.extraHeaders ?? {}),
      },
      body: JSON.stringify({
        model: params.model,
        temperature: params.temperature,
        messages: [
          { role: "system", content: params.systemPrompt },
          { role: "user", content: params.userPrompt },
        ],
      }),
      signal: params.signal,
    });

    const data = this.parseJsonObject(res);
    if (res.status !== 200) {
      const msg =
        this.extractApiErrorMessage(data) ?? `${params.providerName} returned HTTP ${res.status}`;
      throw new Error(`${params.providerName} Error (${res.status}): ${msg}`);
    }

    const choices = Array.isArray(data?.choices) ? data.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.message as Record<string, unknown> | undefined;
    const text = message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw new Error(`Failed to extract completion message from ${params.providerName}.`);
    }
    return text.trim();
  }

  private async fetchGeminiModels(apiKey: string): Promise<ModelInfo[]> {
    const res = await this.requester({
      url: `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      method: "GET",
    });
    const data = this.parseJsonObject(res);
    if (res.status !== 200) {
      throw new Error(
        this.extractApiErrorMessage(data) ?? `Gemini rejected this key (HTTP ${res.status}).`,
      );
    }

    const rawModels = Array.isArray(data?.models) ? data.models : [];
    const models: ModelInfo[] = [];
    for (const raw of rawModels) {
      const item = raw as Record<string, unknown>;
      const name = typeof item.name === "string" ? item.name : "";
      const methods = Array.isArray(item.supportedGenerationMethods)
        ? item.supportedGenerationMethods
        : [];
      if (!name || !methods.includes("generateContent")) continue;
      const cleanId = name.replace(/^models\//, "");
      if (cleanId.includes("embedding") || cleanId.includes("aqa") || cleanId.includes("imagen")) {
        continue;
      }
      models.push({
        id: cleanId,
        name: typeof item.displayName === "string" ? item.displayName : cleanId,
        contextLength: typeof item.inputTokenLimit === "number" ? item.inputTokenLimit : undefined,
      });
    }

    const rank = (id: string) => {
      if (id.includes("2.5-flash")) return 1;
      if (id.includes("2.5-pro")) return 2;
      if (id.includes("2.0-flash")) return 3;
      if (id.includes("1.5-flash")) return 4;
      if (id.includes("1.5-pro")) return 5;
      return 10;
    };
    models.sort((a, b) => rank(a.id) - rank(b.id) || b.id.localeCompare(a.id));
    return models;
  }

  private async fetchOpenAIStyleModels(
    url: string,
    apiKey: string,
    providerName: string,
    mapper: (item: Record<string, unknown>) => ModelInfo | null,
  ): Promise<ModelInfo[]> {
    const res = await this.requester({
      url,
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(providerName === "Groq"
          ? { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" }
          : {}),
      },
    });
    const data = this.parseJsonObject(res);
    if (res.status !== 200) {
      throw new Error(
        this.extractApiErrorMessage(data) ?? `${providerName} rejected this key (HTTP ${res.status}).`,
      );
    }

    const list = Array.isArray(data?.data) ? data.data : [];
    const models: ModelInfo[] = [];
    for (const raw of list) {
      const mapped = mapper(raw as Record<string, unknown>);
      if (mapped) models.push(mapped);
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return models;
  }

  private async fetchOpenRouterModels(apiKey: string): Promise<ModelInfo[]> {
    const res = await this.requester({
      url: "https://openrouter.ai/api/v1/models",
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const data = this.parseJsonObject(res);
    if (res.status !== 200) {
      throw new Error(
        this.extractApiErrorMessage(data) ?? `OpenRouter rejected this key (HTTP ${res.status}).`,
      );
    }

    const list = Array.isArray(data?.data) ? data.data : [];
    const models: ModelInfo[] = [];
    for (const raw of list) {
      const item = raw as Record<string, unknown>;
      if (typeof item.id === "string" && typeof item.name === "string") {
        models.push({
          id: item.id,
          name: item.name,
          contextLength: typeof item.context_length === "number" ? item.context_length : undefined,
        });
      }
    }
    const prio = (id: string) => {
      if (id.includes("claude-3.7-sonnet")) return 0;
      if (id.includes("claude-3.5-sonnet")) return 1;
      if (id.includes("deepseek-r1")) return 2;
      if (id.includes("gpt-4o")) return 3;
      if (id.includes("llama-3.3-70b")) return 4;
      if (id.includes("gemini-2.0-flash")) return 5;
      return 50;
    };
    models.sort((a, b) => prio(a.id) - prio(b.id) || a.name.localeCompare(b.name));
    return models;
  }

  async transcribeAudio(
    audioBytes: ArrayBuffer,
    mimeType: string,
    settings: PlatoReaderSettings,
  ): Promise<string> {
    const cleanMime = (mimeType || "audio/webm").split(";")[0].trim() || "audio/webm";
    const ext = cleanMime.includes("mp4") || cleanMime.includes("m4a")
      ? "m4a"
      : cleanMime.includes("ogg")
        ? "ogg"
        : cleanMime.includes("wav")
          ? "wav"
          : "webm";

    // Follow configured modelChain order first, then any remaining audio-capable configured provider
    const chain = buildChainFromLegacyFields(settings);
    const audioOrder: Array<"gemini" | "groq" | "openai"> = [];
    for (const entry of chain) {
      if (
        (entry.provider === "gemini" || entry.provider === "groq" || entry.provider === "openai") &&
        settings.apiKeys[entry.provider]?.trim() &&
        !audioOrder.includes(entry.provider)
      ) {
        audioOrder.push(entry.provider);
      }
    }
    for (const fallbackProv of ["gemini", "openai", "groq"] as const) {
      if (settings.apiKeys[fallbackProv]?.trim() && !audioOrder.includes(fallbackProv)) {
        audioOrder.push(fallbackProv);
      }
    }

    if (audioOrder.length === 0) {
      throw new Error("Add a Gemini, Groq, or OpenAI key in PlatoReader Settings for voice input.");
    }

    let lastError = "Could not transcribe voice input.";

    for (const prov of audioOrder) {
      const apiKey = settings.apiKeys[prov]!.trim();
      try {
        if (prov === "groq" || prov === "openai") {
          const url = prov === "groq"
            ? "https://api.groq.com/openai/v1/audio/transcriptions"
            : "https://api.openai.com/openai/v1/audio/transcriptions";
          const model = prov === "groq" ? "whisper-large-v3-turbo" : "whisper-1";
          const boundary = `----PlatoAudio${Date.now().toString(36)}`;
          const body = buildMultipartAudioBody(
            boundary,
            { model, response_format: "json" },
            audioBytes,
            `speech.${ext}`,
            cleanMime,
          );
          const res = await this.requester({
            url,
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": `multipart/form-data; boundary=${boundary}`,
            },
            body,
          });
          const data = this.parseJsonObject(res);
          if (res.status < 200 || res.status >= 300) {
            lastError =
              this.extractApiErrorMessage(data) ?? `${prov} transcription failed (HTTP ${res.status}).`;
            continue;
          }
          const txt = typeof data?.text === "string" ? data.text.trim() : "";
          if (txt) return txt;
          lastError = "Could not detect clear speech.";
          continue;
        }

        if (prov === "gemini") {
          const configuredGeminiModel = chain.find((c) => c.provider === "gemini")?.model;
          const geminiModel =
            configuredGeminiModel && /gemini-(?:1\.5|2\.\d)/i.test(configuredGeminiModel)
              ? configuredGeminiModel
              : "gemini-2.5-flash";
          const b64 = arrayBufferToBase64Chunked(audioBytes);
          const res = await this.requester({
            url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text: "Transcribe this spoken audio verbatim as plain text. Return only the spoken words with no preamble or quotes.",
                    },
                    {
                      inlineData: {
                        mimeType: cleanMime,
                        data: b64,
                      },
                    },
                  ],
                },
              ],
              generationConfig: { temperature: 0 },
            }),
          });
          const data = this.parseJsonObject(res);
          if (res.status < 200 || res.status >= 300) {
            lastError =
              this.extractApiErrorMessage(data) ?? `Gemini transcription failed (HTTP ${res.status}).`;
            continue;
          }
          const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
          const parts =
            (candidates[0] as { content?: { parts?: Array<{ text?: string }> } })?.content?.parts ?? [];
          const text = parts.map((p) => p.text ?? "").join("").trim();
          if (text) return text;
          lastError = "Could not detect clear speech.";
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    throw new Error(lastError);
  }

  private parseJsonObject(res: HttpResponseData): Record<string, unknown> | null {
    if (res.json && typeof res.json === "object") {
      return res.json as Record<string, unknown>;
    }
    try {
      const parsed = JSON.parse(res.text);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  private extractApiErrorMessage(data: Record<string, unknown> | null): string | null {
    if (!data) return null;
    const err = data.error;
    if (err && typeof err === "object") {
      const msg = (err as Record<string, unknown>).message;
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    }
    if (typeof data.message === "string" && data.message.trim()) {
      return data.message.trim();
    }
    return null;
  }
}
