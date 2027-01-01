import { isDeepStrictEqual } from "node:util";
import { highlightCode } from "@earendil-works/pi-coding-agent";
import {
  replaceControlCharacters,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { palette as c, paletteColors } from "../palette.ts";
import { fitPath, plainText, sanitizeFooterText as clean } from "../status-format.ts";
import { activeRow, activeTab, matchHighlight, paint, tint } from "./highlight.ts";
import type { CellHighlight, Preview, Ref, RenderedPreview, Row, Source } from "./types.ts";

const graphemes = new Intl.Segmenter();
const bar = c.overlay2(" │ ");

export function fit(text: string, width: number): string {
  const clipped = truncateToWidth(text, width, "…");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

export function tabBar<R extends Ref>(
  width: number,
  sources: Source<R>[],
  active: number,
  type: string | undefined,
  count: string,
  context: string,
) {
  const tabs = sources.map((source) => ` ${source.label} `);
  const tabsWidth = visibleWidth(tabs.join(" "));
  const compactWidth = Math.max(...tabs.map((label) => visibleWidth(label)));
  const filter = type ? paint(` ^T ${type} `, tint(paletteColors.sky)) : c.sky(" ^T 类型 ");
  const status = (sources[active]!.filters ? filter + bar : "") + c.overlay2(count);
  const statusStart = width - visibleWidth(status);
  const targets: { start: number; end: number; action: number | "type" }[] = [];
  let strip = "";
  function addTab(source: number, label: string) {
    if (strip) {
      strip += " ";
    }
    const start = visibleWidth(strip);
    strip += source === active ? paint(label, activeTab) : c.overlay2(label);
    targets.push({ start, end: start + visibleWidth(label), action: source });
  }
  const compact = tabsWidth + 2 > statusStart;
  if (compact) {
    const pad = Math.floor((compactWidth - visibleWidth(tabs[active]!)) / 2);
    addTab((active + tabs.length - 1) % tabs.length, "‹");
    addTab(active, fit(" ".repeat(pad) + tabs[active], compactWidth));
    addTab((active + 1) % tabs.length, "›");
  } else {
    tabs.forEach((label, index) => addTab(index, label));
  }
  const room = statusStart - visibleWidth(strip) - 2;
  const hint = "  ← → 切换";
  const detail = context || (!compact && room >= visibleWidth(hint) ? hint : "");
  let text = strip;
  if (room >= 0) {
    text += fit(c.overlay2(detail), room) + "  " + status;
    if (sources[active]!.filters) {
      targets.push({ start: statusStart, end: statusStart + visibleWidth(filter), action: "type" });
    }
  } else {
    text = fit(`${strip}  ${type ?? count}`, width);
  }
  return { text, target: (x: number) => targets.find(({ start, end }) => x >= start && x < end)?.action };
}

export function marked(text: string, positions: number[], width: number): string {
  let out = "";
  let offset = 0;
  let first = 0;
  let next = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (offset++ === positions[next]) {
      if (next++ === 0) {
        first = visibleWidth(out);
      }
      out += paint(segment, matchHighlight);
    } else {
      out += segment;
    }
  }
  if (first > width / 2 && visibleWidth(text) > width) {
    const start = Math.min(first - Math.floor(width / 4), visibleWidth(text) - width + 1);
    return "…" + sliceByColumn(out, start, width - 1, true);
  }
  return out;
}

interface Cell {
  text: string;
  highlight?: CellHighlight;
  path?: boolean;
}

export function table<R extends Ref>(width: number, tab: Source<R>, filtered: boolean, searching: boolean) {
  const headers = tab.headers;
  const source = !headers && width >= (filtered ? 42 : 52);
  const type = !filtered && tab.filters && tab.filters().length !== 1 && width >= 29;
  const fixed = [...(source ? [6] : []), ...(type ? [10] : [])];
  const space = Math.max(1, width - 2 - fixed.reduce((a, b) => a + b + 3, 0));
  const extra = (headers ?? ["详情"]).slice(0, Math.max(0, Math.floor((space - 10) / 13)));
  if (searching && extra.length && !tab.title) {
    extra[extra.length - 1] = "命中 / 详情";
  }
  const colWidth = Math.floor(space / (extra.length + 1));
  const widths = [...fixed, space - colWidth * extra.length, ...extra.map(() => colWidth - 3)];
  function line(cells: Cell[], active = false, selected = false, hit?: Row<R>["match"]) {
    let marker = " ";
    if (selected) {
      marker = "✓";
    } else if (active) {
      marker = "→";
    }
    const content = widths
      .map((w, i) => {
        const { text: raw, highlight, path } = cells[i]!;
        const text = stripTerminalSequences(raw).replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ");
        let content = text;
        if (hit?.field === raw) {
          content = marked(text, hit.positions, w);
        } else if (path) {
          content = fitPath(text, w);
        }
        const value = fit(content, w);
        return highlight ? paint(value, active ? { fg: highlight.fg } : highlight) : value;
      })
      .join(bar);
    return `${marker} ${content}`;
  }
  const titles = [...(source ? ["来源"] : []), ...(type ? ["类型"] : []), tab.title ?? "对象", ...extra];
  return {
    header: paint(line(titles.map((text) => ({ text }))), { fg: paletteColors.overlay2 }),
    row(item: Row<R>, active: boolean, selected: boolean) {
      const { highlight: colors, match } = item;
      const cells: Cell[] = [];
      if (source) {
        cells.push({ text: item.source ?? "", highlight: colors?.source });
      }
      if (type) {
        const highlight = source ? colors?.type : { ...colors?.source, ...colors?.type };
        cells.push({ text: item.type ?? "", highlight });
      }
      const name: Cell = { text: item.name, highlight: colors?.name, path: tab.pathColumn === 0 };
      cells.push(name);
      const summaryIndex = cells.length;
      for (let i = 0; i < extra.length; i++) {
        cells.push(
          headers
            ? { text: item.columns?.[i] ?? "", highlight: colors?.columns?.[i], path: tab.pathColumn === i + 1 }
            : { text: item.detail ?? "", highlight: colors?.detail },
        );
      }
      const summary = cells[summaryIndex];
      let hit = match;
      // A status can also match the longer All detail. Mark it in place instead of repeating the summary.
      if (match && summary && !cells.some((cell) => cell.text === match.field)) {
        const status = item.status;
        if (
          status &&
          match.field.startsWith(status) &&
          summary.text.startsWith(status) &&
          (match.positions.at(-1) ?? 0) < [...graphemes.segment(status)].length
        ) {
          hit = { ...match, field: summary.text };
        } else {
          cells[cells.length - 1] = { text: match.field };
        }
      }
      // Preserve the status cue when a narrow layout or a search hit displaces the summary.
      if (item.status && (!summary || cells[summaryIndex] !== summary)) {
        name.highlight = { fg: colors?.detail?.fg, ...colors?.name };
      } else if (!source && !type) {
        name.highlight = { fg: colors?.type?.fg ?? colors?.source?.fg, ...colors?.name };
      }
      const text = line(cells, active, selected, hit);
      return active ? paint(text, activeRow) : text;
    },
  };
}

function screenLines(vt: string, width: number): string[] {
  // Rex encodes blank cells as cursor-forward. Expand them locally; only SGR
  // may reach the terminal. Reset each wrapped row to contain its background.
  const styled = vt
    .replace(/\x1b\[(\d{0,5})C/g, (_, count) => " ".repeat(Number(count) || 1))
    .split(/(\x1b\[[0-9;:]*m)/)
    .map((part, i) => (i % 2 ? part : plainText(part)))
    .join("");
  return wrapTextWithAnsi(styled, width).map((line) => line + "\x1b[0m");
}

export class PreviewPane {
  private width = 0;
  private top = 0;
  private height = 0;
  private lines?: string[];
  private content?: Preview | RenderedPreview;
  private scrolled = false;
  constructor(private readonly redraw: () => void) {}

  update(content: Preview | RenderedPreview) {
    if (isDeepStrictEqual(this.content, content)) {
      return;
    }
    this.content = content;
    this.lines = undefined;
    this.width = 0;
    this.redraw();
  }

  // Rex returns only the current screen. Holding a line number cannot pin text as it scrolls offscreen.
  get paused() {
    return this.scrolled && !!this.content && "bottom" in this.content && this.content.bottom;
  }

  scroll(delta: number) {
    if (!this.lines) {
      return;
    }
    this.top = Math.max(0, Math.min(this.lines.length - this.height, this.top + delta));
    if (delta && this.lines.length > this.height) {
      this.scrolled = true;
    }
    if (this.paused && this.top + this.height === this.lines.length) {
      this.scrolled = false;
    }
  }

  private layout(width: number, content: Preview | RenderedPreview) {
    if ("draw" in content) {
      content.draw(Math.max(1, width - 2), this.height, ({ lines, first, last }) => {
        if (this.content !== content) {
          return;
        }
        this.lines = lines.map(
          (line, i) => (first && i + 1 >= first && i + 1 <= (last ?? first) ? c.lavender("▌ ") : "  ") + line,
        );
        if (!this.scrolled) {
          this.top = (first ?? 1) - 1 - Math.floor(this.height / 3);
        }
        this.redraw();
      });
      return;
    }
    const { text, format, language, bottom, anchor } = content;
    if (format === "vt") {
      this.lines = screenLines(text, width);
    } else {
      const cleanText = stripTerminalSequences(text)
        .replace(/\r/g, "")
        .split("\n")
        .map((s) => replaceControlCharacters(s.replaceAll("\t", "    ")));
      if (anchor?.query) {
        const query = anchor.query.toLowerCase();
        for (let i = anchor.skipLines ?? 0; i < cleanText.length; i++) {
          const line = cleanText[i]!;
          const start = line.toLowerCase().indexOf(query);
          if (start < 0) {
            continue;
          }
          const end = start + anchor.query.length;
          cleanText[i] = line.slice(0, start) + paint(line.slice(start, end), matchHighlight) + line.slice(end);
          break;
        }
      }
      const lines = language ? highlightCode(cleanText.join("\n"), language) : cleanText;
      this.lines = lines.flatMap((line) => wrapTextWithAnsi(line, width));
    }
    if (this.scrolled) {
      return;
    }
    this.top = bottom ? this.lines.length : 0;
    if (anchor?.query) {
      this.top = this.lines.findIndex((line) => line.includes("\x1b")) - Math.floor(this.height / 3);
    }
  }

  render(width: number, height: number): string[] | undefined {
    if (!this.content) {
      return undefined;
    }
    this.height = Math.max(0, height - 1);
    if (width !== this.width) {
      this.width = width;
      this.layout(width, this.content);
    }
    if (!this.lines) {
      return undefined;
    }
    this.scroll(0);
    const title = clean(this.content.title || "Preview");
    const count = this.lines.length > this.height ? `${this.top + 1}/${this.lines.length} ` : "";
    return [c.sky(fit(`${count}${title}`, width)), ...this.lines.slice(this.top, this.top + this.height)];
  }
}
