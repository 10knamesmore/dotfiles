import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  hyperlink,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  TuiMainScreen,
  type OverlayHandle,
  type TUI,
} from "@earendil-works/pi-tui";
import { actionLabel, attachActionFeedback, closeFeedbackPreview, showFeedbackInPreview } from "./action-feedback.ts";
import { CodeBlockPointer as MousePointer } from "./code-block-pointer.ts";
import { LinkScope } from "./terminal-links.js";

/** Shared by the transcript, side conversations and gallery for one editor session. */
export class CodeBlockPointer extends MousePointer {
  private terminal?: TUI;

  get tui(): TUI | undefined {
    return this.terminal;
  }

  override attach(tui: TUI): () => void {
    this.terminal = tui;
    const detach = super.attach(tui);
    const detachFeedback = attachActionFeedback(tui);
    return () => {
      detach();
      detachFeedback();
      this.terminal = undefined;
    };
  }
}

/** Pi clears scrollback if a diff starts above the previous viewport. */
export function inScrollback(tui: TUI, anchor: string, row: number): boolean {
  if (!(tui instanceof TuiMainScreen)) {
    return false;
  }
  const { previousLines, previousViewportTop } = tui.captureRenderState();
  if (!previousViewportTop) {
    return false;
  }
  const top = previousViewportTop + row;
  if (previousLines.slice(top).some((line) => line.includes(anchor))) {
    return false;
  }
  // A side conversation can clip the header within its own scrollable overlay.
  return previousLines.some((line, index) => index < top && line.includes(anchor));
}

/** Display the live block over the bottom screen while the transcript keeps its original rows. */
export class BlockPreview {
  private handle?: OverlayHandle;
  private readonly links: LinkScope;
  private offset = 0;
  private page = 1;
  private height = 0;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly content: () => readonly string[],
    private readonly onClose: () => void,
  ) {
    this.links = new LinkScope(tui);
  }

  get visible(): boolean {
    return this.handle !== undefined;
  }

  show(row?: number): void {
    if (this.handle) {
      return;
    }
    this.height = this.tui.terminal.rows;
    if (this.tui instanceof TuiMainScreen) {
      // After a shrink Pi's main screen can have unused rows below its last line.
      const { previousLines, previousViewportTop } = this.tui.captureRenderState();
      this.height = previousLines.length - previousViewportTop;
    }
    if (row !== undefined) {
      this.offset = Math.max(0, row - Math.floor(this.height / 3));
    }
    showFeedbackInPreview(this.tui, this);
    this.handle = this.tui.showOverlay(this, { anchor: "bottom-center", width: "100%" });
  }

  private scroll(rows: number): void {
    this.offset += rows;
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.close();
    } else if (matchesKey(data, "up")) {
      this.scroll(-1);
    } else if (matchesKey(data, "down")) {
      this.scroll(1);
    } else if (matchesKey(data, "pageUp")) {
      this.scroll(-this.page);
    } else if (matchesKey(data, "pageDown")) {
      this.scroll(this.page);
    }
  }

  render(width: number): readonly string[] {
    const lines = this.content();
    this.page = Math.max(1, Math.min(this.height, Math.floor(this.tui.terminal.rows * 0.75)) - 1);
    this.offset = Math.max(0, Math.min(this.offset, lines.length - this.page));
    const ids = new Set<string>();
    const action = (label: string, activate: () => void) => {
      ids.add(label);
      const url = this.links.url(label, activate);
      const text = this.theme.fg("mdLink", label);
      return url ? hyperlink(text, url) : text;
    };
    const feedback = actionLabel(this.tui, this);
    let nav = action("[Esc close]", () => this.close());
    if (lines.length > this.page) {
      if (this.offset) {
        nav += " " + action("[↑]", () => this.scroll(-this.page));
      }
      if (this.offset + this.page < lines.length) {
        nav += " " + action("[↓]", () => this.scroll(this.page));
      }
      const range = ` ${this.offset + 1}–${this.offset + this.page} / ${lines.length}`;
      if (!feedback || visibleWidth(nav + range) + 13 <= width) {
        nav += range;
      }
    }
    this.links.retain(ids);
    const room = width - visibleWidth(nav) - 1;
    if (feedback && room >= 4) {
      const label = truncateToWidth(feedback, room);
      nav += " ".repeat(room + 1 - visibleWidth(label)) + label;
    }
    return [...lines.slice(this.offset, this.offset + this.page), truncateToWidth(nav, width)];
  }

  invalidate(): void {}

  private close(): void {
    if (!this.handle) {
      return;
    }
    closeFeedbackPreview(this.tui, this);
    this.handle.hide();
    this.handle = undefined;
    this.links.retain(new Set());
    this.onClose();
  }

  dispose(): void {
    this.close();
    this.links.dispose();
  }
}
