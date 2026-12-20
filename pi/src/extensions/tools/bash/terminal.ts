import { loadNative, type NativeTerminal, type TerminalCommand } from "@dotfiles/pi-native";
import { TerminalView } from "@dotfiles/pi-ui/terminal-view";

type ExitCallback = (code: number | null, signal: number | null, error: string | null) => void;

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
