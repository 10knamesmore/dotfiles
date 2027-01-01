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
import { cursorAction } from "./code-block-pointer.ts";
import { highlightInput, type InputLanguage } from "./input-highlight.ts";
import { fitPath } from "./status-format.ts";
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
  for (const child of items(children)) {
    stack.addChild(child);
  }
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
  return {
    width: digits + 3,
    prefix: (index?: number, error = false) =>
      (index === undefined ? "" : String(firstLine + index)).padStart(digits) + (error ? " ┃ " : " │ "),
  };
}

type SourceProps = {
  text: string;
  theme: Theme;
  /** Parse the complete input even when the preview ends inside a multiline string. */
  maxLines?: number;
  file?: SourceFile;
  sourceId?: string;
  /** One-based number of the first source line. Omit to hide the gutter. */
  firstLine?: number;
  /** Original file line for each logical row of a discontinuous excerpt. */
  lineNumbers?: readonly number[];
  /** A terminal prompt on the first row, excluded from selection. */
  prompt?: string;
  /** One-based source line reported by the interpreter. */
  errorLine?: number;
  scope?: ActionScope;
} & ({ language?: string; input?: never } | { input: InputLanguage; language?: never });

export function Source({
  text,
  theme,
  language,
  input,
  maxLines,
  file,
  firstLine,
  lineNumbers,
  sourceId,
  prompt,
  errorLine,
  scope,
}: SourceProps): Selectable {
  const numberAt = (index: number) => lineNumbers?.[index] ?? (firstLine ?? 1) + index;
  const all = text
    .replace(/\r/g, "")
    .split("\n")
    .map((raw, index) =>
      sourceLine(raw, {
        sourceId,
        language: input ?? language,
        sourceLine: (file ? 1 : (firstLine ?? 1)) + index,
        location: file && { ...file, line: numberAt(index) },
      }),
    );
  const source = maxLines === undefined ? all : all.slice(0, maxLines);
  function highlight() {
    if (!input && !language) {
      return source.map((line) => theme.fg("toolOutput", line.expanded));
    }
    const code = all.map((line) => line.expanded).join("\n");
    return input ? highlightInput(code, input, theme, source.length) : highlightCode(code, language);
  }
  const gutter = firstLine === undefined && !lineNumbers ? undefined : lineNumberGutter(1, numberAt(source.length - 1));
  const links =
    file && scope && gutter
      ? source.map(({ origin }) => scope.bind({ kind: "open", location: origin.location! }))
      : undefined;
  const hits = new Map<number, number>();
  let active = -1;
  let mode: string | undefined;
  let highlighted: string[] | undefined;
  let cached: { width: number; lines: string[]; rows: Map<number, SourceRow[]> } | undefined;

  return {
    selectionRows: () => cached?.rows ?? new Map(),
    render(width) {
      const urls = links?.map((binding) => binding.link());
      const hovered = links?.findIndex((binding) => binding.appearance === "active") ?? -1;
      const currentMode = scope?.host.pointer.tui?.mode;
      if (cached?.width === width && hovered === active && mode === currentMode) {
        return cached.lines;
      }
      active = hovered;
      mode = currentMode;
      highlighted ??= highlight();
      const numbers = gutter && width - gutter.width >= 2 ? gutter : undefined;
      const prefixWidth = prompt ? visibleWidth(prompt) : 0;
      const column = numbers?.width ?? (width - prefixWidth >= 2 ? prefixWidth : 0);
      const available = width - column;
      const continuation = numbers ? theme.fg("dim", numbers.prefix()) : " ".repeat(column);
      const lines: string[] = [];
      const rows = new Map<number, SourceRow[]>();
      hits.clear();
      for (const [index, line] of source.entries()) {
        const number = numberAt(index);
        const omitted = index > 0 ? number - numberAt(index - 1) - 1 : 0;
        if (omitted > 0) {
          rows.set(lines.length, []);
          const gap = `… ${omitted} ${omitted === 1 ? "line" : "lines"} omitted …`;
          lines.push(theme.fg("dim", truncateToWidth(gap, width)));
        }
        const error = number === errorLine;
        const styled = highlighted[index]!;
        const wrapped = available < 2 ? [truncateToWidth(styled, available, "…")] : wrapTextWithAnsi(styled, available);
        const nextPrefix = error && numbers ? theme.fg("error", numbers.prefix(undefined, true)) : continuation;
        let prefix: string;
        if (numbers) {
          prefix = theme.fg(error ? "error" : "dim", numbers.prefix(number - 1, error));
        } else if (index === 0 && column) {
          prefix = prompt!;
        } else {
          prefix = continuation;
        }
        if (numbers && links) {
          hits.set(lines.length, index);
          if (links[index]?.appearance === "active") {
            prefix = theme.fg("accent", numbers.prefix(number - 1));
          }
          if (urls?.[index]) {
            prefix = hyperlink(prefix, urls[index]!);
          }
        }
        let offset = 0;
        for (const segment of wrapped) {
          const run = sourceRow(line, offset, segment, column);
          rows.set(lines.length, [run]);
          lines.push(prefix + segment);
          prefix = nextPrefix;
          offset = run.end;
        }
      }
      cached = { width, lines, rows };
      return lines;
    },
    handleMouse(event) {
      if (links && cursorAction(event)) {
        const line = cached?.rows.get(event.y)?.[0]?.line.origin.sourceLine;
        return line === undefined ? undefined : links[line - 1]?.mouse(event, true);
      }
      const index = hits.get(event.y);
      if (index !== undefined && gutter && event.x >= 0 && event.x < gutter.width - 2) {
        return links?.[index]?.mouse(event, true);
      }
      return;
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
      if (cache?.width === width) {
        return cache.lines;
      }
      const output: string[] = [];
      const rows = new Map<number, SourceRow[]>();
      for (const { styled, line, layout, start } of lines) {
        let offset = 0;
        for (const segment of width < 2 ? [truncateToWidth(styled, width, "…")] : wrapTextWithAnsi(styled, width)) {
          const run = sourceRow(layout, offset, segment, 0);
          const lo = Math.max(start, run.offset);
          const hi = Math.min(start + line.expanded.length, run.end);
          let parts: SourceRow[] = [];
          if (selectable && layout === line) {
            parts = [run];
          } else if (selectable && run.line === layout && lo < hi) {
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
      let content = children;
      if (action.kind === "open") {
        content = fitPath(children, width);
      } else if (action.kind === "copy" && children === COPY_LABEL) {
        content = labels[state];
      }
      const label = truncateToWidth(content, width, "");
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
  title?: string | Component;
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
  let titleWidth = 0;
  let cached: { width: number; body: readonly string[]; local: SelectionRows; display: string[] } | undefined;
  const border = (s: string) => theme.fg("mdCodeBlockBorder", s);
  return {
    render(width) {
      if (width >= 6) {
        inset = 2;
      } else if (width >= 4) {
        inset = 1;
      } else {
        inset = 0;
      }
      inner = Math.max(1, width - 2 * inset);
      const room = Math.max(0, width - 2);
      const label = room && button ? (button.render(room)[0] ?? "") : "";
      buttonWidth = visibleWidth(label);
      buttonX = width - 1 - buttonWidth;
      const available = room - buttonWidth;
      let caption: string | undefined;
      if (typeof title === "string") {
        caption = title;
      } else if (available > 3) {
        caption = title?.render(available - 3)[0];
      }
      titleWidth = caption ? visibleWidth(caption) : 0;
      const heading = truncateToWidth(caption ? `─ ${caption} ` : "─", available, "");
      const fill = "─".repeat(available - visibleWidth(heading));
      const header = width < 2 ? border("─") : border(`╭${heading}${fill}`) + label + border("╮");
      const body = children.render(inner);
      const local = collectRows(children);
      if (cached?.width === width && cached.body === body && cached.local === local && cached.display[0] === header) {
        return cached.display;
      }
      const display = [header];
      rows = new Map([[0, []]]);
      const edge = inset ? "│" : "";
      const left = border(edge.padEnd(inset));
      const right = border(edge.padStart(inset));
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
      cached = { width, body, local, display };
      return display;
    },
    selectionRows: () => rows,
    handleMouse(event) {
      if (event.y === 0 && button && event.x >= buttonX && event.x < buttonX + buttonWidth) {
        return dispatchMouseEvent(button, { ...event, x: event.x - buttonX, width: buttonWidth, height: 1 });
      }
      if (event.y === 0 && title && typeof title !== "string" && event.x >= 3 && event.x < 3 + titleWidth) {
        return dispatchMouseEvent(title, { ...event, x: event.x - 3, width: titleWidth, height: 1 });
      }
      if (event.y > 0 && event.y < rows.size - 1 && event.x >= inset && event.x < inset + inner) {
        return dispatchMouseEvent(children, {
          ...event,
          x: event.x - inset,
          y: event.y - 1,
          width: inner,
          height: rows.size - 2,
        });
      }
      return undefined;
    },
    invalidate() {
      cached = undefined;
      button?.invalidate();
      if (typeof title !== "string") {
        title?.invalidate();
      }
      children.invalidate();
    },
  };
}

/** Wrap whole mouse targets. Continuations align after the non-selectable prefix. */
export function Row({ children, prefix = "" }: { children: Children; prefix?: string | (() => string) }): Selectable {
  const content = items(children);
  let positions: { child: Component; x: number; y: number; width: number; height: number }[] = [];
  let rows = new Map<number, SourceRow[]>();
  return {
    selectionRows: () => rows,
    render(width) {
      positions = [];
      rows = new Map();
      const lines: string[] = [];
      const lead = typeof prefix === "function" ? prefix() : prefix;
      const prefixWidth = visibleWidth(lead);
      const inset = width > prefixWidth + 1 ? prefixWidth : 0;
      const parts = !inset && lead ? [Text({ children: lead, selectable: false }), ...content] : content;
      const room = width - inset;
      let x = 0;
      for (const child of parts) {
        const part = child.render(room);
        if (!part.length) {
          continue;
        }
        const w = part.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
        if (part.length > 1 || x + w > room) {
          x = 0;
        }
        const y = lines.length - (x ? 1 : 0);
        positions.push({ child, x: inset + x, y, width: w, height: part.length });
        const local = collectRows(child);
        part.forEach((line, i) => {
          const dest = y + i;
          const runs = rows.get(dest) ?? [];
          for (const run of local.get(i) ?? visibleRuns(line)) {
            runs.push({ ...run, column: inset + x + run.column });
          }
          rows.set(dest, runs);
          lines[dest] = (lines[dest] ?? (inset && !dest ? lead : " ".repeat(inset))) + line;
        });
        x = part.length === 1 ? x + w : 0;
      }
      return lines;
    },
    handleMouse(event) {
      for (const { child, x, y, width, height } of positions) {
        if (event.x >= x && event.x < x + width && event.y >= y && event.y < y + height) {
          return dispatchMouseEvent(child, { ...event, x: event.x - x, y: event.y - y, width, height });
        }
      }
      return undefined;
    },
    invalidate() {
      for (const child of content) {
        child.invalidate();
      }
    },
  };
}
