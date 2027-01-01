import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { getGraphemeSegmenter } from "@earendil-works/pi-tui/dist/utils.js";
import { expandedTab, sourceLine, sourceRow, type Selectable, type SourceRow } from "./selection.ts";

interface TableProps {
  /** Rectangular rows of styled text, including the header. */
  rows: readonly (readonly string[])[];
  sourceId?: string;
  header?: (text: string) => string;
  centered?: boolean;
}

function allocate(min: number[], ideal: number[], available: number) {
  const extra = available - min.reduce((a, b) => a + b, 0);
  const room = ideal.map((n, i) => n - min[i]!);
  const total = room.reduce((a, b) => a + b, 0);
  if (total <= extra) {
    return ideal;
  }
  const widths = min.map((n, i) => n + Math.floor((extra * room[i]!) / total));
  let remaining = available - widths.reduce((a, b) => a + b, 0);
  for (let i = 0; remaining && i < widths.length; i++) {
    if (widths[i]! >= ideal[i]!) {
      continue;
    }
    widths[i]!++;
    remaining--;
  }
  return widths;
}

/** Cell wrapping, alignment, borders and source columns are computed together. */
export function Table({ rows, sourceId, header, centered = true }: TableProps): Selectable {
  const count = rows[0]?.length ?? 0;
  const minimum = Array<number>(count).fill(1);
  const words = minimum.slice();
  const natural = minimum.slice();
  const cells = rows.map((row, y) => {
    const group = {};
    return row.map((value, x) => {
      const styled = value.replaceAll("\t", expandedTab);
      const line = sourceLine(value, { sourceId, sourceLine: y * count + x + 1 });
      const width = visibleWidth(line.expanded);
      if (minimum[x] === 1 && /[^\x00-\x7f]/u.test(line.expanded)) {
        for (const { segment } of getGraphemeSegmenter().segment(line.expanded)) {
          if (visibleWidth(segment) < 2) {
            continue;
          }
          minimum[x] = 2;
          break;
        }
      }
      natural[x] = Math.max(natural[x]!, width);
      for (const word of line.expanded.split(/\s+/u)) {
        words[x] = Math.max(minimum[x]!, words[x]!, Math.min(30, visibleWidth(word)));
      }
      return { styled, line, cell: { row: group, column: x } };
    });
  });
  let cache: { width: number; lines: string[]; runs: Map<number, SourceRow[]> } | undefined;
  return {
    selectionRows: () => cache?.runs ?? new Map(),
    render(width) {
      if (cache?.width === width) {
        return cache.lines;
      }
      if (!count) {
        return [];
      }
      const available = width - 3 * count - 1;
      const stacked = available < minimum.reduce((a, b) => a + b, 0);
      let widths: number[];
      if (stacked) {
        widths = minimum.map(() => width);
      } else if (available < words.reduce((a, b) => a + b, 0)) {
        widths = allocate(minimum, words, available);
      } else {
        widths = allocate(words, natural, available);
      }
      const inner = widths.reduce((a, b) => a + b, 0) + 3 * count + 1;
      const margin = centered && !stacked ? " ".repeat(Math.floor((width - inner) / 2)) : "";
      const lines: string[] = [];
      const runs = new Map<number, SourceRow[]>();
      const add = (line: string, parts: SourceRow[]) => {
        runs.set(lines.length, parts);
        lines.push(line);
      };
      const border = (left: string, mid: string, right: string) => {
        if (!stacked) {
          add(margin + left + widths.map((n) => "─".repeat(n + 2)).join(mid) + right, []);
        }
      };
      border("╭", "┬", "╮");
      for (const [y, row] of cells.entries()) {
        if (y) {
          border("├", "┼", "┤");
        }
        const wrapped = row.map(({ styled, line, cell }, x) => {
          let offset = 0;
          const segments = width < 2 ? [truncateToWidth(styled, width, "…")] : wrapTextWithAnsi(styled, widths[x]!);
          return segments.map((text, i, all) => {
            const part = sourceRow(line, offset, text, 0);
            offset = part.end;
            const reset = i < all.length - 1 ? "\x1b[22;23;24;25;27;28;29;39m" : "";
            return { text: text + reset, run: { ...part, cell } };
          });
        });
        if (stacked) {
          for (const cell of wrapped) {
            for (const { text, run } of cell) {
              add(y === 0 && header ? header(text) : text, [run]);
            }
          }
          continue;
        }
        const height = Math.max(...wrapped.map((parts) => parts.length));
        for (let i = 0; i < height; i++) {
          let column = margin.length + 2;
          const parts: SourceRow[] = [];
          const rendered = wrapped.map((cell, x) => {
            const fragment = cell[i];
            const text = fragment?.text ?? "";
            const padding = Math.max(0, widths[x]! - visibleWidth(text));
            const left = centered ? Math.floor(padding / 2) : 0;
            if (fragment && (fragment.run.width || !fragment.run.line.text)) {
              parts.push({ ...fragment.run, column: column + left });
            }
            column += widths[x]! + 3;
            const padded = " ".repeat(left) + text + " ".repeat(padding - left);
            return y === 0 && header ? header(padded) : padded;
          });
          add(`${margin}│ ${rendered.join(" │ ")} │`, parts);
        }
      }
      border("╰", "┴", "╯");
      cache = { width, lines, runs };
      return lines;
    },
    invalidate() {
      cache = undefined;
    },
  };
}
