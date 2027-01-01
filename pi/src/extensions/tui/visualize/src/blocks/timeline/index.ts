import { Canvas, textWidth, truncateText } from "../../diagram/canvas.ts";
import type { El } from "../../lang/library.ts";
import type { Block, Ctx, Target } from "../types.ts";
import { fromRows, textCells, vstack } from "../util.ts";
import { detail } from "./detail.ts";
import { clamp, lowerBound, project, timelineModel, type Interval } from "./model.ts";
import { overview, overviewLegend } from "./overview.ts";
import { detailPage } from "./page.ts";

export function timeline(el: El, width: number, path: string, ctx: Ctx): Block {
  const model = timelineModel(el);
  const states = ctx.state.timelines;
  if (!states.has(path)) {
    states.set(path, {});
  }
  const state = states.get(path)!;
  const gutter = Math.min(Math.floor(width / 3), Math.max(4, ...model.tracks.map((t) => textWidth(t.label))) + 2);
  const cols = width - gutter;
  const selection: Interval = state.window
    ? [clamp(state.window[0], ...model.domain), clamp(state.window[1], ...model.domain)]
    : model.domain;
  const page = detailPage(model, cols, selection, state.page);
  const paged = page.end - page.start < page.past - page.first;
  const showOverview = model.view ? model.view !== "detail" : paged || !!state.window;
  const showDetail = model.view !== "overview";
  let overviewWindow: Interval = model.domain;
  if (state.window) {
    overviewWindow = selection;
  } else if (showDetail) {
    overviewWindow = page.span;
  }
  const parts: Block[] = [];
  const line = (text: string, role: string) => fromRows(width, [textCells(truncateText(text, width), role)]);
  const axis = (span: Interval) => {
    const canvas = new Canvas(width, 1);
    const format = model.tick;
    const left = format(span[0]),
      right = format(span[1]);
    if (model.day) {
      canvas.text(0, 0, truncateText("UTC", gutter - 1), "text.muted");
    }
    canvas.text(gutter, 0, truncateText(left, cols), "text.muted");
    const rightX = width - textWidth(right);
    if (span[0] !== span[1] && rightX > gutter + textWidth(left)) {
      canvas.text(rightX, 0, right, "text.muted");
      let end = gutter + textWidth(left);
      const stride = Math.max(6, textWidth(left) + 4, Math.floor(cols / 10));
      for (let col = stride; col < cols - 1; col += stride) {
        const value = span[0] + (col / (cols - 1)) * (span[1] - span[0]);
        const p = model.positions[lowerBound(model.positions, (n) => n < value)];
        if (p === undefined || p >= span[1]) {
          continue;
        }
        const x = gutter + project(p, span, cols);
        const label = format(p);
        if (x > end + 1 && x + textWidth(label) < rightX - 1) {
          canvas.text(x, 0, label, "text.muted");
          end = x + textWidth(label);
        }
      }
    }
    return { w: width, rows: canvas.rows(), targets: [] };
  };
  if (model.title || model.day) {
    parts.push(line([model.title, model.day].filter(Boolean).join(" · "), "text.title"));
  }
  if (showOverview) {
    parts.push(
      overviewLegend(model.overview, width),
      axis(model.domain),
      overview(model, state, `${path}:overview`, width, gutter, overviewWindow),
    );
  }
  if (showDetail || state.window) {
    const bar = new Canvas(width, 1);
    const controls: Target[] = [];
    let x = 0;
    function control(text: string, label: string, click: () => void) {
      const w = textWidth(text);
      bar.text(x, 0, text, "btn");
      controls.push({
        id: `${path}:nav:${text}`,
        kind: "timeline",
        label,
        rect: { x, y: 0, w, h: 1 },
        timeline: { click },
      });
      x += w + 2;
    }
    if (showDetail && page.first < page.start) {
      control("‹", "上一屏", () => {
        state.page = { index: page.start - 1, backward: true };
      });
    }
    if (showDetail && page.past > page.end) {
      control("›", "下一屏", () => {
        state.page = { index: page.end };
      });
    }
    if (state.window || state.page) {
      control("重置", "恢复初始视窗", () => {
        state.window = undefined;
        state.page = undefined;
      });
    }
    if (showDetail && paged) {
      bar.text(
        x,
        0,
        `${page.start - page.first + 1}–${page.end - page.first} / ${page.past - page.first}`,
        "text.muted",
      );
    }
    if (controls.length) {
      parts.push({ w: width, rows: bar.rows(), targets: controls });
    }
  }
  if (showDetail) {
    parts.push(
      axis(page.span),
      page.past === page.first ? line("选区内没有事件", "text.muted") : detail(model, state, path, width, gutter, page),
    );
  }
  return vstack(parts, 0, width);
}
