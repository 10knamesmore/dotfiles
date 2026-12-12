import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  getKeybindings,
  isKeyRelease,
  matchesKey,
  sliceByColumn,
  visibleWidth,
  type OverlayBounds,
  type ScrollView,
  type TUI,
  type TuiAltScreen,
  type TuiAltScreenOptions,
} from "@earendil-works/pi-tui";
import { getScrollViewBox, getScrollViewsAt, type LayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { ACTION_STYLES, COPIED_LABEL, COPY_LABEL, FEEDBACK_DURATION_MS } from "@dotfiles/pi-ui/action-feedback";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { Highlights } from "../annotations/highlights.js";
import { capture } from "../annotations/locations.js";
import type { AnnotationView } from "../annotations/view.js";
import { SelectionLayout, type Columns } from "./layout.js";

interface Point {
  row: number;
  col: number;
  scrollView?: ScrollView;
  boundary?: boolean;
}

interface Bounds {
  start: Point;
  end: Point;
}

interface Mouse {
  x: number;
  y: number;
  button: number;
  release: boolean;
}

// These methods are private in pi-tui. Keep the overrides local to the mounted renderer.
interface Viewport extends Pick<
  TuiAltScreen,
  "requestRender" | "addInputListener" | "resetTextSelection" | "getCopyOnSelect" | "setCopyOnSelect"
> {
  copySelection: NonNullable<TuiAltScreenOptions["copySelection"]>;
  currentLayout?: LayoutFrame;
  renderedOverlayLayouts: readonly OverlayBounds[];
  isOverlayFocused(): boolean;
  selectionAnchor?: Point;
  selectionPressActive: boolean;
  scrollToEndIndicatorRect?: { row: number; column: number; width: number };
  getSelectionPoint(event: Mouse, scroll?: ScrollView): Point;
  getSelectionBounds(): Bounds | undefined;
  getSelectionColumns(line: string, row: number, bounds: Bounds): Columns;
  handleSelectionMouseEvent(event: Mouse): void;
  handleMouseEvent(event: Mouse): void;
  applySelectionHighlight(text: string): string;
  applySelection(screen: string[], frame: LayoutFrame): string[];
  getActiveSelectionText(): string | undefined;
}

type Tool = "copy" | "quote" | "comment";
interface Button {
  x: number;
  y: number;
  width: number;
  tool: Tool;
}
const labels = { copy: COPY_LABEL, quote: "-[quote]-", comment: "-[comment]-" };
const tools = ["copy", "quote", "comment"] as const;
const feedbackLabels = { pending: "-[wait]-", success: COPIED_LABEL, error: "-[fail]-" };
type CopyFeedback = { state: keyof typeof feedbackLabels; timer?: NodeJS.Timeout };

function covers(area: OverlayBounds, x: number, y: number): boolean {
  return y >= area.row && y < area.row + area.height && x >= area.col && x < area.col + area.width;
}

/** Subtract panels in left-to-right order, including overlapping panels. */
function visibleRuns(obstacles: readonly OverlayBounds[], row: number, start: number, end: number): Columns[] {
  const runs: Columns[] = [];
  for (const area of obstacles) {
    if (area.col >= end) break;
    if (row < area.row || row >= area.row + area.height || area.col + area.width <= start) continue;
    if (start < area.col) runs.push({ start, end: area.col });
    start = area.col + area.width;
  }
  if (start < end) runs.push({ start, end });
  return runs;
}

export function attachSelection(tui: TUI, theme: Theme, pointer: CodeBlockPointer, annotations: AnnotationView) {
  if (tui.mode !== "fullscreen") return { dispose() {}, invalidate() {}, current: () => undefined };
  // Pi's stable proxy binds method calls to the live renderer. Capture that instance for disposal.
  const view = tui.valueOf() as Viewport;
  const copyOnSelect = view.getCopyOnSelect();
  const { handleMouseEvent, getSelectionPoint, applySelection, getActiveSelectionText } = view;
  let cached: SelectionLayout | undefined;
  let dirty = false;
  let buttons: Button[] = [];
  let feedback: CopyFeedback | undefined;
  let pressing: Tool | undefined;
  let hovered: Tool | undefined;
  const leave = () => {
    hovered = undefined;
    view.requestRender();
  };

  function clearFeedback() {
    clearTimeout(feedback?.timer);
    feedback = undefined;
  }

  async function copy(text: string) {
    clearFeedback();
    const attempt: CopyFeedback = { state: "pending" };
    feedback = attempt;
    view.requestRender();
    // Use Pi's clipboard callback directly so the visible button owns the confirmation.
    const result = await view.copySelection(text).catch(() => false);
    if (feedback !== attempt) return;
    attempt.state = result === true ? "success" : "error";
    attempt.timer = setTimeout(() => {
      clearFeedback();
      view.requestRender();
    }, FEEDBACK_DURATION_MS).unref();
    view.requestRender();
  }

  function transcript(frame: LayoutFrame | undefined) {
    const bounds = view.getSelectionBounds();
    const scroll = frame?.primaryScrollView;
    if (!frame || !scroll || !bounds || bounds.start.scrollView !== scroll) {
      cached = undefined;
      return;
    }
    const box = getScrollViewBox(frame, scroll);
    if (!box?.scrollContentLines) return;
    if (
      dirty ||
      cached?.lines !== box.scrollContentLines ||
      cached.first !== bounds.start.row ||
      cached.last !== bounds.end.row
    ) {
      const next = new SelectionLayout(
        box.children[0]!.component,
        box.scrollContentLines,
        bounds.start.row,
        bounds.end.row,
      );
      dirty = false;
      if (cached?.changed(next)) {
        clearFeedback();
        view.resetTextSelection();
        cached = undefined;
        return;
      }
      cached = next;
    }
    const columns = (line: string, row: number) => view.getSelectionColumns(line, row, bounds);
    return { bounds, scroll, box, map: cached, columns };
  }

  const highlights = new Highlights(tui, theme, pointer, annotations);
  annotations.locate = (note) => highlights.locate(() => view.currentLayout, note);
  view.setCopyOnSelect(false);
  view.getSelectionPoint = (event, scroll) => {
    // Pi skips the scroll-view lookup whenever any overlay is visible, even a corner Todo panel.
    // Only the press chooses a coordinate space; later motion and release follow the original anchor.
    const frame = view.currentLayout;
    if (
      !scroll &&
      frame?.primaryScrollView &&
      !event.release &&
      !(event.button & 32) &&
      !view.renderedOverlayLayouts.some((area) => covers(area, event.x, event.y)) &&
      getScrollViewsAt(frame, event.x, event.y)[0] === frame.primaryScrollView
    ) {
      scroll = frame.primaryScrollView;
    }
    return getSelectionPoint.call(view, event, scroll);
  };
  view.handleMouseEvent = (event) => {
    if (annotations.dialog.active) {
      // Preserve a release captured inside the dialog, but never start a second edit underneath it.
      if (event.release || annotations.dialog.contains(event)) handleMouseEvent.call(view, event);
      return;
    }
    const anchor = view.selectionAnchor;
    const left = (event.button & 3) === 0;
    const motion = (event.button & 32) !== 0;
    if (
      view.selectionPressActive &&
      anchor?.scrollView &&
      anchor.scrollView === view.currentLayout?.primaryScrollView &&
      ((motion && left) || event.release)
    ) {
      // Once a text drag starts, controls crossed en route must not consume its release.
      // /reload reapplies Pi's saved copy setting after extension startup.
      if (event.release) view.setCopyOnSelect(false);
      view.handleSelectionMouseEvent(event);
      return;
    }
    const hit = buttons.find((b) => event.y === b.y && event.x >= b.x && event.x < b.x + b.width);
    if (hit && motion && !left) {
      pointer.hover(leave, true);
      if (hovered !== hit.tool) {
        hovered = hit.tool;
        view.requestRender();
      }
      return;
    }
    if (pressing && (motion || event.release)) {
      if (event.release) {
        const tool = pressing;
        pressing = undefined;
        if (hit?.tool !== tool) return;
        if (tool === "copy") {
          const text = view.getActiveSelectionText();
          if (text) void copy(text);
        } else {
          const selected = transcript(view.currentLayout);
          if (!selected) return;
          const quote = capture(selected.box.children[0]!.component, selected.map, selected.columns);
          if (!quote) return;
          clearFeedback();
          buttons = [];
          pointer.leave(leave);
          view.resetTextSelection();
          annotations.add(quote, hit, tool === "comment");
        }
      }
      return;
    }
    if (!motion && !event.release) {
      pressing = left ? hit?.tool : undefined;
      if (pressing) return;
      clearFeedback();
      buttons = [];
      cached = undefined;
    }
    if (!hit && !view.isOverlayFocused() && highlights.mouse(event)) return;
    handleMouseEvent.call(view, event);
  };

  function current() {
    const selection = transcript(view.currentLayout);
    if (!selection) return;
    const { map, bounds, columns } = selection;
    return map.extract(bounds.start.row, bounds.end.row, columns);
  }
  view.getActiveSelectionText = () => {
    if (!view.selectionAnchor?.scrollView || view.selectionAnchor.scrollView !== view.currentLayout?.primaryScrollView)
      return getActiveSelectionText.call(view);
    return current()?.text;
  };

  view.applySelection = (screen, frame) => {
    buttons = [];
    const selection = transcript(frame);
    // Pi has already composited these panels into the screen. Keep them out of both highlight and Copy.
    const obstacles = [...view.renderedOverlayLayouts];
    const indicator = view.scrollToEndIndicatorRect;
    if (indicator) obstacles.push({ row: indicator.row, col: indicator.column, width: indicator.width, height: 1 });
    obstacles.sort((a, b) => a.col - b.col);
    screen = highlights.paint(
      screen,
      frame,
      (y, start, end) => visibleRuns(obstacles, y, start, end),
      !!selection || view.selectionPressActive,
    );
    if (!selection) return applySelection.call(view, screen, frame);
    const { map, bounds, scroll, box, columns } = selection;
    const top = box.rect.y - scroll.scrollTop;
    const bottom = box.clip.y + box.clip.height;
    const first = Math.max(box.clip.y, bounds.start.row + top);
    const last = Math.min(bottom - 1, bounds.end.row + top);
    const result = screen.slice();
    let startRow: number | undefined;
    let endRow = 0;
    let endColumn = 0;
    for (let y = first; y <= last; y++) {
      const line = screen[y];
      if (!line || isImageLine(line)) continue;
      const runs = map
        .ranges(y - top, columns)
        .flatMap(({ start, end }) => visibleRuns(obstacles, y, box.rect.x + start, box.rect.x + end));
      if (!runs.length) continue;
      let painted = "";
      let cursor = 0;
      for (const { start, end } of runs) {
        painted += sliceByColumn(line, cursor, start - cursor, true);
        painted += view.applySelectionHighlight(sliceByColumn(line, start, end - start, true));
        cursor = end;
      }
      result[y] = painted + sliceByColumn(line, cursor, frame.width - cursor, true);
      startRow ??= y;
      endRow = y;
      endColumn = cursor;
    }
    if (startRow !== undefined && !view.selectionPressActive && !annotations.dialog.active) {
      const variants = [
        labels,
        { copy: COPY_LABEL, quote: "[quote]", comment: "[comment]" },
        { copy: "[C]", quote: "[Q]", comment: "[M]" },
      ];
      place: for (const names of variants) {
        const width = visibleWidth(tools.map((tool) => names[tool]).join(" "));
        for (const y of [endRow + 1, startRow - 1, startRow]) {
          if (y < box.clip.y || y >= bottom || isImageLine(result[y]!)) continue;
          const space = visibleRuns(obstacles, y, box.clip.x, box.clip.x + box.clip.width).find(
            (run) => run.end - run.start >= width,
          );
          if (!space) continue;
          let x = Math.max(space.start, Math.min(endColumn, space.end - width));
          for (const tool of tools) {
            const size = visibleWidth(names[tool]);
            const state = tool === "copy" ? feedback?.state : undefined;
            const name = state
              ? size === 3
                ? { pending: "[…]", success: "[✓]", error: "[!]" }[state]
                : feedbackLabels[state]
              : names[tool];
            const label = theme.style(name, ACTION_STYLES[state ?? (hovered === tool ? "active" : "idle")]);
            buttons.push({ tool, x, y, width: size });
            result[y] = compositeTuiLine(result[y]!, label, x, size, frame.width);
            x += size + 1;
          }
          break place;
        }
      }
    }
    return result;
  };

  const removeInput = view.addInputListener((data) => {
    // A focused overlay can close on Esc press, leaving its key release to the transcript.
    if (isKeyRelease(data)) return;
    const scroll = view.selectionAnchor?.scrollView;
    if (
      !scroll ||
      scroll !== view.currentLayout?.primaryScrollView ||
      view.isOverlayFocused() ||
      !view.getSelectionBounds()
    )
      return;
    // An empty, decoration-only drag must not fall through to copying the last assistant reply.
    if (getKeybindings().matches(data, "app.message.copy")) {
      const text = view.getActiveSelectionText();
      if (text && !buttons.length) return;
      if (text) void copy(text);
      return { consume: true };
    }
    if (!matchesKey(data, "escape")) return;
    clearFeedback();
    view.resetTextSelection();
    view.requestRender();
    return { consume: true };
  });
  function dispose() {
    clearFeedback();
    highlights.dispose();
    removeInput();
    pointer.leave(leave);
    view.setCopyOnSelect(copyOnSelect);
    Reflect.deleteProperty(view, "getSelectionPoint");
    Reflect.deleteProperty(view, "handleMouseEvent");
    Reflect.deleteProperty(view, "applySelection");
    Reflect.deleteProperty(view, "getActiveSelectionText");
  }
  return {
    current,
    dispose,
    invalidate() {
      dirty = true;
      highlights.invalidate();
    },
  };
}
