import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  getKeybindings,
  isKeyRelease,
  matchesKey,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
  type OverlayBounds,
  type ScrollView,
  type TUI,
  type TuiAltScreen,
  type TuiAltScreenOptions,
} from "@earendil-works/pi-tui";
import { getScrollViewBox, getScrollViewsAt, type LayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import {
  ACTION_STYLES,
  ACTIVATION_DURATION_MS,
  COPIED_LABEL,
  COPY_LABEL,
  FEEDBACK_DURATION_MS,
} from "@dotfiles/pi-ui/action-feedback";
import { Buttons, type ButtonEvent } from "@dotfiles/pi-ui/buttons";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { Highlights } from "../annotations/highlights.js";
import { capture } from "../annotations/locations.js";
import type { AnnotationView } from "../annotations/view.js";
import type { PromptEditor } from "../component.js";
import { Vim } from "../vim/index.js";
import type { Span } from "../vim/range.js";
import { attachCursor } from "../vim/viewport.js";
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
interface Viewport extends Pick<TuiAltScreen, "requestRender" | "addInputListener" | "resetTextSelection" | "flash"> {
  copySelection: NonNullable<TuiAltScreenOptions["copySelection"]>;
  currentLayout?: LayoutFrame;
  renderedOverlayLayouts: readonly OverlayBounds[];
  mouseCapture?: unknown;
  mousePressTarget?: unknown;
  isOverlayFocused(): boolean;
  selectionAnchor?: Point;
  selectionFocus?: Point;
  clearTextSelection(): void;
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

function buttonEvent(event: Mouse): ButtonEvent {
  const button = (["left", "middle", "right", "none"] as const)[event.button & 3]!;
  let type: ButtonEvent["type"];
  if (event.release) {
    type = "release";
  } else if (!(event.button & 32)) {
    type = "press";
  } else if (button === "none") {
    type = "move";
  } else {
    type = "drag";
  }
  return { x: event.x, y: event.y, type, button };
}
const labels = { copy: COPY_LABEL, quote: "-[quote]-", comment: "-[comment]-" };
const tools = ["copy", "quote", "comment"] as const;
const feedbackLabels = { pending: "-[wait]-", success: COPIED_LABEL, error: "-[fail]-" };
const compactFeedbackLabels = { pending: "[…]", success: "[✓]", error: "[!]" };
type CopyFeedback = { state: keyof typeof feedbackLabels; timer?: NodeJS.Timeout; yank?: Span };

function covers(area: OverlayBounds, x: number, y: number): boolean {
  return y >= area.row && y < area.row + area.height && x >= area.col && x < area.col + area.width;
}

/** Subtract panels in left-to-right order, including overlapping panels. */
function visibleRuns(obstacles: readonly OverlayBounds[], row: number, start: number, end: number): Columns[] {
  const runs: Columns[] = [];
  for (const area of obstacles) {
    if (area.col >= end) {
      break;
    }
    if (row < area.row || row >= area.row + area.height || area.col + area.width <= start) {
      continue;
    }
    if (start < area.col) {
      runs.push({ start, end: area.col });
    }
    start = area.col + area.width;
  }
  if (start < end) {
    runs.push({ start, end });
  }
  return runs;
}

export function attachSelection(
  tui: TUI,
  ctx: ExtensionContext,
  pointer: CodeBlockPointer,
  annotations: AnnotationView,
  editor: PromptEditor,
) {
  if (tui.mode !== "fullscreen") {
    return { vim: undefined, dispose() {}, invalidate() {}, current: () => undefined };
  }
  const theme = ctx.ui.theme;
  // Pi's stable proxy binds method calls to the live renderer. Capture that instance for disposal.
  const view = tui.valueOf() as Viewport;
  const { handleMouseEvent, getSelectionPoint, applySelection, getActiveSelectionText } = view;
  let cached: SelectionLayout | undefined;
  let dirty = false;
  const buttons = new Buttons(tui, theme, pointer);
  let feedback: CopyFeedback | undefined;
  const vim = new Vim(tui, ctx, pointer, editor, (tool, span, at) => activate(tool, at, span));
  const cursor = attachCursor(tui, theme, vim);

  function clearFeedback() {
    clearTimeout(feedback?.timer);
    feedback = undefined;
  }

  async function copy(text: string, yank?: Span) {
    clearFeedback();
    const attempt: CopyFeedback = { state: "pending" };
    feedback = attempt;
    view.requestRender();
    // Use Pi's clipboard callback directly so the visible button owns the confirmation.
    const result = await view.copySelection(text).catch(() => false);
    if (feedback !== attempt) {
      return;
    }
    attempt.state = result === true ? "success" : "error";
    if (result === true) {
      attempt.yank = yank;
    }
    if (yank || !buttons.length) {
      view.flash(result === true ? "Copied" : "Copy failed");
    }
    const duration = yank ? ACTIVATION_DURATION_MS : FEEDBACK_DURATION_MS;
    attempt.timer = setTimeout(() => {
      clearFeedback();
      view.requestRender();
    }, duration).unref();
    view.requestRender();
  }

  function transcript(frame: LayoutFrame | undefined, span = vim.selection) {
    const scroll = frame?.primaryScrollView;
    const bounds = span
      ? { start: { row: span.first, col: 0, scrollView: scroll }, end: { row: span.last, col: 0, scrollView: scroll } }
      : view.getSelectionBounds();
    if (!frame || !scroll || !bounds || bounds.start.scrollView !== scroll) {
      cached = undefined;
      return;
    }
    const box = getScrollViewBox(frame, scroll);
    if (!box?.scrollContentLines) {
      return;
    }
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
      if (!span && cached?.changed(next)) {
        clearFeedback();
        view.resetTextSelection();
        cached = undefined;
        return;
      }
      cached = next;
    }
    const columns = span?.columns ?? ((line: string, row: number) => view.getSelectionColumns(line, row, bounds));
    return { bounds, scroll, box, map: cached, columns };
  }

  const highlights = new Highlights(tui, theme, pointer, annotations);
  annotations.locate = (note) => highlights.locate(() => view.currentLayout, note);
  function activate(tool: (typeof tools)[number], at: { x: number; y: number }, span?: Span) {
    const selected = transcript(view.currentLayout, span);
    if (!selected) {
      return;
    }
    if (tool === "copy") {
      const { map, columns } = selected;
      const text = map.extract(map.first, map.last, columns)?.text;
      if (text) {
        void copy(text, span);
      }
      return;
    }
    const quote = capture(selected.box.children[0]!.component, selected.map, selected.columns);
    if (!quote) {
      return;
    }
    clearFeedback();
    buttons.reset();
    view.resetTextSelection();
    vim.clearVisual();
    annotations.add(quote, at, tool === "comment");
  }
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
    // A captured widget keeps its drag and release when the pointer crosses the transcript.
    if (view.mousePressTarget || view.mouseCapture) {
      return handleMouseEvent.call(view, event);
    }
    if (annotations.dialog.active) {
      if (annotations.dialog.contains(event)) {
        handleMouseEvent.call(view, event);
      }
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
      view.handleSelectionMouseEvent(event);
      if (event.release && view.selectionFocus && view.getSelectionBounds() && editor.focused) {
        const focus = view.selectionFocus;
        const point = (p: Point) => ({ row: p.row, col: p.col - (p.boundary ? 1 : 0) });
        vim.mouse(point(anchor), point(focus));
        view.clearTextSelection();
      }
      return;
    }
    const input = buttonEvent(event);
    if (!view.isOverlayFocused() && buttons.handle(input)) {
      return;
    }
    if (!motion && !event.release) {
      clearFeedback();
      buttons.reset();
      cached = undefined;
    }
    if (!view.isOverlayFocused() && highlights.mouse(input)) {
      return;
    }
    if (input.type === "press" && left && !view.isOverlayFocused()) {
      const frame = view.currentLayout;
      const scroll = frame?.primaryScrollView;
      if (
        frame &&
        scroll &&
        getScrollViewsAt(frame, event.x, event.y)[0] === scroll &&
        !view.renderedOverlayLayouts.some((area) => covers(area, event.x, event.y))
      ) {
        vim.mouse(view.getSelectionPoint(event, scroll));
      }
    }
    handleMouseEvent.call(view, event);
  };

  function current() {
    const selection = transcript(view.currentLayout);
    if (!selection) {
      return;
    }
    const { map, bounds, columns } = selection;
    return map.extract(bounds.start.row, bounds.end.row, columns);
  }
  view.getActiveSelectionText = () => {
    const anchor = view.selectionAnchor;
    if (anchor && (!anchor.scrollView || anchor.scrollView !== view.currentLayout?.primaryScrollView)) {
      return getActiveSelectionText.call(view);
    }
    return current()?.text;
  };

  view.applySelection = (screen, frame) => {
    vim.layout(frame);
    buttons.begin();
    const visual = vim.paintedSelection;
    const yank = !visual && vim.blockCursor ? feedback?.yank : undefined;
    const selection = transcript(frame, visual ?? yank);
    // Pi has already composited these panels into the screen. Keep them out of both highlight and Copy.
    const obstacles = [...view.renderedOverlayLayouts];
    const indicator = view.scrollToEndIndicatorRect;
    if (indicator) {
      obstacles.push({ row: indicator.row, col: indicator.column, width: indicator.width, height: 1 });
    }
    obstacles.sort((a, b) => a.col - b.col);
    const visible = (y: number, start: number, end: number) => visibleRuns(obstacles, y, start, end);
    screen = highlights.paint(screen, frame, visible, !!selection || view.selectionPressActive);
    cursor.paint(screen, frame, visible);
    if (!selection) {
      return applySelection.call(view, screen, frame);
    }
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
      if (!line || isImageLine(line)) {
        continue;
      }
      const runs = map
        .ranges(y - top, columns)
        .flatMap(({ start, end }) => visibleRuns(obstacles, y, box.rect.x + start, box.rect.x + end));
      if (!runs.length) {
        continue;
      }
      let painted = "";
      let cursor = 0;
      for (const { start, end } of runs) {
        painted += sliceByColumn(line, cursor, start - cursor, true);
        const text = sliceByColumn(line, start, end - start, true);
        painted += yank
          ? theme.style(stripTerminalSequences(text), { fg: "success", inverse: true })
          : view.applySelectionHighlight(text);
        cursor = end;
      }
      result[y] = painted + sliceByColumn(line, cursor, frame.width - cursor, true);
      startRow ??= y;
      endRow = y;
      endColumn = cursor;
    }
    if (
      startRow !== undefined &&
      !view.selectionPressActive &&
      !view.isOverlayFocused() &&
      (!vim.active || vim.mouseSelection)
    ) {
      const variants = [
        labels,
        { copy: COPY_LABEL, quote: "[quote]", comment: "[comment]" },
        { copy: "[C]", quote: "[Q]", comment: "[M]" },
      ];
      place: for (const names of variants) {
        const width = visibleWidth(tools.map((tool) => names[tool]).join(" "));
        for (const y of [endRow + 1, startRow - 1, startRow]) {
          if (y < box.clip.y || y >= bottom || isImageLine(result[y]!)) {
            continue;
          }
          const space = visibleRuns(obstacles, y, box.clip.x, box.clip.x + box.clip.width).find(
            (run) => run.end - run.start >= width,
          );
          if (!space) {
            continue;
          }
          let x = Math.max(space.start, Math.min(endColumn, space.end - width));
          for (const tool of tools) {
            const size = visibleWidth(names[tool]);
            const state = tool === "copy" ? feedback?.state : undefined;
            const feedbackNames = size === 3 ? compactFeedbackLabels : feedbackLabels;
            const name = state ? feedbackNames[state] : names[tool];
            const label = buttons.button({
              id: tool,
              label: name,
              x,
              y,
              style: ACTION_STYLES[state ?? "idle"],
              activate: (at) => activate(tool, at),
            });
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
    if (isKeyRelease(data)) {
      return;
    }
    if (vim.selection && editor.focused && getKeybindings().matches(data, "app.message.copy")) {
      const text = current()?.text;
      if (text) {
        void copy(text);
      }
      return { consume: true };
    }
    const scroll = view.selectionAnchor?.scrollView;
    if (
      !scroll ||
      scroll !== view.currentLayout?.primaryScrollView ||
      view.isOverlayFocused() ||
      !view.getSelectionBounds()
    ) {
      return;
    }
    // An empty, decoration-only drag must not fall through to copying the last assistant reply.
    if (getKeybindings().matches(data, "app.message.copy")) {
      const text = view.getActiveSelectionText();
      if (text) {
        void copy(text);
      }
      return { consume: true };
    }
    if (!matchesKey(data, "escape")) {
      return;
    }
    clearFeedback();
    buttons.reset();
    view.resetTextSelection();
    view.requestRender();
    return { consume: true };
  });
  function dispose() {
    vim.dispose();
    cursor.dispose();
    clearFeedback();
    highlights.dispose();
    removeInput();
    buttons.reset();
    Reflect.deleteProperty(view, "getSelectionPoint");
    Reflect.deleteProperty(view, "handleMouseEvent");
    Reflect.deleteProperty(view, "applySelection");
    Reflect.deleteProperty(view, "getActiveSelectionText");
  }
  return {
    vim,
    current,
    dispose,
    invalidate() {
      dirty = true;
      highlights.invalidate();
    },
  };
}
