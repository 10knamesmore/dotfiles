import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type OverlayHandle, type TUI } from "@earendil-works/pi-tui";
import { palette } from "@dotfiles/pi-ui/palette";
import type { KeyGroup } from "./keymap.ts";

const delay = 300;
const width = 24;

export class WhichKey {
  private timer?: NodeJS.Timeout;
  private overlay?: OverlayHandle;
  private title = "";
  private entries: KeyGroup["entries"] = [];

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly position: () => { x: number; y: number; bottom: number } | undefined,
  ) {}

  show(prefix: string, group: KeyGroup) {
    this.title = `${prefix} ${group.title}`;
    this.entries = group.entries;
    if (this.overlay) {
      this.tui.requestRender();
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.open(), delay).unref();
  }

  hide() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.overlay?.hide();
    this.overlay = undefined;
  }

  private open() {
    if (!this.position()) {
      return;
    }
    const panel = this;
    let row = 0;
    let col = 0;
    this.overlay = this.tui.showOverlay(this, {
      width,
      nonCapturing: true,
      visible(columns, rows) {
        const cursor = panel.position();
        if (!cursor || columns < width) {
          return false;
        }
        row = Math.min(rows, cursor.bottom) - panel.entries.length - 2;
        if (row < 0) {
          return false;
        }
        col = columns - width;
        if (cursor.y >= row && cursor.x + 1 >= col) {
          if (cursor.x < width) {
            return false;
          }
          col = 0;
        }
        return true;
      },
      get row() {
        return row;
      },
      get col() {
        return col;
      },
    });
  }

  render(columns: number) {
    const border = (text: string) => this.theme.fg("border", text);
    const accent = (text: string) => this.theme.style(text, { fg: "accent", bold: true });
    const title = truncateToWidth(this.title, columns - 6, "…");
    const lines = [border("╭─ ") + accent(title) + border(` ${"─".repeat(columns - 5 - visibleWidth(title))}╮`)];
    for (const [key, label, binding] of this.entries) {
      const group = typeof binding === "object" && "entries" in binding;
      const name = truncateToWidth(label, columns - 10, "…");
      const text = name + " ".repeat(columns - 10 - visibleWidth(name));
      lines.push(border("│  ") + accent(key) + "   " + (group ? palette.mauve(text + "›") : text + " ") + border(" │"));
    }
    lines.push(border(`╰${"─".repeat(columns - 2)}╯`));
    return lines;
  }

  invalidate() {}
}
