import { Canvas, graphemes, gWidth } from "../diagram/canvas.ts";
import { isColor } from "../lang/colors.ts";
import { LIMITS, type El } from "../lang/library.ts";
import { dotBit } from "./braille.ts";
import { registerItems, type Anchor } from "./core.ts";
import type { Block, Ctx, Target } from "./types.ts";

function coordinate(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(Math.round(value))) {
    throw Error("expected a finite canvas coordinate");
  }
  return Math.round(value);
}

function label(value: unknown, max: number = LIMITS.text): string {
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f\x7f-\x9f]/.test(value)) {
    throw Error(`expected a single line without terminal controls, up to ${max} characters`);
  }
  return value;
}

function glyph(value: unknown, singleColumn = false): string {
  const text = label(value);
  if (graphemes(text).length !== 1 || !gWidth(text) || (singleColumn && gWidth(text) !== 1)) {
    throw Error(singleColumn ? "expected a single-column character" : "expected one visible character");
  }
  return text;
}

type Plot = (x: number, y: number) => void;

// Iterate only the visible part of the longer axis, even for distant off-screen endpoints.
function line(x: number, y: number, x2: number, y2: number, w: number, h: number, plot: Plot) {
  const dx = x2 - x,
    dy = y2 - y;
  if (!dx && !dy) {
    return plot(x, y);
  }
  if (Math.abs(dx) >= Math.abs(dy)) {
    const end = Math.min(w - 1, Math.max(x, x2));
    for (let i = Math.max(0, Math.min(x, x2)); i <= end; i++) {
      plot(i, Math.round(y + ((i - x) * dy) / dx));
    }
  } else {
    const end = Math.min(h - 1, Math.max(y, y2));
    for (let i = Math.max(0, Math.min(y, y2)); i <= end; i++) {
      plot(Math.round(x + ((i - y) * dx) / dy), i);
    }
  }
}

function circle(cx: number, cy: number, radius: number, width: number, height: number, plot: Plot) {
  if (radius < 0) {
    throw Error("circle radius must be non-negative");
  }
  const edge = (d: number) => Math.round(Math.sqrt(radius * radius - d * d));
  for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x++) {
    const dy = edge(x - cx);
    plot(x, cy - dy);
    plot(x, cy + dy);
  }
  for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y++) {
    const dx = edge(y - cy);
    plot(cx - dx, y);
    plot(cx + dx, y);
  }
}

export function canvasBlock(el: El, width: number, path: string, ctx: Ctx): Block {
  const { drawCanvas } = ctx.services;
  if (!drawCanvas) {
    throw Error("Canvas requires a mounted reply");
  }
  const { draw, height: heightForWidth, onClick, onHover, onDrag } = el.props;
  const { height, commands } = drawCanvas(width, heightForWidth, draw);
  if (!Number.isSafeInteger(height) || height < 1 || height > LIMITS.rows || width * height > ctx.canvasCells) {
    throw Error(`Canvas exceeds the widget's ${LIMITS.rows}-row drawing area`);
  }
  ctx.canvasCells -= width * height;
  const grid = new Canvas(width, height);
  const targets: Target[] = [];
  const anchors = new Map<string, Anchor>();
  const regions = new Set<string>();
  // Host rasterization runs outside QuickJS's interrupt handler. Bound repeated overdraw.
  let remaining = Math.max(100_000, width * height * 32);

  function role(value: unknown): string {
    if (value == null) {
      return "";
    }
    const name = label(value, LIMITS.string);
    const color = el.colorNames?.get(name) ?? name;
    if (!isColor(color)) {
      throw Error(`unknown color ${JSON.stringify(name)}`);
    }
    return `color.${color}`;
  }

  function put(x: number, y: number, ch: string, style: string, size = 1) {
    if (--remaining < 0) {
      throw Error("too many drawing operations");
    }
    if (!grid.inb(x, y) || x + size > width) {
      return;
    }
    // Erase the other half when overwriting either column of an existing wide glyph.
    if (grid.getCh(x, y) === "") {
      grid.set(x - 1, y, " ");
    }
    if (grid.getCh(x + size, y) === "") {
      grid.set(x + size, y, " ");
    }
    grid.set(x, y, ch, style);
    if (size === 2) {
      grid.set(x + 1, y, "", style);
    }
  }

  function dot(x: number, y: number, style: string) {
    const col = Math.floor(x / 2),
      row = Math.floor(y / 4);
    const old = grid.getCh(col, row).charCodeAt(0);
    const base = old >= 0x2800 && old <= 0x28ff ? old : 0x2800;
    put(col, row, String.fromCharCode(base | dotBit(x, y)), style);
  }

  for (const [op, left, top, a, b, c, d] of commands) {
    const x = coordinate(left),
      y = coordinate(top);
    if (op === "text" || op === "set") {
      const style = role(b);
      let col = x;
      for (const ch of op === "set" ? [glyph(a)] : graphemes(label(a))) {
        const size = gWidth(ch);
        if (size) {
          put(col, y, ch, style, size);
        }
        col += size;
      }
      continue;
    }
    if (op === "dots.set") {
      dot(x, y, role(a));
      continue;
    }
    if (op === "dots.circle") {
      const style = role(b);
      circle(x, y, coordinate(a), width * 2, height * 4, (i, j) => dot(i, j, style));
      continue;
    }
    const w = coordinate(a),
      h = coordinate(b);
    if (op === "region") {
      const id = label(c, LIMITS.string);
      if (!id.trim() || regions.has(id)) {
        throw Error(`empty or duplicate region ID ${JSON.stringify(id)}`);
      }
      if (regions.size >= LIMITS.elements) {
        throw Error(`at most ${LIMITS.elements} regions per Canvas`);
      }
      regions.add(id);
      const hint = d == null ? undefined : label(d, 140);
      const rx = Math.max(0, x),
        ry = Math.max(0, y);
      const rect = { x: rx, y: ry, w: Math.min(width, x + w) - rx, h: Math.min(height, y + h) - ry };
      if (rect.w <= 0 || rect.h <= 0) {
        continue;
      }
      anchors.set(id, { rect });
      targets.push({
        id: `canvas:${path}:${id}`,
        kind: "canvas",
        label: id,
        rect,
        onClick,
        canvas: { id, x: rx, y: ry, onHover, onDrag },
        tip: hint ? { hint } : undefined,
      });
      continue;
    }
    if (typeof op !== "string") {
      throw Error("invalid drawing command");
    }
    const dots = op.startsWith("dots.");
    const cols = dots ? width * 2 : width,
      rows = dots ? height * 4 : height;
    const style = role(dots || op === "rect" ? c : d);
    const char = dots || op === "rect" ? "" : glyph(c, true);
    const plot = (i: number, j: number, ch = char) => (dots ? dot(i, j, style) : put(i, j, ch, style));
    if (op === "line" || op === "dots.line") {
      line(x, y, w, h, cols, rows, plot);
      continue;
    }
    if (w <= 0 || h <= 0) {
      continue;
    }
    const right = x + w - 1,
      bottom = y + h - 1;
    if (op === "fillRect" || op === "dots.fillRect") {
      if (right < 0 || x >= cols) {
        continue;
      }
      for (let j = Math.max(0, y); j <= Math.min(rows - 1, bottom); j++) {
        for (let i = Math.max(0, x); i <= Math.min(cols - 1, right); i++) {
          plot(i, j);
        }
      }
    } else if (op === "rect" || op === "dots.rect") {
      for (let i = Math.max(0, x); i <= Math.min(cols - 1, right); i++) {
        plot(i, y, "─");
        plot(i, bottom, "─");
      }
      for (let j = Math.max(0, y); j <= Math.min(rows - 1, bottom); j++) {
        plot(x, j, "│");
        plot(right, j, "│");
      }
      if (!dots && w > 1 && h > 1) {
        plot(x, y, "┌");
        plot(right, y, "┐");
        plot(x, bottom, "└");
        plot(right, bottom, "┘");
      }
    } else {
      throw Error("invalid drawing command");
    }
  }
  const block = { w: width, rows: grid.rows(), targets };
  registerItems(el, block, anchors, path, ctx);
  return block;
}
