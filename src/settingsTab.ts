import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type PlatoReaderPlugin from "./main";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
import {
  AIProvider,
  DEFAULT_DOUBT_SYSTEM_PROMPT,
  DEFAULT_MODELS,
  DEFAULT_QUICK_ASK_SYSTEM_PROMPT,
  PROMPT_PRESETS,
  PROVIDERS,
  PROVIDER_ORDER,
} from "./types";

export class PlatoReaderSettingTab extends PluginSettingTab {
  private readonly plugin: PlatoReaderPlugin;

  constructor(app: App, plugin: PlatoReaderPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "PlatoReader" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Highlight any phrase in your Markdown notes to get a minimal, context-aware explanation — using your PlatoReader API keys and prompts.",
    });

    // --- Sync from PlatoReader Desktop ---
    const configuredList = PROVIDER_ORDER.filter(
      (p) => (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0,
    ).map((p) => PROVIDERS[p].shortDisplayName);

    if (Platform.isDesktopApp) {
      new Setting(containerEl)
        .setName("Sync from PlatoReader Mac app")
        .setDesc(
          configuredList.length > 0
            ? `Configured keys: ${configuredList.join(", ")}. Re-sync anytime from ~/.config/PlatoReader/config.json.`
            : "Import API keys, selected provider, and models from ~/.config/PlatoReader/config.json.",
        )
        .addButton((btn) =>
          btn
            .setButtonText("Import from PlatoReader")
            .setCta()
            .onClick(async () => {
              const summary = importFromPlatoReaderDesktop(this.plugin.settings, {
                overwritePrompts: false,
              });
              if (!summary) {
                new Notice("Could not find ~/.config/PlatoReader/config.json or vault keys.");
                return;
              }
              await this.plugin.saveSettings();
              const names = summary.importedKeys.map((p) => PROVIDERS[p].shortDisplayName).join(", ");
              new Notice(
                names
                  ? `Imported keys for ${names} from PlatoReader.`
                  : "Synced settings from PlatoReader.",
              );
              this.display();
            }),
        );
    } else {
      new Setting(containerEl)
        .setName("Mobile / iPad sync")
        .setDesc(
          configuredList.length > 0
            ? `Configured keys: ${configuredList.join(", ")}. Settings and API keys sync via your vault's data.json, or you can edit them below.`
            : "No API keys found yet. Sync data.json from your Mac or enter an API key below.",
        );
    }

    // --- Provider & Model ---
    containerEl.createEl("h3", { text: "AI Provider & Model" });

    new Setting(containerEl)
      .setName("Primary provider")
      .setDesc("Provider used first when you click Explain.")
      .addDropdown((dd) => {
        for (const p of PROVIDER_ORDER) {
          dd.addOption(p, PROVIDERS[p].displayName);
        }
        dd.setValue(this.plugin.settings.selectedProvider);
        dd.onChange(async (val) => {
          this.plugin.settings.selectedProvider = val as AIProvider;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    const primaryProvider = this.plugin.settings.selectedProvider;
    const primaryModels = this.getModelOptions(primaryProvider);
    const currentPrimaryModel =
      this.plugin.settings.selectedModels[primaryProvider] ||
      PROVIDERS[primaryProvider].defaultModel;

    new Setting(containerEl)
      .setName("Primary model")
      .setDesc(`Model for ${PROVIDERS[primaryProvider].shortDisplayName}.`)
      .addDropdown((dd) => {
        for (const m of primaryModels) {
          dd.addOption(m.id, m.name === m.id ? m.id : `${m.name} (${m.id})`);
        }
        if (!primaryModels.some((m) => m.id === currentPrimaryModel)) {
          dd.addOption(currentPrimaryModel, currentPrimaryModel);
        }
        dd.setValue(currentPrimaryModel);
        dd.onChange(async (val) => {
          this.plugin.settings.selectedModels[primaryProvider] = val;
          await this.plugin.saveSettings();
        });
      })
      .addButton((btn) =>
        btn.setButtonText("Refresh Models").onClick(async () => {
          const key = (this.plugin.settings.apiKeys[primaryProvider] ?? "").trim();
          if (!key) {
            new Notice(`Enter an API key for ${PROVIDERS[primaryProvider].shortDisplayName} first.`);
            return;
          }
          btn.setDisabled(true);
          btn.setButtonText("Loading...");
          try {
            const models = await this.plugin.aiService.fetchModels(primaryProvider, key);
            if (models.length > 0) {
              this.plugin.settings.cachedModels[primaryProvider] = models;
              await this.plugin.saveSettings();
              new Notice(`Loaded ${models.length} models for ${PROVIDERS[primaryProvider].shortDisplayName}.`);
              this.display();
            } else {
              new Notice("No models returned.");
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Failed to refresh models: ${msg}`);
          } finally {
            btn.setDisabled(false);
            btn.setButtonText("Refresh Models");
          }
        }),
      );

    new Setting(containerEl)
      .setName("Custom model ID (optional)")
      .setDesc("Type any model ID manually to override the primary model dropdown.")
      .addText((text) =>
        text
          .setPlaceholder(PROVIDERS[primaryProvider].defaultModel)
          .setValue(currentPrimaryModel)
          .onChange(async (val) => {
            const trimmed = val.trim();
            if (trimmed) {
              this.plugin.settings.selectedModels[primaryProvider] = trimmed;
              await this.plugin.saveSettings();
            }
          }),
      );

    // --- Fallback ---
    new Setting(containerEl)
      .setName("Fallback provider")
      .setDesc("Automatically tried if the primary provider fails or hits rate limits.")
      .addDropdown((dd) => {
        dd.addOption("none", "None (other configured keys still act as backup)");
        for (const p of PROVIDER_ORDER) {
          dd.addOption(p, PROVIDERS[p].displayName);
        }
        dd.setValue(this.plugin.settings.fallbackProvider ?? "none");
        dd.onChange(async (val) => {
          if (val === "none") {
            this.plugin.settings.fallbackProvider = null;
          } else {
            const fb = val as AIProvider;
            this.plugin.settings.fallbackProvider = fb;
            this.plugin.settings.fallbackModel =
              this.plugin.settings.selectedModels[fb] || PROVIDERS[fb].defaultModel;
          }
          await this.plugin.saveSettings();
          this.display();
        });
      });

    if (this.plugin.settings.fallbackProvider) {
      const fb = this.plugin.settings.fallbackProvider;
      const fbModels = this.getModelOptions(fb);
      const currentFbModel =
        this.plugin.settings.fallbackModel ||
        this.plugin.settings.selectedModels[fb] ||
        PROVIDERS[fb].defaultModel;

      new Setting(containerEl)
        .setName("Fallback model")
        .setDesc(`Model used when falling back to ${PROVIDERS[fb].shortDisplayName}.`)
        .addDropdown((dd) => {
          for (const m of fbModels) {
            dd.addOption(m.id, m.name === m.id ? m.id : `${m.name} (${m.id})`);
          }
          if (!fbModels.some((m) => m.id === currentFbModel)) {
            dd.addOption(currentFbModel, currentFbModel);
          }
          dd.setValue(currentFbModel);
          dd.onChange(async (val) => {
            this.plugin.settings.fallbackModel = val;
            await this.plugin.saveSettings();
          });
        });
    }

    // --- API Keys ---
    containerEl.createEl("h3", { text: "API Keys" });

    for (const provider of PROVIDER_ORDER) {
      const meta = PROVIDERS[provider];
      const existing = this.plugin.settings.apiKeys[provider] ?? "";
      let revealed = false;

      const setting = new Setting(containerEl)
        .setName(`${meta.displayName} API key`)
        .setDesc(`Get a key at ${meta.keyPortalURL}`);

      let inputEl: HTMLInputElement | null = null;
      setting.addText((text) => {
        inputEl = text.inputEl;
        text.inputEl.type = "password";
        text.inputEl.style.width = "260px";
        text
          .setPlaceholder("Paste API key...")
          .setValue(existing)
          .onChange(async (val) => {
            this.plugin.settings.apiKeys[provider] = val.trim();
            await this.plugin.saveSettings();
          });
      });

      setting.addExtraButton((btn) =>
        btn
          .setIcon("eye")
          .setTooltip("Show / hide API key")
          .onClick(() => {
            revealed = !revealed;
            if (inputEl) {
              inputEl.type = revealed ? "text" : "password";
            }
          }),
      );
    }

    // --- Prompts ---
    containerEl.createEl("h3", { text: "Prompts" });

    const activePreset =
      PROMPT_PRESETS.find((p) => p.id === this.plugin.settings.activePresetId) ?? PROMPT_PRESETS[0];

    new Setting(containerEl)
      .setName("Explain prompt preset")
      .setDesc(activePreset.description)
      .addDropdown((dd) => {
        for (const preset of PROMPT_PRESETS) {
          dd.addOption(preset.id, preset.title);
        }
        dd.setValue(this.plugin.settings.activePresetId);
        dd.onChange(async (val) => {
          this.plugin.settings.activePresetId = val;
          const chosen = PROMPT_PRESETS.find((p) => p.id === val);
          if (chosen && val !== "custom") {
            this.plugin.settings.customSystemPrompt = chosen.systemPrompt;
            this.plugin.settings.customPromptTemplate = chosen.template;
          }
          await this.plugin.saveSettings();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName("Explain system prompt")
      .setDesc("Editing this switches the preset to Custom.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 5;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "340px";
        ta.setValue(
          this.plugin.settings.activePresetId === "custom"
            ? this.plugin.settings.customSystemPrompt
            : activePreset.systemPrompt,
        );
        ta.onChange(async (val) => {
          this.plugin.settings.activePresetId = "custom";
          this.plugin.settings.customSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Explain user prompt template")
      .setDesc("Placeholders: {selection}, {page_context}, {note_title}.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 6;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "340px";
        ta.setValue(
          this.plugin.settings.activePresetId === "custom"
            ? this.plugin.settings.customPromptTemplate
            : activePreset.template,
        );
        ta.onChange(async (val) => {
          this.plugin.settings.activePresetId = "custom";
          this.plugin.settings.customPromptTemplate = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Simpler button system prompt")
      .setDesc("Used when you click the Simpler button in the explanation popup.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 3;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "340px";
        ta.setValue(this.plugin.settings.simplerSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.simplerSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Simpler button user template")
      .setDesc("Placeholders: {selection}, {page_context}, {note_title}.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "340px";
        ta.setValue(this.plugin.settings.simplerPromptTemplate);
        ta.onChange(async (val) => {
          this.plugin.settings.simplerPromptTemplate = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Follow-up doubt system prompt")
      .setDesc("Used when you ask follow-up questions in the popup.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 5;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "340px";
        ta.setValue(this.plugin.settings.doubtSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.doubtSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Quick Ask system prompt")
      .setDesc("Used when opening Quick Ask without selected text.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "340px";
        ta.setValue(this.plugin.settings.quickAskSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.quickAskSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Reset prompts to defaults")
      .setDesc("Restore PlatoReader's original Short & Clear, Simpler, Follow-up, and Quick Ask prompts.")
      .addButton((btn) =>
        btn.setButtonText("Reset Prompts").onClick(async () => {
          this.plugin.settings.activePresetId = PROMPT_PRESETS[0].id;
          this.plugin.settings.customSystemPrompt = PROMPT_PRESETS[0].systemPrompt;
          this.plugin.settings.customPromptTemplate = PROMPT_PRESETS[0].template;
          this.plugin.settings.simplerSystemPrompt = PROMPT_PRESETS[1].systemPrompt;
          this.plugin.settings.simplerPromptTemplate = PROMPT_PRESETS[1].template;
          this.plugin.settings.doubtSystemPrompt = DEFAULT_DOUBT_SYSTEM_PROMPT;
          this.plugin.settings.quickAskSystemPrompt = DEFAULT_QUICK_ASK_SYSTEM_PROMPT;
          await this.plugin.saveSettings();
          new Notice("PlatoReader prompts reset to defaults.");
          this.display();
        }),
      );

    // --- Behavior & Reading Context ---
    containerEl.createEl("h3", { text: "Behavior & Note Context" });

    new Setting(containerEl)
      .setName("Show floating Explain pill on highlight")
      .setDesc("Automatically show a small Explain pill near highlighted text in editor or reading view.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableFloatingPill).onChange(async (val) => {
          this.plugin.settings.enableFloatingPill = val;
          if (!val) this.plugin.hidePill();
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Floating pill delay (ms)")
      .setDesc("Delay after highlighting before the Explain pill appears (default: 300ms).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.pillDelayMs))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 3000) {
              this.plugin.settings.pillDelayMs = parsed;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Read surrounding note context")
      .setDesc("Send surrounding paragraphs & headings from the active Markdown file to ground the explanation.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableNoteContext).onChange(async (val) => {
          this.plugin.settings.enableNoteContext = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Max note context characters")
      .setDesc("How much surrounding Markdown content to include around your selection (default: 4500).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.maxContextChars))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            if (!Number.isNaN(parsed) && parsed >= 600 && parsed <= 24000) {
              this.plugin.settings.maxContextChars = parsed;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Pin explanation popup by default")
      .setDesc("When pinned, the popup stays open while you click back into your note.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.defaultPinned).onChange(async (val) => {
          this.plugin.settings.defaultPinned = val;
          this.plugin.updateDefaultPinned(val);
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Temperature")
      .setDesc("Sampling temperature for explanations (default: 0.3).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.temperature))
          .onChange(async (val) => {
            const parsed = Number.parseFloat(val);
            if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 2) {
              this.plugin.settings.temperature = parsed;
              await this.plugin.saveSettings();
            }
          }),
      );
  }

  private getModelOptions(provider: AIProvider) {
    const cached = this.plugin.settings.cachedModels[provider];
    return cached && cached.length > 0 ? cached : DEFAULT_MODELS[provider];
  }
}
