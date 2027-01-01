import { type Component, sliceByColumn, stripTerminalSequences } from "@earendil-works/pi-tui";
import { getGraphemeCellRange } from "@earendil-works/pi-tui/dist/utils.js";
import { SelectionLayout, type RowColumns } from "../selection/layout.js";
import type { Motion, Point } from "./motion.js";

export type VisualMode = "VISUAL" | "V-LINE" | "V-BLOCK";

export interface Span {
  first: number;
  last: number;
  columns: RowColumns;
}

export function compare(a: Point, b: Point) {
  return a.row - b.row || a.col - b.col;
}

export function range(motion: Motion, mode: VisualMode, a: Point, b: Point, exclusive = false): Span {
  const [start, end] = compare(a, b) <= 0 ? [a, b] : [b, a];
  const first = start.row;
  const last = end.row;
  if (mode === "V-LINE") {
    return {
      first: motion.lineRange(first)[0],
      last: motion.lineRange(last)[1],
      columns: () => ({ start: 0, end: Infinity }),
    };
  }
  if (mode === "V-BLOCK") {
    const left = Math.min(a.col, b.col);
    const right = Math.max(a.col + 1, b.col + 1, motion.end(a), motion.end(b));
    return {
      first,
      last,
      columns: (line) => ({
        start: getGraphemeCellRange(line, left)?.start ?? left,
        end: getGraphemeCellRange(line, right - 1)?.end ?? right,
      }),
    };
  }
  const after = exclusive ? end.col : motion.end(end);
  return {
    first,
    last,
    columns: (_, row) => ({ start: row === first ? start.col : 0, end: row === last ? after : Infinity }),
  };
}

export function selectionSize(mode: VisualMode, span: Span, motion: Motion) {
  const { first, last, columns } = span;
  const rows = last - first + 1;
  if (mode === "V-LINE") {
    let count = 0;
    for (let row = first; row <= last; row = motion.lineRange(row)[1] + 1) {
      count++;
    }
    return `${count} ${count === 1 ? "line" : "lines"}`;
  }
  const line = motion.lines[first] ?? "";
  const { start, end } = columns(line, first);
  if (mode === "V-BLOCK") {
    return `${rows}×${end - start}`;
  }
  if (rows > 1) {
    return `${rows} rows`;
  }
  const count = Array.from(
    graphemes.segment(stripTerminalSequences(sliceByColumn(line, start, end - start, true))),
  ).length;
  return `${count} ${count === 1 ? "char" : "chars"}`;
}

const graphemes = new Intl.Segmenter();

/** A source id belongs to one rendered block; wrapped rows share their original source line. */
export function codeRange(document: Component, motion: Motion, point: Point) {
  const map = new SelectionLayout(document, motion.lines);
  const source = (row: number) => map.runs(row, false).find((run) => run.line.origin.sourceLine)?.line.origin.sourceId;
  const id = (row: number) => {
    if (map.runs(row, false).length) {
      return source(row);
    }
    // An omission marker between two ranges belongs to the same code block.
    const before = source(row - 1);
    return before && before === source(row + 1) ? before : undefined;
  };
  const current = id(point.row);
  if (!current) {
    return;
  }
  let first = point.row;
  let last = first;
  while (first > 0 && id(first - 1) === current) {
    first--;
  }
  while (last + 1 < motion.lines.length && id(last + 1) === current) {
    last++;
  }
  const from = map.runs(first, false)[0]!;
  const to = map.runs(last, false).at(-1)!;
  return {
    start: { row: first, col: from.column },
    end: motion.clamp({ row: last, col: to.column + Math.max(0, to.width - 1) }),
  };
}
