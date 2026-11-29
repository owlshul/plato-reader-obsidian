import {
  AIProvider,
  ModelInfo,
  PROVIDER_ORDER,
  PlatoReaderSettings,
  buildChainFromLegacyFields,
  syncLegacyFieldsFromChain,
} from "./types";

interface PlatoDesktopConfig {
  selectedProvider?: string;
  fallbackProvider?: string;
  fallbackModel?: string;
  apiKeys?: Record<string, string>;
  selectedModels?: Record<string, string>;
  cachedModels?: Record<string, ModelInfo[]>;
  activePresetId?: string;
  customSystemPrompt?: string;
  customPromptTemplate?: string;
  enableFloatingPill?: boolean;
  enablePageContext?: boolean;
  pillDelayMs?: number;
}

function isSupportedProvider(value: unknown): value is AIProvider {
  return typeof value === "string" && (PROVIDER_ORDER as string[]).includes(value);
}

export interface ImportSummary {
  importedKeys: AIProvider[];
  selectedProvider?: AIProvider;
  fallbackProvider?: AIProvider | null;
  sourcePath: string;
}

/**
 * Reads ~/.config/PlatoReader/config.json and optional Central_Auth_Vault/api_keys.env
 * when running on desktop Node/Electron, and merges keys, models, and prompts into settings.
 */
export function importFromPlatoReaderDesktop(
  settings: PlatoReaderSettings,
  options: { overwritePrompts?: boolean } = {},
): ImportSummary | null {
  try {
    if (typeof process === "undefined" || !process.versions?.node) return null;
    // Dynamic require so mobile Obsidian never throws at bundle evaluation time.
    const req = (globalThis as { require?: NodeRequire }).require;
    if (!req) return null;
    const fs = req("fs") as typeof import("fs");
    const os = req("os") as typeof import("os");
    const path = req("path") as typeof import("path");

    const home = os.homedir();
    const primaryPath = path.join(home, ".config", "PlatoReader", "config.json");
    const altPath = path.join(home, "Library", "Application Support", "PlatoReader", "config.json");
    const configPath = fs.existsSync(primaryPath)
      ? primaryPath
      : fs.existsSync(altPath)
        ? altPath
        : null;

    const importedKeys: AIProvider[] = [];
    let parsed: PlatoDesktopConfig | null = null;

    if (configPath) {
      const raw = fs.readFileSync(configPath, "utf8");
      parsed = JSON.parse(raw) as PlatoDesktopConfig;

      if (isSupportedProvider(parsed.selectedProvider)) {
        settings.selectedProvider = parsed.selectedProvider;
      }
      if (isSupportedProvider(parsed.fallbackProvider)) {
        settings.fallbackProvider = parsed.fallbackProvider;
      }
      if (typeof parsed.fallbackModel === "string" && parsed.fallbackModel.trim()) {
        settings.fallbackModel = parsed.fallbackModel.trim();
      }
      if (parsed.apiKeys) {
        for (const p of PROVIDER_ORDER) {
          const k = parsed.apiKeys[p]?.trim();
          if (k) {
            settings.apiKeys[p] = k;
            importedKeys.push(p);
          }
        }
      }
      if (parsed.selectedModels) {
        for (const p of PROVIDER_ORDER) {
          const m = parsed.selectedModels[p]?.trim();
          if (m) settings.selectedModels[p] = m;
        }
      }
      if (parsed.cachedModels) {
        for (const p of PROVIDER_ORDER) {
          const list = parsed.cachedModels[p];
          if (Array.isArray(list) && list.length > 0) {
            settings.cachedModels[p] = list;
          }
        }
      }
      if (typeof parsed.enableFloatingPill === "boolean") {
        settings.enableFloatingPill = parsed.enableFloatingPill;
      }
      if (typeof parsed.enablePageContext === "boolean") {
        settings.enableNoteContext = parsed.enablePageContext;
      }
      if (typeof parsed.pillDelayMs === "number" && parsed.pillDelayMs >= 0) {
        settings.pillDelayMs = parsed.pillDelayMs;
      }
      if (options.overwritePrompts) {
        if (typeof parsed.activePresetId === "string" && parsed.activePresetId.trim()) {
          settings.activePresetId = parsed.activePresetId.trim();
        }
        if (typeof parsed.customSystemPrompt === "string" && parsed.customSystemPrompt.trim()) {
          settings.customSystemPrompt = parsed.customSystemPrompt;
        }
        if (typeof parsed.customPromptTemplate === "string" && parsed.customPromptTemplate.trim()) {
          settings.customPromptTemplate = parsed.customPromptTemplate;
        }
      }
    }

    // Fallback to Central_Auth_Vault/api_keys.env for any missing provider keys
    const envNames: Record<AIProvider, string> = {
      gemini: "GEMINI_API_KEY",
      openrouter: "OPENROUTER_API_KEY",
      groq: "GROQ_API_KEY",
      openai: "OPENAI_API_KEY",
    };
    const vaultCandidates = [
      path.join(home, "Downloads", "Code Projects", "Central_Auth_Vault", "api_keys.env"),
      path.join(home, ".config", "Central_Auth_Vault", "api_keys.env"),
    ];
    for (const vaultPath of vaultCandidates) {
      if (!fs.existsSync(vaultPath)) continue;
      const lines = fs.readFileSync(vaultPath, "utf8").split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        for (const p of PROVIDER_ORDER) {
          if (settings.apiKeys[p]?.trim()) continue;
          const prefix = envNames[p] + "=";
          if (line.startsWith(prefix)) {
            const val = line.slice(prefix.length).replace(/^["'\s]+|["'\s]+$/g, "");
            if (val) {
              settings.apiKeys[p] = val;
              if (!importedKeys.includes(p)) importedKeys.push(p);
            }
          }
        }
      }
    }

    if (!configPath && importedKeys.length === 0) return null;

    settings.modelChain = buildChainFromLegacyFields(settings);
    syncLegacyFieldsFromChain(settings);

    return {
      importedKeys,
      selectedProvider: parsed && isSupportedProvider(parsed.selectedProvider) ? parsed.selectedProvider : undefined,
      fallbackProvider: parsed && isSupportedProvider(parsed.fallbackProvider) ? parsed.fallbackProvider : undefined,
      sourcePath: configPath ?? "Central_Auth_Vault",
    };
  } catch {
    return null;
  }
}
