import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  decodePrintableKey,
  isKeyRelease,
  isKeyRepeat,
  parseKey,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { getGraphemeCellRange, getGraphemeSegmenter } from "@earendil-works/pi-tui/dist/utils.js";
import { bindingFor } from "./keymap.js";
import { Motion, type Point } from "./motion.js";
import { compare, range, type Span, type VisualMode } from "./range.js";

type Action = "insert" | "hide" | "list" | "follow" | { copy: string } | { quote: string };
type Results = { query: string; matches: ReturnType<Motion["search"]>; index: number };
type Search = {
  prefix: "/" | "?";
  origin: Point;
  desired: number;
  top: number;
  left: number;
  preview: Results;
};

function printable(data: string) {
  const text = decodePrintableKey(data);
  if (text && /^[a-z]$/.test(text) && parseKey(data) === `shift+${text}`) {
    return text.toUpperCase();
  }
  return text ?? (/^[^\p{Cc}]+$/u.test(data) ? data : undefined);
}

function highlightMatches(line: string, row: number, left: number, results: Results, index: number, theme: Theme) {
  const { matches, query } = results;
  const width = visibleWidth(query);
  let start = 0;
  let output = "";
  while (matches[index]?.start.row === row) {
    const x = Math.max(0, matches[index]!.start.col - left);
    const end = matches[index]!.start.col + width - left;
    const bold = index === results.index;
    index++;
    if (end <= 0) {
      continue;
    }
    // Copy each untouched interval from the original row so it inherits the terminal's SGR.
    if (x > start) {
      output += sliceByColumn(line, start, x - start, true) + "\x1b[0m";
    }
    const text = stripTerminalSequences(sliceByColumn(line, x, end - x, true));
    output += theme.style(text, { fg: "searchMatchText", bg: "searchMatchBg", bold });
    start = end;
  }
  return { line: output + sliceByColumn(line, start, Infinity, true), index };
}

/** A frozen terminal snapshot. Cursor coordinates are zero-based, including scrollback. */
export class TerminalReader {
  private readonly motion: Motion;
  private cursor: Point;
  private desired: number;
  private top: number;
  private left = 0;
  private height: number;
  private keys = "";
  private visual?: { mode: VisualMode; anchor: Point };
  private search?: Search;
  private previous?: Results & { backward: boolean };
  private highlight = false;

  constructor(lines: readonly string[], cursor: Point, height: number) {
    this.motion = new Motion(lines.length ? lines : [""]);
    // A shell prompt can leave the terminal cursor beyond the last printed grapheme.
    const { row } = this.motion.clamp(cursor);
    const col = getGraphemeCellRange(this.motion.lines[row]!, cursor.col)?.start ?? cursor.col;
    this.cursor = { row, col };
    this.desired = col;
    this.height = height;
    this.top = Math.max(0, Math.min(row, this.motion.lines.length - height));
  }

  get mode(): string {
    return this.search ? "SEARCH" : (this.visual?.mode ?? "NORMAL");
  }

  get pending(): boolean {
    return !!this.search || !!this.keys;
  }

  private get results() {
    return this.search?.preview ?? (this.highlight ? this.previous : undefined);
  }

  get status(): string {
    const position = `${this.cursor.row + 1}:${this.cursor.col + 1}`;
    const results = this.results;
    const count = results ? `${results.index + 1}/${results.matches.length}` : "";
    const query = this.search ? this.search.prefix + this.search.preview.query : "";
    return [this.keys || query, count, position]
      .filter(Boolean)
      .join(" ")
      .replace(/[\p{Cc}\u2028\u2029]/gu, " ");
  }

  private get selection() {
    return this.visual && range(this.motion, this.visual.mode, this.visual.anchor, this.cursor);
  }

  private extract({ first, last, columns }: Span) {
    const rows = [];
    for (let row = first; row <= last; row++) {
      const line = this.motion.lines[row]!;
      const { start, end } = columns(line, row);
      const text = stripTerminalSequences(sliceByColumn(line, start, end - start, true));
      rows.push(end === Infinity ? text.trimEnd() : text);
    }
    return rows.join("\n");
  }

  render(width: number, height: number, theme: Theme): string[] {
    if (height <= 0) {
      return [];
    }
    this.height = height;
    const { row, col } = this.cursor;
    const end = Math.max(col + 1, this.motion.end(this.cursor));
    this.top = Math.max(0, row + 1 - height, Math.min(this.top, row, this.motion.lines.length - height));
    const right = Math.max(end, visibleWidth(this.motion.lines[row]!));
    this.left = Math.max(0, Math.min(col, right - width, Math.max(this.left, end - width)));
    const selection = this.selection;
    const results = this.results;
    let index = results?.matches.findIndex(({ start }) => start.row >= this.top) ?? -1;
    return Array.from({ length: height }, (_, offset) => {
      const y = this.top + offset;
      const line = this.motion.lines[y];
      if (line === undefined || width <= 0) {
        return "";
      }
      // A wide character cut by the left edge still occupies a column in the viewport.
      const cell = this.left && getGraphemeCellRange(line, this.left);
      const pad = cell && cell.start < this.left ? cell.end - this.left : 0;
      let display = " ".repeat(pad) + sliceByColumn(line, this.left + pad, width - pad, true);
      if (results?.matches[index]?.start.row === y) {
        ({ line: display, index } = highlightMatches(display, y, this.left, results, index, theme));
      }
      const paint = (from: number, to: number, style: (text: string) => string) => {
        const x = Math.max(0, from - this.left);
        const size = Math.min(width, to - this.left) - x;
        if (size <= 0) {
          return;
        }
        const text = stripTerminalSequences(sliceByColumn(display, x, size, true));
        display = compositeTuiLine(display, style(text + " ".repeat(size - visibleWidth(text))), x, size, width);
      };
      if (selection && y >= selection.first && y <= selection.last) {
        const bounds = selection.columns(line, y);
        paint(bounds.start, bounds.end, (text) => theme.bg("selectedBg", text));
      }
      if (row === y) {
        paint(col, end, (text) => theme.style(text, { inverse: true }));
      }
      return display.includes("\x1b") ? display + "\x1b[0m" : display;
    });
  }

  private go(point: Point, vertical = false) {
    if (!vertical) {
      this.desired = point.col;
    }
    this.cursor = point;
    if (vertical && this.visual?.mode === "V-BLOCK" && this.desired >= this.motion.end(point)) {
      this.cursor = { row: point.row, col: this.desired };
    }
  }

  /** Positive deltas move down through the snapshot. */
  scroll(delta: number): void {
    if (this.search) {
      return;
    }
    this.top = Math.max(0, Math.min(this.motion.lines.length - this.height, this.top + delta));
    this.go(this.motion.clamp({ row: this.cursor.row + delta, col: this.desired }), true);
  }

  private find(results: Results, backward: boolean, origin: Point) {
    const { matches } = results;
    if (!matches.length) {
      return;
    }
    const i = matches.findIndex(({ start }) => compare(start, origin) >= (backward ? 0 : 1));
    results.index = ((i < 0 ? matches.length : i) - Number(backward) + matches.length) % matches.length;
    this.go(matches[results.index]!.start);
  }

  private searchInput(search: Search, key: string | undefined, text: string | undefined) {
    const { origin, top, left, desired, prefix } = search;
    let { query } = search.preview;
    if (key === "enter") {
      const backward = prefix === "?";
      if (query) {
        this.previous = { ...search.preview, backward };
      } else if (this.previous) {
        this.previous.backward = backward;
        this.find(this.previous, backward, origin);
      }
      this.highlight = true;
      this.search = undefined;
      return;
    }
    if (key === "escape" || key === "ctrl+c") {
      this.search = undefined;
    } else if (key === "backspace") {
      const segments = getGraphemeSegmenter().segment(query);
      query = query.slice(0, segments.containing(query.length - 1)?.index ?? 0);
    } else if (key === "ctrl+u") {
      query = "";
    } else if (text) {
      query += text;
    } else {
      return;
    }
    this.cursor = origin;
    this.desired = desired;
    this.top = top;
    this.left = left;
    if (!this.search) {
      return;
    }
    search.preview = { query, matches: this.motion.search(query), index: -1 };
    this.find(search.preview, prefix === "?", origin);
  }

  handleInput(data: string): Action | undefined {
    if (isKeyRelease(data)) {
      return;
    }
    const text = printable(data);
    const special = text ? undefined : parseKey(data);
    if (special === "escape" && isKeyRepeat(data)) {
      return;
    }
    if (this.search) {
      this.searchInput(this.search, special, text);
      return;
    }
    const key = text ?? special;
    if (!key) {
      return;
    }
    if (key === "escape") {
      if (this.keys) {
        this.keys = "";
      } else if (this.visual) {
        this.visual = undefined;
      } else if (this.highlight) {
        this.highlight = false;
      } else {
        return "list";
      }
      return;
    }
    const command = this.keys + key;
    this.keys = "";
    if (this.visual && (command === "y" || command === "t")) {
      const selected = this.extract(this.selection!);
      this.visual = undefined;
      return command === "y" ? { copy: selected } : { quote: selected };
    }
    if (command === "W" || (!this.visual && command === "q")) {
      return "hide";
    }
    if (!this.visual && (command === "tab" || command === "left")) {
      return "list";
    }
    if (["i", "a", "I", "A"].includes(command)) {
      return "insert";
    }
    if (command === "/" || command === "?") {
      this.search = {
        prefix: command,
        origin: this.cursor,
        desired: this.desired,
        top: this.top,
        left: this.left,
        preview: { query: "", matches: [], index: -1 },
      };
      return;
    }
    if (command === "n" || command === "N") {
      if (this.previous) {
        this.highlight = true;
        this.find(this.previous, command === "n" ? this.previous.backward : !this.previous.backward, this.cursor);
      }
      return;
    }
    if (command === "v" || command === "V" || command === "ctrl+v") {
      let mode: VisualMode;
      if (command === "v") {
        mode = "VISUAL";
      } else if (command === "V") {
        mode = "V-LINE";
      } else {
        mode = "V-BLOCK";
      }
      this.visual = this.visual?.mode === mode ? undefined : { mode, anchor: this.visual?.anchor ?? this.cursor };
      return;
    }
    if (["ctrl+u", "ctrl+d", "ctrl+b", "ctrl+f", "pageUp", "pageDown"].includes(command)) {
      const direction = ["ctrl+u", "ctrl+b", "pageUp"].includes(command) ? -1 : 1;
      const half = command === "ctrl+u" || command === "ctrl+d";
      this.scroll(direction * Math.max(1, half ? this.height >> 1 : this.height - 2));
      return;
    }
    const yank = command.startsWith("y");
    const motion = bindingFor(yank ? command.slice(1) : command, yank, false);
    if (typeof motion !== "string") {
      if (motion && ["y", "yi", "g"].includes(command)) {
        this.keys = command;
      }
      return;
    }
    if (yank) {
      if (motion === "y") {
        return { copy: this.extract(range(this.motion, "V-LINE", this.cursor, this.cursor)) };
      }
      if (this.cursor.col >= this.motion.end(this.cursor)) {
        return;
      }
      const word = this.motion.word(this.cursor);
      if (!word) {
        return;
      }
      if (motion === "iw") {
        return { copy: word.text };
      }
      if (motion === "w") {
        const next = this.motion.move(this.cursor, "w", undefined, this.desired);
        // At the last word of a row, w can land on the last grapheme or cross a newline.
        const exclusive = next.row === this.cursor.row && compare(next, word.end) > 0;
        const span = range(this.motion, "VISUAL", this.cursor, exclusive ? next : word.end, exclusive);
        return { copy: this.extract(span) };
      }
      return;
    }
    if (!/^(?:[hjklwbe0$G]|g[gjk])$/.test(motion)) {
      return;
    }
    const { row, col } = this.cursor;
    if (motion === "h" && col >= this.motion.end(this.cursor) && col > 0) {
      this.go({ row, col: getGraphemeCellRange(this.motion.lines[row]!, col - 1)?.start ?? col - 1 });
    } else if (motion === "l" && this.visual?.mode === "V-BLOCK") {
      this.go({ row, col: Math.max(col + 1, this.motion.end(this.cursor)) });
    } else if (motion === "l" && col >= this.motion.end(this.cursor)) {
      return;
    } else {
      this.go(this.motion.move(this.cursor, motion, undefined, this.desired), /[jk]$/.test(motion));
    }
    if (motion === "G" && !this.visual) {
      return "follow";
    }
    return;
  }
}
