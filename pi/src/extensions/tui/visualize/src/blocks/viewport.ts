import { oneLine, textWidth, type Rect } from "../diagram/canvas.ts";
import type { El } from "../lang/library.ts";
import type { Block, Ctx, Target, WState } from "./types.ts";
import { blank, intersect, padRow, placeBlock, rectOf, textCells } from "./util.ts";
import { findFrame, MAX_LAYOUT_WIDTH, paintScene, projectScene, sceneBounds, type Frame } from "./viewport-scene.ts";

type Point = { x: number; y: number };
type ViewportKey = "left" | "right" | "up" | "down" | "+" | "-" | "f";
type Action = ViewportKey | "focus" | "resume" | { frame: string };

export interface ViewportHit extends Point {
  /** The nearest viewport. x and y locate the target's visible top left in its content area. */
  key: string;
  action?: Action;
  /** Snapshot on the background target: drag deltas are measured from the original press. */
  origin?: Point;
}

/** x and y are the top-left scroll offsets in projected columns and rows. */
export interface ViewportState extends Rect {
  zoom: number;
  fit: boolean;
  follow?: string;
  paused: boolean;
  selected?: string;
  locate?: string;
  /** A standalone component reflows, so the projected size is only known after rendering it. */
  content?: { w: number; h: number };
  anchor?: Point & { target?: string };
}

const MAX_ZOOM = 8;
const ZOOM_STEP = 1.25;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const fitZoom = (view: Rect, w: number, h: number) => Math.min(MAX_ZOOM, view.w / w, view.h / h);

function manual(view: ViewportState) {
  view.fit = false;
  if (view.follow) {
    view.paused = true;
  }
}

export function dragViewport(state: WState, target: Target, dx: number, dy: number): boolean {
  const hit = target.viewport;
  if (!hit?.origin) {
    return false;
  }
  const view = state.viewports.get(hit.key);
  if (!view) {
    return false;
  }
  manual(view);
  view.x = hit.origin.x - dx;
  view.y = hit.origin.y - dy;
  return true;
}

/** `point` is relative to the target, including when the wheel is over a control inside the viewport. */
export function zoomViewport(state: WState, target: Target, direction: 1 | -1, point?: Point): boolean {
  const hit = target.viewport;
  const view = hit && state.viewports.get(hit.key);
  if (!view) {
    return false;
  }
  manual(view);
  const zoom = clamp(view.zoom * ZOOM_STEP ** direction, Math.min(view.zoom, 0.05), MAX_ZOOM);
  const anchor =
    point && hit.y < view.h ? { x: hit.x + point.x + 0.5, y: hit.y + point.y + 0.5 } : { x: view.w / 2, y: view.h / 2 };
  if (view.content) {
    view.anchor = { ...anchor, target: point && target.kind !== "viewport" ? target.id : undefined };
  } else {
    const ratio = zoom / view.zoom;
    view.x = (view.x + anchor.x) * ratio - anchor.x;
    view.y = (view.y + anchor.y) * ratio - anchor.y;
  }
  view.zoom = zoom;
  return true;
}

export function keyViewport(state: WState, target: Target, key: string): boolean {
  const view = target.viewport && state.viewports.get(target.viewport.key);
  if (!view) {
    return false;
  }
  switch (key) {
    case "+":
    case "-": {
      return zoomViewport(state, target, key === "+" ? 1 : -1);
    }
    case "f": {
      manual(view);
      view.fit = true;
      return true;
    }
    case "left":
    case "right": {
      view.x += (key === "left" ? -1 : 1) * Math.max(1, Math.floor(view.w / 4));
      break;
    }
    case "up":
    case "down": {
      view.y += (key === "up" ? -1 : 1) * Math.max(1, Math.floor(view.h / 4));
      break;
    }
    default: {
      return false;
    }
  }
  manual(view);
  return true;
}

export function activateViewport(state: WState, target: Target): boolean {
  const hit = target.viewport;
  if (!hit?.action || hit.action === "focus") {
    return false;
  }
  const view = state.viewports.get(hit.key);
  if (!view) {
    return false;
  }
  if (hit.action === "resume") {
    view.paused = false;
  } else if (typeof hit.action === "object") {
    manual(view);
    view.locate = hit.action.frame;
  } else {
    return keyViewport(state, target, hit.action);
  }
  return true;
}

function center(view: ViewportState, r: Rect) {
  view.x = r.x + (r.w - view.w) / 2;
  view.y = r.y + (r.h - view.h) / 2;
}

function constrain(view: ViewportState, bounds: Rect) {
  const offset = (pos: number, size: number, min: number, total: number) =>
    total <= size ? min + (total - size) / 2 : clamp(pos, min, min + total - size);
  view.x = offset(view.x, view.w, bounds.x, bounds.w);
  view.y = offset(view.y, view.h, bounds.y, bounds.h);
}

function layoutScene(scene: El, view: ViewportState, ctx: Ctx, initialZoom?: number): Frame[] {
  const all = sceneBounds(scene);
  const requested = view.locate;
  const frame = requested && findFrame(scene, requested);
  if (requested && !frame) {
    ctx.warnings.push(`Viewport: frame "${oneLine(requested)}" not found; showing the whole scene`);
    view.fit = true;
  }
  if (view.fit) {
    view.zoom = fitZoom(view, all.w, all.h);
  } else if (frame) {
    view.zoom = initialZoom ?? fitZoom(view, frame.props.w, frame.props.h);
  }
  const frames = projectScene(scene, view.zoom, ctx);
  const left = Math.round(all.x * view.zoom);
  const top = Math.round(all.y * view.zoom);
  const bounds = rectOf(
    left,
    top,
    Math.round((all.x + all.w) * view.zoom) - left,
    Math.round((all.y + all.h) * view.zoom) - top,
  );
  if (view.fit || initialZoom !== undefined) {
    center(view, bounds);
  }
  if (requested) {
    const match = frames.find((f) => f.el.props.id === requested);
    if (match) {
      center(view, match.clip);
      view.selected = requested;
    }
    view.locate = undefined;
  }
  constrain(view, bounds);
  if (view.follow && !view.paused) {
    const match = frames.find((f) => f.el.props.id === view.follow);
    const screen = rectOf(Math.round(view.x), Math.round(view.y), view.w, view.h);
    if (match && !intersect(screen, match.clip)) {
      center(view, match.clip);
      constrain(view, bounds);
    }
  }
  return frames;
}

function layoutContent(child: El, view: ViewportState, path: string, ctx: Ctx): Block {
  const render = () => ctx.render(child, clamp(Math.round(view.w * view.zoom), 1, MAX_LAYOUT_WIDTH), path, view.zoom);
  if (view.fit) {
    view.zoom = 1;
  }
  let block = render();
  if (view.fit && (child.type === "SequenceDiagram" || child.type === "Dag")) {
    const scale = fitZoom(view, block.w, block.rows.length);
    if (scale < 1) {
      view.zoom = Math.max(0.05, scale);
      block = render();
    }
  }
  const content = { w: block.w, h: block.rows.length };
  if (view.fit) {
    view.x = view.y = 0;
  } else if (view.anchor && view.content) {
    const { x, y, target } = view.anchor;
    view.x = ((view.x + x) * content.w) / Math.max(1, view.content.w) - x;
    view.y = ((view.y + y) * content.h) / Math.max(1, view.content.h) - y;
    // Wrapping or a change of layout direction can move a link farther than the overall scale suggests.
    const hit = target && block.targets.find((t) => t.id === target && !t.cells);
    if (hit) {
      const r = hit.rect;
      view.x = clamp(view.x, r.x - Math.floor(x), r.x + r.w - 1 - Math.floor(x));
      view.y = clamp(view.y, r.y - Math.floor(y), r.y + r.h - 1 - Math.floor(y));
    }
  }
  view.anchor = undefined;
  view.content = content;
  constrain(view, { x: 0, y: 0, ...content });
  return block;
}

function toolbar(dest: Block, key: string, view: ViewportState, frames: Frame[], focused: boolean) {
  const buttons: [Action, string, string, string][] = [
    [
      "focus",
      focused ? "Exit" : "Focus",
      focused ? "Esc" : "Focus",
      focused ? "Exit viewport focus" : "Focus viewport",
    ],
    ["-", "−", "−", "Zoom out"],
    ["+", "+", "+", "Zoom in"],
    ["f", "Fit", "F", "Fit to viewport"],
    ["left", "←", "←", "Pan left"],
    ["up", "↑", "↑", "Pan up"],
    ["down", "↓", "↓", "Pan down"],
    ["right", "→", "→", "Pan right"],
  ];
  if (frames.length) {
    const current = frames.findIndex((f) => f.el.props.id === view.selected);
    const selected = frames[current] ?? frames.find((f) => f.el.props.active);
    const next = frames[(current + 1) % frames.length].el.props;
    buttons.push([{ frame: next.id }, "Next", "›", `Zoom to ${oneLine(next.title ?? next.id)}`]);
    if (selected && selected.el.props.id !== next.id) {
      const { id, title } = selected.el.props;
      buttons.push([{ frame: id }, "Back", "↩", `Return to ${oneLine(title ?? id)}`]);
    }
  }
  if (view.paused && view.follow) {
    buttons.push(["resume", "Resume", "▶", `Resume following ${oneLine(view.follow)}`]);
  }
  const compact = buttons.reduce((sum, [, text]) => sum + textWidth(text) + 1, -1) > dest.w;
  const spaces = dest.w - buttons.reduce((sum, [, full, short]) => sum + textWidth(compact ? short : full), 0);
  const row = [];
  for (const [i, [action, full, short, label]] of buttons.entries()) {
    const cells = textCells(compact ? short : full, "action");
    if (i > 0 && i <= spaces) {
      row.push(...textCells(" "));
    }
    if (row.length + cells.length > dest.w) {
      break;
    }
    const x = row.length;
    const y = dest.rows.length;
    dest.targets.push({
      kind: "viewport",
      id: `viewport:${key}:${typeof action === "string" ? action : `go:${action.frame}`}`,
      rect: rectOf(x, y, cells.length, 1),
      label,
      viewport: { key, x, y, action },
    });
    row.push(...cells);
  }
  const status = `${Math.round(view.zoom * 100)}%`;
  if (row.length + 2 + status.length <= dest.w) {
    row.push(...textCells(`  ${status}`, "text.muted"));
  }
  if (view.follow && !view.paused && row.length + 12 <= dest.w) {
    row.push(...textCells(" · following", "text.muted"));
  }
  dest.rows.push(padRow(row, dest.w));
}

export function viewport(el: El, width: number, key: string, ctx: Ctx): Block {
  const { children, height, initialZoom, initialFrame, follow } = el.props;
  const child: El = children[0];
  const scene = child.type === "Scene";
  const rows = ctx.services.terminalRows;
  const autoHeight = rows === undefined ? 24 : clamp(Math.floor(rows / 2), 4, 200);
  const h = (height ?? autoHeight) - 1;
  const dest = blank(width, h);
  const { state } = ctx;
  let view = state.viewports.get(key);
  let startZoom: number | undefined;
  if (!view || (view.content === undefined) !== scene) {
    startZoom = initialZoom;
    view = {
      x: 0,
      y: 0,
      w: width,
      h,
      zoom: initialZoom ?? 1,
      fit: scene && initialZoom === undefined && !initialFrame,
      paused: false,
      locate: initialFrame,
    };
    state.viewports.set(key, view);
  } else {
    view.x += (view.w - width) / 2;
    view.y += (view.h - h) / 2;
    view.w = width;
    view.h = h;
  }
  view.follow = follow;
  const screen = rectOf(0, 0, width, h);
  let frames: Frame[] = [];
  if (scene) {
    frames = layoutScene(child, view, ctx, startZoom);
    paintScene(dest, frames, key, Math.round(view.x), Math.round(view.y), ctx);
  } else {
    const content = layoutContent(child, view, `${key}.0`, ctx);
    placeBlock(dest, content, -Math.round(view.x), -Math.round(view.y), screen);
  }
  // Nested viewports own their gestures; ordinary children keep their original click and drag actions.
  for (const t of dest.targets) {
    t.viewport ??= { key, x: t.rect.x, y: t.rect.y };
  }
  dest.targets.push({
    kind: "viewport",
    id: `viewport:${key}`,
    label: "Drag to pan",
    rect: screen,
    viewport: { key, x: 0, y: 0, origin: { x: view.x, y: view.y } },
  });
  toolbar(dest, key, view, frames, state.focusedViewport === key);
  return dest;
}
