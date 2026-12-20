import { truncateToWidth } from "@earendil-works/pi-tui";
import { loadNative, type NativeTerminal, type NativeTerminalView, type TerminalCommand } from "@dotfiles/pi-native";

type ExitCallback = (code: number | null, signal: number | null, error: string | null) => void;

export interface TerminalFrame {
  readonly lines: readonly string[];
  readonly following: boolean;
}

/** The session owns the command and scrollback, including after the command exits. */
export class BackgroundTerminal {
  private readonly native: NativeTerminal;
  private view?: TerminalView;

  constructor(command: TerminalCommand, onExit: ExitCallback) {
    const { NativeTerminal } = loadNative();
    this.native = new NativeTerminal(command, onExit);
  }

  get pid(): number {
    return this.native.pid;
  }

  /** Dispose the current view before opening another. Each view starts at the latest output. */
  attach(onInvalidate: () => void): TerminalView {
    this.view = new TerminalView(this.native, onInvalidate);
    return this.view;
  }

  stop(): void {
    this.native.stop();
  }

  dispose(): void {
    this.view?.dispose();
    this.view = undefined;
    this.native.dispose();
  }
}

/** A preview owns its renderer and line cache. Output and scrolling invalidate the next frame. */
class TerminalView {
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
    if (previous && !resized && !this.dirty) return previous;

    const { changes, following } = this.native.readChanges(cols, rows);
    this.dirty = false;
    if (previous && !resized && !changes.length && previous.following === following) return previous;

    const lines = previous && !resized ? previous.lines.slice() : [];
    for (const [row, line] of changes) lines[row] = truncateToWidth(line, cols, "", true);
    this.cols = cols;
    this.frame = { lines, following };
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

export type { TerminalView };
