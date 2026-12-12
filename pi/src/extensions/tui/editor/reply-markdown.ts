import { getMarkdownTheme, type MarkdownTransformer } from "@earendil-works/pi-coding-agent";
import type { StreamingBlockInput } from "@dotfiles/pi-ui/prompt-editor";
import {
  Marked,
  Markdown,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Token,
  type Tokens,
} from "@earendil-works/pi-tui";

const parser = new Marked();

// ReplyBody consumes these markers after Pi lays out Markdown, before any lines reach the terminal.
export const REPLY_BLOCK_MARKER = /\x1b\]777;pi-reply-block;(\d+);(\d+)\x07/;

export interface ReplyCodeBlock {
  text: string;
  language: string;
  key: string;
  occurrence: number;
}

export interface CodeHighlight {
  key: string;
  occurrence: number;
  paint: (line: string) => string;
}

export interface ReplyFence extends ReplyCodeBlock, StreamingBlockInput {
  ordinal: number;
  isStreaming: boolean;
}

type ResolveReplyBlock = (
  block: ReplyFence,
) => { slot: number } | { errors: readonly string[] } | { rawSource: string } | undefined;

type PlaceCode = (code: ReplyCodeBlock, nestedWidth?: number) => { slot: number; height: number };

function placeholder(slot: number, height = 1): string {
  const lines = Array.from({ length: height }, (_, row) => codeSpan(`\x1b]777;pi-reply-block;${slot};${row}\x07·`));
  return `\n\n${lines.join("  \n")}\n\n`;
}

function blockKey(block: Tokens.Code): string {
  return JSON.stringify([block.lang ?? "", block.text]);
}

function lex(markdown: string) {
  const tokens = parser.lexer(markdown);
  if (!markdown.includes("\t") || !tokens.some((token) => token.type === "list" || token.type === "blockquote"))
    return tokens;
  // Marked expands leading tabs inside list items. Recover only when both parses agree on the code.
  let tab = "\uE000";
  while (markdown.includes(tab)) tab += "\uE001";
  const originals: string[] = [];
  parser.walkTokens(parser.lexer(markdown.replaceAll("\t", tab)), (token) => {
    if (token.type === "code") originals.push((token as Tokens.Code).text.replaceAll(tab, "\t"));
  });
  let index = 0;
  parser.walkTokens(tokens, (token) => {
    if (token.type !== "code") return;
    const original = originals[index++];
    const code = token as Tokens.Code;
    if (original?.replaceAll("\t", "    ") === code.text) code.text = original;
  });
  return tokens;
}

export function replyCodeBlocks(markdown: string): ReplyCodeBlock[] {
  const blocks: ReplyCodeBlock[] = [];
  const occurrences = new Map<string, number>();
  parser.walkTokens(lex(markdown), (token) => {
    if (token.type !== "code") return;
    const block = token as Tokens.Code;
    const key = blockKey(block);
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    blocks.push({ text: block.text, language: block.lang ?? "", key, occurrence });
  });
  return blocks;
}

/** Keep ANSI colours and literal code intact when Pi parses the transformed Markdown. */
function codeSpan(line: string): string {
  const longest = Math.max(0, ...Array.from(line.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence} ${line} ${fence}`;
}

function trailingNewlines(text: string): string {
  return /\n*$/.exec(text)![0];
}

function readFence(raw: string, streamingTail: boolean): Omit<StreamingBlockInput, "width"> | undefined {
  const open = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/u.exec(raw);
  if (!open) return undefined;
  const body = raw.slice(open[0].length);
  const close = /(?:^|\n) {0,3}(`+|~+)[ \t]*((?:\n[ \t]*)*)$/u.exec(body);
  const sameMarker = close && close[1]![0] === open[2]![0];
  const closed = sameMarker && close[1]!.length >= open[2]!.length && (!streamingTail || !!close[2]);
  // Streaming consumers need the newline that confirms the previous source line, even when the
  // last line may become a closer. Closed source follows Marked's code text convention.
  const source = closed
    ? body.slice(0, close.index)
    : sameMarker && streamingTail && !close[2]
      ? body.slice(0, close.index + Number(body[close.index] === "\n"))
      : body;
  const indent = open[1]!.length;
  return {
    source: indent ? source.replace(new RegExp(`^ {1,${indent}}`, "gmu"), "") : source,
    phase: closed ? "closed" : "open",
  };
}

function centeredTable(table: Tokens.Table, width: number): string {
  // Pi displays raw Markdown when even one character per column cannot fit.
  if (width < table.header.length * 4 + 1) return table.raw;
  const lines = new Markdown(table.raw, 0, 0, getMarkdownTheme()).render(width);
  const columnWidths = lines[0]!
    .trimEnd()
    .slice(1, -1)
    .split("┬")
    .map((cell) => cell.length - 2);
  const centered = lines.map((line, index) => {
    if (index === 0) return line.trimEnd().replace(/^┌/, "╭").replace(/┐$/, "╮");
    if (index === lines.length - 1) return line.trimEnd().replace(/^└/, "╰").replace(/┘$/, "╯");
    if (!line.startsWith("│")) return line.trimEnd();
    let columnStart = 2;
    const cells = columnWidths.map((columnWidth) => {
      // Include the following space so truncation closes ANSI styles and hyperlinks.
      const cell = sliceByColumn(line, columnStart, columnWidth + 1);
      columnStart += columnWidth + 3;
      const textWidth = visibleWidth(stripTerminalSequences(cell).trimEnd());
      const padding = columnWidth - textWidth;
      const left = Math.floor(padding / 2);
      return " ".repeat(left) + truncateToWidth(cell, textWidth, "") + " ".repeat(padding - left);
    });
    return `│ ${cells.join(" │ ")} │`;
  });
  const tableWidth = visibleWidth(centered[0]!);
  const margin = " ".repeat(Math.floor((width - tableWidth) / 2));
  // Inline code preserves the laid-out rows; reset its foreground to normal table text.
  return `\n\n${centered.map((line) => codeSpan(`\x1b[39m${margin}${line}`)).join("  \n")}\n\n`;
}

/** One renderer per extension instance; a copy wrapper scopes highlighting to its own text chunk. */
export function createReplyMarkdown() {
  let placeCode: PlaceCode | undefined;
  let resolveBlock: ResolveReplyBlock | undefined;
  let originalMarkdown: string | undefined;

  const transform: MarkdownTransformer = (markdown, context) => {
    if (context.messageType !== "assistant") return markdown;
    const occurrences = new Map<string, number>();
    let renderedBlocks = 0;
    let fenceOrdinal = 0;
    // Pi trims each transcript text chunk. Restore its trailing whitespace for fence parsing.
    const trailingWhitespace =
      originalMarkdown?.trim() === markdown
        ? originalMarkdown.slice(originalMarkdown.trimEnd().length).replace(/\r\n?/g, "\n")
        : "";

    const transformList = (list: Tokens.List, width: number, tail: boolean, depth = 0): string => {
      const before = renderedBlocks;
      const items = list.items.map((item, index) => {
        const prefix = /^( {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]*)/.exec(item.raw)![0];
        const marker = list.ordered ? `${Number(list.start) + index}. ` : "- ";
        const itemWidth = Math.max(1, width - depth * 4 - visibleWidth(marker) - (item.task ? 4 : 0));
        const text = item.tokens
          .map((token, i) => {
            const last = tail && index === list.items.length - 1 && i === item.tokens.length - 1;
            return token.type === "list"
              ? transformList(token as Tokens.List, width, last, depth + 1)
              : transformToken(token, itemWidth, false, last);
          })
          .join("")
          .replace(/^\n+/u, "")
          .replace(/\n+$/u, "");
        const indent = " ".repeat(visibleWidth(prefix));
        return prefix + text.replace(/\n/g, `\n${indent}`) + trailingNewlines(item.raw);
      });
      return renderedBlocks === before ? list.raw : items.join("").replace(/\n*$/u, trailingNewlines(list.raw));
    };

    const transformToken = (token: Token, width: number, topLevel = false, isLastToken = false): string => {
      if (token.type === "table") {
        renderedBlocks++;
        return centeredTable(token as Tokens.Table, width);
      }
      if (token.type === "code") {
        if (!placeCode) return token.raw;
        renderedBlocks++;
        const block = token as Tokens.Code;
        const key = blockKey(block);
        const occurrence = occurrences.get(key) ?? 0;
        occurrences.set(key, occurrence + 1);
        const place = (text: string) => {
          const { slot, height } = placeCode!(
            { key, occurrence, text, language: block.lang ?? "" },
            topLevel ? undefined : width,
          );
          return placeholder(slot, height);
        };
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(block.raw)?.[1];
        const tail = block.raw.split("\n").at(-1);
        const partial =
          context.isStreaming &&
          isLastToken &&
          marker &&
          tail &&
          tail.length < marker.length &&
          tail === marker[0]!.repeat(tail.length);
        const text = partial ? block.text.slice(0, -tail.length).replace(/\n$/, "") : block.text;
        const fence =
          topLevel &&
          resolveBlock &&
          readFence(block.raw + (isLastToken ? trailingWhitespace : ""), context.isStreaming && isLastToken);
        if (fence) {
          const ordinal = fenceOrdinal++;
          const custom =
            block.lang &&
            resolveBlock?.({
              ...fence,
              width,
              ordinal,
              isStreaming: context.isStreaming,
              language: block.lang.trim().split(/\s+/u, 1)[0]!.toLowerCase(),
              text: block.text,
              key,
              occurrence,
            });
          if (custom && "slot" in custom) {
            return placeholder(custom.slot);
          }
          if (custom && "rawSource" in custom) return place(custom.rawSource);
          if (custom) {
            const theme = getMarkdownTheme();
            const diagnostics = custom.errors
              .slice(0, 9)
              .map((error) => codeSpan(theme.codeBlockBorder(stripTerminalSequences(error).replace(/\s+/gu, " "))));
            return `${place(text)}${diagnostics.join("  \n")}\n\n`;
          }
        }
        return place(text);
      }
      if (token.type === "blockquote") {
        const before = renderedBlocks;
        const quote = token as Tokens.Blockquote;
        const body = quote.tokens
          .map((child, i) =>
            transformToken(child, Math.max(1, width - 2), false, isLastToken && i === quote.tokens.length - 1),
          )
          .join("");
        if (renderedBlocks === before) return token.raw;
        return (
          body
            .replace(/^\n+/u, "")
            .replace(/\n+$/u, "")
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n") + trailingNewlines(token.raw)
        );
      }
      if (token.type === "list") return transformList(token as Tokens.List, width, isLastToken);
      return token.raw;
    };

    const rendered = lex(markdown)
      .map((token, index, tokens) => transformToken(token, context.availableWidth, true, index === tokens.length - 1))
      .join("");
    return renderedBlocks ? rendered.trim() : markdown;
  };

  return {
    transform,
    renderBody<T>(resolve: ResolveReplyBlock, place: PlaceCode, original: string | undefined, render: () => T): T {
      const previousPlace = placeCode;
      const previousResolve = resolveBlock;
      const previousOriginal = originalMarkdown;
      placeCode = place;
      resolveBlock = resolve;
      originalMarkdown = original;
      try {
        return render();
      } finally {
        placeCode = previousPlace;
        resolveBlock = previousResolve;
        originalMarkdown = previousOriginal;
      }
    },
  };
}

export type ReplyMarkdown = ReturnType<typeof createReplyMarkdown>;
