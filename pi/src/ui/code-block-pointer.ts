import type { TUI, TuiInputListener, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";

/** Pi forwards the event through each local coordinate transform. Returning undefined
 * lets a containing disclosure handle the same cell as a nested link or button. */
export type CursorAction = (
  target: "button" | "link" | "heading" | { expanded: boolean },
  activate: () => void,
  button?: { start: number; end: number },
) => TuiMouseEventResult | undefined;

export function cursorAction(event: TuiMouseEvent & { cursorAction?: CursorAction }) {
  return event.cursorAction;
}

export function buttonBounds(event: TuiMouseEvent, x = 0, width = event.width) {
  const start = event.screenX - event.x + x;
  return { start, end: start + width };
}

export class CodeBlockPointer {
  private owner?: () => void;
  private block?: () => void;
  private insideBlock = false;
  private claimed = false;
  private cursor = false;
  private pointing = false;
  private write?: (sequence: string) => void;

  hover(owner: () => void, clickable: boolean): void {
    this.claimed = true;
    if (owner !== this.owner) {
      this.owner?.();
    }
    this.owner = owner;
    this.shape(clickable);
  }

  /** A tool stays hovered when a nested link or button takes over the pointer. */
  hoverBlock(leave: () => void): void {
    if (leave !== this.block) {
      this.block?.();
    }
    this.block = leave;
    this.insideBlock = true;
  }

  leaveBlock(leave?: () => void): void {
    if (leave && leave !== this.block) {
      return;
    }
    this.block?.();
    this.block = undefined;
  }

  leave(owner?: () => void): void {
    if (owner && owner !== this.owner) {
      return;
    }
    this.owner?.();
    this.owner = undefined;
    this.shape(false);
  }

  private shape(pointing: boolean): void {
    // Components can refresh their hover during a later render or unmount.
    if (this.cursor || this.pointing === pointing) {
      return;
    }
    this.pointing = pointing;
    this.write?.(pointing ? "\x1b]22;pointer\x1b\\" : "\x1b]22;\x1b\\");
  }

  hoverCursor(move: () => void): void {
    this.cursor = true;
    this.dispatch(move, false);
  }

  leaveCursor(): void {
    if (!this.cursor) {
      return;
    }
    this.leave();
    this.leaveBlock();
    this.cursor = false;
  }

  private dispatch<T>(send: () => T, release: boolean): T {
    this.claimed = false;
    this.insideBlock = false;
    try {
      return send();
    } finally {
      if (!this.claimed) {
        this.leave();
      }
      // A captured button receives the release directly, bypassing its enclosing block.
      if (!this.insideBlock && !release) {
        this.leaveBlock();
      }
    }
  }

  attach(tui: TUI): () => void {
    if (tui.mode !== "fullscreen") {
      return () => {};
    }
    // Fullscreen consumes mouse reports before extension input listeners. Observe the
    // complete dispatch so moving directly onto an unhandled cell also releases hover.
    const viewport = tui as TUI & { handleViewportInput: TuiInputListener };
    const children = tui.children;
    const dispatch = viewport.handleViewportInput;
    const observe: TuiInputListener = (data) => {
      if (data === "\x1b[O") {
        this.cursor = false;
        this.leave();
        this.leaveBlock();
      }
      if (!data.startsWith("\x1b[<") && !data.startsWith("\x1b[M")) {
        return dispatch.call(tui, data);
      }
      this.cursor = false;
      return this.dispatch(() => dispatch.call(tui, data), data.endsWith("m"));
    };
    this.write = (sequence) => tui.terminal.write(sequence);
    viewport.handleViewportInput = observe;
    return () => {
      this.cursor = false;
      this.leave();
      this.leaveBlock();
      this.write = undefined;
      // Pi's TUI reference follows the active renderer; each renderer owns its children array.
      if (tui.children === children) {
        viewport.handleViewportInput = dispatch;
      }
    };
  }
}
