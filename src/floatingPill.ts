export type PillAction = "explain" | "images" | "ai-mode";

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

export class FloatingExplainPill {
  private el: HTMLDivElement;
  private onAction: (action: PillAction) => void;
  private visible = false;
  private lastTouchActivateAt = 0;

  constructor(onAction: (action: PillAction) => void) {
    this.onAction = onAction;

    this.el = document.createElement("div");
    this.el.className = "plato-floating-pill";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", "PlatoReader Actions");

    const addActionButton = (label: string, action: PillAction, title: string, extraCls = "") => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `plato-floating-pill-btn${extraCls ? ` ${extraCls}` : ""}`;
      btn.textContent = label;
      btn.title = title;

      const trigger = () => {
        this.hide();
        this.onAction(action);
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
    };

    addActionButton("Explain", "explain", "Explain selected text with PlatoReader AI", "is-primary-action");
    addActionButton("Images", "images", "Find visuals on Google Images");
    addActionButton("AI Mode", "ai-mode", "Stage selection in Google AI Mode");

    document.body.appendChild(this.el);
  }

  show(
    rect: SelectionAnchorRect,
    preferClearOfNativeMenu = false,
    avoidRect?: SelectionAnchorRect | null,
  ): void {
    const pillWidth = preferClearOfNativeMenu ? 248 : 228;
    const pillHeight = preferClearOfNativeMenu ? 34 : 30;
    const vv = window.visualViewport;
    const viewportWidth = vv?.width ?? window.innerWidth;
    const viewportHeight = vv?.height ?? window.innerHeight;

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
