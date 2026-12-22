import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { hasAnyConfiguredKey } from "./aiService";
import type PlatoReaderPlugin from "./main";
import { importFromPlatoReaderDesktop } from "./platoConfigImporter";
import {
  AIProvider,
  DEFAULT_AUTOFORMAT_PROMPT,
  DEFAULT_DOUBT_SYSTEM_PROMPT,
  DEFAULT_MERMAID_MINDMAP_PROMPT,
  DEFAULT_MODELS,
  DEFAULT_QUICK_ASK_SYSTEM_PROMPT,
  DEFAULT_SELECTION_PILL_ITEMS,
  DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT,
  DisplayMode,
  EXAMPLE_PILL_DEFAULT_PROMPT,
  GenerateVisualEngine,
  PROMPT_PRESETS,
  PROVIDERS,
  PROVIDER_ORDER,
  SelectionPillItem,
  applyAnshulConfig,
  syncLegacyFieldsFromChain,
} from "./types";
import {
  DEFAULT_AI_MODE_PROMPT_TAGS,
  DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  DEFAULT_NOTE_VISUALS_AI_PROMPT,
  DEFAULT_QUICK_IMAGE_TAGS,
  ImageEmbedMode,
} from "./visualTypes";

export type SettingsStepTab = "connect" | "explain" | "visuals";

interface ProviderGuideSpec {
  badge: string;
  placeholder: string;
  steps: Array<{ text: string; linkLabel?: string }>;
  note: string;
}

const PROVIDER_GUIDES: Record<AIProvider, ProviderGuideSpec> = {
  gemini: {
    badge: "Free & Easy · Recommended",
    placeholder: "Paste key (starts with AIza...)",
    steps: [
      { text: "Open Google AI Studio and sign in with Google", linkLabel: "Open portal" },
      { text: "Click Get API key, then Create API key" },
      { text: "Copy the key and paste it into the box above" },
    ],
    note: "Includes generous free daily usage. No credit card required. Also powers voice search.",
  },
  groq: {
    badge: "Fastest · Free Tier",
    placeholder: "Paste key (starts with gsk_...)",
    steps: [
      { text: "Open Groq Console and sign in (Google works)", linkLabel: "Open portal" },
      { text: "Open API Keys and click Create API Key" },
      { text: "Give it any name, copy the key, and paste above" },
    ],
    note: "Very fast responses with a free daily quota.",
  },
  openrouter: {
    badge: "Many AIs · One Key",
    placeholder: "Paste key (starts with sk-or-...)",
    steps: [
      { text: "Open OpenRouter Keys and sign in", linkLabel: "Open portal" },
      { text: "Click Create Key and enter any label" },
      { text: "Copy the key and paste it above" },
    ],
    note: "Access Claude, DeepSeek, GPT, and free community models using one key.",
  },
  openai: {
    badge: "Official GPT · Paid",
    placeholder: "Paste key (starts with sk-...)",
    steps: [
      { text: "Open OpenAI API Keys and sign in", linkLabel: "Open portal" },
      { text: "Click Create new secret key" },
      { text: "Copy the key right away and paste it above" },
    ],
    note: "Requires prepaid API billing credit on platform.openai.com (separate from ChatGPT Plus).",
  },
};

const SETTINGS_PROVIDER_ORDER: AIProvider[] = ["gemini", "groq", "openrouter", "openai"];

const CHECK_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

export class PlatoReaderSettingTab extends PluginSettingTab {
  private readonly plugin: PlatoReaderPlugin;
  private activeStep: SettingsStepTab = "connect";
  private expandedGuides = new Set<AIProvider>();
  private pillCustomizerOpen = false;

  constructor(app: App, plugin: PlatoReaderPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  setStep(step: SettingsStepTab): void {
    this.activeStep = step;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("plato-settings-root");

    const hasKey = hasAnyConfiguredKey(this.plugin.settings);
    const primary = this.plugin.settings.modelChain[0];

    // ─── Top Hero & Readiness Pill ───
    const hero = containerEl.createDiv({ cls: "plato-settings-hero" });
    const heroTop = hero.createDiv({ cls: "plato-settings-hero-top" });
    const titleBlock = heroTop.createDiv({ cls: "plato-settings-hero-text" });
    titleBlock.createEl("h2", { text: "PlatoReader Setup" });
    titleBlock.createEl("p", {
      cls: "setting-item-description",
      text: "Follow these 3 quick steps to connect AI, pick your reading style, and set up visuals.",
    });

    const statusPill = heroTop.createDiv({
      cls: `plato-settings-status ${hasKey ? "is-ready" : "is-needs-setup"}`,
    });
    statusPill.createSpan({ cls: "plato-status-dot" });
    statusPill.createSpan({
      text: hasKey
        ? `Ready · Using ${
            primary ? `${PROVIDERS[primary.provider].shortDisplayName}` : "AI"
          }`
        : "Needs 1 AI key in Step 1",
    });

    // ─── Visual 3-Step Flow Navigation ───
    const stepper = containerEl.createDiv({
      cls: "plato-settings-stepper",
      attr: { role: "tablist" },
    });

    const steps: Array<{ id: SettingsStepTab; num: string; title: string; sub: string; done?: boolean }> = [
      {
        id: "connect",
        num: "1",
        title: "Connect AI",
        sub: hasKey ? "Key added" : "Get free key",
        done: hasKey,
      },
      {
        id: "explain",
        num: "2",
        title: "Explain & Reading",
        sub: this.plugin.settings.displayMode === "sidebar" ? "Sidebar view" : "Popup view",
      },
      {
        id: "visuals",
        num: "3",
        title: "Visuals, Maps & Format",
        sub: this.plugin.settings.visualEmbedMode === "url" ? "Web links" : "Saved files",
      },
    ];

    for (const step of steps) {
      const btn = stepper.createEl("button", {
        cls: `plato-step-card${this.activeStep === step.id ? " is-active" : ""}${step.done ? " is-done" : ""}`,
        attr: {
          type: "button",
          role: "tab",
          "aria-selected": String(this.activeStep === step.id),
        },
      });
      const badge = btn.createSpan({ cls: "plato-step-num" });
      if (step.done && this.activeStep !== step.id) {
        badge.innerHTML = CHECK_SVG;
      } else {
        badge.setText(step.num);
      }
      const txt = btn.createDiv({ cls: "plato-step-meta" });
      txt.createDiv({ cls: "plato-step-title", text: step.title });
      txt.createDiv({ cls: "plato-step-sub", text: step.sub });

      btn.addEventListener("click", () => {
        this.activeStep = step.id;
        this.display();
      });
    }

    const body = containerEl.createDiv({ cls: "plato-settings-body" });
    if (this.activeStep === "connect") {
      this.renderConnectStep(body, hasKey);
    } else if (this.activeStep === "explain") {
      this.renderExplainStep(body);
    } else {
      this.renderVisualsStep(body);
    }
  }

  // ─── Step 1: Connect AI (Beginner-First Cards + Step-by-Step Key Guides) ───

  private renderConnectStep(parent: HTMLElement, hasKey: boolean): void {
    this.addSectionHeading(
      parent,
      "Add 1 AI Key (API Key = your personal password to talk to AI)",
      "Pick one free option below — Google Gemini or Groq works great. Everything else is optional.",
    );

    const presetCard = parent.createDiv({ cls: "plato-quick-import-card" });
    const presetInfo = presetCard.createDiv({ cls: "plato-quick-import-info" });
    presetInfo.createDiv({ cls: "plato-quick-import-title", text: "Anshul's Study Preset" });
    presetInfo.createDiv({
      cls: "plato-quick-import-desc",
      text: "Sets curated AI model order (Groq, OpenRouter, Gemini), study prompts, and visual chips without overwriting your API keys.",
    });
    const presetBtn = presetCard.createEl("button", {
      cls: "mod-cta",
      text: "Import Anshul's Config",
      attr: { type: "button" },
    });
    presetBtn.addEventListener("click", async () => {
      applyAnshulConfig(this.plugin.settings);
      await this.plugin.saveSettings();
      this.plugin.refreshSidebarVisualTags();
      new Notice("Imported Anshul's prompts, AI model order, and visual preset (API keys kept).");
      this.display();
    });

    if (Platform.isDesktopApp) {
      const importCard = parent.createDiv({ cls: "plato-quick-import-card" });
      const info = importCard.createDiv({ cls: "plato-quick-import-info" });
      info.createDiv({ cls: "plato-quick-import-title", text: "Using PlatoReader Mac app already?" });
      info.createDiv({
        cls: "plato-quick-import-desc",
        text: "Copy your saved keys automatically from your Mac instead of pasting them again.",
      });
      const importBtn = importCard.createEl("button", {
        cls: "mod-cta",
        text: "Import from Mac App",
        attr: { type: "button" },
      });
      importBtn.addEventListener("click", async () => {
        const summary = importFromPlatoReaderDesktop(this.plugin.settings, { overwritePrompts: false });
        if (!summary) {
          new Notice("Could not find ~/.config/PlatoReader/config.json.");
          return;
        }
        await this.plugin.saveSettings();
        const names = summary.importedKeys.map((p) => PROVIDERS[p].shortDisplayName).join(", ");
        new Notice(names ? `Imported keys for ${names}.` : "Synced settings from Mac app.");
        this.display();
      });
    } else {
      const syncHint = parent.createDiv({ cls: "plato-tip-banner" });
      syncHint.setText("Tip: Keys saved on your Mac sync automatically with your vault, or paste one below.");
    }

    const cardsWrap = parent.createDiv({ cls: "plato-provider-cards" });

    for (const provider of SETTINGS_PROVIDER_ORDER) {
      const meta = PROVIDERS[provider];
      const guide = PROVIDER_GUIDES[provider];
      const existing = this.plugin.settings.apiKeys[provider] ?? "";
      const connected = existing.trim().length > 0;
      const isGuideOpen =
        this.expandedGuides.has(provider) || (!hasKey && provider === "gemini" && this.expandedGuides.size === 0);

      const card = cardsWrap.createDiv({
        cls: `plato-provider-card${connected ? " is-connected" : ""}`,
      });

      const head = card.createDiv({ cls: "plato-provider-head" });
      const titleRow = head.createDiv({ cls: "plato-provider-title-row" });
      titleRow.createSpan({ cls: "plato-provider-name", text: meta.shortDisplayName });
      titleRow.createSpan({ cls: "plato-provider-badge", text: guide.badge });
      if (connected) {
        const pill = titleRow.createSpan({ cls: "plato-connected-pill" });
        pill.setText("Connected");
      }

      const headActions = head.createDiv({ cls: "plato-provider-head-actions" });
      const guideBtn = headActions.createEl("button", {
        cls: `plato-guide-toggle-btn${isGuideOpen ? " is-open" : ""}`,
        text: isGuideOpen ? "Hide guide" : "How to get key",
        attr: { type: "button" },
      });
      headActions.createEl("a", {
        text: "Get key ↗",
        href: meta.keyPortalURL,
        cls: "plato-portal-link",
        attr: { target: "_blank", rel: "noopener noreferrer" },
      });

      const inputRow = card.createDiv({ cls: "plato-provider-input-row" });
      const keyInput = inputRow.createEl("input", {
        cls: "plato-provider-key-input",
        attr: {
          type: "password",
          placeholder: guide.placeholder,
          value: existing,
        },
      });

      let revealed = false;
      const eyeBtn = inputRow.createEl("button", {
        cls: "plato-mini-icon-btn",
        text: "Show",
        attr: { type: "button", title: "Show or hide key" },
      });
      eyeBtn.addEventListener("click", () => {
        revealed = !revealed;
        keyInput.type = revealed ? "text" : "password";
        eyeBtn.setText(revealed ? "Hide" : "Show");
      });

      const checkBtn = inputRow.createEl("button", {
        cls: "plato-mini-icon-btn",
        text: "Check",
        attr: { type: "button", title: "Verify key and update available AI models" },
      });

      keyInput.addEventListener("change", async () => {
        this.plugin.settings.apiKeys[provider] = keyInput.value.trim();
        await this.plugin.saveSettings();
        this.display();
      });

      checkBtn.addEventListener("click", async () => {
        const key = keyInput.value.trim();
        this.plugin.settings.apiKeys[provider] = key;
        await this.plugin.saveSettings();
        if (!key) {
          new Notice(`Paste a ${meta.shortDisplayName} key first.`);
          return;
        }
        checkBtn.setText("Checking...");
        try {
          const models = await this.plugin.aiService.fetchModels(provider, key);
          if (models.length > 0) {
            this.plugin.settings.cachedModels[provider] = models;
            await this.plugin.saveSettings();
            new Notice(`${meta.shortDisplayName} works! Found ${models.length} models.`);
            this.display();
          } else {
            new Notice("Key responded, but returned no models.");
            checkBtn.setText("Check");
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          new Notice(`Could not verify ${meta.shortDisplayName}: ${msg}`);
          checkBtn.setText("Check");
        }
      });

      const guidePanel = card.createDiv({
        cls: `plato-provider-guide${isGuideOpen ? " is-open" : ""}`,
      });
      const stepList = guidePanel.createDiv({ cls: "plato-guide-steps" });
      guide.steps.forEach((s, i) => {
        const stepRow = stepList.createDiv({ cls: "plato-guide-step-item" });
        stepRow.createSpan({ cls: "plato-guide-step-num", text: String(i + 1) });
        const stepTxt = stepRow.createSpan({ cls: "plato-guide-step-text" });
        stepTxt.appendText(s.text);
        if (s.linkLabel) {
          stepTxt.appendText(" — ");
          stepTxt.createEl("a", {
            text: `${s.linkLabel} ↗`,
            href: meta.keyPortalURL,
            attr: { target: "_blank", rel: "noopener noreferrer" },
          });
        }
      });
      guidePanel.createDiv({ cls: "plato-guide-note", text: guide.note });

      guideBtn.addEventListener("click", () => {
        if (this.expandedGuides.has(provider)) {
          this.expandedGuides.delete(provider);
        } else {
          this.expandedGuides.add(provider);
        }
        this.display();
      });
    }

    // ─── Backup Order (Collapsible or clean compact block) ───
    const chainDetails = parent.createEl("details", { cls: "plato-advanced-box" });
    if (this.plugin.settings.modelChain.length > 1) chainDetails.open = true;
    chainDetails.createEl("summary", {
      text: "Optional: Pick which AI answers first & backup order (Fallback)",
    });

    chainDetails.createEl("p", {
      cls: "setting-item-description plato-chain-help",
      text: "PlatoReader tries #1 first. If #1 is busy or hits a free limit, it switches to #2 automatically.",
    });

    if (this.plugin.settings.modelChain.length === 0) {
      this.plugin.settings.modelChain.push({
        provider: this.plugin.settings.selectedProvider,
        model:
          this.plugin.settings.selectedModels[this.plugin.settings.selectedProvider] ||
          PROVIDERS[this.plugin.settings.selectedProvider].defaultModel,
      });
    }

    const chainEl = chainDetails.createDiv({ cls: "plato-chain-list" });
    this.plugin.settings.modelChain.forEach((entry, idx) => {
      const row = chainEl.createDiv({ cls: "plato-chain-row" });

      const badge = row.createDiv({ cls: "plato-chain-step" });
      badge.setText(idx === 0 ? "1 · Main AI" : `${idx + 1} · Backup`);

      const controls = row.createDiv({ cls: "plato-chain-controls" });
      const provSelect = controls.createEl("select", { cls: "dropdown plato-chain-select" });
      for (const p of SETTINGS_PROVIDER_ORDER) {
        const keyPresent = (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0;
        const opt = provSelect.createEl("option", {
          value: p,
          text: keyPresent ? PROVIDERS[p].shortDisplayName : `${PROVIDERS[p].shortDisplayName} (no key yet)`,
        });
        if (p === entry.provider) opt.selected = true;
      }

      const modelOptions = this.getModelOptions(entry.provider);
      const isListed = modelOptions.some((m) => m.id === entry.model);
      const modelSelect = controls.createEl("select", { cls: "dropdown plato-chain-model-select" });
      for (const m of modelOptions) {
        const opt = modelSelect.createEl("option", { value: m.id, text: m.name });
        if (m.id === entry.model) opt.selected = true;
      }
      const customOpt = modelSelect.createEl("option", {
        value: "__custom__",
        text: isListed ? "Custom model name..." : `Custom: ${entry.model}`,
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

    const addBar = chainDetails.createDiv({ cls: "plato-chain-add-bar" });
    const addBtn = addBar.createEl("button", {
      cls: "plato-action-btn",
      text: "+ Add backup AI",
      attr: { type: "button" },
    });
    addBtn.addEventListener("click", async () => {
      const usedProviders = new Set(this.plugin.settings.modelChain.map((e) => e.provider));
      const nextProvider =
        PROVIDER_ORDER.find(
          (p) => !usedProviders.has(p) && (this.plugin.settings.apiKeys[p] ?? "").trim().length > 0,
        ) ??
        SETTINGS_PROVIDER_ORDER.find((p) => !usedProviders.has(p)) ??
        "gemini";
      const nextModel =
        this.plugin.settings.selectedModels[nextProvider] || PROVIDERS[nextProvider].defaultModel;
      this.plugin.settings.modelChain.push({ provider: nextProvider, model: nextModel });
      syncLegacyFieldsFromChain(this.plugin.settings);
      await this.plugin.saveSettings();
      this.display();
    });

    this.addStepFooter(parent, {
      nextLabel: "Next: Reading & Explain ->",
      onNext: () => {
        this.activeStep = "explain";
        this.display();
      },
    });
  }

  // ─── Step 2: Explain & Reading Flow ───

  private renderExplainStep(parent: HTMLElement): void {
    this.addSectionHeading(
      parent,
      "When You Highlight Text",
      "Choose how PlatoReader appears and answers while you read your notes.",
    );

    new Setting(parent)
      .setName("Show quick action bar on highlight")
      .setDesc("Shows your selected buttons right beside any text you highlight.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableFloatingPill).onChange(async (val) => {
          this.plugin.settings.enableFloatingPill = val;
          if (!val) this.plugin.hidePill();
          await this.plugin.saveSettings();
        }),
      );

    if (
      !Array.isArray(this.plugin.settings.selectionPillItems) ||
      this.plugin.settings.selectionPillItems.length === 0
    ) {
      this.plugin.settings.selectionPillItems = DEFAULT_SELECTION_PILL_ITEMS.map((i) => ({ ...i }));
    }

    const activeLabels = this.plugin.settings.selectionPillItems
      .filter((i) => i.enabled && i.label.trim())
      .map((i) => i.label.trim());

    const customizeCard = parent.createDiv({ cls: "plato-quick-import-card" });
    const customizeInfo = customizeCard.createDiv({ cls: "plato-quick-import-info" });
    customizeInfo.createDiv({
      cls: "plato-quick-import-title",
      text: "Selection Popover Buttons",
    });
    customizeInfo.createDiv({
      cls: "plato-quick-import-desc",
      text:
        activeLabels.length > 0
          ? `Currently showing: ${activeLabels.join(" · ")}`
          : "No buttons enabled. Click Customize Popover to turn buttons on.",
    });
    const customizeBtn = customizeCard.createEl("button", {
      cls: this.pillCustomizerOpen ? "plato-action-btn" : "mod-cta",
      text: this.pillCustomizerOpen ? "Done Customizing" : "Customize Popover",
      attr: { type: "button" },
    });
    customizeBtn.addEventListener("click", () => {
      this.pillCustomizerOpen = !this.pillCustomizerOpen;
      this.display();
    });

    if (this.pillCustomizerOpen) {
      this.renderSelectionPillCustomizer(parent);
    }

    new Setting(parent)
      .setName("Where answers open")
      .setDesc("Popup keeps you focused on the page; Right Sidebar gives a continuous chat panel.")
      .addDropdown((dd) => {
        dd.addOption("popover", "Floating Popup (minimal)");
        dd.addOption("sidebar", "Right Sidebar (chat panel)");
        dd.setValue(this.plugin.settings.displayMode);
        dd.onChange(async (val) => {
          this.plugin.settings.displayMode = val as DisplayMode;
          await this.plugin.saveSettings();
          this.display();
        });
      });

    if (this.plugin.settings.displayMode === "popover") {
      new Setting(parent)
        .setName("Keep popup pinned when clicking into note")
        .setDesc("Stops the answer box from closing while you take notes.")
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.defaultPinned).onChange(async (val) => {
            this.plugin.settings.defaultPinned = val;
            this.plugin.updateDefaultPinned(val);
            await this.plugin.saveSettings();
          }),
        );
    } else {
      new Setting(parent)
        .setName("Open PlatoReader sidebar now")
        .addButton((btn) =>
          btn.setButtonText("Open Sidebar").onClick(() => {
            void this.plugin.openSidebar();
          }),
        );
    }

    new Setting(parent)
      .setName("Read surrounding note (Page Context)")
      .setDesc("Lets AI see nearby paragraphs so difficult terms match your chapter.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableNoteContext).onChange(async (val) => {
          this.plugin.settings.enableNoteContext = val;
          await this.plugin.saveSettings();
        }),
      );

    this.addSectionHeading(
      parent,
      "How Answers Sound",
      "Pick a writing style that feels natural for your notes.",
    );

    const activePreset =
      PROMPT_PRESETS.find((p) => p.id === this.plugin.settings.activePresetId) ?? PROMPT_PRESETS[0];

    new Setting(parent)
      .setName("Explanation style (Prompt Preset)")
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
      text: "Optional: Edit AI instructions (Prompts) & timing",
    });

    new Setting(advancedDetails)
      .setName("AI role instructions (System Prompt)")
      .setDesc("Tells the AI how to behave. Editing switches style to Custom.")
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
      .setName("Message layout (Prompt Template)")
      .setDesc("Variables inserted automatically: {selection} (your text), {page_context} (surrounding note).")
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
      .setName("Simpler button instructions")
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
      .setName("Popup wait delay (milliseconds)")
      .setDesc("Pause after highlighting text before showing the quick bar (0 = instant).")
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
      .setName("Surrounding note limit (Max Context Characters)")
      .setDesc("How many characters around your highlight AI reads (higher = more context).")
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
      .setName("Answer creativity (Temperature: 0 = factual, 2 = creative)")
      .setDesc("Recommended: 0.3 for accurate study notes.")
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
      .setName("Restore default instructions")
      .addButton((btn) =>
        btn.setButtonText("Reset Prompts").onClick(async () => {
          const simplerPreset =
            PROMPT_PRESETS.find((p) => p.id === "plain_english") ?? PROMPT_PRESETS[1];
          this.plugin.settings.activePresetId = PROMPT_PRESETS[0].id;
          this.plugin.settings.customSystemPrompt = PROMPT_PRESETS[0].systemPrompt;
          this.plugin.settings.customPromptTemplate = PROMPT_PRESETS[0].template;
          this.plugin.settings.simplerSystemPrompt = simplerPreset.systemPrompt;
          this.plugin.settings.simplerPromptTemplate = simplerPreset.template;
          this.plugin.settings.doubtSystemPrompt = DEFAULT_DOUBT_SYSTEM_PROMPT;
          this.plugin.settings.quickAskSystemPrompt = DEFAULT_QUICK_ASK_SYSTEM_PROMPT;
          this.plugin.settings.sidebarChatSystemPrompt = DEFAULT_SIDEBAR_CHAT_SYSTEM_PROMPT;
          await this.plugin.saveSettings();
          new Notice("Prompts reset to defaults.");
          this.display();
        }),
      );

    this.addStepFooter(parent, {
      backLabel: "<- Back: Connect AI",
      onBack: () => {
        this.activeStep = "connect";
        this.display();
      },
      nextLabel: "Next: Visuals & Google AI ->",
      onNext: () => {
        this.activeStep = "visuals";
        this.display();
      },
    });
  }

  private renderSelectionPillCustomizer(parent: HTMLElement): void {
    const box = parent.createDiv({ cls: "plato-pill-builder" });
    box.createEl("p", {
      cls: "setting-item-description plato-pill-builder-intro",
      text: "Turn sections on or off, change button names, or add custom AI buttons (using your API keys) that run your own prompt on highlighted text.",
    });

    const items = this.plugin.settings.selectionPillItems;
    const syncAndSave = async (rerender = false) => {
      await this.plugin.saveSettings();
      this.plugin.refreshFloatingPill();
      if (rerender) this.display();
    };

    const describeItem = (item: SelectionPillItem): string => {
      if (item.type === "explain") return "Built-in · Explains highlighted text using your Explain prompt";
      if (item.type === "flowchart") return "Built-in · Creates a colorful exam-ready Mermaid flowchart below the selected heading/topic";
      if (item.type === "images") return "Built-in · Searches visuals & diagrams for your selection";
      if (item.type === "ai-mode") return "Built-in · Opens your selection directly in Google AI Mode";
      return "Custom AI button · Uses your configured AI keys with the prompt below";
    };

    const listEl = box.createDiv({ cls: "plato-pill-builder-list" });
    items.forEach((item, idx) => {
      const card = listEl.createDiv({
        cls: `plato-pill-item-card${item.enabled ? "" : " is-muted"}`,
      });

      const topRow = card.createDiv({ cls: "plato-pill-item-top" });

      const toggleLabel = topRow.createEl("label", {
        cls: "plato-pill-item-toggle",
        attr: { title: "Show or hide this button on the highlight bar" },
      });
      const checkbox = toggleLabel.createEl("input", {
        attr: { type: "checkbox" },
      });
      checkbox.checked = item.enabled;
      toggleLabel.createSpan({ text: item.enabled ? "Shown" : "Hidden" });
      checkbox.addEventListener("change", () => {
        item.enabled = checkbox.checked;
        void syncAndSave(true);
      });

      const nameInput = topRow.createEl("input", {
        cls: "plato-pill-label-input",
        attr: {
          type: "text",
          placeholder: "Button name",
          value: item.label,
        },
      });
      nameInput.addEventListener("change", () => {
        const clean = nameInput.value.trim();
        if (!clean) {
          nameInput.value = item.label;
          return;
        }
        item.label = clean;
        void syncAndSave(true);
      });

      const controls = topRow.createDiv({ cls: "plato-pill-item-controls" });
      const upBtn = controls.createEl("button", {
        cls: "plato-chain-icon-btn",
        text: "↑",
        attr: { type: "button", title: "Move left" },
      });
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", () => {
        if (idx === 0) return;
        [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
        void syncAndSave(true);
      });

      const downBtn = controls.createEl("button", {
        cls: "plato-chain-icon-btn",
        text: "↓",
        attr: { type: "button", title: "Move right" },
      });
      downBtn.disabled = idx === items.length - 1;
      downBtn.addEventListener("click", () => {
        if (idx >= items.length - 1) return;
        [items[idx + 1], items[idx]] = [items[idx], items[idx + 1]];
        void syncAndSave(true);
      });

      const removeBtn = controls.createEl("button", {
        cls: "plato-chain-icon-btn is-danger",
        text: "✕",
        attr: { type: "button", title: "Remove button" },
      });
      removeBtn.disabled = items.length <= 1;
      removeBtn.addEventListener("click", () => {
        if (items.length <= 1) return;
        items.splice(idx, 1);
        void syncAndSave(true);
      });

      card.createDiv({
        cls: "plato-pill-item-desc",
        text: describeItem(item),
      });

      if (item.type === "custom_prompt") {
        const promptWrap = card.createDiv({ cls: "plato-pill-prompt-wrap" });
        promptWrap.createDiv({
          cls: "plato-pill-prompt-label",
          text: "What should this button ask your AI to do when you select text?",
        });
        const ta = promptWrap.createEl("textarea", {
          cls: "plato-pill-prompt-textarea",
          attr: {
            rows: "2",
            placeholder:
              "e.g. When I select a word or sentence, give me the best real-world or historical examples to illustrate it clearly.",
          },
        });
        ta.value = item.prompt ?? "";
        ta.addEventListener("change", () => {
          item.prompt = ta.value;
          void syncAndSave(false);
        });
      }
    });

    const footer = box.createDiv({ cls: "plato-pill-builder-footer" });

    const addExamplesBtn = footer.createEl("button", {
      cls: "plato-action-btn",
      text: "+ Add Examples Button",
      attr: { type: "button" },
    });
    addExamplesBtn.addEventListener("click", () => {
      items.push({
        id: `custom-${Date.now().toString(36)}`,
        label: "Examples",
        type: "custom_prompt",
        enabled: true,
        prompt: EXAMPLE_PILL_DEFAULT_PROMPT,
      });
      void syncAndSave(true);
    });

    const addCustomBtn = footer.createEl("button", {
      cls: "mod-cta",
      text: "+ Add Custom AI Button",
      attr: { type: "button" },
    });
    addCustomBtn.addEventListener("click", () => {
      items.push({
        id: `custom-${Date.now().toString(36)}`,
        label: "Custom AI",
        type: "custom_prompt",
        enabled: true,
        prompt:
          "When I select text or a sentence, explain the key takeaway cleanly with practical examples.",
      });
      void syncAndSave(true);
    });

    const resetBtn = footer.createEl("button", {
      cls: "plato-action-btn",
      text: "Reset Bar Defaults",
      attr: { type: "button" },
    });
    resetBtn.addEventListener("click", () => {
      this.plugin.settings.selectionPillItems = DEFAULT_SELECTION_PILL_ITEMS.map((i) => ({ ...i }));
      new Notice("Selection popover buttons reset to defaults.");
      void syncAndSave(true);
    });
  }

  // ─── Step 3: Images, Slideshows & Google AI Mode ───

  private renderVisualsStep(parent: HTMLElement): void {
    this.addSectionHeading(
      parent,
      "How Pictures Are Added to Notes",
      "Choose whether images stay as lightweight links or download offline into your vault.",
    );

    new Setting(parent)
      .setName("Image storage mode")
      .setDesc("Web links keep your vault tiny; Downloaded files work offline.")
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
        .setName("Saved images folder")
        .setDesc("Vault folder where downloaded pictures are stored.")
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
      .setName("Default image size")
      .setDesc("You can always drag the bottom-right corner of any slideshow to resize later.")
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

    new Setting(parent)
      .setName("Bundle extra options into swipeable slideshow (Carousel)")
      .setDesc("Lets you flip between multiple diagrams inside your note and pick a cover image.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualEmbedAsGallery).onChange(async (val) => {
          this.plugin.settings.visualEmbedAsGallery = val;
          await this.plugin.saveSettings();
        }),
      );

    this.addSectionHeading(
      parent,
      "Quick Filter Buttons & Google AI Prompts",
      "Choose where Generate Visuals opens (Gemini Web or Google AI Mode) and customize prompts & quick chips.",
    );

    new Setting(parent)
      .setName("Generate Visuals for Note opens in")
      .setDesc("Gemini Web handles full-length notes at once and sequential image generation; Google AI Mode keeps everything in Search AI.")
      .addDropdown((dd) =>
        dd
          .addOption("gemini", "Gemini Web (gemini.google.com) — Recommended")
          .addOption("google_ai", "Google AI Mode (udm=50)")
          .setValue(this.plugin.settings.visualGenerateEngine ?? "gemini")
          .onChange(async (val) => {
            this.plugin.settings.visualGenerateEngine = (val as GenerateVisualEngine) || "gemini";
            await this.plugin.saveSettings();
          }),
      );

    const aiPromptSpecs: Array<{
      key: "visualNoteAiPrompt" | "visualNoteGenerateAiPrompt";
      name: string;
      desc: string;
      defaultPrompt: string;
      resetNotice: string;
    }> = [
      {
        key: "visualNoteAiPrompt",
        name: "Find Visuals for Note prompt (Google AI)",
        desc: "Instructions sent to Google AI Mode with your full note when clicking Find Visuals for Note.",
        defaultPrompt: DEFAULT_NOTE_VISUALS_AI_PROMPT,
        resetNotice: "Find Visuals for Note prompt reset to default.",
      },
      {
        key: "visualNoteGenerateAiPrompt",
        name: "Generate Visuals for Note prompt",
        desc: "Instructions sent with your note to grasp the topic, choose how many visuals are needed, and draw an uncluttered exam-replicable visual model starting with Visual 1 (reply 'next' for more).",
        defaultPrompt: DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
        resetNotice: "Generate Visuals for Note prompt reset to default.",
      },
    ];

    for (const spec of aiPromptSpecs) {
      new Setting(parent)
        .setName(spec.name)
        .setDesc(spec.desc)
        .addTextArea((ta) => {
          ta.inputEl.rows = 4;
          ta.inputEl.style.width = "100%";
          ta.inputEl.style.minWidth = "260px";
          ta
            .setPlaceholder(spec.defaultPrompt)
            .setValue(this.plugin.settings[spec.key] || spec.defaultPrompt)
            .onChange(async (val) => {
              this.plugin.settings[spec.key] = val;
              await this.plugin.saveSettings();
            });
        })
        .addExtraButton((btn) =>
          btn
            .setIcon("rotate-ccw")
            .setTooltip("Reset to default prompt")
            .onClick(async () => {
              this.plugin.settings[spec.key] = spec.defaultPrompt;
              await this.plugin.saveSettings();
              new Notice(spec.resetNotice);
              this.display();
            }),
        );
    }

    new Setting(parent)
      .setName("Quick image filter tags")
      .setDesc("Comma-separated words (e.g. diagram, chart, map) shown in the Visuals panel.")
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

    const lensList = parent.createDiv({ cls: "plato-lens-list" });
    this.plugin.settings.visualAiModePromptTags.forEach((tag, idx) => {
      const row = lensList.createDiv({ cls: "plato-lens-row" });

      const labelInput = row.createEl("input", {
        cls: "plato-lens-label-input",
        attr: { type: "text", placeholder: "Button label", value: tag.label },
      });
      const promptInput = row.createEl("input", {
        cls: "plato-lens-prompt-input",
        attr: { type: "text", placeholder: "Question added to Google AI...", value: tag.prompt },
      });
      const delBtn = row.createEl("button", {
        cls: "plato-chain-icon-btn is-danger",
        text: "✕",
        attr: { type: "button", title: "Remove" },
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
      text: "+ Add prompt button",
      attr: { type: "button" },
    });
    addBtn.addEventListener("click", async () => {
      this.plugin.settings.visualAiModePromptTags.push({
        label: "New lens",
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
      new Notice("Prompt buttons reset to defaults.");
      this.display();
    });

    this.addSectionHeading(
      parent,
      "Autoformat & Mermaid Mind Map Prompts",
      "Customize instructions for formatting raw pasted notes and building colorful exam-ready Mermaid flowcharts.",
    );

    new Setting(parent)
      .setName("Autoformat Note prompt")
      .setDesc("Formats plain/pasted notes into structured Markdown while keeping all wording, embeds & properties intact.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 5;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "260px";
        ta
          .setPlaceholder(DEFAULT_AUTOFORMAT_PROMPT)
          .setValue(this.plugin.settings.noteAutoformatPrompt || DEFAULT_AUTOFORMAT_PROMPT)
          .onChange(async (val) => {
            this.plugin.settings.noteAutoformatPrompt = val;
            await this.plugin.saveSettings();
          });
      })
      .addExtraButton((btn) =>
        btn
          .setIcon("rotate-ccw")
          .setTooltip("Reset Autoformat prompt to default")
          .onClick(async () => {
            this.plugin.settings.noteAutoformatPrompt = DEFAULT_AUTOFORMAT_PROMPT;
            await this.plugin.saveSettings();
            new Notice("Autoformat prompt reset to default.");
            this.display();
          }),
      );

    new Setting(parent)
      .setName("Mermaid Mind Map / Flowchart prompt")
      .setDesc("Controls how whole-note Mind Maps and topic Flowcharts organize concepts, arguments & pastel colors.")
      .addTextArea((ta) => {
        ta.inputEl.rows = 6;
        ta.inputEl.style.width = "100%";
        ta.inputEl.style.minWidth = "260px";
        ta
          .setPlaceholder(DEFAULT_MERMAID_MINDMAP_PROMPT)
          .setValue(this.plugin.settings.noteMermaidPrompt || DEFAULT_MERMAID_MINDMAP_PROMPT)
          .onChange(async (val) => {
            this.plugin.settings.noteMermaidPrompt = val;
            await this.plugin.saveSettings();
          });
      })
      .addExtraButton((btn) =>
        btn
          .setIcon("rotate-ccw")
          .setTooltip("Reset Mermaid Mind Map prompt to default")
          .onClick(async () => {
            this.plugin.settings.noteMermaidPrompt = DEFAULT_MERMAID_MINDMAP_PROMPT;
            await this.plugin.saveSettings();
            new Notice("Mermaid Mind Map prompt reset to default.");
            this.display();
          }),
      );

    const advVisual = parent.createEl("details", { cls: "plato-advanced-box" });
    advVisual.createEl("summary", {
      text: "Optional: Full-note scan limit, captions & extra image search keys",
    });

    new Setting(advVisual)
      .setName("Max visuals when scanning whole note")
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

    new Setting(advVisual)
      .setName("Show captions on full-note AI scans")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualIncludeCaptions).onChange(async (val) => {
          this.plugin.settings.visualIncludeCaptions = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(advVisual)
      .setName("Show source website link on slideshows")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.visualIncludeSourceLinks).onChange(async (val) => {
          this.plugin.settings.visualIncludeSourceLinks = val;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(advVisual)
      .setName("Brave Image Search key (optional)")
      .setDesc("Only needed if you want extra Brave web search results. Get free key at api.search.brave.com.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Paste Brave API key...");
        text.setValue(this.plugin.settings.visualBraveApiKey).onChange(async (val) => {
          this.plugin.settings.visualBraveApiKey = val.trim();
          this.plugin.settings.visualEnableBrave = Boolean(val.trim());
          await this.plugin.saveSettings();
        });
      });

    new Setting(advVisual)
      .setName("Serper Google Images key (optional)")
      .setDesc("Gives direct Google Image JSON results (2,500 free queries). Get key at serper.dev.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Paste Serper API key...");
        text.setValue(this.plugin.settings.visualSerperApiKey).onChange(async (val) => {
          this.plugin.settings.visualSerperApiKey = val.trim();
          this.plugin.settings.visualEnableSerper = Boolean(val.trim());
          await this.plugin.saveSettings();
        });
      });

    this.addStepFooter(parent, {
      backLabel: "<- Back: Explain & Reading",
      onBack: () => {
        this.activeStep = "explain";
        this.display();
      },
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

  private addStepFooter(
    parent: HTMLElement,
    opts: { backLabel?: string; onBack?: () => void; nextLabel?: string; onNext?: () => void },
  ): void {
    const footer = parent.createDiv({ cls: "plato-step-footer" });
    if (opts.backLabel && opts.onBack) {
      const b = footer.createEl("button", {
        cls: "plato-action-btn",
        text: opts.backLabel,
        attr: { type: "button" },
      });
      b.addEventListener("click", opts.onBack);
    } else {
      footer.createDiv();
    }
    if (opts.nextLabel && opts.onNext) {
      const n = footer.createEl("button", {
        cls: "mod-cta",
        text: opts.nextLabel,
        attr: { type: "button" },
      });
      n.addEventListener("click", opts.onNext);
    }
  }

  private getModelOptions(provider: AIProvider) {
    const cached = this.plugin.settings.cachedModels[provider];
    return cached && cached.length > 0 ? cached : DEFAULT_MODELS[provider];
  }
}
