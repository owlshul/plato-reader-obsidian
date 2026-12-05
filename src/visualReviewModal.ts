import { App, Modal, Notice } from "obsidian";
import {
  searchBraveImages,
  searchDuckDuckGoImages,
  searchOpenverse,
  searchSearxngImages,
  searchSerperImages,
  searchWikimediaCommons,
  searchWikipediaImages,
} from "./visualImageSearch";
import type {
  AiModePromptTag,
  HttpRequestFn,
  ImageCandidate,
  PlannedVisualItem,
  VisualSearchConfig,
} from "./visualTypes";

export class QuickTagEditorModal extends Modal {
  private readonly titleText: string;
  private readonly placeholderText: string;
  private readonly initialTags: string[];
  private readonly onSave: (tags: string[]) => Promise<void> | void;

  constructor(params: {
    app: App;
    title: string;
    placeholder: string;
    initialTags: string[];
    onSave: (tags: string[]) => Promise<void> | void;
  }) {
    super(params.app);
    this.titleText = params.title;
    this.placeholderText = params.placeholder;
    this.initialTags = params.initialTags;
    this.onSave = params.onSave;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vni-modal");

    contentEl.createEl("h3", { text: this.titleText });
    contentEl.createEl("p", {
      text: "One item per line. For AI Mode prompt lenses, format as Label: prompt text",
      cls: "vni-subtitle",
    });

    const ta = contentEl.createEl("textarea", {
      cls: "vni-tag-editor-textarea",
      attr: { placeholder: this.placeholderText },
    });
    ta.rows = 6;
    ta.style.width = "100%";
    ta.value = this.initialTags.join("\n");

    const footer = contentEl.createDiv({ cls: "vni-footer" });
    const btns = footer.createDiv({ cls: "vni-footer-btns" });
    const cancel = btns.createEl("button", { text: "Cancel" });
    cancel.addEventListener("click", () => this.close());
    const save = btns.createEl("button", { text: "Save", cls: "mod-cta" });
    save.addEventListener("click", async () => {
      const next = ta.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      await this.onSave(next);
      this.close();
    });
  }
}

export function parseAiModeTagLines(lines: string[]): AiModePromptTag[] {
  return lines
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
}

export class VisualPreviewModal extends Modal {
  private items: PlannedVisualItem[];
  private readonly defaultWidthPx: number;
  private readonly embedMode: "url" | "download";
  private readonly searchConfig: VisualSearchConfig;
  private readonly http: HttpRequestFn;
  private readonly onConfirm: (selected: PlannedVisualItem[], embedAsGallery: boolean) => Promise<void>;
  private initialGallery: boolean;
  private isSubmitting = false;

  constructor(params: {
    app: App;
    items: PlannedVisualItem[];
    defaultWidthPx: number;
    embedMode: "url" | "download";
    embedAsGallery: boolean;
    searchConfig: VisualSearchConfig;
    http: HttpRequestFn;
    onConfirm: (selected: PlannedVisualItem[], embedAsGallery: boolean) => Promise<void>;
  }) {
    super(params.app);
    this.items = params.items;
    this.defaultWidthPx = params.defaultWidthPx;
    this.embedMode = params.embedMode;
    this.initialGallery = params.embedAsGallery;
    this.searchConfig = params.searchConfig;
    this.http = params.http;
    this.onConfirm = params.onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vni-modal");

    contentEl.createEl("h2", { text: "Visuals for Note" });
    const withImages = this.items.filter((it) => it.candidates.length > 0);

    contentEl.createEl("p", {
      text:
        withImages.length > 0
          ? `${withImages.length} visual(s) ready. Pick a starting cover image or keep alternates in a swipeable gallery.`
          : "No images found for these concepts. Try a custom query below.",
      cls: "vni-subtitle",
    });

    const listEl = contentEl.createDiv({ cls: "vni-card-list" });
    for (const item of this.items) {
      this.renderCard(listEl, item);
    }

    let embedAsGallery = this.initialGallery;
    const isUrlMode = this.embedMode === "url";

    const footer = contentEl.createDiv({ cls: "vni-footer" });
    const galleryToggle = footer.createEl("label", { cls: "vni-gallery-toggle" });
    const galleryCheckbox = galleryToggle.createEl("input", { type: "checkbox" });
    galleryCheckbox.checked = embedAsGallery;
    galleryToggle.createEl("span", {
      text: "Insert all choices as swipeable slideshow",
    });

    const footerBtns = footer.createDiv({ cls: "vni-footer-btns" });
    const cancelBtn = footerBtns.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    const getIdleBtnLabel = () => {
      if (embedAsGallery) {
        return isUrlMode ? "Insert Slideshows" : "Download & Insert Slideshows";
      }
      return isUrlMode ? "Insert Selected" : "Download & Insert Selected";
    };

    const insertBtn = footerBtns.createEl("button", {
      text: getIdleBtnLabel(),
      cls: "mod-cta",
    });

    galleryCheckbox.addEventListener("change", () => {
      embedAsGallery = galleryCheckbox.checked;
      insertBtn.textContent = getIdleBtnLabel();
    });

    insertBtn.addEventListener("click", async () => {
      if (this.isSubmitting) return;
      const chosen = this.items.filter((it) => it.enabled && it.candidates[it.selectedIndex]);
      if (chosen.length === 0) {
        new Notice("Select at least one image to insert.");
        return;
      }
      this.isSubmitting = true;
      insertBtn.disabled = true;
      insertBtn.textContent = isUrlMode
        ? `Inserting ${chosen.length} visual(s)...`
        : `Downloading ${chosen.length} visual(s)...`;
      try {
        await this.onConfirm(chosen, embedAsGallery);
        this.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        new Notice(`Failed to insert images: ${msg}`, 7000);
        this.isSubmitting = false;
        insertBtn.disabled = false;
        insertBtn.textContent = getIdleBtnLabel();
      }
    });
  }

  private renderCard(parent: HTMLElement, item: PlannedVisualItem): void {
    const card = parent.createDiv({
      cls: `vni-card${item.enabled ? "" : " vni-card-disabled"}`,
    });

    const topRow = card.createDiv({ cls: "vni-card-top" });
    const toggleLabel = topRow.createEl("label", { cls: "vni-card-toggle" });
    const checkbox = toggleLabel.createEl("input", { type: "checkbox" });
    checkbox.checked = item.enabled && item.candidates.length > 0;
    checkbox.disabled = item.candidates.length === 0;
    checkbox.addEventListener("change", () => {
      item.enabled = checkbox.checked;
      card.toggleClass("vni-card-disabled", !item.enabled);
    });

    toggleLabel.createEl("span", {
      text: item.suggestion.concept,
      cls: "vni-card-title",
    });

    const badgesWrap = topRow.createDiv({ cls: "vni-top-badges" });
    if (item.suggestion.imageCategory) {
      badgesWrap.createEl("span", {
        text: item.suggestion.imageCategory,
        cls: "vni-cat-badge",
      });
    }

    const anchorText = item.suggestion.anchorHeading
      ? `Under: ${item.suggestion.anchorHeading}`
      : item.suggestion.anchorSnippet
        ? `Near: "${item.suggestion.anchorSnippet.slice(0, 48)}..."`
        : "End of note";
    card.createDiv({ text: anchorText, cls: "vni-anchor-hint" });

    const bodyRow = card.createDiv({ cls: "vni-card-body" });
    const previewBox = bodyRow.createDiv({ cls: "vni-preview-box" });
    const controlsBox = bodyRow.createDiv({ cls: "vni-controls-box" });

    const refreshPreview = () => {
      previewBox.empty();
      const cand = item.candidates[item.selectedIndex];
      if (!cand) {
        previewBox.createDiv({
          text: "No images found. Try a custom query below.",
          cls: "vni-no-image",
        });
        checkbox.checked = false;
        checkbox.disabled = true;
        item.enabled = false;
        return;
      }

      checkbox.disabled = false;
      const img = previewBox.createEl("img", {
        attr: { src: cand.thumbnailUrl, alt: cand.title },
        cls: "vni-thumb",
      });
      img.addEventListener("error", () => {
        if (img.src !== cand.url) img.src = cand.url;
      });

      const metaRow = previewBox.createDiv({ cls: "vni-meta-row" });
      metaRow.createEl("span", {
        text: cand.license ? `${cand.source} · ${cand.license}` : cand.source,
        cls: "vni-badge",
      });
      if (cand.sourcePageUrl) {
        metaRow.createEl("a", {
          text: "Open site ↗",
          href: cand.sourcePageUrl,
          cls: "vni-source-link",
          attr: { target: "_blank", rel: "noopener noreferrer" },
        });
      }
      if (cand.width && cand.height) {
        metaRow.createEl("span", {
          text: `${cand.width}×${cand.height}`,
          cls: "vni-dims",
        });
      }

      previewBox.createDiv({
        text: cand.description ? `${cand.title} — ${cand.description}` : cand.title,
        cls: "vni-cand-title",
      });

      const navRow = previewBox.createDiv({ cls: "vni-nav-row" });
      const prevBtn = navRow.createEl("button", { text: "◀" });
      prevBtn.disabled = item.candidates.length <= 1;
      prevBtn.addEventListener("click", () => {
        item.selectedIndex =
          (item.selectedIndex - 1 + item.candidates.length) % item.candidates.length;
        refreshPreview();
      });

      navRow.createEl("span", {
        text: `${item.selectedIndex + 1} / ${item.candidates.length}`,
        cls: "vni-counter",
      });

      const nextBtn = navRow.createEl("button", { text: "▶" });
      nextBtn.disabled = item.candidates.length <= 1;
      nextBtn.addEventListener("click", () => {
        item.selectedIndex = (item.selectedIndex + 1) % item.candidates.length;
        refreshPreview();
      });
    };

    refreshPreview();

    controlsBox.createEl("label", { text: "Caption", cls: "vni-field-label" });
    const captionInput = controlsBox.createEl("textarea", {
      cls: "vni-caption-input",
    });
    captionInput.rows = 2;
    captionInput.value = item.caption;
    captionInput.addEventListener("input", () => {
      item.caption = captionInput.value;
    });

    const toolsRow = controlsBox.createDiv({ cls: "vni-tools-row" });
    const widthSelect = toolsRow.createEl("select", { cls: "vni-width-select" });
    for (const [val, label] of [
      ["300", "Small (300px)"],
      ["420", "Medium (420px)"],
      ["540", "Large (540px)"],
    ]) {
      const opt = widthSelect.createEl("option", { value: val, text: label });
      if (Number(val) === item.widthPx) opt.selected = true;
    }
    if (![300, 420, 540].includes(item.widthPx)) {
      const custom = widthSelect.createEl("option", {
        value: String(item.widthPx),
        text: `Default (${item.widthPx}px)`,
      });
      custom.selected = true;
    }
    widthSelect.addEventListener("change", () => {
      item.widthPx = Number(widthSelect.value) || this.defaultWidthPx;
    });

    const queryInput = toolsRow.createEl("input", {
      type: "text",
      placeholder: "Try custom image query...",
      cls: "vni-query-input",
    });
    queryInput.value = item.suggestion.searchQueries[0] ?? item.suggestion.concept;

    const searchBtn = toolsRow.createEl("button", { text: "Search" });
    searchBtn.addEventListener("click", async () => {
      const q = queryInput.value.trim();
      if (!q) return;
      searchBtn.disabled = true;
      searchBtn.textContent = "...";
      try {
        const fresh = await this.customSearch(q);
        if (fresh.length === 0) {
          new Notice(`No images found for "${q}".`);
        } else {
          item.candidates = fresh;
          item.selectedIndex = 0;
          item.enabled = true;
          checkbox.checked = true;
          card.removeClass("vni-card-disabled");
          refreshPreview();
        }
      } finally {
        searchBtn.disabled = false;
        searchBtn.textContent = "Search";
      }
    });
  }

  private async customSearch(query: string): Promise<ImageCandidate[]> {
    const tasks: Array<Promise<ImageCandidate[]>> = [];
    if (this.searchConfig.enableSerper && this.searchConfig.serperApiKey?.trim()) {
      tasks.push(searchSerperImages(query, this.searchConfig.serperApiKey, this.http));
    }
    if (this.searchConfig.enableSearxng && this.searchConfig.searxngUrl.trim()) {
      tasks.push(searchSearxngImages(query, this.searchConfig.searxngUrl, this.http));
    }
    if (this.searchConfig.enableBrave && this.searchConfig.braveApiKey?.trim()) {
      tasks.push(searchBraveImages(query, this.searchConfig.braveApiKey, this.http));
    }
    if (this.searchConfig.enableWikipedia) tasks.push(searchWikipediaImages(query, this.http));
    if (this.searchConfig.enableWikimedia) tasks.push(searchWikimediaCommons(query, this.http));
    if (this.searchConfig.enableDuckDuckGo) tasks.push(searchDuckDuckGoImages(query, this.http));
    if (this.searchConfig.enableOpenverse) tasks.push(searchOpenverse(query, this.http));

    const results = (await Promise.all(tasks)).flat();
    const seen = new Set<string>();
    return results
      .filter((r) => {
        const k = r.url.split("?")[0];
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 8);
  }
}
