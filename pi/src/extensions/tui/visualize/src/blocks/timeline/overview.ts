import { Canvas, truncateText } from "../../diagram/canvas.ts";
import { Dots } from "../braille.ts";
import type { Block, Target } from "../types.ts";
import { fromRows, vstack, wrapRuns } from "../util.ts";
import { clamp, lowerBound, selectedEvents, type Interval, type Timeline, type TimelineState } from "./model.ts";
import { rangeBands } from "./ranges.ts";

const number = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 15 });

export function overviewLegend({ metric, thresholds, categories, unit }: Timeline["overview"], width: number): Block {
  const label = metric === "sum" ? "合计" : "计数";
  const scale = ["⡀ >0", ...thresholds.map((n, i) => `${["⡄", "⡆", "⡇"][i]} ≥${number.format(n)}`)];
  const runs = [
    { t: `每半格${label}${unit ? `（${unit}）` : ""}  ${scale.join("  ")}`, role: "legend" },
    ...categories.map(({ tag, color }) => ({ t: `  ● ${tag}`, role: `color.${color}` })),
    { t: "  ·  横拖选区", role: "legend" },
  ];
  return fromRows(width, wrapRuns(runs, width));
}

export function overview(
  model: Timeline,
  state: TimelineState,
  path: string,
  width: number,
  gutter: number,
  window: Interval,
): Block {
  const cols = width - gutter;
  const [lo, hi] = model.domain;
  const span = hi - lo;
  const dot = (p: number) => (span ? clamp(Math.floor(((p - lo) / span) * 2 * cols), 0, 2 * cols - 1) : 0);
  const cellOf = (p: number) => dot(p) >> 1;
  const boundary = (col: number) => lo + (span * col) / cols;
  const { positions } = model;
  const starts = Array.from({ length: cols + 1 }, (_, col) => lowerBound(positions, (p) => cellOf(p) < col));
  function bucket(from: number, to: number): Interval {
    const first = starts[from],
      past = starts[to + 1];
    if (first < past) {
      return [positions[first], positions[past - 1]];
    }
    const center = Math.round((boundary(from) + boundary(to + 1)) / 2);
    return [center, center];
  }
  function select(span: Interval) {
    state.window = span;
    state.page = undefined;
  }
  const extent = (span: Interval) =>
    span[0] === span[1] ? model.format(span[0]) : `${model.format(span[0])} — ${model.tick(span[1])}`;
  const selected = selectedEvents(model, state.selected);
  const left = cellOf(window[0]),
    right = cellOf(window[1]);
  const { metric, thresholds, categories, unit } = model.overview;
  const parts: Block[] = [];
  for (const [i, track] of model.tracks.entries()) {
    const canvas = new Canvas(width, 1);
    canvas.text(0, 0, truncateText(track.label, gutter - 1), "text.heading");
    const counts = new Uint32Array(cols);
    const totals = new Float64Array(cols * 2);
    const category = new Uint32Array(cols).fill(categories.length);
    const lit = new Uint8Array(cols);
    for (const e of track.events) {
      const x = dot(e.position);
      const cell = x >> 1;
      counts[cell]++;
      totals[x] += metric === "sum" ? e.value! : 1;
      category[cell] = Math.min(category[cell], e.category);
      if (selected(e)) {
        lit[cell] = 1;
      }
    }
    const dots = new Dots(cols, 1);
    totals.forEach((total, x) => {
      if (total === 0) {
        return;
      }
      const height = 1 + lowerBound(thresholds, (n) => n <= total);
      for (let j = 0; j < height; j++) {
        dots.set(x, 3 - j, x >> 1);
      }
    });
    const row = dots.rows2cells((x) => {
      const match = categories[category[x]];
      if (match) {
        return `color.${match.color}${lit[x] ? ".selectedBg" : ""}`;
      }
      if (lit[x]) {
        return "color.success";
      }
      if (left <= x && x <= right) {
        return "mark";
      }
      return "wire";
    })[0];
    const targets: Target[] = [];
    for (let x = 0; x < cols; x++) {
      canvas.set(gutter + x, 0, row[x].ch, row[x].role);
      const total = totals[x * 2] + totals[x * 2 + 1];
      const amount = `${number.format(total)}${unit ? ` ${unit}` : ""}`;
      const label = [
        track.label,
        metric === "sum" ? `合计 ${amount}` : amount,
        metric === "sum" ? `${counts[x]} 个事件` : "",
        categories[category[x]]?.tag,
        extent([boundary(x), boundary(x + 1)]),
      ]
        .filter(Boolean)
        .join(" · ");
      targets.push({
        id: `${path}:bin:${i}:${x}`,
        kind: "timeline",
        rect: { x: gutter + x, y: 0, w: 1, h: 1 },
        label,
        timeline: {
          drag(delta) {
            const end = clamp(x + delta, 0, cols - 1);
            select(bucket(Math.min(x, end), Math.max(x, end)));
          },
        },
      });
    }
    parts.push(
      { w: width, rows: canvas.rows(), targets },
      rangeBands(
        model.ranges.filter((r) => r.track === track.id),
        model.domain,
        width,
        gutter,
        path,
        state,
        cellOf,
      ),
    );
  }
  parts.push(
    rangeBands(
      model.ranges.filter((r) => r.track === undefined),
      model.domain,
      width,
      gutter,
      path,
      state,
      cellOf,
    ),
  );
  const bar = new Canvas(width, 1);
  const originalWindow = state.window,
    originalPage = state.page;
  bar.text(0, 0, truncateText("视窗", gutter - 1), "text.muted");
  bar.text(gutter + left, 0, left === right ? "│" : "╰" + "─".repeat(right - left - 1) + "╯", "mark");
  parts.push({
    w: width,
    rows: bar.rows(),
    targets: [
      {
        id: `${path}:viewport`,
        kind: "timeline",
        rect: { x: gutter + left, y: 0, w: right - left + 1, h: 1 },
        label: `${extent(window)} · 拖动平移`,
        timeline: {
          drag(delta) {
            if (!delta) {
              state.window = originalWindow;
              state.page = originalPage;
              return;
            }
            const shift = clamp(Math.round((delta * span) / cols), lo - window[0], hi - window[1]);
            if (window[0] === window[1]) {
              const p = window[0] + shift;
              const i = lowerBound(positions, (x) => x < p);
              const next = positions[i] ?? hi,
                prev = positions[i - 1] ?? lo;
              const nearest = p - prev <= next - p ? prev : next;
              select([nearest, nearest]);
            } else {
              select([window[0] + shift, window[1] + shift]);
            }
          },
        },
      },
    ],
  });
  return vstack(parts, 0, width);
}
