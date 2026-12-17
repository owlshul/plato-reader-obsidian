import { DEFAULT_SELECTION_PILL_ITEMS, SelectionPillActionType, SelectionPillItem } from "./types";

export type PillAction = SelectionPillActionType;

export interface SelectionAnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function computePillPosition(params: {
  rect: SelectionAnchorRect;
  viewportWidth: number;
  viewportHeight: number;
  pillWidth: number;
  pillHeight: number;
  preferClearOfNativeMenu: boolean;
  avoidRect?: SelectionAnchorRect | null;
}): { x: number; y: number } {
  const {
    rect,
    viewportWidth,
    viewportHeight,
    pillWidth,
    pillHeight,
    preferClearOfNativeMenu,
    avoidRect,
  } = params;
  const margin = 10;
  const midX = (rect.left + rect.right) / 2;
  const x = Math.max(margin, Math.min(midX - pillWidth / 2, viewportWidth - pillWidth - margin));

  if (!preferClearOfNativeMenu) {
    const gap = 8;
    const aboveY = rect.top - pillHeight - gap;
    const belowY = rect.bottom + gap;
    let y = aboveY >= margin ? aboveY : belowY;
    y = Math.max(margin, Math.min(y, viewportHeight - pillHeight - margin));
    return { x: Math.round(x), y: Math.round(y) };
  }

  // On iPadOS, leave clearance for the native Copy / Look Up / Translate bar
  const nativeCalloutClearance = 60;
  const belowClearY = rect.bottom + nativeCalloutClearance;
  const aboveClearY = rect.top - nativeCalloutClearance - pillHeight;

  const overlapsAvoid = (candY: number): boolean => {
    if (!avoidRect) return false;
    const candRight = x + pillWidth;
    const candBottom = candY + pillHeight;
    return !(
      candRight <= avoidRect.left ||
      x >= avoidRect.right ||
      candBottom <= avoidRect.top ||
      candY >= avoidRect.bottom
    );
  };

  let y: number;
  const belowFits = belowClearY + pillHeight <= viewportHeight - margin;
  const aboveFits = aboveClearY >= margin;

  if (belowFits && !overlapsAvoid(belowClearY)) {
    y = belowClearY;
  } else if (aboveFits && !overlapsAvoid(aboveClearY)) {
    y = aboveClearY;
  } else if (belowFits) {
    y = belowClearY;
  } else if (aboveFits) {
    y = aboveClearY;
  } else {
    y = Math.max(margin, Math.min(rect.bottom + 12, viewportHeight - pillHeight - margin));
  }

  return { x: Math.round(x), y: Math.round(y) };
}

function defaultTitleForItem(item: SelectionPillItem): string {
  if (item.type === "explain") return "Explain selected text with PlatoReader AI";
  if (item.type === "flowchart") return "Create colorful Mermaid flowchart for selected topic";
  if (item.type === "images") return "Find visuals and Google Images for selection";
  if (item.type === "ai-mode") return "Search selection directly on Google AI Mode";
  return item.prompt?.trim() || "Run custom AI prompt on selection";
}

export class FloatingExplainPill {
  private el: HTMLDivElement;
  private onAction: (item: SelectionPillItem) => void;
  private items: SelectionPillItem[] = [];
  private visible = false;
  private lastTouchActivateAt = 0;

  constructor(
    initialItemsOrCallback: SelectionPillItem[] | ((item: SelectionPillItem) => void),
    maybeOnAction?: (item: SelectionPillItem) => void,
  ) {
    if (typeof initialItemsOrCallback === "function") {
      this.onAction = initialItemsOrCallback;
      this.items = DEFAULT_SELECTION_PILL_ITEMS.map((i) => ({ ...i }));
    } else {
      this.items =
        initialItemsOrCallback.length > 0
          ? initialItemsOrCallback.map((i) => ({ ...i }))
          : DEFAULT_SELECTION_PILL_ITEMS.map((i) => ({ ...i }));
      this.onAction = maybeOnAction ?? (() => {});
    }

    this.el = document.createElement("div");
    this.el.className = "plato-floating-pill";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", "PlatoReader Actions");

    this.renderButtons();
    document.body.appendChild(this.el);
  }

  setItems(items: SelectionPillItem[]): void {
    this.items = items.map((i) => ({ ...i }));
    this.renderButtons();
  }

  private renderButtons(): void {
    this.el.innerHTML = "";
    const activeItems = this.items.filter((i) => i.enabled && i.label.trim().length > 0);
    let primaryAssigned = false;

    for (const item of activeItems) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isPrimary = !primaryAssigned && (item.type === "explain" || item.type === "custom_prompt");
      if (isPrimary) primaryAssigned = true;
      btn.className = `plato-floating-pill-btn${isPrimary ? " is-primary-action" : ""}`;
      btn.textContent = item.label.trim();
      btn.title = defaultTitleForItem(item);

      const trigger = () => {
        this.hide();
        this.onAction({ ...item });
      };

      // Prevent mousedown/touchstart from clearing editor selection
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      btn.addEventListener(
        "touchstart",
        (e) => {
          e.stopPropagation();
        },
        { passive: true },
      );

      btn.addEventListener("touchend", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.lastTouchActivateAt = Date.now();
        trigger();
      });

      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - this.lastTouchActivateAt < 500) return;
        trigger();
      });

      this.el.appendChild(btn);
    }
  }

  show(
    rect: SelectionAnchorRect,
    preferClearOfNativeMenu = false,
    avoidRect?: SelectionAnchorRect | null,
  ): void {
    if (this.el.childElementCount === 0) {
      this.hide();
      return;
    }

    const vv = window.visualViewport;
    const viewportWidth = vv?.width ?? window.innerWidth;
    const viewportHeight = vv?.height ?? window.innerHeight;
    const measuredRect = this.el.getBoundingClientRect();
    const pillWidth = Math.max(96, Math.round(measuredRect.width || (preferClearOfNativeMenu ? 290 : 260)));
    const pillHeight = Math.max(28, Math.round(measuredRect.height || (preferClearOfNativeMenu ? 34 : 30)));

    const { x, y } = computePillPosition({
      rect,
      viewportWidth,
      viewportHeight,
      pillWidth,
      pillHeight,
      preferClearOfNativeMenu,
      avoidRect,
    });

    this.el.style.left = `${x}px`;
    this.el.style.top = `${y}px`;
    this.el.classList.add("is-visible");
    this.visible = true;
  }

  hide(): void {
    if (!this.visible) return;
    this.el.classList.remove("is-visible");
    this.visible = false;
  }

  isVisible(): boolean {
    return this.visible;
  }

  containsTarget(target: EventTarget | null): boolean {
    return target instanceof Node && this.el.contains(target);
  }

  destroy(): void {
    this.el.remove();
  }
}
