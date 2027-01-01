import { truncateToWidth } from "@earendil-works/pi-tui";
import type { NativeTerminal, NativeTerminalView } from "@dotfiles/pi-native";

export interface TerminalFrame {
  readonly lines: readonly string[];
  readonly following: boolean;
  readonly cursor?: { row: number; col: number };
}

/** A preview owns its renderer and line cache. Output and scrolling invalidate the next frame. */
export class TerminalView {
  private readonly native: NativeTerminalView;
  private onInvalidate?: () => void;
  private frame?: TerminalFrame;
  private cols = 0;
  private dirty = true;

  constructor(terminal: NativeTerminal, onInvalidate: () => void) {
    this.onInvalidate = onInvalidate;
    this.native = terminal.attach(() => this.invalidate());
  }

  private invalidate(): void {
    this.dirty = true;
    this.onInvalidate?.();
  }

  render(cols: number, rows: number): TerminalFrame {
    const previous = this.frame;
    const resized = this.cols !== cols || previous?.lines.length !== rows;
    if (previous && !resized && !this.dirty) {
      return previous;
    }

    const { changes, following, cursor } = this.native.readChanges(cols, rows);
    this.dirty = false;
    if (
      previous &&
      !resized &&
      !changes.length &&
      previous.following === following &&
      previous.cursor?.row === cursor?.row &&
      previous.cursor?.col === cursor?.col
    ) {
      return previous;
    }

    const lines = previous && !resized ? previous.lines.slice() : [];
    for (const [row, line] of changes) {
      lines[row] = truncateToWidth(line, cols, "", true);
    }
    this.cols = cols;
    this.frame = { lines, following, cursor };
    return this.frame;
  }

  scrollBy(lines: number): void {
    this.native.scrollBy(lines);
    this.invalidate();
  }

  scrollToTop(): void {
    this.native.scrollToTop();
    this.invalidate();
  }

  scrollToBottom(): void {
    this.native.scrollToBottom();
    this.invalidate();
  }

  dispose(): void {
    // A notification queued before detach may still arrive on the JS thread.
    this.onInvalidate = undefined;
    this.frame = undefined;
    this.native.dispose();
  }
}
