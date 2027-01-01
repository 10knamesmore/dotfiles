import { copyToClipboard, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  hyperlink,
  mixColors,
  replaceControlCharacters,
  rgbColor,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
  ACTION_STYLES,
  ACTIVATION_DURATION_MS,
  beginAction,
  COPIED_LABEL,
  copyWithFeedback,
  COPY_LABEL,
  FEEDBACK_DURATION_MS,
  type ReportAction,
} from "./action-feedback.ts";
import { BlockPreview, inScrollback, type CodeBlockPointer } from "./block-terminal.js";
import { buttonBounds, cursorAction, type CursorAction } from "./code-block-pointer.ts";
import { TargetBindings, type TargetActions } from "./actions.ts";
import { LinkScope } from "./terminal-links.js";
import { collectRows } from "./selection.ts";
export { CodeBlockPointer, inScrollback } from "./block-terminal.js";
export { cursorAction, type CursorAction } from "./code-block-pointer.ts";

/** Apply Pi's Markdown margin without measuring or padding over Kitty image placements. */
export class PaddedCodeBlock extends Container {
  private cached?: { source: readonly string[]; prefix: string; lines: readonly string[] };
  private inset = 0;

  selectionRows(first?: number, last?: number) {
    return collectRows(this.children[0]!, this.inset, first, last);
  }

  constructor(
    component: Component,
    private readonly paddingX: number,
    private readonly paint?: (line: string) => string,
  ) {
    super();
    this.addChild(component);
  }

  override render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2 * this.paddingX);
    const source = super.render(inner);
    const prefix = " ".repeat(Math.min(this.paddingX, Math.max(0, width - inner)));
    this.inset = prefix.length;
    if (!prefix && !this.paint) {
      return source;
    }
    if (source !== this.cached?.source || prefix !== this.cached.prefix) {
      this.cached = { source, prefix, lines: source.map((line) => prefix + (this.paint ? this.paint(line) : line)) };
    }
    return this.cached.lines;
  }

  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    const width = Math.max(1, event.width - 2 * this.paddingX);
    const x = event.x - Math.min(this.paddingX, Math.max(0, event.width - width));
    if (x < 0 || x >= width) {
      return undefined;
    }
    return super.handleMouse({ ...event, x, width });
  }
}

function bodyInset(width: number) {
  if (width >= 5) {
    return 2;
  }
  if (width >= 3) {
    return 1;
  }
  return 0;
}

export function codeBlockBodyWidth(width: number): number {
  return Math.max(1, width - 2 * bodyInset(width));
}

export interface CodeBlockTarget {
  id: string;
  rect: { x: number; y: number; w: number; h: number };
  cells?: readonly (readonly [number, number])[];
}

export interface BlockPoint {
  x: number;
  y: number;
}

interface DragGesture {
  startOn: "press" | "move";
  handle(phase: "start" | "move" | "end" | "cancel", start: BlockPoint, current: BlockPoint): void;
}

export function targetAt<T extends CodeBlockTarget>(
  targets: readonly T[],
  x: number,
  y: number,
  enabled?: (target: T) => boolean,
): T | undefined {
  let nearest: T | undefined;
  let smallestArea = Infinity;
  for (const target of targets) {
    if (enabled && !enabled(target)) {
      continue;
    }
    if (target.cells?.some(([column, row]) => column === x && row === y)) {
      return target;
    }
    const rect = target.rect;
    if (x < rect.x || x >= rect.x + rect.w || y < rect.y || y >= rect.y + rect.h) {
      continue;
    }
    const area = rect.w * rect.h;
    if (area < smallestArea) {
      nearest = target;
      smallestArea = area;
    }
  }
  return nearest;
}

export interface CodeBlockControl extends Omit<CodeBlockTarget, "cells"> {
  kind: "source" | "copy" | "fold";
  label: string;
  control: true;
}

type OpenView = "rendered" | "source";
type CodeBlockView = OpenView | "hidden";

export interface CodeBlockBodyAppearance<T extends CodeBlockTarget> {
  hovered: T | undefined;
  activated?: T;
  control: CodeBlockControl | undefined;
  link?: (target: T) => string | undefined;
}

interface BodyLines {
  lines: readonly string[];
  /** These rows already fill the body width, including cursor advances over terminal images. */
  imageRows?: ReadonlySet<number>;
}

type CopyText = string | (() => string | undefined);
export type CodeBlockBody<T extends CodeBlockTarget> =
  | (BodyLines & { copyText?: CopyText })
  | {
      targets: readonly T[];
      actions?: TargetActions<T>;
      draw(appearance: CodeBlockBodyAppearance<T>): BodyLines;
      copyText: CopyText;
    };

interface FrameOptions<T extends CodeBlockTarget> {
  title: string;
  theme: Theme;
  source(): string;
  /** Keep the original data available from both the rendered view and /copy. */
  copySource?: boolean;
  renderBody(width: number): CodeBlockBody<T>;
  renderFailure?(error: unknown, width: number): { line: string; target: T };
  requestRender(): void;
  pointer: CodeBlockPointer;
  copy?: typeof copyToClipboard;
  interaction?: {
    enabled(target: T): boolean;
    clickable(target: T): boolean;
    /** A discrete action's identity within the current block. Drag-only targets have none. */
    linkId(target: T): string | undefined;
    busy(): boolean;
    /** Mouse coordinates are relative to the target. Terminal links provide no coordinates. */
    activate(target: T, shift: boolean, report?: ReportAction, point?: BlockPoint): void;
    wheel?(target: T, point: BlockPoint, delta: number): boolean;
    hover?(previous?: T, current?: T): void;
    /** Coordinates stay relative to the original target throughout capture. */
    drag?(target: T): DragGesture | undefined;
    viewChanged(): void;
    viewNotice?(): string | undefined;
  };
}

interface ControlLabel {
  kind: CodeBlockControl["kind"];
  label: string;
  text: string;
  short: string;
}

function headerLayout(width: number, controls: readonly ControlLabel[]) {
  const room = Math.max(1, width - 2);
  const labels = controls.map((control) => ({
    ...control,
    text: room < 5 ? control.short : truncateToWidth(control.text, room),
  }));
  const total = labels.reduce((sum, control) => sum + visibleWidth(control.text) + 1, -1);
  const inline = room >= total + 10;
  const start = Math.min(1, width - room);
  let x = inline ? width - total - 1 : start;
  let y = inline ? 0 : 1;
  const targets = labels.map(({ kind, label, text }) => {
    const w = visibleWidth(text);
    if (x + w > start + room) {
      x = start;
      y++;
    }
    const result = { id: `frame:${kind}`, kind, label, control: true as const, rect: { x, y, w, h: 1 }, text };
    x += w + 1;
    return result;
  });
  return { targets, titleWidth: inline ? room - total - 1 : width - 2, height: y + 1 };
}

const borderRule = (width: number) => "─".repeat(Math.max(0, width));

function renderHeader(
  width: number,
  title: string,
  header: ReturnType<typeof headerLayout>,
  border: (text: string) => string,
  style: (control: CodeBlockControl, text: string) => string,
): string[] {
  const name = truncateToWidth(`─ ${title} `, Math.max(0, header.titleWidth), "");
  return Array.from({ length: header.height }, (_, y) => {
    const side = width >= 3;
    let row: string;
    if (y === 0) {
      row = border("╭" + name);
    } else {
      row = side ? border("│") : "";
    }
    let x = visibleWidth(row);
    for (const target of header.targets) {
      if (target.rect.y !== y) {
        continue;
      }
      const gap = target.rect.x - x;
      row += y === 0 ? border(borderRule(gap)) : " ".repeat(gap);
      row += style(target, target.text);
      x = target.rect.x + target.rect.w;
    }
    if (y === 0) {
      return width > 1 ? row + border(borderRule(width - x - 1) + "╮") : row;
    }
    return side ? row + " ".repeat(width - x - 1) + border("│") : row;
  });
}

function isControl<T extends CodeBlockTarget>(target: T | CodeBlockControl): target is CodeBlockControl {
  return "control" in target && target.control === true;
}

export class CodeBlockFrame<T extends CodeBlockTarget = never> {
  private openView: OpenView = "rendered";
  private hidden = false;
  private copyFeedback: { view: OpenView; copied: boolean } | undefined;
  private copyTimer: ReturnType<typeof setTimeout> | undefined;
  private copyAttempt = 0;
  private activated?: string;
  private activationTimer?: ReturnType<typeof setTimeout>;
  private hovered: string | null = null;
  private hoverCell?: { x: number; y: number };
  private hoverTarget?: T;
  private dragTarget?: { pressed: T; gesture: DragGesture; start: BlockPoint; current: BlockPoint; active: boolean };
  private width: number | undefined;
  private body: CodeBlockBody<T> | undefined;
  private bodyTop = 0;
  private bodyTargets: readonly T[] = [];
  private readonly bindings = new TargetBindings(
    () => this.redraw(),
    () => this.regular && !!this.lines && !this.options.interaction?.busy(),
  );
  private controls: CodeBlockControl[] = [];
  private lines: string[] | undefined;
  private disposed = false;
  private regular = false;
  private interacted = false;
  private links?: LinkScope;
  private anchor?: { url: string; row: number };
  private activeIds = new Set<string>();
  private history?: {
    width: number;
    lines: string[];
    preview: BlockPreview;
    ids: ReadonlySet<string>;
    text: string | undefined;
  };

  constructor(private readonly options: FrameOptions<T>) {}

  private readonly leave = () => {
    this.hoverCell = undefined;
    this.hovered = null;
    this.notifyHover();
    this.redraw();
  };

  clearHover(): void {
    this.options.pointer.leave(this.leave);
  }

  invalidate({ externalUpdate = false } = {}): void {
    // Asynchronous updates can reach scrollback even before the first click.
    if (this.interacted || externalUpdate) {
      this.pinHistory();
    }
    this.body = undefined;
    this.lines = undefined;
  }

  private redraw(): void {
    this.lines = undefined;
    if (!this.disposed) {
      this.options.requestRender();
    }
  }

  private get view(): CodeBlockView {
    return this.hidden ? "hidden" : this.openView;
  }

  private renderedBody(width: number): CodeBlockBody<T> {
    return (this.body ??= this.options.renderBody(width));
  }

  copyRenderedText(): string | undefined {
    if (this.width === undefined || this.disposed) {
      return undefined;
    }
    try {
      if (this.options.copySource) {
        return this.options.source();
      }
      const body = this.renderedBody(codeBlockBodyWidth(this.width));
      if (typeof body.copyText === "function") {
        return body.copyText();
      }
      return body.copyText ?? ("lines" in body ? body.lines.map(stripTerminalSequences).join("\n") : undefined);
    } catch {
      return undefined;
    }
  }

  render(width: number): string[] {
    if (this.disposed || width <= 0) {
      return [];
    }
    const tui = this.options.pointer.tui;
    const regular = tui?.mode === "regular";
    if (this.width !== width || this.regular !== regular) {
      this.cancelDrag();
      this.clearHover();
      this.interacted = false;
      this.activated = undefined;
      clearTimeout(this.activationTimer);
      // Pi restores the previous main screen, including its scrollback, after leaving fullscreen.
      if (regular && this.history && this.history.width !== width) {
        this.history.preview.dispose();
        this.history = undefined;
      }
      this.invalidate();
      this.width = width;
      this.regular = regular;
    }
    const history = regular ? this.history : undefined;
    if (history && !history.preview.visible) {
      return history.lines;
    }
    if (this.lines) {
      return history?.lines ?? this.lines;
    }
    if (regular) {
      this.links ??= new LinkScope(tui);
    }
    const ids = new Set(history?.ids);
    this.anchor = undefined;
    try {
      this.lines = this.draw(width, ids);
    } catch (error) {
      ids.clear();
      history?.ids.forEach((id) => ids.add(id));
      this.anchor = undefined;
      this.controls = [];
      this.bodyTargets = [];
      this.bindings.clear();
      if (this.options.renderFailure) {
        const inset = bodyInset(width);
        const { line, target } = this.options.renderFailure(error, codeBlockBodyWidth(width));
        this.bodyTop = 0;
        this.bodyTargets = [target];
        const url = regular ? this.link(target, ids) : undefined;
        this.lines = [" ".repeat(inset) + (url ? hyperlink(line, url) : line)];
      } else {
        const message = String(error instanceof Error ? error.message : error)
          .replace(/\s+/g, " ")
          .slice(0, 120);
        this.lines = [
          truncateToWidth(this.options.theme.fg("error", `! Could not draw ${this.options.title}: ${message}`), width),
        ];
      }
    }
    if (regular) {
      this.links!.retain(ids);
      this.activeIds = ids;
    }
    return history?.lines ?? this.lines;
  }

  private pinHistory(): void {
    const { pointer, theme } = this.options;
    const tui = pointer.tui;
    if (this.history || !this.lines || !this.anchor || !this.width || tui?.mode !== "regular") {
      return;
    }
    if (!inScrollback(tui, this.anchor.url, this.anchor.row)) {
      return;
    }
    const ids = this.activeIds;
    const preview = new BlockPreview(
      tui,
      theme,
      () => this.lines ?? [],
      () => this.links?.retain(ids),
    );
    this.history = {
      width: this.width,
      lines: this.lines,
      preview,
      ids,
      text: this.view === "source" ? this.options.source() : this.copyRenderedText(),
    };
    // A frozen button can reopen the live block, but must never dispatch a later React callback.
    const reopen = () => {
      if (this.history?.preview !== preview || preview.visible || this.options.interaction?.busy()) {
        return;
      }
      preview.show();
      beginAction(tui)?.("active", "Preview");
      this.redraw();
    };
    for (const id of ids) {
      if (id.startsWith("body:")) {
        this.links?.url(id, reopen);
      }
    }
  }

  private flash(id: string): void {
    this.activated = id;
    clearTimeout(this.activationTimer);
    this.activationTimer = setTimeout(() => {
      // The action itself can push the highlighted row into scrollback.
      this.pinHistory();
      this.activated = undefined;
      this.redraw();
    }, ACTIVATION_DURATION_MS).unref();
  }

  private link(target: CodeBlockControl | T, ids: Set<string>): string | undefined {
    const { interaction, pointer } = this.options;
    const view = this.view;
    const control = isControl(target);
    const key = control ? target.id : interaction?.linkId(target);
    if (key === undefined || (!control && (!interaction?.enabled(target) || !this.clickable(target)))) {
      return;
    }
    const action = control ? `header:${view}:${key}` : `body:${key}`;
    const id = this.history ? `preview:${action}` : action;
    ids.add(id);
    const url = this.links!.url(id, () => {
      const tui = pointer.tui;
      if (tui?.mode !== "regular" || !this.regular || this.disposed || interaction?.busy()) {
        return;
      }
      if (!this.lines && !this.history?.ids.has(id)) {
        return;
      }
      if (
        !control &&
        (!interaction?.enabled(target) || !this.clickable(target) || interaction.linkId(target) !== key)
      ) {
        return;
      }
      const report = beginAction(tui);
      if (control && target.kind === "copy") {
        if (this.history?.ids.has(id)) {
          return void this.copyText(this.history.text, report);
        }
        if (!this.anchor || !inScrollback(tui, this.anchor.url, this.anchor.row)) {
          this.flash(target.id);
          this.redraw();
        }
        this.activate(target, false, report);
        return;
      }
      this.pinHistory();
      // The frozen header keeps its printed commands even after the live preview changes view.
      if (control && this.history?.ids.has(id)) {
        this.hidden = view === "hidden";
        if (view !== "hidden") {
          this.openView = view;
        }
      }
      this.history?.preview.show(control ? 0 : this.bodyTop + target.rect.y);
      this.flash(target.id);
      this.activate(target, false, report);
      this.interacted = true;
      this.redraw();
    });
    if (url && !this.anchor) {
      this.anchor = { url, row: target.rect.y };
    }
    return url;
  }

  private draw(width: number, ids: Set<string>): string[] {
    const { theme } = this.options;
    const available = codeBlockBodyWidth(width);
    const view = this.view;
    let body: CodeBlockBody<T> | undefined;
    if (view === "source") {
      body = { lines: this.sourceLines(available) };
    } else if (view === "rendered") {
      body = this.renderedBody(available);
    }
    const feedback = !this.regular && this.copyFeedback?.view === view ? this.copyFeedback : undefined;
    const borderColor = mixColors(theme.colors.muted, rgbColor(0, 0, 0), 0.4, "srgb");
    const border = (text: string) => theme.style(text, { fg: borderColor });
    const inset = bodyInset(width);
    const left = inset ? border(inset === 2 ? "│ " : "│") : "";
    const right = inset ? border(inset === 2 ? " │" : "│") : "";
    const bodyRow = (text: string, image = false) =>
      left + (image ? text : truncateToWidth(text, available, "…", true)) + right;
    const labels: ControlLabel[] = [
      {
        kind: "source",
        label: view === "source" ? "show rendered block" : "view source",
        text: view === "source" ? "-[rendered]-" : "-[source]-",
        short: view === "source" ? "R" : "S",
      },
    ];
    if (view !== "hidden") {
      labels.push({
        kind: "copy",
        label: view === "source" || this.options.copySource ? "copy source" : "copy rendered block as text",
        text: feedback?.copied ? COPIED_LABEL : COPY_LABEL,
        short: feedback?.copied ? "✓" : "C",
      });
    }
    labels.push({
      kind: "fold",
      label: view === "hidden" ? "show block" : "hide block",
      text: view === "hidden" ? "-[show]-" : "-[hide]-",
      short: view === "hidden" ? "+" : "-",
    });
    const header = headerLayout(width, labels);
    this.bodyTop = header.height;
    this.controls = header.targets;
    this.bodyTargets = body && "targets" in body ? body.targets : [];
    const actions = body && "targets" in body ? body.actions : undefined;
    const enabled = this.options.interaction?.enabled;
    this.bindings.update(actions && enabled ? this.bodyTargets.filter(enabled) : this.bodyTargets, actions);
    if (this.hoverCell) {
      this.updateHover(this.hoverCell);
    }
    const style = (control: CodeBlockControl, text: string) => {
      const active = control.id === this.hovered || control.id === this.activated;
      const copied = control.kind === "copy" && feedback?.copied;
      let appearance: keyof typeof ACTION_STYLES = "idle";
      if (copied) {
        appearance = "success";
      } else if (active) {
        appearance = "active";
      }
      const label = theme.style(text, ACTION_STYLES[appearance]);
      const url = this.regular ? this.link(control, ids) : undefined;
      return url ? hyperlink(label, url) : label;
    };
    const lines = renderHeader(width, theme.fg("borderMuted", this.options.title), header, border, style);
    if (body) {
      let drawing: BodyLines;
      if ("draw" in body) {
        const active =
          actions &&
          body.targets.find((target) => {
            const state = this.bindings.get(target.id)?.binding.appearance;
            return state && state !== "idle";
          });
        drawing = body.draw({
          hovered: body.targets.find((target) => target.id === this.hovered),
          activated: active ?? body.targets.find((target) => target.id === this.activated),
          control: this.controls.find((target) => target.id === this.hovered),
          link: this.regular
            ? (target) => {
                const bound = this.bindings.get(target.id);
                return bound ? bound.url : this.link(target, ids);
              }
            : undefined,
        });
      } else {
        drawing = body;
      }
      drawing.lines.forEach((line, row) => lines.push(bodyRow(line, drawing.imageRows?.has(row))));
    }
    if (view !== "rendered") {
      const notice = this.options.interaction?.viewNotice?.();
      if (notice) {
        lines.push(bodyRow(notice));
      }
    }
    if (feedback && !feedback.copied) {
      lines.push(bodyRow(theme.fg("error", "Could not write to the clipboard.")));
    }
    lines.push(border(width > 1 ? `╰${borderRule(width - 2)}╯` : "╰"));
    return lines;
  }

  private sourceLines(width: number): string[] {
    const { source, theme } = this.options;
    return source()
      .split(/\r\n|\n|\r/)
      .flatMap((line) => {
        const code = replaceControlCharacters(line.replaceAll("\t", "  "));
        return wrapTextWithAnsi(theme.fg("mdCode", code), width);
      });
  }

  private hit(x: number, y: number): T | CodeBlockControl | undefined {
    if (y < this.bodyTop) {
      return targetAt(this.controls, x, y);
    }
    const width = this.width!;
    x -= bodyInset(width);
    if (x < 0 || x >= codeBlockBodyWidth(width)) {
      return undefined;
    }
    return targetAt(this.bodyTargets, x, y - this.bodyTop, this.options.interaction?.enabled);
  }

  private clickable(target: T | CodeBlockControl): boolean {
    return isControl(target) || !!this.bindings.get(target.id) || !!this.options.interaction?.clickable(target);
  }

  private notifyHover(current?: T): void {
    const previous = this.hoverTarget;
    this.hoverTarget = current;
    if (!this.disposed && previous?.id !== current?.id) {
      this.options.interaction?.hover?.(previous, current);
    }
  }

  private point(target: T, event: BlockPoint): BlockPoint {
    return { x: event.x - bodyInset(this.width!) - target.rect.x, y: event.y - this.bodyTop - target.rect.y };
  }

  private cancelDrag(): void {
    const capture = this.dragTarget;
    this.dragTarget = undefined;
    if (capture?.active) {
      capture.gesture.handle("cancel", capture.start, capture.current);
    }
  }

  private updateHover(cell: { x: number; y: number }, target = this.hit(cell.x, cell.y)): void {
    if (!target) {
      return this.clearHover();
    }
    this.options.pointer.hover(this.leave, this.clickable(target));
    this.hoverCell = { x: cell.x, y: cell.y };
    this.hovered = target.id;
  }

  private handleCursor(event: TuiMouseEvent, cursor: CursorAction) {
    const target = this.hit(event.x, event.y);
    if (target && this.clickable(target)) {
      const control = isControl(target);
      const bound = !control && this.bindings.get(target.id);
      const x = target.rect.x + (control ? 0 : bodyInset(this.width!));
      const w = target.rect.w;
      if (bound) {
        if (!this.options.interaction?.busy()) {
          const result = bound.binding.mouse(event, false, { x, w });
          if (result) {
            return result;
          }
        }
      } else {
        const activate = () => {
          this.activate(target, false, undefined, event);
          this.redraw();
        };
        const button = control || ("kind" in target && target.kind === "button");
        const result = cursor("button", activate, button ? buttonBounds(event, x, w) : undefined);
        if (result) {
          return result;
        }
      }
    }
    const fold = this.controls.find((control) => control.kind === "fold");
    if (!fold) {
      return;
    }
    return cursor({ expanded: !this.hidden }, () => {
      this.activate(fold, false);
      this.redraw();
    });
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.disposed || this.width === undefined) {
      return undefined;
    }
    try {
      const cursor = cursorAction(event);
      if (cursor) {
        return this.handleCursor(event, cursor);
      }
      // Several input reports can arrive before Pi paints the callbacks' new layout.
      if (!this.body && this.view === "rendered") {
        this.render(this.width);
      }
      if (event.type === "press" || event.type === "move") {
        this.cancelDrag();
      }
      const capture = this.dragTarget;
      if (capture && (event.type === "drag" || event.type === "release")) {
        const { pressed, gesture, start, current } = capture;
        const point = this.point(pressed, event);
        if (point.x !== current.x || point.y !== current.y) {
          if (!capture.active) {
            capture.active = true;
            gesture.handle("start", start, start);
          }
          capture.current = point;
          gesture.handle("move", start, point);
        }
        if (event.type === "release") {
          this.dragTarget = undefined;
          if (capture.active) {
            gesture.handle("end", start, point);
          }
        }
      }
      const target = this.hit(event.x, event.y);
      if (event.type !== "wheel" && event.type !== "click") {
        const previous = this.hovered;
        this.updateHover(event, target);
        this.notifyHover(target && !isControl(target) ? target : undefined);
        if (target && this.hovered !== previous) {
          this.redraw();
        }
      }
      if (capture && (event.type === "drag" || event.type === "release")) {
        return { handled: true, render: true };
      }
      if (!target) {
        return undefined;
      }
      if (event.type === "wheel") {
        if (
          !isControl(target) &&
          event.wheelDelta &&
          this.options.interaction?.wheel?.(target, this.point(target, event), event.wheelDelta)
        ) {
          return { handled: true, render: true };
        }
        return undefined;
      }
      if (event.type === "move") {
        return { handled: true, render: false };
      }
      if (event.button !== "left" || !this.clickable(target)) {
        return undefined;
      }
      if (event.type === "press" && !isControl(target)) {
        const gesture = this.options.interaction?.drag?.(target);
        if (gesture) {
          const start = this.point(target, event);
          const active = gesture.startOn === "press";
          this.dragTarget = { pressed: target, gesture, start, current: start, active };
          if (active) {
            gesture.handle("start", start, start);
          }
          return { handled: true, capture: true, render: active };
        }
      }
      const bound = !isControl(target) && this.bindings.get(target.id);
      if (bound) {
        if (this.options.interaction?.busy()) {
          return;
        }
        return bound.binding.mouse(event, bound.binding.action.kind === "open");
      }
      if (event.type === "press") {
        return { handled: true, render: false };
      }
      if (event.type === "click") {
        this.activate(target, event.shift ?? false, undefined, event);
        this.redraw();
        return { handled: true, render: true };
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private activate(target: T | CodeBlockControl, shift: boolean, report?: ReportAction, event?: BlockPoint): void {
    if (!isControl(target)) {
      this.options.interaction?.activate(target, shift, report, event && this.point(target, event));
      return;
    }
    switch (target.kind) {
      case "copy": {
        if (!this.hidden) {
          void this.copyText(this.openView === "source" ? this.options.source() : this.copyRenderedText(), report);
        }
        break;
      }
      case "fold": {
        this.hidden = !this.hidden;
        report?.("success", this.hidden ? "Block hidden" : "Block shown");
        break;
      }
      case "source": {
        this.openView = this.hidden || this.openView === "rendered" ? "source" : "rendered";
        this.hidden = false;
        report?.("active", this.openView === "source" ? "Source" : "Rendered");
        break;
      }
    }
    if (target.kind !== "copy") {
      this.cancelDrag();
      this.clearHover();
      this.hovered = null;
      this.controls = [];
      this.bodyTargets = [];
      this.bindings.clear();
      this.options.interaction?.viewChanged();
    }
  }

  private async copyText(text: string | undefined, report?: ReportAction): Promise<void> {
    const view = this.openView;
    if (text === undefined) {
      return report?.("error", "Copy failed");
    }
    const copy = this.options.copy ?? copyToClipboard;
    if (report) {
      return copyWithFeedback(report, () => copy(text));
    }
    const attempt = ++this.copyAttempt;
    let copied = false;
    try {
      await copy(text);
      copied = true;
    } catch {
      // Display the result of the latest attempt below the block.
    }
    if (this.disposed || attempt !== this.copyAttempt) {
      return;
    }
    if (this.regular) {
      return;
    }
    clearTimeout(this.copyTimer);
    this.copyFeedback = { view, copied };
    this.copyTimer = setTimeout(() => {
      this.copyFeedback = undefined;
      this.redraw();
    }, FEEDBACK_DURATION_MS);
    this.copyTimer.unref();
    this.redraw();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.dragTarget = undefined;
    this.interacted = false;
    this.history?.preview.dispose();
    this.history = undefined;
    this.links?.dispose();
    this.bindings.clear();
    clearTimeout(this.activationTimer);
    clearTimeout(this.copyTimer);
    this.options.pointer.leave(this.leave);
    this.invalidate();
    this.bodyTargets = [];
    this.controls = [];
  }
}
