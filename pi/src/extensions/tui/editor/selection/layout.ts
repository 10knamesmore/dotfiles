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
  if (a.cell?.column !== b.cell?.column) {
    return false;
  }
  if (a.column !== b.column || a.width !== b.width || a.offset !== b.offset || a.end !== b.end) {
    return false;
  }
  if (a.line === b.line) {
    return true;
  }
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
  if (column === run.column) {
    return run.offset;
  }
  if (column === run.column + run.width) {
    return run.end;
  }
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
        if (a.length !== b.length || !a.every((run, i) => sameRun(run, b[i]!))) {
          return true;
        }
      } else if (
        a ||
        b ||
        (this.lines[row] !== next.lines[row] &&
          stripTerminalSequences(this.lines[row] ?? "") !== stripTerminalSequences(next.lines[row] ?? ""))
      ) {
        return true;
      }
    }
    return false;
  }

  runs(row: number, fallback = true) {
    const line = this.lines[row];
    return this.rows.get(row) ?? (fallback && line && !isImageLine(line) ? visibleRuns(line) : []);
  }

  ranges(row: number, columns: RowColumns, includeEmptyCells = false) {
    const line = this.lines[row];
    const ranges: (Columns & { run: SourceRow; row: number })[] = [];
    if (!line || isImageLine(line)) {
      return ranges;
    }
    const bounds = columns(line, row);
    for (const run of this.runs(row)) {
      const start = Math.max(bounds.start, run.column);
      const end = Math.min(bounds.end, run.column + run.width);
      // A selected empty cell contributes a field separator but never a highlight.
      if (start < end || (includeEmptyCells && run.cell && !run.line.text && start === end && end < bounds.end)) {
        ranges.push({ start, end, run, row });
      }
    }
    return ranges;
  }

  /** Highlight in screen order, but read each selected table cell downwards before moving right. */
  readingOrder(row: number, last: number, columns: RowColumns) {
    const fragments = this.ranges(row, columns, true);
    const group = fragments[0]?.run.cell?.row;
    if (group && fragments.every((f) => f.run.cell?.row === group)) {
      while (row < last) {
        const next = this.rows.get(row + 1);
        if (!next?.length || !next.every((run) => run.cell?.row === group)) {
          break;
        }
        row++;
        for (const range of this.ranges(row, columns, true)) {
          fragments.push(range);
        }
      }
      fragments.sort((a, b) => a.run.cell!.column - b.run.cell!.column);
    }
    return { fragments, lastRow: row };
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
    let previousCell: SourceRow["cell"];
    const flush = () => {
      if (!pending) {
        return;
      }
      const { line, start, end, before } = pending;
      const part = { ...line.origin, text: sourceSlice(line, start, end), start, end, before };
      parts.push(part);
      onPart?.(pending.row, line, part);
      pending = undefined;
    };
    for (let row = first; row <= last; row++) {
      const line = this.lines[row] ?? "";
      const runs = this.rows.get(row);
      const { fragments, lastRow } = this.readingOrder(row, last, columns);
      if (!fragments.length) {
        if (runs?.length === 0) {
          continue;
        }
        const blank = runs?.length === 1 ? runs[0] : undefined;
        if (blank?.width === 0 && blank.line.contentEnd > 0) {
          // An indent trimmed by Pi belongs to the following text only when the drag crossed its start.
          if (!blank.offset && columns(line, row).start <= blank.column) {
            selectedIndent = blank.line;
          }
          continue;
        }
        if (row <= first || row >= last) {
          continue;
        }
        flush();
        if (!runs) {
          paragraphBreak = parts.length > 0;
        } else if (blank?.line.contentEnd === 0) {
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
      row = lastRow;
      for (const { run, start, end, row: y } of fragments) {
        const display = this.lines[y]!;
        const from = offsetAt(display, run, start);
        // Join only soft wraps. A clipped or unselected interval must never reappear in the copy.
        if (
          pending &&
          previousRow !== y &&
          pending.line === run.line &&
          from >= pending.end &&
          !run.line.expanded.slice(pending.end, from).trim()
        ) {
          pending.end = offsetAt(display, run, end);
        } else {
          flush();
          let before: string;
          if (!parts.length) {
            before = "";
          } else if (paragraphBreak) {
            before = "\n\n";
          } else if (
            previousCell &&
            run.cell &&
            previousCell.row === run.cell.row &&
            previousCell.column < run.cell.column
          ) {
            before = "\t".repeat(run.cell.column - previousCell.column);
          } else if (previousRow !== y) {
            before = "\n";
          } else if (previousEnd === start) {
            before = "";
          } else {
            before = " ";
          }
          pending = {
            row: y,
            line: run.line,
            start: selectedIndent === run.line ? 0 : from,
            end: offsetAt(display, run, end),
            before,
          };
        }
        paragraphBreak = false;
        previousCell = run.cell;
        previousRow = y;
        previousEnd = end;
      }
    }
    flush();
    if (!parts.some((part) => part.text)) {
      return;
    }
    return { text: parts.map((part) => part.before + part.text).join(""), parts };
  }
}
