import { stripTerminalSequences, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { getGraphemeSegmenter } from "@earendil-works/pi-tui/dist/utils.js";
import type { SourceRow } from "@dotfiles/pi-ui/selection";
import { SelectionLayout } from "../selection/layout.js";

/** Zero-based screen row and terminal column in the scroll document. */
export type Point = { row: number; col: number };

function wordClass(char: string) {
  if (/^\s/u.test(char)) return "space";
  if (/^\p{Script=Han}/u.test(char)) return "han";
  if (/^[\p{L}\p{N}_]/u.test(char)) return "keyword";
  if (/^[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(char)) return "emoji";
  return "punctuation";
}

interface Cell {
  point: Point;
  end: number;
  char: string;
  kind: ReturnType<typeof wordClass>;
  offset: number;
}

interface Fragment {
  row: number;
  column: number;
  start: number;
  end: number;
}

export class Line {
  text = "";
  private readonly fragments: Fragment[] = [];
  private measured?: Cell[];

  constructor(
    readonly first: number,
    readonly last: number,
  ) {}

  append(row: number, column: number, text: string, before = "") {
    // Keep whitespace lost at a wrap searchable without inventing cursor positions for it.
    this.text += before;
    const start = this.text.length;
    this.text += text;
    this.fragments.push({ row, column, start, end: this.text.length });
  }

  /** Searching a line with no matches needs only its plain text. */
  get cells(): Cell[] {
    if (this.measured) return this.measured;
    const cells: Cell[] = [];
    for (const { row, column, start, end } of this.fragments) {
      let col = column;
      for (const { segment, index } of getGraphemeSegmenter().segment(this.text.slice(start, end))) {
        const width = visibleWidth(segment);
        if (!width) continue;
        cells.push({
          point: { row, col },
          end: col + width,
          char: segment,
          kind: wordClass(segment),
          offset: start + index,
        });
        col += width;
      }
    }
    return (this.measured = cells);
  }

  index(p: Point) {
    const i = this.cells.findIndex(({ point, end }) => point.row > p.row || (point.row === p.row && end > p.col));
    return i < 0 ? this.cells.length - 1 : i;
  }

  point(i: number): Point {
    return this.cells[i]?.point ?? { row: this.first, col: 0 };
  }

  boundary(i: number) {
    const a = this.cells[i - 1];
    const b = this.cells[i];
    return !a || !b || a.kind !== b.kind || a.offset + a.char.length !== b.offset;
  }
}

function wraps(a: SourceRow, b: SourceRow) {
  return a.line === b.line && a.end <= b.offset && !a.line.expanded.slice(a.end, b.offset).trim();
}

export class TextLines {
  private layout?: SelectionLayout;
  private screenLine?: Line;

  constructor(
    readonly lines: readonly string[],
    readonly document?: Component,
  ) {}

  private plain(row: number) {
    const display = this.lines[row] ?? "";
    return isImageLine(display) ? "" : stripTerminalSequences(display).trimEnd();
  }

  /** Cursor painting and hit testing only need the displayed row, including its controls. */
  screen(row: number) {
    if (this.screenLine?.first !== row) {
      this.screenLine = new Line(row, row);
      this.screenLine.append(row, 0, this.plain(row));
    }
    return this.screenLine;
  }

  private runs(row: number) {
    if (!this.document || !this.lines.length) return [];
    if (!this.layout || row < this.layout.first || row > this.layout.last) {
      // Keep nearby motions local even while streaming invalidates the document each frame.
      this.layout = new SelectionLayout(
        this.document,
        this.lines,
        Math.max(0, row - 64),
        Math.min(this.lines.length - 1, row + 64),
      );
    }
    return this.layout.runs(row, false);
  }

  private single(row: number) {
    const runs = this.runs(row);
    if (runs.length === 1 && !runs[0]!.cell) return runs[0];
    return undefined;
  }

  range(row: number): [number, number] {
    const run = this.single(row);
    if (!run) return [row, row];
    let first = row;
    let last = row;
    let edge = run;
    while (first > 0) {
      const prev = this.single(first - 1);
      if (!prev || !wraps(prev, edge)) break;
      first--;
      edge = prev;
    }
    edge = run;
    while (last + 1 < this.lines.length) {
      const next = this.single(last + 1);
      if (!next || !wraps(edge, next)) break;
      last++;
      edge = next;
    }
    return [first, last];
  }

  /** Read a logical line either as displayed (including gutters) or as selectable source. */
  line(row: number, mode: "display" | "source" = "source") {
    const [first, last] = this.range(row);
    if (first === last && (mode === "display" || !this.runs(row).length)) return this.screen(row);
    const line = new Line(first, last);
    let previous: SourceRow | undefined;
    for (let y = first; y <= last; y++) {
      for (const run of this.runs(y)) {
        const text = run.line.expanded;
        const gap = !previous ? "" : y === first ? "\t" : text.slice(previous.end, run.offset);
        if (mode === "display") line.append(y, 0, this.plain(y), gap);
        else line.append(y, run.column, text.slice(run.offset, run.end), gap);
        previous = run;
      }
    }
    return line;
  }
}
