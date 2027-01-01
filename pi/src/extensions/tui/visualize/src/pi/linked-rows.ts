import { hyperlink } from "@earendil-works/pi-tui";
import { isLive } from "../blocks/interact.ts";
import type { Target } from "../blocks/types.ts";
import { rowsToLines, type Cell, type Palette } from "../diagram/canvas.ts";

/** Resolve overlap as in CodeBlockFrame.hit: explicit cells, then smallest rect, then source order. */
function hitRows(targets: readonly Target[], width: number, height: number, notes: boolean) {
  const hits = new Map<number, Target[]>();
  const row = (y: number) => {
    let cells = hits.get(y);
    if (!cells) {
      hits.set(y, (cells = []));
    }
    return cells;
  };
  const live = targets.filter((target) => isLive(target, notes));
  const area = (t: Target) => t.rect.w * t.rect.h;
  for (const target of [...live].sort((a, b) => area(a) - area(b))) {
    const { x, y, w, h } = target.rect;
    if (x >= width || x + w <= 0) {
      continue;
    }
    // Kitty draws the picture over blank cells. Its frame title remains clickable text.
    const top = target.image ? y - 1 : y;
    for (let r = Math.max(0, top); r < Math.min(height, y + h); r++) {
      const cells = row(r);
      for (let c = Math.max(0, x); c < Math.min(width, x + w); c++) {
        cells[c] ??= target;
      }
    }
  }
  for (const target of live.reverse()) {
    for (const [x, y] of target.cells ?? []) {
      if (x >= 0 && x < width && y >= 0 && y < height) {
        row(y)[x] = target;
      }
    }
  }
  return hits;
}

/** Split at cell boundaries before styling. The cached canvas and the plain-text copy stay untouched. */
export function rowRenderer(
  rows: Cell[][],
  palette: Palette,
  width: number,
  targets: readonly Target[],
  notes: boolean,
  link?: (target: Target) => string | undefined,
) {
  const hits = link && hitRows(targets, width, rows.length, notes);
  const urls = new Map<Target, string | undefined>();
  return (y: number, start = 0, end = rows[y].length, trim = true): string => {
    const row = rows[y];
    const cells = hits?.get(y);
    if (!cells || !link) {
      return rowsToLines([row.slice(start, end)], palette, trim)[0];
    }
    while (trim && end > start && row[end - 1].ch === " " && !row[end - 1].role) {
      end--;
    }
    let out = "";
    for (let x = start; x < end;) {
      const target = cells[x];
      let next = x + 1;
      while (next < end && (row[next].ch === "" || cells[next] === target)) {
        next++;
      }
      const text = rowsToLines([row.slice(x, next)], palette, false)[0];
      if (target && !urls.has(target)) {
        urls.set(target, link(target));
      }
      const url = target && urls.get(target);
      out += url && !text.includes("\x1b]8;") ? hyperlink(text, url) : text;
      x = next;
    }
    return out;
  };
}
