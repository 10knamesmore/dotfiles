import {
  Box,
  Container,
  MouseRegion,
  replaceControlCharacters,
  stripTerminalSequences,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import type { ChildLines } from "@earendil-works/pi-tui/dist/tui.js";

export const expandedTab = "   ";

export interface SourceFile {
  cwd: string;
  path: string;
}

export interface FileLocation extends SourceFile {
  line?: number;
}

export interface Origin {
  sourceId?: string;
  location?: FileLocation;
  language?: string;
  /** One-based line within the source, independent of its file offset. */
  sourceLine?: number;
}

export interface SelectionPart extends Origin {
  text: string;
  /** Separator preceding this fragment in the clipboard text. */
  before: string;
  /** Half-open UTF-16 range within the tab-expanded logical line. */
  start: number;
  end: number;
}

export interface SelectionSnapshot {
  text: string;
  parts: readonly SelectionPart[];
}

export interface SourceLine {
  text: string;
  expanded: string;
  contentEnd: number;
  origin: Origin;
}

/** Soft wraps share one line. Offsets are a half-open UTF-16 range after tab expansion. */
export interface SourceRow {
  column: number;
  width: number;
  line: SourceLine;
  offset: number;
  end: number;
  /** Wrapped cells share a logical table row. Only selected fragments participate in reading order. */
  cell?: { row: object; column: number };
}

/** Ordered, disjoint runs per local row. An empty list is decoration; absent rows use visible text. */
export type SelectionRows = ReadonlyMap<number, readonly SourceRow[]>;

export interface Selectable extends Component {
  selectionRows(first?: number, last?: number): SelectionRows;
}

export function sourceLine(raw: string, origin: Origin = {}): SourceLine {
  const text = stripTerminalSequences(raw).split("\t").map(replaceControlCharacters).join("\t");
  const expanded = text.replaceAll("\t", expandedTab);
  return { text, expanded, contentEnd: expanded.trimEnd().length, origin };
}

export function childHeight(layout: ChildLines, index: number): number {
  const entry = layout.entries[index]!;
  return entry.kind === "lines" ? entry.lines.length : entry.childLines.height;
}

/** Follow Pi's last mouse layout. Never call render() to look up a selection. */
export function collectRows(component: Component, x = 0, first = 0, last = Infinity): SelectionRows {
  const rows = new Map<number, readonly SourceRow[]>();
  const visit = (component: Component, x: number, y: number): void => {
    const provider = component as Partial<Selectable>;
    if (provider.selectionRows) {
      const local = provider.selectionRows(Math.max(0, first - y), last - y);
      const add = (row: number, runs: readonly SourceRow[]) => {
        if (y + row >= first && y + row <= last) {
          rows.set(y + row, x ? runs.map((run) => ({ ...run, column: x + run.column })) : runs);
        }
      };
      if (last - first < local.size) {
        for (let row = Math.max(0, first - y); row <= last - y; row++) {
          const runs = local.get(row);
          if (runs) {
            add(row, runs);
          }
        }
      } else {
        for (const [row, runs] of local) {
          add(row, runs);
        }
      }
      return;
    }
    if (component instanceof MouseRegion) {
      return visit(component["child"], x, y);
    }
    let layout: ChildLines | undefined;
    if (component instanceof Box) {
      layout = component["childLines"];
      x += component["paddingX"];
      y += component["paddingY"];
    } else if (component instanceof Container) {
      layout = component["childLines"];
    }
    if (layout) {
      for (const [i, child] of layout.children.entries()) {
        const height = childHeight(layout, i);
        if (y > last) {
          break;
        }
        if (height && y + height > first) {
          visit(child, x, y);
        }
        y += height;
      }
    }
  };
  if (!x && !first && last === Infinity && "selectionRows" in component) {
    return (component as Selectable).selectionRows();
  }
  visit(component, x, 0);
  return rows;
}

export function visibleRuns(line: string): SourceRow[] {
  const plain = stripTerminalSequences(line);
  const text = plain.trim();
  if (!text) {
    return [];
  }
  const column = visibleWidth(plain.slice(0, plain.length - plain.trimStart().length));
  return [sourceRow(sourceLine(text), 0, text, column)];
}

/** Map a wrapped segment before adding its gutter. Markdown may already have padded it to width. */
export function sourceRow(line: SourceLine, offset: number, segment: string, column: number): SourceRow {
  const cells = stripTerminalSequences(segment);
  const content = cells.trimEnd();
  // Only whitespace lost at a wrap may separate two pieces of the same line.
  if (!line.expanded.startsWith(content, offset)) {
    while (line.expanded[offset] === " ") {
      offset++;
    }
  }
  if (!line.expanded.startsWith(content, offset)) {
    line = sourceLine(content);
    offset = 0;
  }
  const complete = offset + content.length >= line.contentEnd;
  const length = complete ? Math.min(cells.length, line.expanded.length - offset) : content.length;
  return { column, width: visibleWidth(cells.slice(0, length)), line, offset, end: offset + length };
}

/** Restore fully selected tabs; a selection ending inside a tab keeps just the selected spaces. */
export function sourceSlice(line: SourceLine, start: number, end: number): string {
  if (start === 0 && end === line.expanded.length) {
    return line.text;
  }
  if (line.text === line.expanded) {
    return line.text.slice(start, end);
  }
  let result = "";
  let offset = 0;
  for (const part of line.text.split(/(\t)/)) {
    const expanded = part === "\t" ? expandedTab : part;
    const next = offset + expanded.length;
    if (offset >= end) {
      break;
    }
    if (next > start) {
      result += start <= offset && next <= end ? part : expanded.slice(Math.max(0, start - offset), end - offset);
    }
    offset = next;
  }
  return result;
}
