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
  const heading = compose(t.accent, t.bold);
  const pinned = compose(t.accent, t.bold, reverse);
  const styles: Record<string, Style | undefined> = {
    "label.edge": t.dim,
    "erd.title": t.bold,
    "erd.pk": t.warn,
    "erd.key": t.warn,
    "erd.type": t.dim,
    "erd.flag": t.dim,
    "text.title": heading,
    "text.heading": t.bold,
    "text.muted": t.dim,
    "text.code": t.code,
    "text.warn": t.warn,
    "metric.label": t.dim,
    "metric.value": t.bold,
    "choice.q": t.bold,
    "choice.picked": heading,
    "choice.tag": t.dim,
    "choice.other": t.dim,
    "choice.locked": t.dim,
    "choice.sent": t.good,
    "tab.on": t.accent,
    "tab.label": heading,
    "tab.off": t.dim,
    "tab.rule": t.muted,
    "image.alt": t.bold,
    "image.border": t.muted,
    "notes.on": pinned,
    "notes.title": heading,
    "notes.border": t.muted,
    "notes.where": t.dim,
    "md.h1": heading,
    "md.h2": t.bold,
    "md.h3": compose(t.dim, t.bold),
    "md.bold": t.bold,
    "md.italic": t.italic,
    "md.code": t.code,
    "md.quote": compose(t.dim, t.italic),
    "md.quoteBar": t.muted,
    "md.hr": t.muted,
    "md.link": compose(t.link, t.underline),
    "md.url": t.dim,
    "md.strike": t.strike,
    "md.bullet": t.accent,
    "code.kw": t.keyword,
    "code.str": t.string,
    "code.num": t.number,
    "code.com": t.comment,
    "code.fn": t.fn,
    "code.type": t.type,
    "code.key": t.accent,
    "code.border": t.codeBorder,
    "code.title": t.codeBorder,
    "code.copied": t.good,
    "chart.title": t.bold,
    "chart.axis": t.muted,
    "chart.grid": t.muted,
    "chart.axisLabel": t.dim,
    "chart.label": t.dim,
    "map.land": t.dim,
    "map.coast": t.muted,
    "map.link": t.warn,
    "map.label": t.bold,
    "seq.life": t.dim,
    "seq.act": t.accent,
    "seq.head": t.muted,
    "seq.group": t.muted,
    "seq.icon": t.accent,
    "seq.title": t.bold,
    "seq.num": t.dim,
    "seq.noteBorder": t.warn,
    "seq.groupKind": heading,
    "seq.groupLabel": t.dim,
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
    let f = styles[`${base}.${a}`];
    switch (base) {
      case "color": {
        f = t.color(a, b);
        break;
      }
      case "box":
      case "icon":
      case "status": {
        f = a ? status[a] : undefined;
        break;
      }
      case "zone": {
        if (a === "title") {
          f = compose(tone[b], t.bold);
        } else {
          f = a ? tone[a] : t.muted;
        }
        break;
      }
      case "wire": {
        f = t.muted;
        break;
      }
      case "arrow":
      case "mark": {
        f = t.accent;
        break;
      }
      case "elabel":
      case "detail":
      case "legend": {
        f = t.dim;
        break;
      }
      case "title": {
        f = t.bold;
        break;
      }
      case "card": {
        f = a === "title" ? t.bold : t.muted;
        break;
      }
      case "tile": {
        f = t.muted;
        break;
      }
      case "metric":
      case "callout": {
        f ??= tone[a];
        break;
      }
      case "btn":
      case "action": {
        if (a === "success" || a === "pending" || a === "error") {
          return t.action(a);
        }
        return t.action(hover ? "active" : "idle");
      }
      case "faq": {
        f = a === "q" ? t.bold : t.accent;
        break;
      }
      case "image": {
        f ??= t.dim;
        break;
      }
      case "tip": {
        if (a === "bubble") {
          f = compose(tone[b], t.bubble);
        } else if (a !== "hint") {
          f = a ? tone[a] : t.info;
        }
        break;
      }
      case "note": {
        f = a === "pin" ? pinned : compose(a ? tone[a] : t.info, t.bold);
        break;
      }
      case "foot": {
        f = a === "mark" ? t.accent : t.dim;
        break;
      }
      case "table": {
        f = a === "head" ? t.bold : t.muted;
        break;
      }
      case "map": {
        if (a === "pin") {
          f = tone[b ?? "info"];
        }
        break;
      }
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
