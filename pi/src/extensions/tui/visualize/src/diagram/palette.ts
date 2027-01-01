// Role -> style mapping. Actions use the shared UI feedback styles.

import type { Palette } from "./canvas.ts";
import type { ActionAppearance } from "@dotfiles/pi-ui/action-feedback";

export type Style = (s: string) => string;

export interface PaletteTokens {
  action: (appearance: ActionAppearance) => Style;
  good: Style;
  bad: Style;
  warn: Style;
  accent: Style;
  info: Style;
  muted: Style;
  dim: Style;
  bold: Style;
  italic: Style;
  underline: Style;
  strike: Style;
  code: Style;
  codeBorder: Style;
  keyword: Style;
  string: Style;
  number: Style;
  comment: Style;
  fn: Style;
  type: Style;
  link: Style;
  color: (foreground: string, background?: string) => Style;
  /** the hover bubble background (and its text) */
  bubble: Style;
}

const reverse: Style = (s) => `\x1b[7m${s}\x1b[27m`;
const underline: Style = (s) => `\x1b[4m${s}\x1b[24m`;
const compose = (...fs: Array<Style | undefined>): Style | undefined => {
  const list = fs.filter(Boolean) as Style[];
  return list.length ? (s) => list.reduce((acc, f) => f(acc), s) : undefined;
};

export function createPalette(t: PaletteTokens): Palette {
  const status: Record<string, Style> = {
    done: t.good,
    up: t.good,
    running: t.accent,
    failed: t.bad,
    down: t.bad,
    degraded: t.warn,
    pending: t.muted,
    skipped: t.muted,
    unknown: t.muted,
  };
  const tone: Record<string, Style> = {
    accent: t.accent,
    muted: t.muted,
    dim: t.dim,
    warning: t.warn,
    neutral: t.muted,
    info: t.info,
    good: t.good,
    warn: t.warn,
    bad: t.bad,
    success: t.good,
    error: t.bad,
  };
  return (role) => {
    if (!role) {
      return undefined;
    }
    const parts = role.split(".");
    const hover = parts.at(-1) === "hover";
    if (hover) {
      parts.pop();
    }
    const [base, a, b] = parts;
    let f: Style | undefined;
    switch (base) {
      case "color":
        f = t.color(a, b);
        break;
      // diagrams (existing)
      case "box":
      case "icon":
      case "status":
        f = a ? status[a] : undefined;
        break;
      case "zone":
        f = a === "title" ? compose(b ? tone[b] : undefined, t.bold) : a ? tone[a] : t.muted;
        break;
      case "wire":
        f = t.muted;
        break;
      case "arrow":
      case "mark":
        f = t.accent;
        break;
      case "label":
        f = a === "edge" ? t.dim : undefined;
        break;
      case "elabel":
      case "detail":
      case "legend":
        f = t.dim;
        break;
      case "erd":
        f =
          a === "title"
            ? t.bold
            : a === "pk" || a === "key"
              ? t.warn
              : a === "type" || a === "flag"
                ? t.dim
                : undefined;
        break;
      // text and layout
      case "text":
        f =
          a === "title"
            ? compose(t.accent, t.bold)
            : a === "heading"
              ? t.bold
              : a === "muted"
                ? t.dim
                : a === "code"
                  ? t.code
                  : a === "warn"
                    ? t.warn
                    : undefined;
        break;
      case "title":
        f = t.bold;
        break;
      case "card":
        f = a === "title" ? t.bold : t.muted;
        break;
      case "tile":
        f = t.muted;
        break;
      case "metric":
        f = a === "label" ? t.dim : a === "value" ? t.bold : a ? tone[a] : undefined;
        break;
      case "callout":
        f = a ? tone[a] : undefined;
        break;
      case "btn":
      case "action":
        return t.action(
          a === "success"
            ? "success"
            : a === "pending"
              ? "pending"
              : a === "error"
                ? "error"
                : hover
                  ? "active"
                  : "idle",
        );
      case "choice":
        f =
          a === "q"
            ? t.bold
            : a === "picked"
              ? compose(t.accent, t.bold)
              : a === "tag" || a === "other"
                ? t.dim
                : a === "locked"
                  ? t.dim
                  : a === "sent"
                    ? t.good
                    : undefined;
        break;
      case "tab":
        f =
          a === "on"
            ? t.accent
            : a === "label"
              ? compose(t.accent, t.bold)
              : a === "off"
                ? t.dim
                : a === "rule"
                  ? t.muted
                  : undefined;
        break;
      case "faq":
        f = a === "q" ? t.bold : t.accent;
        break;
      case "image":
        f = a === "alt" ? t.bold : a === "border" ? t.muted : t.dim;
        break;
      case "tip":
        f =
          a === "bubble" ? compose(b ? tone[b] : undefined, t.bubble) : a === "hint" ? undefined : a ? tone[a] : t.info;
        break;
      case "note":
        f = a === "pin" ? compose(t.accent, t.bold, reverse) : compose(a ? tone[a] : t.info, t.bold);
        break;
      case "notes":
        f =
          a === "on"
            ? compose(t.accent, t.bold, reverse)
            : a === "title"
              ? compose(t.accent, t.bold)
              : a === "border"
                ? t.muted
                : a === "where"
                  ? t.dim
                  : undefined;
        break;
      case "foot":
        f = a === "mark" ? t.accent : t.dim;
        break;
      // markdown
      case "md":
        f =
          a === "h1"
            ? compose(t.accent, t.bold)
            : a === "h2"
              ? t.bold
              : a === "h3"
                ? compose(t.dim, t.bold)
                : a === "bold"
                  ? t.bold
                  : a === "italic"
                    ? t.italic
                    : a === "code"
                      ? t.code
                      : a === "quote"
                        ? compose(t.dim, t.italic)
                        : a === "quoteBar" || a === "hr"
                          ? t.muted
                          : a === "link"
                            ? compose(t.link, t.underline)
                            : a === "url"
                              ? t.dim
                              : a === "strike"
                                ? t.strike
                                : a === "bullet"
                                  ? t.accent
                                  : undefined;
        break;
      case "code":
        f =
          a === "kw"
            ? t.keyword
            : a === "str"
              ? t.string
              : a === "num"
                ? t.number
                : a === "com"
                  ? t.comment
                  : a === "fn"
                    ? t.fn
                    : a === "type"
                      ? t.type
                      : a === "key"
                        ? t.accent
                        : a === "border"
                          ? t.codeBorder
                          : a === "title"
                            ? t.codeBorder
                            : a === "copied"
                              ? t.good
                              : undefined;
        break;
      case "table":
        f = a === "head" ? t.bold : t.muted;
        break;
      // charts
      case "chart":
        f =
          a === "title"
            ? t.bold
            : a === "axis" || a === "grid"
              ? t.muted
              : a === "axisLabel" || a === "label"
                ? t.dim
                : undefined;
        break;
      // map
      case "map":
        f =
          a === "land"
            ? t.dim
            : a === "coast"
              ? t.muted
              : a === "link"
                ? t.warn
                : a === "label"
                  ? t.bold
                  : a === "pin"
                    ? tone[b ?? "info"]
                    : undefined;
        break;
      // sequence
      case "seq":
        f =
          a === "life"
            ? t.dim
            : a === "act"
              ? t.accent
              : a === "head" || a === "group"
                ? t.muted
                : a === "icon"
                  ? t.accent
                  : a === "title"
                    ? t.bold
                    : a === "num"
                      ? t.dim
                      : a === "noteBorder"
                        ? t.warn
                        : a === "groupKind"
                          ? compose(t.accent, t.bold)
                          : a === "groupLabel"
                            ? t.dim
                            : undefined;
        break;
    }
    // Underlined border characters leave a tick on every row of a vertical edge.
    const lineArt = base === "box" || base === "tile" || base === "card" || base === "zone" || a === "border";
    if (lineArt && hover) {
      return (s) => t.bold(t.accent(s));
    }
    if (hover) {
      return (s) => underline(f ? f(s) : s);
    }
    return f;
  };
}
