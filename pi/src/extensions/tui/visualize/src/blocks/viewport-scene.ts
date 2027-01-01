import { oneLine, truncateText, type Rect } from "../diagram/canvas.ts";
import type { El } from "../lang/library.ts";
import type { Block, Ctx } from "./types.ts";
import { cell, intersect, placeBlock, rectOf, sliceCells, textCells } from "./util.ts";

/** Bound child layout even when a frame spans thousands of screens. The border and level still use its full size. */
export const MAX_LAYOUT_WIDTH = 1024;

export interface Frame {
  el: El;
  rect: Rect;
  clip: Rect;
  children: El[];
}

const childrenOf = (el: El): El[] => el.props.children ?? [];
const inset = (r: Rect) => rectOf(r.x + 1, r.y + 1, r.w - 2, r.h - 2);

export function sceneBounds(scene: El): Rect {
  const frames = childrenOf(scene).map((el) => el.props);
  const x = Math.min(...frames.map((p) => p.x));
  const y = Math.min(...frames.map((p) => p.y));
  const right = Math.max(...frames.map((p) => p.x + p.w));
  const bottom = Math.max(...frames.map((p) => p.y + p.h));
  return rectOf(x, y, right - x, bottom - y);
}

/** Find a requested frame before choosing the zoom at which its ancestors will be displayed. */
export function findFrame(el: El, id: string): El | undefined {
  if (el.type === "Frame" && el.props.id === id) {
    return el;
  }
  if (el.type !== "Scene" && el.type !== "Frame" && el.type !== "Level") {
    return;
  }
  for (const child of childrenOf(el)) {
    const match = findFrame(child, id);
    if (match) {
      return match;
    }
  }
  return;
}

/** Project shared edges once in scene space. Rounding after subtracting the camera can change levels on a pan. */
export function projectScene(scene: El, zoom: number, ctx: Ctx): Frame[] {
  const frames: Frame[] = [];
  function visit(scene: El, ox: number, oy: number, parent?: Rect) {
    // Scene helpers bypass renderEl, which normally reports diagnostics for rejected children.
    for (const message of scene.diagnostics ?? []) {
      ctx.warnings.push(oneLine(message));
    }
    for (const el of childrenOf(scene)) {
      const { x, y, w, h } = el.props;
      const left = Math.round(x * zoom);
      const top = Math.round(y * zoom);
      const rect = rectOf(ox + left, oy + top, Math.round((x + w) * zoom) - left, Math.round((y + h) * zoom) - top);
      let children = childrenOf(el);
      if (children[0]?.type === "Level") {
        let level: El | undefined;
        for (const child of children) {
          if (rect.w >= (child.props.minWidth ?? 0) && rect.h >= (child.props.minHeight ?? 0)) {
            level = child;
          }
        }
        if (level) {
          ctx.levels.add(level);
        }
        children = level ? childrenOf(level) : [];
      }
      const clip = parent ? intersect(parent, rect) : rect;
      if (!clip) {
        continue;
      }
      const nested = children[0]?.type === "Scene" ? children[0] : undefined;
      frames.push({ el, rect, clip, children: nested ? [] : children });
      const inner = intersect(clip, inset(rect));
      if (nested && inner) {
        visit(nested, rect.x + 1, rect.y + 1, inner);
      }
    }
  }
  visit(scene, 0, 0);
  return frames;
}

function border(dest: Block, key: string, el: El, rect: Rect, visible: Rect) {
  const { x, y, w, h } = rect;
  const { id, title, active } = el.props;
  const role = active ? "zone.accent" : "zone";
  const right = x + w - 1;
  const bottom = y + h - 1;
  for (let row = visible.y; row < visible.y + visible.h; row++) {
    const line = dest.rows[row];
    if (row === y || row === bottom) {
      const leftCorner = row === y ? "╭" : "╰";
      const rightCorner = row === y ? "╮" : "╯";
      for (let col = visible.x; col < visible.x + visible.w; col++) {
        let ch = "─";
        if (col === x) {
          ch = leftCorner;
        } else if (col === right) {
          ch = rightCorner;
        }
        line[col] = cell(ch, role);
      }
    } else {
      if (visible.x === x) {
        line[x] = cell("│", role);
      }
      if (visible.x + visible.w - 1 === right) {
        line[right] = cell("│", role);
      }
    }
  }
  if (visible.y !== y) {
    return;
  }
  const name = oneLine(title ?? id);
  const label = textCells(truncateText(` ${name} `, w - 2), active ? "zone.title.accent" : "zone.title");
  const start = Math.max(0, visible.x - x - 1);
  const shown = sliceCells(label, start, visible.x + visible.w - x - 1);
  shown.forEach((c, i) => (dest.rows[y][x + 1 + start + i] = c));
  const hit = intersect(visible, rectOf(x, y, w, 1));
  if (hit) {
    dest.targets.push({
      kind: "viewport",
      id: `viewport:${key}:frame:${id}`,
      label: `Zoom to ${name}`,
      rect: hit,
      viewport: { key, x: hit.x, y, action: { frame: id } },
    });
  }
}

export function paintScene(dest: Block, frames: Frame[], key: string, x: number, y: number, ctx: Ctx) {
  const screen = rectOf(0, 0, dest.w, dest.rows.length);
  const local = (r: Rect) => rectOf(r.x - x, r.y - y, r.w, r.h);
  for (const frame of frames) {
    const visible = intersect(screen, local(frame.clip));
    if (!visible) {
      continue;
    }
    const rect = local(frame.rect);
    border(dest, key, frame.el, rect, visible);
    const area = inset(rect);
    const clip = intersect(visible, area);
    if (!clip || !frame.children.length) {
      continue;
    }
    const width = Math.min(area.w, MAX_LAYOUT_WIDTH);
    if (clip.x >= area.x + width) {
      continue;
    }
    let top = area.y;
    for (const [i, child] of frame.children.entries()) {
      if (top >= clip.y + clip.h) {
        break;
      }
      const block = ctx.render(child, width, `${key}.${frame.el.props.id}.${i}`);
      placeBlock(dest, block, area.x, top, clip);
      top += block.rows.length;
    }
  }
}
