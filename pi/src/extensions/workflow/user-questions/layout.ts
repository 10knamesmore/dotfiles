import { LinkScope } from "@dotfiles/pi-ui/terminal-links";
import {
  CURSOR_MARKER,
  hyperlink,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Editor,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

interface Action {
  id: string;
  activate(): void;
}

type Button = { text: string } | (Action & { text: string });
type Cell = { text: string; action?: Action; cursor?: (event: TuiMouseEvent) => void };
type Row = Cell[];

/** Keep hit targets on the same rows as their text through wrapping and scrolling. */
export class FormRows {
  readonly rows: Row[] = [];
  focusRow?: number;

  constructor(readonly width: number) {}

  wrap(prefix: string, text: string, action?: Action): void {
    const indent = visibleWidth(prefix);
    const inline = this.width - indent < 2;
    const contentWidth = inline ? this.width : this.width - indent;
    const lines = wrapTextWithAnsi(inline ? prefix + text : text, Math.max(2, contentWidth));
    for (const [i, line] of lines.entries()) {
      let left: string;
      if (inline) {
        left = "";
      } else if (i === 0) {
        left = prefix;
      } else {
        left = " ".repeat(indent);
      }
      this.rows.push([{ text: truncateToWidth(left + line, this.width, ""), action }]);
    }
  }

  bar(buttons: Button[], alignRight = false): void {
    let row: Row = [];
    let used = 0;
    for (const button of buttons) {
      const text = truncateToWidth(button.text, this.width, "");
      const size = visibleWidth(text);
      if (used && used + 1 + size > this.width) {
        row = [];
        used = 0;
      }
      if (!used) {
        this.rows.push(row);
      } else {
        row.push({ text: " " });
      }
      row.push({ text, action: "id" in button ? button : undefined });
      used += (used ? 1 : 0) + size;
    }
    if (alignRight && used) {
      row.unshift({ text: " ".repeat(this.width - used) });
    }
  }

  editor(editor: Editor): void {
    const inset = this.width >= 8 ? 2 : 0;
    // Editor reserves one column for its cursor. A wide character needs two more.
    const width = Math.max(3, this.width - inset);
    const input = editor.render(width);
    // The editor counts its top border as row zero. Only the text rows are shown inline.
    for (let y = 1; y < input.length - 1; y++) {
      const line = input[y]!;
      if (line.includes(CURSOR_MARKER)) {
        this.focusRow = this.rows.length;
      }
      this.rows.push([
        { text: " ".repeat(inset) },
        {
          text: truncateToWidth(line, this.width - inset, ""),
          cursor: (event) => editor.handleMouse({ ...event, x: event.x - inset, y, width, height: input.length }),
        },
      ]);
    }
  }
}

export class FormLayout {
  private readonly links: LinkScope;
  private rows: Row[] = [];
  private top = 0;
  private last = 0;
  pageSize = 0;

  constructor(private readonly tui: TUI) {
    this.links = new LinkScope(tui);
  }

  scroll(delta: number): void {
    this.top = Math.min(this.last, Math.max(0, this.top + delta));
  }

  reset(): void {
    this.top = 0;
  }

  render(body: FormRows, footer: FormRows, help: string, follow: boolean, canActivate: () => boolean): string[] {
    const height = Math.max(3, Math.floor(this.tui.terminal.rows * 0.6));
    this.pageSize = Math.max(1, height - footer.rows.length - 1);
    this.last = Math.max(0, body.rows.length - this.pageSize);
    if (follow && body.focusRow !== undefined) {
      this.top = Math.min(this.top, body.focusRow);
      this.top = Math.max(this.top, body.focusRow - this.pageSize + 1);
    }
    this.scroll(0);
    this.rows = [...body.rows.slice(this.top, this.top + this.pageSize), ...footer.rows];
    const ids = new Set<string>();
    const lines = this.rows.map((row) =>
      row
        .map(({ text, action }) => {
          if (!action || this.tui.mode !== "regular") {
            return text;
          }
          ids.add(action.id);
          const url = this.links.url(action.id, () => {
            if (canActivate()) {
              action.activate();
            }
          });
          return url ? hyperlink(text, url) : text;
        })
        .join(""),
    );
    this.links.retain(ids);
    const scroll = this.last ? `${this.top + 1}–${this.top + this.pageSize}/${body.rows.length} PgUp/PgDn · ` : "";
    lines.push(truncateToWidth(scroll + help, body.width, "…"));
    return lines;
  }

  handleMouse(event: TuiMouseEvent): boolean {
    if (event.type === "wheel" && event.wheelDelta && this.last) {
      this.scroll(event.wheelDelta);
      return true;
    }
    if ((event.type !== "press" && event.type !== "click") || event.button !== "left" || event.x < 0) {
      return false;
    }
    let x = event.x;
    for (const cell of this.rows[event.y] ?? []) {
      x -= visibleWidth(cell.text);
      if (x >= 0) {
        continue;
      }
      if (event.type === "press") {
        return !!cell.action;
      }
      if (cell.action) {
        cell.action.activate();
      } else if (cell.cursor) {
        cell.cursor(event);
      } else {
        return false;
      }
      return true;
    }
    return false;
  }

  dispose(): void {
    this.rows = [];
    this.links.dispose();
  }
}
