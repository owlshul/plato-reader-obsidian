import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { hasAnyConfiguredKey } from "./aiService";
import type PlatoReaderPlugin from "./main";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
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
import {
  DEFAULT_AI_MODE_PROMPT_TAGS,
  DEFAULT_QUICK_IMAGE_TAGS,
  ImageEmbedMode,
} from "./visualTypes";

type SettingsSectionTab = "ai" | "explain" | "images" | "ai-mode";

export class PlatoReaderSettingTab extends PluginSettingTab {
  private readonly plugin: PlatoReaderPlugin;
  private activeTab: SettingsSectionTab = "ai";

  constructor(app: App, plugin: PlatoReaderPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("plato-settings-root");

    // ─── Header + Quick Status Banner ───
    const hero = containerEl.createDiv({ cls: "plato-settings-hero" });
    const titleBlock = hero.createDiv({ cls: "plato-settings-hero-text" });
    titleBlock.createEl("h2", { text: "PlatoReader" });
    titleBlock.createEl("p", {
      cls: "setting-item-description",
      text: "Highlight any phrase while reading to Explain with AI, find Images, or search Google AI Mode.",
    });

    const isReady = hasAnyConfiguredKey(this.plugin.settings);
    const primary = this.plugin.settings.modelChain[0];
    const statusPill = hero.createDiv({
      cls: `plato-settings-status ${isReady ? "is-ready" : "is-needs-setup"}`,
    });
    statusPill.createSpan({ cls: "plato-status-dot" });
    statusPill.createSpan({
      text: isReady
        ? `Ready · Primary: ${
            primary ? `${PROVIDERS[primary.provider].shortDisplayName} (${primary.model})` : "Configured"
          }`
        : "Step 1: Add at least one AI key below to enable Explain & Note Scanning",
    });

    // ─── Natural Category Tabs ───
    const tabBar = containerEl.createDiv({ cls: "plato-settings-tabs", attr: { role: "tablist" } });
    const tabs: Array<{ id: SettingsSectionTab; label: string }> = [
      { id: "ai", label: "1. AI Setup" },
      { id: "explain", label: "2. Reading & Explain" },
      { id: "images", label: "3. Images & Visuals" },
      { id: "ai-mode", label: "4. Google AI Mode" },
    ];

    for (const tab of tabs) {
      const btn = tabBar.createEl("button", {
        text: tab.label,
        cls: `plato-settings-tab${this.activeTab === tab.id ? " is-active" : ""}`,
        attr: { type: "button", role: "tab", "aria-selected": String(this.activeTab === tab.id) },
      });
      btn.addEventListener("click", () => {
        this.activeTab = tab.id;
        this.display();
      });
    }

    const body = containerEl.createDiv({ cls: "plato-settings-body" });

    switch (this.activeTab) {
      case "ai":
        this.renderAiSetupTab(body);
        break;
      case "explain":
        this.renderExplainTab(body);
        break;
      case "images":
        this.renderImagesTab(body);
        break;
      case "ai-mode":
        this.renderAiModeTab(body);
        break;
    }
  }

  // ─── Tab 1: AI Setup (Keys First -> Then Models) ───

  private renderAiSetupTab(parent: HTMLElement): void {
    this.addSectionHeading(
      parent,
      "Step 1 · Connect an AI Key",
      "You only need one key (Groq or Gemini are fast and free-tier friendly). All tools in PlatoReader share this key.",
    );

    if (Platform.isDesktopApp) {
      const configuredList = PROVIDER_ORDER.filter(
        (p) => (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0,
      ).map((p) => PROVIDERS[p].shortDisplayName);

      new Setting(parent)
        .setName("Import from PlatoReader Mac app")
        .setDesc(
          configuredList.length > 0
            ? `Currently connected: ${configuredList.join(", ")}. Click to re-sync from ~/.config/PlatoReader/config.json.`
            : "Already using the PlatoReader desktop app? Import your keys in one click.",
        )
        .addButton((btn) =>
          btn
            .setButtonText("Import Keys")
            .setCta()
            .onClick(async () => {
              const summary = importFromPlatoReaderDesktop(this.plugin.settings, {
                overwritePrompts: false,
              });
              if (!summary) {
                new Notice("Could not find ~/.config/PlatoReader/config.json.");
                return;
              }
              await this.plugin.saveSettings();
              const names = summary.importedKeys.map((p) => PROVIDERS[p].shortDisplayName).join(", ");
              new Notice(
                names ? `Imported keys for ${names}.` : "Synced settings from PlatoReader app.",
              );
              this.display();
            }),
        );
    } else {
      new Setting(parent)
        .setName("Mobile & Vault Sync")
        .setDesc("Keys saved on your Mac sync automatically with your vault, or paste any key below.");
    }

    for (const provider of PROVIDER_ORDER) {
      const meta = PROVIDERS[provider];
      const existing = this.plugin.settings.apiKeys[provider] ?? "";
      const hasKey = existing.trim().length > 0;
      let revealed = false;

      const setting = new Setting(parent).setName(meta.shortDisplayName);
      if (hasKey) {
        setting.nameEl.createSpan({ text: "Connected", cls: "plato-connected-pill" });
      }
      setting.descEl.createSpan({ text: "API key from " });
      setting.descEl.createEl("a", {
        text: "provider portal ↗",
        href: meta.keyPortalURL,
        attr: { target: "_blank", rel: "noopener noreferrer" },
      });

      let inputEl: HTMLInputElement | null = null;
      setting.addText((text) => {
        inputEl = text.inputEl;
        text.inputEl.type = "password";
        text.inputEl.style.width = "210px";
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
          .setTooltip("Show or hide key")
          .onClick(() => {
            revealed = !revealed;
            if (inputEl) inputEl.type = revealed ? "text" : "password";
          }),
      );

      setting.addExtraButton((btn) =>
        btn
          .setIcon("refresh-cw")
          .setTooltip(`Fetch latest ${meta.shortDisplayName} models`)
          .onClick(async () => {
            const key = (this.plugin.settings.apiKeys[provider] ?? "").trim();
            if (!key) {
              new Notice(`Paste a ${meta.shortDisplayName} API key first.`);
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

    this.addSectionHeading(
      parent,
      "Step 2 · Model Priority (Primary & Backup)",
      "PlatoReader always tries #1 first. If #1 is busy or hits a limit, it automatically falls back to #2, #3, etc.",
    );

    if (this.plugin.settings.modelChain.length === 0) {
      this.plugin.settings.modelChain.push({
        provider: this.plugin.settings.selectedProvider,
        model:
          this.plugin.settings.selectedModels[this.plugin.settings.selectedProvider] ||
          PROVIDERS[this.plugin.settings.selectedProvider].defaultModel,
      });
    }

    const chainEl = parent.createDiv({ cls: "plato-chain-list" });
    this.plugin.settings.modelChain.forEach((entry, idx) => {
      const row = chainEl.createDiv({ cls: "plato-chain-row" });

      const badge = row.createDiv({ cls: "plato-chain-step" });
      badge.setText(idx === 0 ? "1 · Primary" : `${idx + 1} · Backup`);

      const controls = row.createDiv({ cls: "plato-chain-controls" });

      const provSelect = controls.createEl("select", { cls: "dropdown plato-chain-select" });
      for (const p of PROVIDER_ORDER) {
        const hasKey = (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0;
        const opt = provSelect.createEl("option", {
          value: p,
          text: hasKey ? PROVIDERS[p].shortDisplayName : `${PROVIDERS[p].shortDisplayName} (no key)`,
        });
        if (p === entry.provider) opt.selected = true;
      }

      const modelOptions = this.getModelOptions(entry.provider);
      const isListed = modelOptions.some((m) => m.id === entry.model);

      const modelSelect = controls.createEl("select", { cls: "dropdown plato-chain-model-select" });
      for (const m of modelOptions) {
        const opt = modelSelect.createEl("option", {
          value: m.id,
          text: m.name,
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
        attr: { type: "text", placeholder: "Enter model ID...", value: entry.model },
      });
      customInput.style.display = isListed ? "none" : "block";

      provSelect.addEventListener("change", async () => {
        const newProv = provSelect.value as AIProvider;
        entry.provider = newProv;
        entry.model = this.plugin.settings.selectedModels[newProv] || PROVIDERS[newProv].defaultModel;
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

      const actions = row.createDiv({ cls: "plato-chain-actions" });
      const upBtn = actions.createEl("button", {
        cls: "plato-chain-icon-btn",
        text: "↑",
        attr: { type: "button", title: "Move up" },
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
        attr: { type: "button", title: "Move down" },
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
        attr: { type: "button", title: "Remove" },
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

    const addBar = parent.createDiv({ cls: "plato-chain-add-bar" });
    const addBtn = addBar.createEl("button", {
      cls: "plato-action-btn",
      text: "+ Add backup model",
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
  }

  // ─── Tab 2: Reading & Explain ───

  private renderExplainTab(parent: HTMLElement): void {
    this.addSectionHeading(
      parent,
      "Reading Experience",
      "Control what happens when you highlight text in a note.",
    );

    new Setting(parent)
      .setName("Show floating action bar on selection")
      .setDesc("Displays Explain · Images · AI Mode right beside highlighted text.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableFloatingPill).onChange(async (val) => {
          this.plugin.settings.enableFloatingPill = val;
          if (!val) this.plugin.hidePill();
          await this.plugin.saveSettings();
        }),
      );

    new Setting(parent)
      .setName("Where Explain answers open")
      .setDesc("Floating Popup stays near your text; Right Sidebar keeps a running conversation beside your note.")
      .addDropdown((dd) => {
        dd.addOption("popover", "Floating Popup (minimal)");
        dd.addOption("sidebar", "Right Sidebar (stacked thread)");
        dd.setValue(this.plugin.settings.displayMode);
        dd.onChange(async (val) => {
          this.plugin.settings.displayMode = val as DisplayMode;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    if (this.plugin.settings.displayMode === "popover") {
      new Setting(parent)
        .setName("Keep popup open when clicking back into note")
        .setDesc("Helpful when copying notes or comparing text side by side.")
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.defaultPinned).onChange(async (val) => {
            this.plugin.settings.defaultPinned = val;
            this.plugin.updateDefaultPinned(val);
            await this.plugin.saveSettings();
          }),
        );
    } else {
      new Setting(parent)
        .setName("Open PlatoReader sidebar")
        .addButton((btn) =>
          btn.setButtonText("Open Sidebar").onClick(() => {
            void this.plugin.openSidebar();
          }),
        );
    }

    new Setting(parent)
      .setName("Include surrounding note for context")
      .setDesc("Lets the AI see the rest of your section so technical terms make sense in context.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableNoteContext).onChange(async (val) => {
          this.plugin.settings.enableNoteContext = val;
          await this.plugin.saveSettings();
        }),
      );

    this.addSectionHeading(
      parent,
      "Explanation Tone & Style",
      "Pick how concise or detailed you want explanations to be.",
    );

    const activePreset =
      PROMPT_PRESETS.find((p) => p.id === this.plugin.settings.activePresetId) ?? PROMPT_PRESETS[0];

    new Setting(parent)
      .setName("Writing style preset")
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

    const showCustomDirectly = this.plugin.settings.activePresetId === "custom";
    const advancedDetails = parent.createEl("details", { cls: "plato-advanced-box" });
    if (showCustomDirectly) advancedDetails.open = true;
    advancedDetails.createEl("summary", {
      text: "Advanced: Customize prompts & timing",
    });

    new Setting(advancedDetails)
      .setName("System instructions")
      .setDesc("Editing automatically switches Writing Style to Custom.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 3;
        ta.inputEl.style.width = "100%";
        ta.setValue(
          showCustomDirectly ? this.plugin.settings.customSystemPrompt : activePreset.systemPrompt,
        );
        ta.onChange(async (val) => {
          this.plugin.settings.activePresetId = "custom";
          this.plugin.settings.customSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedDetails)
      .setName("Prompt template")
      .setDesc("Placeholders: {selection}, {page_context}, {note_title}.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.setValue(
          showCustomDirectly ? this.plugin.settings.customPromptTemplate : activePreset.template,
        );
        ta.onChange(async (val) => {
          this.plugin.settings.activePresetId = "custom";
          this.plugin.settings.customPromptTemplate = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedDetails)
      .setName("Simpler button prompt")
      .addTextArea((ta) => {
        ta.inputEl.rows = 3;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.simplerSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.simplerSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedDetails)
      .setName("Sidebar chat instructions")
      .addTextArea((ta) => {
        ta.inputEl.rows = 3;
        ta.inputEl.style.width = "100%";
        ta.setValue(this.plugin.settings.sidebarChatSystemPrompt);
        ta.onChange(async (val) => {
          this.plugin.settings.sidebarChatSystemPrompt = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advancedDetails)
      .setName("Floating bar delay (ms)")
      .setDesc("Wait time after selecting text before showing the bar.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.pillDelayMs)).onChange(async (val) => {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 3000) {
            this.plugin.settings.pillDelayMs = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(advancedDetails)
      .setName("Max context length (characters)")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.maxContextChars)).onChange(async (val) => {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed >= 600 && parsed <= 24000) {
            this.plugin.settings.maxContextChars = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(advancedDetails)
      .setName("AI creativity (temperature 0.0 – 2.0)")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.temperature)).onChange(async (val) => {
          const parsed = Number.parseFloat(val);
          if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 2) {
            this.plugin.settings.temperature = parsed;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(advancedDetails)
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
          new Notice("Prompts reset to defaults.");
          this.display();
        }),
      );
  }

  // ─── Tab 3: Images & Visuals ───

  private renderImagesTab(parent: HTMLElement): void {
    this.addSectionHeading(
      parent,
      "How Images Appear in Notes",
      "Images are always inserted cleanly and centered without quote boxes.",
    );

    new Setting(parent)
      .setName("Storage mode")
      .setDesc("Web Links keep your vault tiny (0 KB stored); Download saves offline copies in your vault.")
      .addDropdown((dd) => {
        dd.addOption("url", "Web links (0 KB stored · Recommended)");
        dd.addOption("download", "Download files into vault");
        dd.setValue(this.plugin.settings.visualEmbedMode);
        dd.onChange(async (val) => {
          this.plugin.settings.visualEmbedMode = val as ImageEmbedMode;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    if (this.plugin.settings.visualEmbedMode === "download") {
      new Setting(parent)
        .setName("Downloads folder")
        .setDesc("Folder inside your vault where downloaded images are saved.")
        .addText((text) =>
          text
            .setValue(this.plugin.settings.visualAttachmentsFolder)
            .onChange(async (val) => {
              this.plugin.settings.visualAttachmentsFolder = val.trim() || "attachments/visuals";
              await this.plugin.saveSettings();
            }),
        );
    }

    new Setting(parent)
      .setName("Default image width")
      .setDesc("Width in pixels for inserted images (420 px fits comfortably on both Mac and iPad).")
      .addDropdown((dd) => {
        dd.addOption("300", "Small (300 px)");
        dd.addOption("420", "Medium (420 px · Recommended)");
        dd.addOption("560", "Large (560 px)");
        const cur = String(this.plugin.settings.visualImageWidthPx);
        if (!["300", "420", "560"].includes(cur)) {
          dd.addOption(cur, `Custom (${cur} px)`);
        }
        dd.setValue(cur);
        dd.onChange(async (val) => {
          this.plugin.settings.visualImageWidthPx = Number.parseInt(val, 10) || 420;
          await this.plugin.saveSettings();
        });
      });

    this.addSectionHeading(
      parent,
      "Quick Filter Tags",
      "Words shown as one-tap filter pills inside the Images tab (tap to add/remove from your search).",
    );

    new Setting(parent)
      .setName("Filter chips")
      .setDesc("Separate tags with commas (you can also click Edit directly inside the sidebar).")
      .addText((text) => {
        text.inputEl.style.width = "260px";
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
          });
      });

    this.addSectionHeading(
      parent,
      "Auto-Illustrate Whole Note",
      "Options used when clicking Find Topics or Review & Insert in the Images tab.",
    );

    new Setting(parent)
      .setName("Bundle alternates into swipeable slideshow")
      .setDesc("Lets you flip through multiple image options inside your note and pick your favorite later.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualEmbedAsGallery).onChange(async (val) => {
          this.plugin.settings.visualEmbedAsGallery = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(parent)
      .setName("Max visuals per note scan")
      .addDropdown((dd) => {
        for (const n of ["2", "3", "4", "5", "6"]) {
          dd.addOption(n, `${n} visuals`);
        }
        dd.setValue(String(this.plugin.settings.visualMaxImagesPerNote));
        dd.onChange(async (val) => {
          this.plugin.settings.visualMaxImagesPerNote = Number.parseInt(val, 10) || 4;
          await this.plugin.saveSettings();
        });
      });

    const advVisual = parent.createEl("details", { cls: "plato-advanced-box" });
    advVisual.createEl("summary", { text: "Advanced: Image sources, captions & optional search keys" });

    new Setting(advVisual)
      .setName("Show captions on full-note AI scans")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualIncludeCaptions).onChange(async (val) => {
          this.plugin.settings.visualIncludeCaptions = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(advVisual)
      .setName("Show source links on slideshows")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualIncludeSourceLinks).onChange(async (val) => {
          this.plugin.settings.visualIncludeSourceLinks = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(advVisual)
      .setName("Brave Search API key (optional)")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(this.plugin.settings.visualBraveApiKey).onChange(async (val) => {
          this.plugin.settings.visualBraveApiKey = val.trim();
          this.plugin.settings.visualEnableBrave = Boolean(val.trim());
          await this.plugin.saveSettings();
        });
      });

    new Setting(advVisual)
      .setName("Serper Google Images key (optional)")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(this.plugin.settings.visualSerperApiKey).onChange(async (val) => {
          this.plugin.settings.visualSerperApiKey = val.trim();
          this.plugin.settings.visualEnableSerper = Boolean(val.trim());
          await this.plugin.saveSettings();
        });
      });
  }

  // ─── Tab 4: Google AI Mode ───

  private renderAiModeTab(parent: HTMLElement): void {
    this.addSectionHeading(
      parent,
      "Prompt Buttons for Google AI Mode",
      "When you select text and open Google AI Mode, tapping one of these buttons adds its instruction and runs the search.",
    );

    const listEl = parent.createDiv({ cls: "plato-lens-list" });
    const tags = this.plugin.settings.visualAiModePromptTags;

    tags.forEach((tag, idx) => {
      const row = listEl.createDiv({ cls: "plato-lens-row" });

      const labelInput = row.createEl("input", {
        cls: "plato-lens-label-input",
        attr: { type: "text", placeholder: "Button name (e.g. ELI5)", value: tag.label },
      });
      const promptInput = row.createEl("input", {
        cls: "plato-lens-prompt-input",
        attr: {
          type: "text",
          placeholder: "Instruction appended to search...",
          value: tag.prompt,
        },
      });
      const delBtn = row.createEl("button", {
        cls: "plato-chain-icon-btn is-danger",
        text: "✕",
        attr: { type: "button", title: "Remove prompt button" },
      });

      labelInput.addEventListener("change", async () => {
        const val = labelInput.value.trim();
        if (!val) return;
        tag.label = val;
        await this.plugin.saveSettings();
        this.plugin.refreshSidebarVisualTags();
      });

      promptInput.addEventListener("change", async () => {
        const val = promptInput.value.trim();
        if (!val) return;
        tag.prompt = val;
        await this.plugin.saveSettings();
        this.plugin.refreshSidebarVisualTags();
      });

      delBtn.addEventListener("click", async () => {
        this.plugin.settings.visualAiModePromptTags.splice(idx, 1);
        await this.plugin.saveSettings();
        this.plugin.refreshSidebarVisualTags();
        this.display();
      });
    });

    const footerActions = parent.createDiv({ cls: "plato-lens-footer" });
    const addBtn = footerActions.createEl("button", {
      cls: "mod-cta",
      text: "+ Add Prompt Button",
      attr: { type: "button" },
    });
    addBtn.addEventListener("click", async () => {
      this.plugin.settings.visualAiModePromptTags.push({
        label: "New Lens",
        prompt: "explain clearly with examples",
      });
      await this.plugin.saveSettings();
      this.plugin.refreshSidebarVisualTags();
      this.display();
    });

    const resetBtn = footerActions.createEl("button", {
      cls: "plato-action-btn",
      text: "Reset Defaults",
      attr: { type: "button" },
    });
    resetBtn.addEventListener("click", async () => {
      this.plugin.settings.visualAiModePromptTags = DEFAULT_AI_MODE_PROMPT_TAGS.map((t) => ({ ...t }));
      await this.plugin.saveSettings();
      this.plugin.refreshSidebarVisualTags();
      new Notice("AI Mode prompt buttons reset to defaults.");
      this.display();
    });
  }

  // ─── Helpers ───

  private addSectionHeading(parent: HTMLElement, title: string, desc?: string): void {
    const head = parent.createDiv({ cls: "plato-settings-section-head" });
    head.createEl("h3", { text: title });
    if (desc) {
      head.createEl("p", { text: desc, cls: "setting-item-description" });
    }
  }

  private getModelOptions(provider: AIProvider) {
    const cached = this.plugin.settings.cachedModels[provider];
    return cached && cached.length > 0 ? cached : DEFAULT_MODELS[provider];
  }
}
