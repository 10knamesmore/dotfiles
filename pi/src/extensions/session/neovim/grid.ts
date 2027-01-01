import { replaceControlCharacters } from "@earendil-works/pi-tui";

type Color = "foreground" | "background" | "special";
type Attribute =
  | "bold"
  | "italic"
  | "underline"
  | "undercurl"
  | "underdouble"
  | "underdotted"
  | "underdashed"
  | "reverse"
  | "strikethrough"
  | "dim";
type Highlight = Partial<Record<Color, number> & Record<Attribute, boolean>>;
type Cell = [text: string, highlight: number];
type Event =
  | ["default_colors_set", number, number]
  | ["hl_attr_define", number, Highlight]
  | ["grid_resize", number, number, number]
  | ["grid_clear", number]
  | ["grid_line", number, number, number, [string, number?, number?][]]
  | ["grid_scroll", number, number, number, number, number, number, number];

function style(hl: Highlight, fg: number, bg: number): string {
  const codes = [0];
  if (hl.bold) {
    codes.push(1);
  }
  if (hl.dim) {
    codes.push(2);
  }
  if (hl.italic) {
    codes.push(3);
  }
  if (hl.underline || hl.undercurl || hl.underdotted || hl.underdashed) {
    codes.push(4);
  }
  if (hl.underdouble) {
    codes.push(21);
  }
  if (hl.reverse) {
    codes.push(7);
  }
  if (hl.strikethrough) {
    codes.push(9);
  }
  const rgb = (layer: number, color: number) => {
    if (color >= 0) {
      codes.push(layer, 2, color >> 16, (color >> 8) & 255, color & 255);
    }
  };
  rgb(38, hl.foreground ?? fg);
  rgb(48, hl.background ?? bg);
  return `\x1b[${codes.join(";")}m`;
}

/** Single composed ext_linegrid. Neovim sends partial row patches, not complete frames. */
export class Grid {
  private attrs = new Map<number, Highlight>();
  private styles = new Map<number, string>();
  private fg = -1;
  private bg = -1;
  private rows: Cell[][] = [];
  private dirty = false;
  width = 0;
  get height() {
    return this.rows.length;
  }

  redraw(events: [string, ...unknown[][]][], flush: () => void) {
    for (const [name, ...batch] of events) {
      for (const args of batch) {
        if (name === "flush") {
          if (this.dirty) {
            flush();
          }
          this.dirty = false;
        } else {
          this.apply([name, ...args] as Event);
        }
      }
    }
  }

  private apply(event: Event) {
    switch (event[0]) {
      case "default_colors_set": {
        [, this.fg, this.bg] = event;
        this.styles.clear();
        break;
      }
      case "hl_attr_define": {
        this.attrs.set(event[1], event[2]);
        this.styles.delete(event[1]);
        break;
      }
      case "grid_resize": {
        this.width = event[2];
        this.rows = Array.from({ length: event[3] }, () => []);
        break;
      }
      case "grid_clear": {
        for (const row of this.rows) {
          row.length = 0;
        }
        break;
      }
      case "grid_line": {
        const [, , y, start, cells] = event;
        const row = this.rows[y]!;
        let col = start;
        let id = 0;
        for (const [value, highlight, repeat = 1] of cells) {
          id = highlight ?? id;
          // Empty strings occupy the trailing cell of a wide character.
          const cell: Cell = [replaceControlCharacters(value), id];
          for (let i = 0; i < repeat; i++) {
            row[col++] = cell;
          }
        }
        break;
      }
      case "grid_scroll": {
        const [, , top, bottom, left, right, dy] = event;
        const region = this.rows.slice(top, bottom).map((row) => row.slice(left, right));
        for (let y = top; y < bottom; y++) {
          const source = region[y - top + dy];
          if (!source) {
            continue;
          }
          const row = this.rows[y]!;
          for (let col = left; col < right; col++) {
            row[col] = source[col - left]!;
          }
        }
        break;
      }
      default: {
        return;
      }
    }
    this.dirty = true;
  }

  lines(start: number, end: number): string[] {
    return this.rows.slice(start, end).map((row) => {
      let line = "";
      let last = -1;
      for (const cell of row) {
        if (!cell) {
          line += " ";
          continue;
        }
        const [text, id] = cell;
        if (id !== last) {
          if (!this.styles.has(id)) {
            this.styles.set(id, style(this.attrs.get(id) ?? {}, this.fg, this.bg));
          }
          line += this.styles.get(id);
          last = id;
        }
        line += text;
      }
      return line + "\x1b[0m";
    });
  }
}
