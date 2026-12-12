import { highlightCode } from "@earendil-works/pi-coding-agent";
import {
  replaceControlCharacters,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { palette as c } from "@dotfiles/pi-ui/palette";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import { plainText } from "./process.js";
import { labels, type Row } from "./search.js";
import type { Preview, RenderedPreview } from "./types.js";

const graphemes = new Intl.Segmenter();
const bar = c.overlay2(" │ ");

export function fit(text: string, width: number): string {
  const clipped = truncateToWidth(text, width, "…");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

export function marked(text: string, positions: number[], width: number): string {
  let out = "";
  let offset = 0;
  let first = 0;
  let next = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (offset++ === positions[next]) {
      if (next++ === 0) first = visibleWidth(out);
      out += c.green(segment);
    } else out += segment;
  }
  if (first > width / 2 && visibleWidth(text) > width) {
    const start = Math.min(first - Math.floor(width / 4), visibleWidth(text) - width + 1);
    return "…" + sliceByColumn(out, start, width - 1, true);
  }
  return out;
}

export function table(width: number, headers: string[] | undefined, filtered: boolean, searching: boolean) {
  const source = !headers && width >= (filtered ? 42 : 52);
  const type = !filtered && width >= 29;
  const fixed = [4, ...(source ? [6] : []), ...(type ? [10] : [])];
  const space = Math.max(1, width - fixed.reduce((a, b) => a + b + 3, 0));
  const extra = (headers ?? ["详情"]).slice(0, Math.max(0, Math.floor((space - 10) / 13)));
  if (searching && extra.length) extra[extra.length - 1] = "命中 / 详情";
  const colWidth = Math.floor(space / (extra.length + 1));
  const widths = [...fixed, space - colWidth * extra.length, ...extra.map(() => colWidth - 3)];
  function line(values: string[], hit?: Row["match"]) {
    return widths
      .map((w, i) => {
        const raw = values[i] ?? "";
        const text = i === 0 ? raw : stripTerminalSequences(raw).replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ");
        return fit(hit?.field === raw ? marked(text, hit.positions, w) : text, w);
      })
      .join(bar);
  }
  return {
    header: c.overlay2(line(["   #", ...(source ? ["来源"] : []), ...(type ? ["类型"] : []), "对象", ...extra])),
    row({ item, match }: Row, active: boolean, order: number) {
      const marker = `${active ? "→" : " "}${order ? String(order).padStart(3) : ""}`;
      const values = [
        marker,
        ...(source ? [labels[item.provider]] : []),
        ...(type ? [item.type] : []),
        item.name,
        ...(headers ? (item.columns ?? []) : [item.detail]),
      ];
      // History paths and hidden columns should still explain why this row matched.
      if (match && extra.length && !values.slice(1, widths.length).includes(match.field)) {
        values[widths.length - 1] = match.field;
      }
      const text = line(values, match);
      return active ? `\x1b[48;2;49;50;68m${text.replaceAll("\x1b[0m", "\x1b[0;48;2;49;50;68m")}\x1b[0m` : text;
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
  private lines: string[] = [];
  private scrolled = false;
  constructor(
    private readonly content: Preview | RenderedPreview,
    private readonly redraw?: () => void,
  ) {}

  scroll(delta: number) {
    if (delta && this.lines.length > this.height) this.scrolled = true;
    this.top = Math.max(0, Math.min(this.lines.length - this.height, this.top + delta));
  }

  private layout(width: number) {
    const content = this.content;
    if ("draw" in content) {
      this.lines = ["渲染中…"];
      this.scrolled = false;
      content.draw(Math.max(1, width - 2), this.height, ({ lines, first, last }) => {
        this.lines = lines.map(
          (line, i) => (first && i + 1 >= first && i + 1 <= (last ?? first) ? c.lavender("▌ ") : "  ") + line,
        );
        if (!this.scrolled) this.top = (first ?? 1) - 1 - Math.floor(this.height / 3);
        this.redraw?.();
      });
      return;
    }
    const { text, format, language, bottom, anchor } = content;
    if (format === "vt") this.lines = screenLines(text, width);
    else {
      const cleanText = stripTerminalSequences(text)
        .replace(/\r/g, "")
        .split("\n")
        .map((s) => replaceControlCharacters(s.replaceAll("\t", "    ")));
      if (anchor?.query) {
        const query = anchor.query.toLowerCase();
        for (let i = anchor.skipLines ?? 0; i < cleanText.length; i++) {
          const line = cleanText[i]!;
          const start = line.toLowerCase().indexOf(query);
          if (start < 0) continue;
          const end = start + anchor.query.length;
          cleanText[i] = line.slice(0, start) + c.green(line.slice(start, end)) + line.slice(end);
          break;
        }
      }
      const lines = language ? highlightCode(cleanText.join("\n"), language) : cleanText;
      this.lines = lines.flatMap((line) => wrapTextWithAnsi(line, width));
    }
    this.top = bottom ? this.lines.length : 0;
    if (anchor?.query) this.top = this.lines.findIndex((line) => line.includes("\x1b")) - Math.floor(this.height / 3);
  }

  render(width: number, height: number): string[] {
    this.height = Math.max(0, height - 1);
    if (width !== this.width) {
      this.width = width;
      this.layout(width);
    }
    this.scroll(0);
    const title = clean(this.content.title || "Preview");
    const count = this.lines.length > this.height ? `${this.top + 1}/${this.lines.length} ` : "";
    return [c.sky(fit(`${count}${title}`, width)), ...this.lines.slice(this.top, this.top + this.height)];
  }
}
