import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import { getScrollViewBox, type LayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import type { Columns } from "../selection/layout.js";
import type { Vim } from "./index.js";
import type { Point } from "./motion.js";

interface Renderer {
  scrollBy(lines: number): void;
  getShowHardwareCursor(): boolean;
  extractCursorPosition(lines: string[], height: number): Point | null;
  compositeScrollToEndIndicator(screen: string[], layout: LayoutFrame, width: number): string[];
  scrollToEndIndicatorRect?: unknown;
  applySearchTextHighlight(text: string, current: boolean): string;
}

type Visible = (row: number, start: number, end: number) => Columns[];

/** Use the live renderer only for this mount. Pi replaces it when switching TUI modes. */
export function attachCursor(tui: TUI, theme: Theme, vim: Vim) {
  const view = tui.valueOf() as Renderer;
  const { getShowHardwareCursor, extractCursorPosition, compositeScrollToEndIndicator, scrollBy } = view;
  // Pi handles PageUp/PageDown before forwarding keys to the editor. Wheels go directly to ScrollView.
  view.scrollBy = (lines) => {
    if (!vim.editor.focused || !vim.scrollLines(lines)) scrollBy.call(view, lines);
  };
  let shape = 0;
  let block: Point | null = null;
  view.getShowHardwareCursor = () => vim.editor.focused || getShowHardwareCursor.call(view);
  view.extractCursorPosition = (lines, height) => {
    const position = extractCursorPosition.call(view, lines, height);
    const next = !vim.editor.focused ? 0 : vim.blockCursor ? 2 : 6;
    if (shape !== next) {
      shape = next;
      tui.terminal.write(`\x1b[${shape} q`);
    }
    return vim.blockCursor ? block : position;
  };
  // Keep the last visible line available to the Vim cursor.
  view.compositeScrollToEndIndicator = (screen, layout, width) => {
    if (!vim.active) return compositeScrollToEndIndicator.call(view, screen, layout, width);
    view.scrollToEndIndicatorRect = undefined;
    return screen;
  };

  function paint(screen: string[], frame: LayoutFrame, visible: Visible) {
    block = null;
    const scroll = frame.primaryScrollView;
    const box = scroll && getScrollViewBox(frame, scroll);
    if (!vim.active || !box || !scroll) return;
    const bottom = box.clip.y + box.clip.height;
    if (vim.hasMatches) {
      for (let y = box.clip.y; y < bottom; y++) {
        let line = screen[y];
        if (!line || isImageLine(line)) continue;
        for (const match of vim.highlights(y - box.rect.y + scroll.scrollTop)) {
          const start = box.rect.x + match.start;
          const end = Math.min(visibleWidth(line), box.rect.x + match.end);
          for (const run of visible(y, start, end)) {
            const text = sliceByColumn(line, run.start, run.end - run.start, true);
            line =
              sliceByColumn(line, 0, run.start, true) +
              view.applySearchTextHighlight(text, match.current) +
              sliceByColumn(line, run.end, frame.width - run.end, true);
          }
        }
        screen[y] = line;
      }
    }
    if (!vim.blockCursor) return;
    const { x, y } = vim.position;
    if (y < box.clip.y || y >= bottom || !visible(y, x, x + 1).length) return;
    block = { row: y, col: x };
    const button = vim.focusedButton;
    const line = screen[y];
    if (!button || !line || isImageLine(line)) return;
    const { start, end } = button;
    const runs = visible(y, start, end);
    if (runs[0]?.start !== start || runs[0].end !== end) return;
    const label = stripTerminalSequences(sliceByColumn(line, start, end - start, true));
    screen[y] = compositeTuiLine(
      line,
      theme.style(label, { fg: "accent", inverse: true, bold: true }),
      start,
      end - start,
      frame.width,
    );
    block = null;
  }

  return {
    paint,
    dispose() {
      if (shape) tui.terminal.write("\x1b[0 q");
      Reflect.deleteProperty(view, "scrollBy");
      Reflect.deleteProperty(view, "getShowHardwareCursor");
      Reflect.deleteProperty(view, "extractCursorPosition");
      Reflect.deleteProperty(view, "compositeScrollToEndIndicator");
    },
  };
}
