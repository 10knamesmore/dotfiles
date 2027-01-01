import { stripVTControlCharacters } from "node:util";
import { Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { collectRows, type Selectable } from "@dotfiles/pi-ui/selection";
import {
  divider,
  nameTint,
  preview,
  resultText,
  urlLink,
  type ToolView,
  type ToolViewContext,
} from "@dotfiles/pi-ui/tool-view";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { WebHistory } from "./history.js";
import { parseSearch, type SearchResult } from "./search/result.js";

export type WebToolDetails =
  | { kind: "search"; sourceCount: number }
  | { kind: "fetch"; responseId: string; title: string; offset: number; nextOffset?: number; totalChars: number };

type WebContext = ToolViewContext<unknown, WebToolDetails>;

function displayText(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

function collapsedExcerpt(excerpt: Selectable | undefined, expanded: boolean): Selectable | undefined {
  if (!excerpt || expanded) {
    return excerpt;
  }
  return preview(excerpt, 2);
}

function output(ctx: WebContext, text: string, heading?: Selectable) {
  if (!text) {
    return { body: heading };
  }
  const rows = 2;
  const visible = displayText(text).replace(/\n$/, "");
  const lines = visible.split("\n", rows + 1);
  const content = Source({
    text: ctx.expanded ? visible : lines.slice(0, rows).join("\n"),
    theme: ctx.theme,
    sourceId: ctx.toolCallId,
  });
  const excerpt = preview(content, rows);
  return {
    expandable: lines.length > rows || excerpt.clipped,
    body: Stack({ children: [heading, ctx.expanded ? content : excerpt] }),
  };
}

function ranked(rank: string, content: Selectable): Selectable {
  const gutter = visibleWidth(rank) + 2;
  let inset = 0;
  return {
    render(width) {
      inset = width >= gutter + 2 ? gutter : 0;
      const lines = content.render(width - inset);
      if (!inset) {
        return lines;
      }
      const blank = " ".repeat(inset);
      return lines.map((line, i) => (i ? blank : rank + "  ") + line);
    },
    selectionRows: (first, last) => collectRows(content, inset, first, last),
    handleMouse: (event) =>
      event.x < inset ? undefined : content.handleMouse?.({ ...event, x: event.x - inset, width: event.width - inset }),
    invalidate: () => content.invalidate(),
  };
}

function searchBody(ctx: WebContext, result: SearchResult, count: string, history: () => WebHistory): Selectable {
  const { expanded, scope, theme, toolCallId } = ctx;
  const { sources, notice } = result;
  const rankWidth = String(sources.length).length;
  const domainWidth = Math.min(18, Math.max(...sources.map((s) => s.domain.length)));
  function build(branch: WebHistory) {
    const fetched = new Set<string>();
    const rows = sources.map(({ url, key, domain, title, metadata, summary }, i) => {
      const seen = branch.fetchedAfter(toolCallId, key);
      if (seen) {
        fetched.add(key);
      }
      const rank = (seen ? "✓" : String(i + 1)).padStart(rankWidth);
      const label = `${domain.padEnd(domainWidth)} ${displayText(title)}`;
      const excerpt = summary ? Text({ children: theme.fg("muted", displayText(summary)) }) : undefined;
      const content = Stack({
        children: [
          urlLink(scope, url, label),
          expanded && urlLink(scope, url, displayText(url)),
          expanded && !!metadata && Text({ children: theme.fg("dim", displayText(metadata)) }),
          collapsedExcerpt(excerpt, expanded),
        ],
      });
      return ranked(theme.fg(seen ? "success" : "dim", rank), content);
    });
    const label = `${count} · ${fetched.size} fetched`;
    return Stack({
      children: [
        divider(theme, theme.fg("dim", label)),
        ...rows,
        !!notice && Text({ children: theme.fg("warning", notice) }),
      ],
    });
  }

  // An earlier search stays mounted while later turns fetch its links.
  let current = history();
  let body = build(current);
  return {
    render(width) {
      const branch = history();
      if (branch !== current) {
        current = branch;
        body = build(branch);
      }
      return body.render(width);
    },
    selectionRows: (first, last) => body.selectionRows(first, last),
    handleMouse: (event) => body.handleMouse?.(event),
    invalidate: () => body.invalidate(),
  };
}

export function searchView(
  ctx: ToolViewContext<{ query: string }, WebToolDetails>,
  history: () => WebHistory,
): ToolView {
  const query = typeof ctx.args.query === "string" ? ctx.args.query : "";
  const copies = query ? [{ label: "query", text: query }] : [];
  const header = {
    name: "Search",
    nameStyle: nameTint(ctx.theme, "syntaxVariable"),
    subject: displayText(query),
    copies,
  };
  const details = ctx.result?.details;
  const text = resultText(ctx.result);
  if (ctx.isError || ctx.isPartial || details?.kind !== "search" || typeof details.sourceCount !== "number") {
    return { ...header, ...output(ctx, text) };
  }
  const count = `${details.sourceCount} ${details.sourceCount === 1 ? "source" : "sources"}`;
  const result = parseSearch(text, details.sourceCount);
  if (!result) {
    return {
      ...header,
      ...output(ctx, text, divider(ctx.theme, ctx.theme.fg("dim", count))),
    };
  }
  copies.push({ label: "links", text: result.sources.map((source) => source.url).join("\n") });
  const shown = result.sources.length;
  const label = shown === details.sourceCount ? count : `${shown} of ${count}`;
  return { ...header, expandable: true, body: searchBody(ctx, result, label, history) };
}

function fetchPage(text: string, details?: WebToolDetails) {
  if (details?.kind !== "fetch" || typeof details.title !== "string" || typeof details.responseId !== "string") {
    return;
  }
  if (typeof details.offset !== "number" || typeof details.totalChars !== "number") {
    return;
  }
  // Page titles may themselves contain newlines. Only the header after the recorded title is structural.
  const prefix = `Title: ${details.title}\n`;
  if (!text.startsWith(prefix)) {
    return;
  }
  const fields = /^URL: ([^\n]+)\nFormat: (markdown|text)\nresponseId: [^\n]+\nCharacters [^\n]+\n\n/.exec(
    text.slice(prefix.length),
  );
  if (!fields) {
    return;
  }
  return {
    ...details,
    url: fields[1]!,
    format: fields[2] === "markdown" ? "Markdown" : "Text",
    text: text.slice(prefix.length + fields[0].length),
  };
}

function range(offset: number, length: number, total: number) {
  const number = (value: number) => value.toLocaleString("en-US");
  const span = length ? `${number(offset + 1)}–${number(offset + length)}` : "0";
  return `${span} / ${number(total)} chars`;
}

export function fetchView(
  ctx: ToolViewContext<{ url?: string; responseId?: string }, WebToolDetails>,
  history: WebHistory,
): ToolView {
  const { args, expanded, theme, scope } = ctx;
  const text = resultText(ctx.result);
  const page = !ctx.isPartial && !ctx.isError ? fetchPage(text, ctx.result?.details) : undefined;
  const { responseId } = args;
  const cached = typeof responseId === "string";
  const original = cached ? history.originals.get(responseId) : args.url;
  const url = typeof original === "string" ? original : page?.url;
  let subject: string | Selectable = "";
  if (url) {
    subject = urlLink(scope, url, displayText(url).replace(/^https?:\/\//i, ""));
  } else if (cached) {
    subject = "Cached page";
  }
  const copies = url ? [{ label: "url", text: url }] : [];
  const header = { name: "Fetch", nameStyle: nameTint(theme, "syntaxVariable"), subject, copies };
  if (!page || !url) {
    return { ...header, ...output(ctx, text) };
  }
  const label = `${cached ? "Cached" : page.format} · ${range(page.offset, page.text.length, page.totalChars)}`;
  copies.push({ label: "text", text: page.text });
  return {
    ...header,
    expandable: true,
    body: Stack({
      children: [
        divider(theme, theme.fg("dim", label)),
        Text({ children: displayText(page.title) }),
        expanded && urlLink(scope, url, displayText(url)),
        expanded &&
          page.url !== URL.parse(url)?.href &&
          urlLink(scope, page.url, `Resolved URL: ${displayText(page.url)}`),
        expanded && cached && Text({ children: theme.fg("dim", `Format: ${page.format}`) }),
        expanded && Text({ children: theme.fg("dim", `responseId: ${displayText(page.responseId)}`) }),
        expanded &&
          typeof page.nextOffset === "number" &&
          Text({ children: theme.fg("dim", `nextOffset: ${page.nextOffset}`) }),
        output(ctx, page.text).body,
      ],
    }),
  };
}
