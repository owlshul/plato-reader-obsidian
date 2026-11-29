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

  // On iPadOS, the native Copy / Look Up / Translate bar is ~46px tall and appears
  // within [rect.top - 56, rect.top - 4] OR [rect.bottom + 4, rect.bottom + 56].
  // Leave a 60px buffer so our pill clears the native edit callout on either side.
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
  private button: HTMLButtonElement;
  private onExplainClick: () => void;
  private visible = false;
  private lastTouchActivateAt = 0;

  constructor(onExplainClick: () => void) {
    this.onExplainClick = onExplainClick;

    this.el = document.createElement("div");
    this.el.className = "plato-floating-pill";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", "PlatoReader Explain");

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "plato-floating-pill-btn";
    this.button.textContent = "Explain";

    const triggerExplain = () => {
      this.hide();
      this.onExplainClick();
    };

    // Prevent mouseDown/touchstart from clearing the active selection inside CodeMirror or Reading View
    this.button.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.button.addEventListener(
      "touchstart",
      (e) => {
        e.stopPropagation();
      },
      { passive: true },
    );

    this.button.addEventListener("touchend", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.lastTouchActivateAt = Date.now();
      triggerExplain();
    });

    this.button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() - this.lastTouchActivateAt < 500) {
        return;
      }
      triggerExplain();
    });

    this.el.appendChild(this.button);
    document.body.appendChild(this.el);
  }

  show(
    rect: SelectionAnchorRect,
    preferClearOfNativeMenu = false,
    avoidRect?: SelectionAnchorRect | null,
  ): void {
    const pillWidth = preferClearOfNativeMenu ? 96 : 86;
    const pillHeight = preferClearOfNativeMenu ? 34 : 28;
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
