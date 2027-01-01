import {
  type Markdown,
  type MarkdownTheme,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
  type Component,
  type Token,
  type Tokens,
} from "@earendil-works/pi-tui";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { Table, Text } from "@dotfiles/pi-ui/components";
import { collectRows, type SourceLine, type SourceRow } from "@dotfiles/pi-ui/selection";

// Pi caches top-level blocks by raw Markdown and the following token's type. A list or
// blockquote renders its children recursively, with the prefix already deducted from width.
interface MarkdownLayout {
  paddingX: number;
  paddingY: number;
  theme: MarkdownTheme;
  cachedWidth?: number;
  cachedLines?: readonly string[];
  cachedTokens?: WeakRef<{ tokens: Token[] }>;
  renderBlock(block: { lines: string[] }, token: Token, next: string | undefined, width: number, inner: number): void;
  renderToken(token: Token, width: number, next?: string, style?: unknown): string[];
  renderInlineTokens(tokens: Token[], style?: unknown): string;
}

interface Block {
  next?: string;
  height: number;
  rows: Map<number, SourceRow[]>;
}

interface Heading {
  start: number;
  end: number;
  depth: number;
}

let serial = 0;

// Pi resolves local paths against the session cwd but drops the line from the file URL.
function sourceLink(resolve: NonNullable<MarkdownTheme["resolveLink"]>, href: string) {
  const suffix = /(?:#L([1-9]\d*)(?:[-–]L?\d+)?|:([1-9]\d*)(?::\d+)?)$/u.exec(href);
  if (!suffix) {
    return resolve(href);
  }
  const path = href.slice(0, suffix.index);
  if (/^[\w+.-]+:/u.test(path)) {
    return resolve(href);
  }
  const url = resolve(path.replaceAll("%20", " "));
  return url && `${url}#L${suffix[1] ?? suffix[2]}`;
}

/** Keep Pi's parser, inline styles and block cache. Lay out selectable leaves before Pi
 * adds list markers, quote rails, message margins and background colors. */
export function markdownLayout(markdown: Markdown, centered: boolean, id = `markdown:${++serial}`) {
  const native = markdown as unknown as MarkdownLayout;
  let cache = new Map<string, Block[]>();
  let lines: readonly string[] | undefined;
  let rows = new Map<number, SourceRow[]>();
  const headings: Heading[] = [];
  markdown.invalidate();

  function render(width: number) {
    if (lines && native.cachedLines === lines && native.cachedWidth === width) {
      return lines;
    }
    const { renderBlock, renderToken, theme } = native;
    const updates = new Map<string, Block[]>();
    native.renderBlock = (block, token, next, outer, inner) => {
      const leaves: { text: string; column: number; runs: readonly SourceRow[] }[] = [];
      const layout = (component: Component, available: number) => {
        const display = component.render(available);
        const source = collectRows(component);
        for (const [i, line] of display.entries()) {
          leaves.push({
            text: stripTerminalSequences(line),
            column: native.paddingX + inner - available,
            runs: source.get(i) ?? [],
          });
        }
        return display;
      };
      native.renderToken = (child, available, after, style) => {
        if (child.type === "table") {
          const table = child as Tokens.Table;
          const cells = [table.header, ...table.rows].map((row) =>
            row.map((cell) => native.renderInlineTokens(cell.tokens, style)),
          );
          const output = [...layout(<Table rows={cells} centered={centered} header={native.theme.bold} />, available)];
          if (after && after !== "space") {
            output.push("");
          }
          return output;
        }
        const styled = renderToken.call(native, child, available, after, style);
        if (child.type === "hr") {
          if (styled[0]) {
            leaves.push({
              text: stripTerminalSequences(styled[0]),
              column: native.paddingX + inner - available,
              runs: [],
            });
          }
          return styled;
        }
        if (child.type === "space" && available < inner) {
          // Blank paragraphs in a blockquote still have a visible rail after composition.
          layout(<Text>{""}</Text>, available);
          return styled;
        }
        if (child.type !== "text" && child.type !== "paragraph" && child.type !== "heading") {
          return styled;
        }
        return styled.flatMap((line, i) => {
          if (isImageLine(line) || (!line && available === inner)) {
            return [line];
          }
          if (!i && child.type === "heading" && (child as Tokens.Heading).depth >= 3) {
            const n = (child as Tokens.Heading).depth + 1;
            const prefix = sliceByColumn(line, 0, n, true);
            return layout(
              <Text prefix={prefix}>{sliceByColumn(line, n, visibleWidth(line) - n, true)}</Text>,
              available,
            );
          }
          return layout(<Text>{line}</Text>, available);
        });
      };
      try {
        renderBlock.call(native, block, token, next, outer, inner);
      } finally {
        Reflect.deleteProperty(native, "renderToken");
      }
      const local = new Map<number, SourceRow[]>();
      let y = 0;
      for (const { text, column, runs } of leaves) {
        // Pi can insert blank lines between loose list items. Verify the complete leaf
        // at its layout column before associating a row with source offsets.
        while (y < block.lines.length && !stripTerminalSequences(block.lines[y]!).trim() && text.trim()) {
          y++;
        }
        if (y >= block.lines.length) {
          break;
        }
        if (!text && visibleWidth(stripTerminalSequences(block.lines[y]!).trimEnd()) > column) {
          continue;
        }
        const shown = stripTerminalSequences(sliceByColumn(block.lines[y]!, column, visibleWidth(text), true));
        if (shown === text) {
          local.set(
            y,
            runs.map((run) => ({ ...run, column: run.column + column })),
          );
        }
        y++;
      }
      const entries = updates.get(token.raw) ?? [];
      entries.push({ next, height: block.lines.length, rows: local });
      updates.set(token.raw, entries);
    };
    let display: readonly string[];
    const { resolveLink } = theme;
    if (resolveLink) {
      native.theme = { ...theme, resolveLink: (href) => sourceLink(resolveLink, href) };
    }
    try {
      display = markdown.render(width);
    } finally {
      native.theme = theme;
      Reflect.deleteProperty(native, "renderBlock");
    }
    if (lines === display) {
      return display;
    }
    lines = display;
    rows = new Map();
    headings.length = 0;
    const tokens = native.cachedTokens?.deref()?.tokens ?? [];
    const used = new Map<string, Block[]>();
    let y = native.paddingY;
    for (const [index, token] of tokens.entries()) {
      const next = tokens[index + 1]?.type;
      const block =
        updates.get(token.raw)?.find((b) => b.next === next) ?? cache.get(token.raw)?.find((b) => b.next === next);
      if (!block) {
        break;
      }
      if (token.type === "heading") {
        let end = y + block.height;
        if (end > y + 1 && !display[end - 1]!.trim()) {
          end--;
        }
        headings.push({ start: y, end, depth: (token as Tokens.Heading).depth });
      }
      const entries = used.get(token.raw) ?? [];
      if (!entries.includes(block)) {
        entries.push(block);
      }
      used.set(token.raw, entries);
      // Two identical paragraphs can share Pi's block. Give each occurrence its own
      // logical lines, while retaining identity across all soft wraps of a line.
      const sources = new Map<SourceLine, SourceLine>();
      const sourceId = `${id}:${index}`;
      for (const [row, runs] of block.rows) {
        rows.set(
          y + row,
          runs.map((run) => {
            let line = sources.get(run.line);
            if (!line) {
              line = { ...run.line, origin: { sourceId, sourceLine: sources.size + 1 } };
              sources.set(run.line, line);
            }
            return { ...run, line };
          }),
        );
      }
      y += block.height;
    }
    cache = used;
    return display;
  }
  return { render, headings, selectionRows: () => rows, invalidate: () => markdown.invalidate() };
}
