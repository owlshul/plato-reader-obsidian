import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type PlatoReaderPlugin from "./main";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
import {
  DEFAULT_AI_MODE_PROMPT_TAGS,
  DEFAULT_QUICK_IMAGE_TAGS,
  ImageEmbedMode,
} from "./visualTypes";
import {
  AIProvider,
  DEFAULT_DOUBT_SYSTEM_PROMPT,
  DEFAULT_MODELS,
  DEFAULT_QUICK_ASK_SYSTEM_PROMPT,
  DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT,
  DisplayMode,
  PROMPT_PRESETS,
  PROVIDERS,
  PROVIDER_ORDER,
  syncLegacyFieldsFromChain,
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
    containerEl.addClass("plato-settings-root");

    containerEl.createEl("h2", { text: "PlatoReader" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Highlight any text in your notes to explain it in context — using a minimal popup or stacked in the right sidebar.",
    });

    // 1. Display Mode
    containerEl.createEl("h3", { text: "Display Mode" });

    new Setting(containerEl)
      .setName("Where explanations open")
      .setDesc(
        "Choose Floating Popover (minimal popup near text) or Right Sidebar (stacks explanations with bottom note chat & history).",
      )
      .addDropdown((dd) => {
        dd.addOption("popover", "Floating Popover");
        dd.addOption("sidebar", "Right Sidebar");
        dd.setValue(this.plugin.settings.displayMode);
        dd.onChange(async (val) => {
          this.plugin.settings.displayMode = val as DisplayMode;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    if (this.plugin.settings.displayMode === "popover") {
      new Setting(containerEl)
        .setName("Pin popup by default")
        .setDesc("Keep the floating popup open when clicking back into your note.")
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.defaultPinned).onChange(async (val) => {
            this.plugin.settings.defaultPinned = val;
            this.plugin.updateDefaultPinned(val);
            await this.plugin.saveSettings();
          }),
        );
    } else {
      new Setting(containerEl)
        .setName("Open sidebar now")
        .setDesc("Open the PlatoReader right sidebar with stacked explanations, chat, and history.")
        .addButton((btn) =>
          btn.setButtonText("Open Sidebar").onClick(() => {
            void this.plugin.openSidebar();
          }),
        );
    }

    // 2. Model & Fallback Hierarchy
    containerEl.createEl("h3", { text: "Model & Fallback Hierarchy" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Tried in order from top to bottom. If #1 fails or hits a rate limit, PlatoReader automatically falls back to #2, #3, and so on.",
    });

    if (this.plugin.settings.modelChain.length === 0) {
      this.plugin.settings.modelChain.push({
        provider: this.plugin.settings.selectedProvider,
        model:
          this.plugin.settings.selectedModels[this.plugin.settings.selectedProvider] ||
          PROVIDERS[this.plugin.settings.selectedProvider].defaultModel,
      });
    }

    const chainEl = containerEl.createDiv({ cls: "plato-chain-list" });
    this.plugin.settings.modelChain.forEach((entry, idx) => {
      const row = chainEl.createDiv({ cls: "plato-chain-row" });

      const badge = row.createDiv({ cls: "plato-chain-step" });
      badge.setText(idx === 0 ? "1 · Primary" : `${idx + 1} · Fallback`);

      const controls = row.createDiv({ cls: "plato-chain-controls" });

      // Provider selector
      const provSelect = controls.createEl("select", { cls: "dropdown plato-chain-select" });
      for (const p of PROVIDER_ORDER) {
        const hasKey = (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0;
        const opt = provSelect.createEl("option", {
          value: p,
          text: hasKey ? PROVIDERS[p].shortDisplayName : `${PROVIDERS[p].shortDisplayName} (no key)`,
        });
        if (p === entry.provider) opt.selected = true;
      }

      // Model selector + optional custom input
      const modelOptions = this.getModelOptions(entry.provider);
      const isListed = modelOptions.some((m) => m.id === entry.model);

      const modelSelect = controls.createEl("select", { cls: "dropdown plato-chain-model-select" });
      for (const m of modelOptions) {
        const opt = modelSelect.createEl("option", {
          value: m.id,
          text: m.name === m.id ? m.id : `${m.name}`,
        });
        if (m.id === entry.model) opt.selected = true;
      }
      const customOpt = modelSelect.createEl("option", {
        value: "__custom__",
        text: isListed ? "Custom model ID..." : `Custom: ${entry.model}`,
      });
      if (!isListed) customOpt.selected = true;

      const customInput = controls.createEl("input", {
        cls: "plato-chain-custom-input",
        attr: {
          type: "text",
          placeholder: "Enter model ID...",
          value: entry.model,
        },
      });
      customInput.style.display = isListed ? "none" : "block";

      provSelect.addEventListener("change", async () => {
        const newProv = provSelect.value as AIProvider;
        entry.provider = newProv;
        entry.model =
          this.plugin.settings.selectedModels[newProv] || PROVIDERS[newProv].defaultModel;
        syncLegacyFieldsFromChain(this.plugin.settings);
        await this.plugin.saveSettings();
        this.display();
      });

      modelSelect.addEventListener("change", async () => {
        if (modelSelect.value === "__custom__") {
          customInput.style.display = "block";
          customInput.focus();
          return;
        }
        customInput.style.display = "none";
        entry.model = modelSelect.value;
        syncLegacyFieldsFromChain(this.plugin.settings);
        await this.plugin.saveSettings();
      });

      customInput.addEventListener("change", async () => {
        const val = customInput.value.trim();
        if (!val) return;
        entry.model = val;
        syncLegacyFieldsFromChain(this.plugin.settings);
        await this.plugin.saveSettings();
      });

      // Row actions (Move up, Move down, Remove)
      const actions = row.createDiv({ cls: "plato-chain-actions" });

      const upBtn = actions.createEl("button", {
        cls: "plato-chain-icon-btn",
        text: "↑",
        attr: { type: "button", title: "Move higher in priority" },
      });
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", async () => {
        if (idx === 0) return;
        const arr = this.plugin.settings.modelChain;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        syncLegacyFieldsFromChain(this.plugin.settings);
        await this.plugin.saveSettings();
        this.display();
      });

      const downBtn = actions.createEl("button", {
        cls: "plato-chain-icon-btn",
        text: "↓",
        attr: { type: "button", title: "Move lower in priority" },
      });
      downBtn.disabled = idx === this.plugin.settings.modelChain.length - 1;
      downBtn.addEventListener("click", async () => {
        const arr = this.plugin.settings.modelChain;
        if (idx >= arr.length - 1) return;
        [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
        syncLegacyFieldsFromChain(this.plugin.settings);
        await this.plugin.saveSettings();
        this.display();
      });

      const removeBtn = actions.createEl("button", {
        cls: "plato-chain-icon-btn is-danger",
        text: "✕",
        attr: { type: "button", title: "Remove from chain" },
      });
      removeBtn.disabled = this.plugin.settings.modelChain.length <= 1;
      removeBtn.addEventListener("click", async () => {
        if (this.plugin.settings.modelChain.length <= 1) return;
        this.plugin.settings.modelChain.splice(idx, 1);
        syncLegacyFieldsFromChain(this.plugin.settings);
        await this.plugin.saveSettings();
        this.display();
      });
    });

    const addBar = containerEl.createDiv({ cls: "plato-chain-add-bar" });
    const addBtn = addBar.createEl("button", {
      cls: "plato-action-btn",
      text: "+ Add fallback",
      attr: { type: "button" },
    });
    addBtn.addEventListener("click", async () => {
      const usedProviders = new Set(this.plugin.settings.modelChain.map((e) => e.provider));
      const nextProvider =
        PROVIDER_ORDER.find(
          (p) => !usedProviders.has(p) && (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0,
        ) ??
        PROVIDER_ORDER.find((p) => !usedProviders.has(p)) ??
        "gemini";
      const nextModel =
        this.plugin.settings.selectedModels[nextProvider] || PROVIDERS[nextProvider].defaultModel;
      this.plugin.settings.modelChain.push({ provider: nextProvider, model: nextModel });
      syncLegacyFieldsFromChain(this.plugin.settings);
      await this.plugin.saveSettings();
      this.display();
    });

    // 3. API Keys
    containerEl.createEl("h3", { text: "API Keys" });

    if (Platform.isDesktopApp) {
      const configuredList = PROVIDER_ORDER.filter(
        (p) => (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0,
      ).map((p) => PROVIDERS[p].shortDisplayName);

      new Setting(containerEl)
        .setName("Sync from PlatoReader Mac app")
        .setDesc(
          configuredList.length > 0
            ? `Active keys: ${configuredList.join(", ")}. Re-sync from ~/.config/PlatoReader/config.json.`
            : "Import API keys and models from ~/.config/PlatoReader/config.json.",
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
        .setName("iPad / Mobile Sync")
        .setDesc(
          "API keys, fallback hierarchy, and history sync from your Mac via your vault's data.json, or can be edited below.",
        );
    }

    for (const provider of PROVIDER_ORDER) {
      const meta = PROVIDERS[provider];
      const existing = this.plugin.settings.apiKeys[provider] ?? "";
      let revealed = false;

      const setting = new Setting(containerEl)
        .setName(meta.shortDisplayName)
        .setDesc(meta.keyPortalURL);

      let inputEl: HTMLInputElement | null = null;
      setting.addText((text) => {
        inputEl = text.inputEl;
        text.inputEl.type = "password";
        text.inputEl.style.width = "220px";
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

      setting.addExtraButton((btn) =>
        btn
          .setIcon("refresh-cw")
          .setTooltip(`Refresh ${meta.shortDisplayName} models`)
          .onClick(async () => {
            const key = (this.plugin.settings.apiKeys[provider] ?? "").trim();
            if (!key) {
              new Notice(`Add a ${meta.shortDisplayName} API key first.`);
              return;
            }
            new Notice(`Refreshing ${meta.shortDisplayName} models...`);
            try {
              const models = await this.plugin.aiService.fetchModels(provider, key);
              if (models.length > 0) {
                this.plugin.settings.cachedModels[provider] = models;
                await this.plugin.saveSettings();
                new Notice(`Loaded ${models.length} ${meta.shortDisplayName} models.`);
                this.display();
              } else {
                new Notice("No models returned.");
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              new Notice(`Failed: ${msg}`);
            }
          }),
      );
    }

    // 4. Prompts
    containerEl.createEl("h3", { text: "Explain Prompt" });

    const activePreset =
      PROMPT_PRESETS.find((p) => p.id === this.plugin.settings.activePresetId) ?? PROMPT_PRESETS[0];

    new Setting(containerEl)
      .setName("Preset")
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
      .setName("System prompt")
      .setDesc("Editing switches preset to Custom.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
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
      .setName("User prompt template")
      .setDesc("Placeholders: {selection}, {page_context}, {note_title}.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 5;
        ta.inputEl.style.width = "100%";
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

    const advancedPrompts = containerEl.createEl("details", { cls: "plato-advanced-prompts" });
    advancedPrompts.createEl("summary", {
      text: "Customize additional prompts (Simpler, Follow-up, Sidebar Chat, Quick Ask)",
    });

    new Setting(advancedPrompts)
      .setName("Simpler button system prompt")
      .addTextArea((ta) => {
        ta.inputEl.rows = 3;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.simplerSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.simplerSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedPrompts)
      .setName("Simpler button user template")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.simplerPromptTemplate);
        ta.onChange(async (val) => {
          this.plugin.settings.simplerPromptTemplate = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedPrompts)
      .setName("Sidebar bottom chat system prompt")
      .setDesc("Used when chatting in the sidebar's bottom prompt box.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.sidebarChatSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.sidebarChatSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedPrompts)
      .setName("Popover Follow-up doubt system prompt")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.doubtSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.doubtSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedPrompts)
      .setName("Quick Ask system prompt")
      .addTextArea((ta) => {
        ta.inputEl.rows = 3;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.quickAskSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.quickAskSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedPrompts)
      .setName("Reset all prompts to defaults")
      .addButton((btn) =>
        btn.setButtonText("Reset Prompts").onClick(async () => {
          this.plugin.settings.activePresetId = PROMPT_PRESETS[0].id;
          this.plugin.settings.customSystemPrompt = PROMPT_PRESETS[0].systemPrompt;
          this.plugin.settings.customPromptTemplate = PROMPT_PRESETS[0].template;
          this.plugin.settings.simplerSystemPrompt = PROMPT_PRESETS[1].systemPrompt;
          this.plugin.settings.simplerPromptTemplate = PROMPT_PRESETS[1].template;
          this.plugin.settings.doubtSystemPrompt = DEFAULT_DOUBT_SYSTEM_PROMPT;
          this.plugin.settings.quickAskSystemPrompt = DEFAULT_QUICK_ASK_SYSTEM_PROMPT;
          this.plugin.settings.sidebarChatSystemPrompt = DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT;
          await this.plugin.saveSettings();
          new Notice("PlatoReader prompts reset to defaults.");
          this.display();
        }),
      );

    // 5. Behavior & Note Context
    containerEl.createEl("h3", { text: "Behavior & Note Context" });

    new Setting(containerEl)
      .setName("Show floating pill on highlight (Explain | Images | AI Mode)")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableFloatingPill).onChange(async (val) => {
          this.plugin.settings.enableFloatingPill = val;
          if (!val) this.plugin.hidePill();
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Pill delay (ms)")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.pillDelayMs)).onChange(async (val) => {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 3000) {
            this.plugin.settings.pillDelayMs = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName("Read active Markdown file context")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableNoteContext).onChange(async (val) => {
          this.plugin.settings.enableNoteContext = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Max context characters")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.maxContextChars)).onChange(async (val) => {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed >= 600 && parsed <= 24000) {
            this.plugin.settings.maxContextChars = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName("Temperature")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.temperature)).onChange(async (val) => {
          const parsed = Number.parseFloat(val);
          if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 2) {
            this.plugin.settings.temperature = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    // 6. Visuals & Search
    containerEl.createEl("h3", { text: "Visuals & Search" });

    new Setting(containerEl)
      .setName("Image insertion mode")
      .setDesc("Remote URLs embed directly with 0 KB vault storage; Download saves copies locally.")
      .addDropdown((dd) => {
        dd.addOption("url", "Remote URLs (0 KB stored)");
        dd.addOption("download", "Download files into vault");
        dd.setValue(this.plugin.settings.visualEmbedMode);
        dd.onChange(async (val) => {
          this.plugin.settings.visualEmbedMode = val as ImageEmbedMode;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Swipeable gallery for multiple candidates")
      .setDesc("When auto-illustrating a note, keep alternate images browsable inside a visual-gallery block.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualEmbedAsGallery).onChange(async (val) => {
          this.plugin.settings.visualEmbedAsGallery = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Default image width (px)")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.visualImageWidthPx)).onChange(async (val) => {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed >= 180 && parsed <= 1200) {
            this.plugin.settings.visualImageWidthPx = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName("Max visuals per note scan")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.visualMaxImagesPerNote)).onChange(async (val) => {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 10) {
            this.plugin.settings.visualMaxImagesPerNote = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName("Quick image filter tags")
      .setDesc("Comma-separated tags shown as toggle chips in the Images tab (can also be edited inline).")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_QUICK_IMAGE_TAGS.join(", "))
          .setValue(this.plugin.settings.visualQuickSearchTags.join(", "))
          .onChange(async (val) => {
            this.plugin.settings.visualQuickSearchTags = val
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
            this.plugin.refreshSidebarVisualTags();
          }),
      );

    const advancedVisuals = containerEl.createEl("details", { cls: "plato-advanced-box" });
    advancedVisuals.createEl("summary", { text: "Advanced Visual Sources, Captions & AI Mode Prompts" });

    new Setting(advancedVisuals)
      .setName("Include image captions")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualIncludeCaptions).onChange(async (val) => {
          this.plugin.settings.visualIncludeCaptions = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(advancedVisuals)
      .setName("Include source links")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualIncludeSourceLinks).onChange(async (val) => {
          this.plugin.settings.visualIncludeSourceLinks = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(advancedVisuals)
      .setName("Local downloads folder")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.visualAttachmentsFolder)
          .onChange(async (val) => {
            this.plugin.settings.visualAttachmentsFolder = val.trim() || "attachments/visuals";
            await this.plugin.saveSettings();
          }),
      );

    new Setting(advancedVisuals)
      .setName("AI Mode prompt lenses")
      .setDesc("One per line formatted as Label: prompt text")
      .addTextArea((ta) => {
        ta.inputEl.rows = 5;
        ta.inputEl.style.width = "100%";
        ta.setValue(
          this.plugin.settings.visualAiModePromptTags
            .map((t) => `${t.label}: ${t.prompt}`)
            .join("\n"),
        );
        ta.onChange(async (val) => {
          const parsed = val
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const colon = line.indexOf(":");
              if (colon > 0) {
                return {
                  label: line.slice(0, colon).trim(),
                  prompt: line.slice(colon + 1).trim(),
                };
              }
              return { label: line.slice(0, 18), prompt: line };
            })
            .filter((t) => t.label && t.prompt);
          this.plugin.settings.visualAiModePromptTags =
            parsed.length > 0 ? parsed : DEFAULT_AI_MODE_PROMPT_TAGS.map((t) => ({ ...t }));
          await this.plugin.saveSettings();
          this.plugin.refreshSidebarVisualTags();
        });
      });

    new Setting(advancedVisuals)
      .setName("Brave Search API key (optional)")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(this.plugin.settings.visualBraveApiKey).onChange(async (val) => {
          this.plugin.settings.visualBraveApiKey = val.trim();
          this.plugin.settings.visualEnableBrave = Boolean(val.trim());
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedVisuals)
      .setName("Serper API key (optional)")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(this.plugin.settings.visualSerperApiKey).onChange(async (val) => {
          this.plugin.settings.visualSerperApiKey = val.trim();
          this.plugin.settings.visualEnableSerper = Boolean(val.trim());
          await this.plugin.saveSettings();
        });
      });
  }

  private getModelOptions(provider: AIProvider) {
    const cached = this.plugin.settings.cachedModels[provider];
    return cached && cached.length > 0 ? cached : DEFAULT_MODELS[provider];
  }
}
