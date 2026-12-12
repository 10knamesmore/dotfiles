import { sliceByColumn, stripTerminalSequences, type Component } from "@earendil-works/pi-tui";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import {
  collectRows,
  sourceSlice,
  visibleRuns,
  type SelectionPart,
  type SelectionRows,
  type SelectionSnapshot,
  type SourceLine,
  type SourceRow,
} from "@dotfiles/pi-ui/selection";

export interface Columns {
  start: number;
  end: number;
}

export type RowColumns = (line: string, row: number) => Columns;

function sameRun(a: SourceRow, b: SourceRow) {
  if (a.column !== b.column || a.width !== b.width || a.offset !== b.offset || a.end !== b.end) return false;
  if (a.line === b.line) return true;
  const left = a.line.origin;
  const right = b.line.origin;
  return (
    a.line.text === b.line.text &&
    left.sourceId === right.sourceId &&
    left.language === right.language &&
    left.sourceLine === right.sourceLine &&
    left.location?.cwd === right.location?.cwd &&
    left.location?.path === right.location?.path &&
    left.location?.line === right.location?.line
  );
}

function offsetAt(line: string, run: SourceRow, column: number) {
  if (column === run.column) return run.offset;
  if (column === run.column + run.width) return run.end;
  return run.offset + stripTerminalSequences(sliceByColumn(line, run.column, column - run.column, true)).length;
}

export class SelectionLayout {
  private readonly rows: SelectionRows;

  constructor(
    document: Component,
    readonly lines: readonly string[],
    readonly first = 0,
    readonly last = lines.length - 1,
  ) {
    this.rows = collectRows(document, 0, first, last);
  }

  /** Pi can reuse the same display strings for different files or for tabs replaced by spaces. */
  changed(next: SelectionLayout): boolean {
    for (let row = Math.max(this.first, next.first); row <= Math.min(this.last, next.last); row++) {
      const a = this.rows.get(row);
      const b = next.rows.get(row);
      if (a && b) {
        if (a.length !== b.length || !a.every((run, i) => sameRun(run, b[i]!))) return true;
      } else if (
        a ||
        b ||
        (this.lines[row] !== next.lines[row] &&
          stripTerminalSequences(this.lines[row] ?? "") !== stripTerminalSequences(next.lines[row] ?? ""))
      )
        return true;
    }
    return false;
  }

  runs(row: number, fallback = true) {
    const line = this.lines[row];
    return this.rows.get(row) ?? (fallback && line && !isImageLine(line) ? visibleRuns(line) : []);
  }

  ranges(row: number, columns: RowColumns) {
    const line = this.lines[row];
    const ranges: (Columns & { run: SourceRow })[] = [];
    if (!line || isImageLine(line)) return ranges;
    const bounds = columns(line, row);
    for (const run of this.runs(row)) {
      const start = Math.max(bounds.start, run.column);
      const end = Math.min(bounds.end, run.column + run.width);
      if (start < end) ranges.push({ start, end, run });
    }
    return ranges;
  }

  extract(
    first: number,
    last: number,
    columns: RowColumns,
    onPart?: (row: number, line: SourceLine, part: SelectionPart) => void,
  ): SelectionSnapshot | undefined {
    const parts: SelectionPart[] = [];
    let pending: { row: number; line: SourceLine; start: number; end: number; before: string } | undefined;
    let selectedIndent: SourceLine | undefined;
    let paragraphBreak = false;
    let previousRow = -1;
    let previousEnd = 0;
    const flush = () => {
      if (!pending) return;
      const { line, start, end, before } = pending;
      const part = { ...line.origin, text: sourceSlice(line, start, end), start, end, before };
      parts.push(part);
      onPart?.(pending.row, line, part);
      pending = undefined;
    };
    for (let row = first; row <= last; row++) {
      const line = this.lines[row] ?? "";
      const runs = this.rows.get(row);
      const ranges = this.ranges(row, columns);
      if (!ranges.length) {
        if (runs?.length === 0) continue;
        const blank = runs?.length === 1 ? runs[0] : undefined;
        if (blank?.width === 0 && blank.line.contentEnd > 0) {
          // An indent trimmed by Pi belongs to the following text only when the drag crossed its start.
          if (!blank.offset && columns(line, row).start <= blank.column) selectedIndent = blank.line;
          continue;
        }
        if (row <= first || row >= last) continue;
        flush();
        if (!runs) paragraphBreak = parts.length > 0;
        else if (blank?.line.contentEnd === 0) {
          parts.push({
            ...blank.line.origin,
            text: blank.line.text,
            start: 0,
            end: blank.line.expanded.length,
            before: parts.length ? "\n" : "",
          });
          onPart?.(row, blank.line, parts.at(-1)!);
        }
        continue;
      }
      for (const { run, start, end } of ranges) {
        const from = offsetAt(line, run, start);
        // Join only soft wraps. A clipped or unselected interval must never reappear in the copy.
        if (
          pending &&
          previousRow !== row &&
          pending.line === run.line &&
          from >= pending.end &&
          !run.line.expanded.slice(pending.end, from).trim()
        ) {
          pending.end = offsetAt(line, run, end);
        } else {
          flush();
          const before = !parts.length
            ? ""
            : paragraphBreak
              ? "\n\n"
              : previousRow !== row
                ? "\n"
                : previousEnd === start
                  ? ""
                  : " ";
          pending = {
            row,
            line: run.line,
            start: selectedIndent === run.line ? 0 : from,
            end: offsetAt(line, run, end),
            before,
          };
        }
        paragraphBreak = false;
        previousRow = row;
        previousEnd = end;
      }
    }
    flush();
    if (!parts.some((part) => part.text)) return;
    return { text: parts.map((part) => part.before + part.text).join(""), parts };
  }
}
