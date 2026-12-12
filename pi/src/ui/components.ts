import { highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  hyperlink,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
} from "@earendil-works/pi-tui";
import { ACTION_STYLES, COPIED_LABEL, COPY_LABEL } from "./action-feedback.ts";
import type { Action, ActionScope, FileLocation } from "./actions.ts";
import { dispatchMouseEvent } from "@earendil-works/pi-tui/dist/tui.js";
import {
  collectRows,
  expandedTab,
  sourceLine,
  sourceRow,
  visibleRuns,
  type Origin,
  type Selectable,
  type SelectionRows,
  type SourceFile,
  type SourceRow,
} from "./selection.ts";

export type { SourceFile };
export { Table } from "./table.ts";

type Child = Component | null | undefined | false;
type Children = Child | readonly Child[];

function items(children: Children): Component[] {
  return (Array.isArray(children) ? children : [children]).filter(Boolean);
}

export function Stack({ children }: { children: Children }): Selectable {
  const stack = new Container();
  for (const child of items(children)) stack.addChild(child);
  // A compiled TSX extension may load its own pi-tui. Traverse the container where it
  // was created so an editor from a different module instance only needs Selectable.
  return {
    render: (width) => stack.render(width),
    selectionRows: (first, last) => collectRows(stack, 0, first, last),
    handleMouse: (event) => stack.handleMouse(event),
    invalidate: () => stack.invalidate(),
  };
}

export function Spacer(): Selectable {
  const lines = [""];
  const rows = new Map([[0, []]]);
  return { render: () => lines, selectionRows: () => rows, invalidate() {} };
}

/** The Read tool also uses this prefix when numbering the text stored in a session. */
export function lineNumberGutter(firstLine: number, lineCount: number) {
  const digits = String(firstLine + lineCount - 1).length;
  const divider = " │ ";
  return {
    width: digits + divider.length,
    prefix: (index?: number) => (index === undefined ? "" : String(firstLine + index)).padStart(digits) + divider,
  };
}

interface SourceProps {
  text: string;
  theme: Theme;
  language?: string;
  file?: SourceFile;
  sourceId?: string;
  /** One-based number of the first source line. Omit to hide the gutter. */
  firstLine?: number;
}

export function Source({ text, theme, language, file, firstLine, sourceId }: SourceProps): Selectable {
  const source = text
    .replace(/\r/g, "")
    .split("\n")
    .map((raw, index) =>
      sourceLine(raw, {
        sourceId,
        language,
        sourceLine: index + 1,
        location: file && { ...file, line: (firstLine ?? 1) + index },
      }),
    );
  const gutter = firstLine === undefined ? undefined : lineNumberGutter(firstLine, source.length);
  let highlighted: string[] | undefined;
  let cached: { width: number; lines: string[]; rows: Map<number, SourceRow[]> } | undefined;

  return {
    selectionRows: () => cached?.rows ?? new Map(),
    render(width) {
      if (cached?.width === width) return cached.lines;
      highlighted ??= language
        ? highlightCode(source.map((line) => line.expanded).join("\n"), language)
        : source.map((line) => theme.fg("toolOutput", line.expanded));
      const numbers = gutter && width - gutter.width >= 2 ? gutter : undefined;
      const column = numbers?.width ?? 0;
      const available = width - column;
      const continuation = numbers ? theme.fg("dim", numbers.prefix()) : "";
      const lines: string[] = [];
      const rows = new Map<number, SourceRow[]>();
      for (const [index, line] of source.entries()) {
        const styled = highlighted[index]!;
        const wrapped = available < 2 ? [truncateToWidth(styled, available, "…")] : wrapTextWithAnsi(styled, available);
        let prefix = numbers ? theme.fg("dim", numbers.prefix(index)) : "";
        let offset = 0;
        for (const segment of wrapped) {
          const run = sourceRow(line, offset, segment, column);
          rows.set(lines.length, [run]);
          lines.push(prefix + segment);
          prefix = continuation;
          offset = run.end;
        }
      }
      cached = { width, lines, rows };
      return lines;
    },
    invalidate() {
      highlighted = undefined;
      cached = undefined;
    },
  };
}

interface TextProps extends Origin {
  children: string;
  selectable?: boolean;
  /** Decorations wrap with the text but have no source offsets. */
  prefix?: string;
  suffix?: string;
}

/** Styled terminal text. Source locations follow explicit newlines, never soft breaks. */
export function Text({ children, selectable = true, prefix = "", suffix = "", ...origin }: TextProps): Selectable {
  const lines = children
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((styled, i, all) => {
      const left = i === 0 ? prefix : "";
      const right = i === all.length - 1 ? suffix : "";
      const line = sourceLine(styled, {
        ...origin,
        sourceLine: (origin.sourceLine ?? 1) + i,
        location: origin.location?.line ? { ...origin.location, line: origin.location.line + i } : origin.location,
      });
      const display = (left + styled + right).replaceAll("\t", expandedTab);
      const start = stripTerminalSequences(left).replaceAll("\t", expandedTab).length;
      return { styled: display, line, layout: left || right ? sourceLine(display) : line, start };
    });
  let cache: { width: number; lines: string[]; rows: Map<number, SourceRow[]> } | undefined;
  return {
    selectionRows: () => cache?.rows ?? new Map(),
    render(width) {
      if (cache?.width === width) return cache.lines;
      const output: string[] = [];
      const rows = new Map<number, SourceRow[]>();
      for (const { styled, line, layout, start } of lines) {
        let offset = 0;
        for (const segment of width < 2 ? [truncateToWidth(styled, width, "…")] : wrapTextWithAnsi(styled, width)) {
          const run = sourceRow(layout, offset, segment, 0);
          const lo = Math.max(start, run.offset);
          const hi = Math.min(start + line.expanded.length, run.end);
          let parts: SourceRow[] = [];
          if (selectable && layout === line) parts = [run];
          else if (selectable && run.line === layout && lo < hi) {
            parts = [
              {
                line,
                offset: lo - start,
                end: hi - start,
                column: visibleWidth(layout.expanded.slice(run.offset, lo)),
                width: visibleWidth(layout.expanded.slice(lo, hi)),
              },
            ];
          }
          rows.set(output.length, parts);
          output.push(segment);
          offset = run.end;
        }
      }
      cache = { width, lines: output, rows };
      return output;
    },
    invalidate() {
      cache = undefined;
    },
  };
}

interface ButtonProps {
  children: string;
  scope?: ActionScope;
  action: Action;
}

export function Button({ children, action, scope }: ButtonProps): Selectable {
  const binding = scope?.bind(action);
  const rows = new Map([[0, []]]);
  const labels = {
    idle: COPY_LABEL,
    active: COPY_LABEL,
    pending: "-[wait]-",
    success: COPIED_LABEL,
    error: "-[fail]-",
  };
  let size = 0;
  return {
    render(width) {
      const url = binding?.link();
      const state = binding?.appearance ?? "idle";
      const label = truncateToWidth(
        action.kind === "copy" && children === COPY_LABEL ? labels[state] : children,
        width,
        "",
      );
      size = visibleWidth(label);
      const text = scope ? scope.host.theme.style(label, ACTION_STYLES[state]) : label;
      return [url ? hyperlink(text, url) : text];
    },
    selectionRows: () => rows,
    handleMouse: (event) =>
      event.x >= 0 && event.x < size && event.y === 0 ? binding?.mouse(event, false) : undefined,
    invalidate() {},
  };
}

export function CopyButton({ scope, text }: { scope?: ActionScope; text: string }): Selectable {
  return Button({ scope, children: COPY_LABEL, action: { kind: "copy", text } });
}

export function FileLink({
  scope,
  location,
  children,
}: {
  scope?: ActionScope;
  location: FileLocation;
  children: string;
}): Selectable {
  const binding = scope?.bind({ kind: "open", location });
  const text = Text({ children, location, sourceId: scope?.id });
  return {
    render(width) {
      const url = binding?.link();
      return text.render(width).map((line) => {
        const styled = scope ? scope.host.theme.style(line, ACTION_STYLES[binding!.appearance]) : line;
        return url ? hyperlink(styled, url) : styled;
      });
    },
    selectionRows: text.selectionRows,
    handleMouse(event) {
      const hit = text
        .selectionRows()
        .get(event.y)
        ?.some(({ column, width }) => event.x >= column && event.x < column + width);
      return hit ? binding?.mouse(event, true) : undefined;
    },
    invalidate: text.invalidate,
  };
}

interface FrameProps {
  theme: Theme;
  title?: string;
  button?: Component;
  children: Component;
}

/** The frame owns all insets. The body and button receive local coordinates. */
export function Frame({ children, theme, title, button }: FrameProps): Selectable {
  let rows = new Map<number, readonly SourceRow[]>();
  let inset = 0;
  let inner = 0;
  let buttonWidth = 0;
  let buttonX = 0;
  let cached:
    { width: number; label: string; body: readonly string[]; local: SelectionRows; display: string[] } | undefined;
  const border = (s: string) => theme.fg("mdCodeBlockBorder", s);
  return {
    render(width) {
      inset = width >= 6 ? 2 : width >= 4 ? 1 : 0;
      inner = Math.max(1, width - 2 * inset);
      const room = Math.max(0, width - 2);
      const label = room && button ? (button.render(room)[0] ?? "") : "";
      const body = children.render(inner);
      const local = collectRows(children);
      if (cached?.width === width && cached.body === body && cached.local === local && cached.label === label)
        return cached.display;
      buttonWidth = visibleWidth(label);
      buttonX = width - 1 - buttonWidth;
      const heading = truncateToWidth(title ? `─ ${title} ` : "─", room - buttonWidth, "");
      const fill = "─".repeat(room - buttonWidth - visibleWidth(heading));
      const display = [width < 2 ? border("─") : border(`╭${heading}${fill}`) + label + border("╮")];
      rows = new Map([[0, []]]);
      const left = border(inset === 2 ? "│ " : inset === 1 ? "│" : "");
      const right = border(inset === 2 ? " │" : inset === 1 ? "│" : "");
      body.forEach((line, i) => {
        const runs = local.get(i) ?? visibleRuns(line);
        rows.set(
          i + 1,
          runs.map((run) => ({ ...run, column: inset + run.column })),
        );
        display.push(left + line + " ".repeat(Math.max(0, inner - visibleWidth(line))) + right);
      });
      rows.set(display.length, []);
      display.push(border(width < 2 ? "─" : `╰${"─".repeat(room)}╯`));
      cached = { width, label, body, local, display };
      return display;
    },
    selectionRows: () => rows,
    handleMouse(event) {
      if (event.y === 0 && button && event.x >= buttonX && event.x < buttonX + buttonWidth)
        return dispatchMouseEvent(button, { ...event, x: event.x - buttonX, width: buttonWidth, height: 1 });
      if (event.y > 0 && event.y < rows.size - 1 && event.x >= inset && event.x < inset + inner)
        return dispatchMouseEvent(children, {
          ...event,
          x: event.x - inset,
          y: event.y - 1,
          width: inner,
          height: rows.size - 2,
        });
      return undefined;
    },
    invalidate() {
      cached = undefined;
      button?.invalidate();
      children.invalidate();
    },
  };
}

/** Pack children in order. A child that cannot fit starts a new row without splitting its mouse target. */
export function Row({ children }: { children: Children }): Selectable {
  const content = items(children);
  let positions: { child: Component; x: number; y: number; width: number; height: number }[] = [];
  let rows = new Map<number, SourceRow[]>();
  return {
    selectionRows: () => rows,
    render(width) {
      positions = [];
      rows = new Map();
      const lines: string[] = [];
      let x = 0;
      for (const child of content) {
        const part = child.render(width);
        if (!part.length) continue;
        const w = part.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
        if (part.length > 1 || x + w > width) x = 0;
        const y = lines.length - (x ? 1 : 0);
        positions.push({ child, x, y, width: w, height: part.length });
        const local = collectRows(child);
        part.forEach((line, i) => {
          const dest = y + i;
          const runs = rows.get(dest) ?? [];
          for (const run of local.get(i) ?? visibleRuns(line)) runs.push({ ...run, column: x + run.column });
          rows.set(dest, runs);
          lines[dest] = (lines[dest] ?? "") + line;
        });
        x = part.length === 1 ? x + w : 0;
      }
      return lines;
    },
    handleMouse(event) {
      for (const { child, x, y, width, height } of positions) {
        if (event.x >= x && event.x < x + width && event.y >= y && event.y < y + height)
          return dispatchMouseEvent(child, { ...event, x: event.x - x, y: event.y - y, width, height });
      }
      return undefined;
    },
    invalidate() {
      for (const child of content) child.invalidate();
    },
  };
}
