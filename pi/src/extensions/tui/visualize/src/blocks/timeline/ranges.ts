import { Canvas, textWidth } from "../../diagram/canvas.ts";
import type { Block, Target } from "../types.ts";
import { wrapText } from "../util.ts";
import { clamp, project, type Interval, type TimelineRange, type TimelineState } from "./model.ts";

export function rangeBands(
  ranges: TimelineRange[],
  window: Interval,
  width: number,
  gutter: number,
  path: string,
  state: TimelineState,
  projectColumn = (p: number) => project(clamp(p, ...window), window, width - gutter),
): Block {
  const cols = width - gutter;
  const x = (p: number) => gutter + projectColumn(p);
  const ends: number[] = [],
    extraRows: number[] = [];
  const bands = ranges
    .filter((r) => r.span[1] >= window[0] && r.span[0] <= window[1])
    .sort((a, b) => a.span[0] - b.span[0])
    .map((r) => {
      const left = x(r.span[0]),
        right = x(r.span[1]),
        labelWidth = textWidth(r.label);
      const inside = right - left - 1 >= labelWidth;
      const labelX = inside
        ? left + Math.floor((right - left + 1 - labelWidth) / 2)
        : Math.max(gutter, Math.min(left, width - labelWidth));
      const caption = inside ? [] : wrapText(r.label, cols);
      let level = ends.findIndex((end) => end + 1 < Math.min(left, labelX));
      if (level < 0) {
        level = ends.length;
      }
      ends[level] = Math.max(right, labelX + Math.min(cols, labelWidth) - 1);
      extraRows[level] = Math.max(extraRows[level] ?? 0, caption.length);
      return { r, left, right, level, inside, labelX, caption };
    });
  const tops: number[] = [];
  let height = 0;
  for (const extra of extraRows) {
    tops.push(height);
    height += 1 + extra;
  }
  const canvas = new Canvas(width, height);
  const targets: Target[] = [];
  for (const { r, left, right, level, inside, labelX, caption } of bands) {
    const y = tops[level],
      first = r.span[0] < window[0] ? "‹" : "╰",
      last = r.span[1] > window[1] ? "›" : "╯";
    const role = state.selected === r.key ? "mark" : "color.muted";
    let spanLine: string;
    if (left !== right) {
      spanLine = first + "─".repeat(right - left - 1) + last;
    } else if (first === "‹" && last === "›") {
      spanLine = "↔";
    } else if (first === "‹") {
      spanLine = first;
    } else if (last === "›") {
      spanLine = last;
    } else {
      spanLine = "│";
    }
    canvas.text(left, y, spanLine, role);
    if (inside) {
      canvas.text(labelX, y, r.label, role);
    }
    caption.forEach((row, i) => canvas.text(labelX, y + 1 + i, row.map((c) => c.ch).join(""), role));
    const target: Target = {
      kind: "timeline",
      id: `${path}:range:${r.key}`,
      label: r.label,
      rect: { x: left, y, w: right - left + 1, h: 1 },
      timeline: {
        click() {
          state.selected = state.selected === r.key ? undefined : r.key;
        },
      },
    };
    targets.push(target);
    if (!inside) {
      targets.push({
        ...target,
        id: target.id + ":label",
        rect: {
          x: labelX,
          y: y + 1,
          w: Math.max(...caption.map((row) => row.length), 1),
          h: caption.length,
        },
      });
    }
  }
  return { w: width, rows: canvas.rows(), targets };
}
