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
  preferBelow: boolean;
}): { x: number; y: number } {
  const { rect, viewportWidth, viewportHeight, pillWidth, pillHeight, preferBelow } = params;
  const margin = 10;
  const gap = preferBelow ? 12 : 8;

  const midX = (rect.left + rect.right) / 2;
  const x = Math.max(margin, Math.min(midX - pillWidth / 2, viewportWidth - pillWidth - margin));

  const aboveY = rect.top - pillHeight - gap;
  const belowY = rect.bottom + gap;

  let y: number;
  if (preferBelow) {
    y = belowY + pillHeight <= viewportHeight - margin ? belowY : aboveY;
  } else {
    y = aboveY >= margin ? aboveY : belowY;
  }

  y = Math.max(margin, Math.min(y, viewportHeight - pillHeight - margin));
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

  show(rect: SelectionAnchorRect, preferBelow = false): void {
    const pillWidth = preferBelow ? 96 : 86;
    const pillHeight = preferBelow ? 34 : 28;
    const vv = window.visualViewport;
    const viewportWidth = vv?.width ?? window.innerWidth;
    const viewportHeight = vv?.height ?? window.innerHeight;

    const { x, y } = computePillPosition({
      rect,
      viewportWidth,
      viewportHeight,
      pillWidth,
      pillHeight,
      preferBelow,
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
