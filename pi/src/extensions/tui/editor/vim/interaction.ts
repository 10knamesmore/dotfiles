import { getOsc8LinkAtColumn, type OverlayBounds, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { CodeBlockPointer, CursorAction } from "@dotfiles/pi-ui/code-block";
import type { TuiMouseDispatchResult } from "@earendil-works/pi-tui/dist/tui.js";
import { ButtonRow, GuidedRow } from "../transcript/rows.js";

type Key = "Enter" | "za" | "zo" | "zc" | "gd";

interface Viewport {
  mouseCapture?: unknown;
  mousePressTarget?: unknown;
  scrollbarDrag?: unknown;
  renderedOverlayLayouts: readonly OverlayBounds[];
  scrollToEndIndicatorRect?: { row: number; column: number; width: number };
  handleMouseEvent(event: { x: number; y: number; button: number; release: boolean }): void;
  dispatchMouseToLayout(event: TuiMouseEvent & { cursorAction: CursorAction }): TuiMouseDispatchResult | undefined;
  getScreenLines(): string[];
  openUrl?(url: string): void;
}

function foldShift({ component, originY, height }: TuiMouseDispatchResult["target"], y: number) {
  if (component instanceof ButtonRow && component.isFoldFooter) {
    return (delta: number) => delta;
  }
  const offset = y - originY;
  // Guided rows include the spacer above the heading. A collapsed preview may still contain the cursor.
  const heading = component instanceof GuidedRow ? 1 : 0;
  return (delta: number) => (offset < height + delta ? 0 : heading - offset);
}

/** Coordinates are zero-based screen cells in the last painted fullscreen layout. */
export class Interaction {
  constructor(
    private readonly tui: TUI,
    private readonly pointer: CodeBlockPointer,
  ) {}

  hover(x: number, y: number): void {
    if (this.tui.mode !== "fullscreen") {
      return;
    }
    const view = this.tui.valueOf() as Viewport;
    if (view.mouseCapture || view.mousePressTarget || view.scrollbarDrag) {
      return;
    }
    // Enter after Pi's parser, before the transcript's annotation and button hit tests.
    const move = { x, y, button: 32 | 3, release: false };
    this.pointer.hoverCursor(() => view.handleMouseEvent(move));
  }

  leave(): void {
    this.pointer.leaveCursor();
  }

  /** Half-open screen columns of the visible button. Only inspect the last layout. */
  buttonAt(x: number, y: number): { start: number; end: number } | undefined {
    let bounds: { start: number; end: number } | undefined;
    this.dispatch(x, y, (target, _activate, button) => {
      if (target === "button") {
        bounds = button;
      }
      return { handled: true, render: false };
    });
    return bounds;
  }

  activate(x: number, y: number, key: Key) {
    let activated = false;
    let folded = false;
    const cursorAction: CursorAction = (target, activate) => {
      if (target === "button") {
        if (key !== "Enter") {
          return;
        }
      } else if (target === "link") {
        if (key !== "gd") {
          return;
        }
      } else if (target === "heading") {
        if (key !== "za") {
          return;
        }
        folded = true;
      } else {
        if (key === "gd") {
          return;
        }
        if ((key === "zo" && target.expanded) || (key === "zc" && !target.expanded)) {
          return { handled: true, render: false };
        }
        folded = true;
      }
      // A component may consume the mouse event without activating anything.
      activated = true;
      activate();
      return { handled: true };
    };
    const result = this.dispatch(x, y, cursorAction, key === "gd");
    if (result && result.render !== false) {
      this.tui.requestRender();
    }
    return { activated, foldShift: folded && result ? foldShift(result.target, y) : undefined };
  }

  private dispatch(x: number, y: number, cursorAction: CursorAction, followLink = false) {
    if (this.tui.mode !== "fullscreen") {
      return;
    }
    const view = this.tui.valueOf() as Viewport;
    const indicator = view.scrollToEndIndicatorRect;
    if (indicator && y === indicator.row && x >= indicator.column && x < indicator.column + indicator.width) {
      return;
    }
    if (
      view.renderedOverlayLayouts.some(
        ({ col, row, width, height }) => x >= col && x < col + width && y >= row && y < row + height,
      )
    ) {
      return;
    }
    if (followLink && view.openUrl) {
      const url = getOsc8LinkAtColumn(view.getScreenLines()[y] ?? "", x);
      if (url) {
        view.openUrl(url);
        return;
      }
    }
    // A buttonless click carries the command through Pi's layout without starting a
    // mouse gesture or triggering an enclosing left-click handler on a missed link.
    return view.dispatchMouseToLayout({
      type: "click",
      button: "none",
      x,
      y,
      screenX: x,
      screenY: y,
      width: this.tui.terminal.columns,
      height: this.tui.terminal.rows,
      shift: false,
      alt: false,
      ctrl: false,
      cursorAction,
    });
  }

  dispose(): void {
    this.leave();
  }
}
