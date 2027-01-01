import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import { getScrollbarGeometry, getScrollViewBox, type LayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import type { Columns } from "../selection/layout.ts";
import type { Vim } from "./index.ts";
import type { Point } from "./motion.ts";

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
    if (!vim.editor.focused || !vim.scrollLines(lines)) {
      scrollBy.call(view, lines);
    }
  };
  let shape = 0;
  let block: Point | null = null;
  view.getShowHardwareCursor = () => vim.editor.focused || getShowHardwareCursor.call(view);
  view.extractCursorPosition = (lines, height) => {
    const position = extractCursorPosition.call(view, lines, height);
    let next = 0;
    if (vim.editor.focused) {
      next = vim.blockCursor ? 2 : 6;
    }
    if (shape !== next) {
      shape = next;
      tui.terminal.write(`\x1b[${shape} q`);
    }
    return vim.blockCursor ? block : position;
  };
  // Keep the last visible line available to the Vim cursor.
  view.compositeScrollToEndIndicator = (screen, layout, width) => {
    if (!vim.active) {
      return compositeScrollToEndIndicator.call(view, screen, layout, width);
    }
    view.scrollToEndIndicatorRect = undefined;
    return screen;
  };

  function paint(screen: string[], frame: LayoutFrame, visible: Visible) {
    block = null;
    const scroll = frame.primaryScrollView;
    const box = scroll && getScrollViewBox(frame, scroll);
    if (!vim.active || !box || !scroll) {
      return;
    }
    const bottom = box.clip.y + box.clip.height;
    if (vim.hasMatches) {
      for (let y = box.clip.y; y < bottom; y++) {
        const line = screen[y];
        if (!line || isImageLine(line)) {
          continue;
        }
        const matches = vim.highlights(y - box.rect.y + scroll.scrollTop);
        if (!matches.length) {
          continue;
        }
        // Slicing an already highlighted line copies its accumulated ANSI codes into every later span.
        const lineWidth = visibleWidth(line);
        let painted = "";
        let offset = 0;
        for (const match of matches) {
          const start = box.rect.x + match.start;
          const end = Math.min(lineWidth, box.rect.x + match.end);
          for (const run of visible(y, start, end)) {
            painted += sliceByColumn(line, offset, run.start - offset, true);
            const text = sliceByColumn(line, run.start, run.end - run.start, true);
            painted += view.applySearchTextHighlight(text, match.current);
            offset = run.end;
          }
        }
        if (offset) {
          screen[y] = painted + sliceByColumn(line, offset, frame.width - offset, true);
        }
      }
    }
    if (!vim.blockCursor) {
      return;
    }
    const { x, y } = vim.position;
    if (y < box.clip.y || y >= bottom || !visible(y, x, x + 1).length) {
      return;
    }
    block = { row: y, col: x };
    const button = vim.focusedButton;
    const line = screen[y];
    if (!line || isImageLine(line)) {
      return;
    }
    const uncovered = (row: number, start: number, end: number) =>
      visible(row, start, end).some((run) => run.start === start && run.end === end);
    const badge = vim.matchBadge;
    if (badge) {
      const right = getScrollbarGeometry(box)?.column ?? box.clip.x + box.clip.width;
      const text = stripTerminalSequences(sliceByColumn(line, 0, right, true)).trimEnd();
      const tail = Math.max(x + 1, visibleWidth(text)) + 2;
      const near = Math.min(x, right - badge.length);
      for (const [col, row] of [
        [tail, y],
        [near, y - 1],
        [near, y + 1],
      ] as const) {
        if (row < box.clip.y || row >= bottom || col < box.clip.x || col + badge.length > right) {
          continue;
        }
        if (isImageLine(screen[row]!) || !uncovered(row, col, col + badge.length)) {
          continue;
        }
        const label = theme.style(badge, { fg: "accent", inverse: true, bold: true });
        screen[row] = compositeTuiLine(screen[row]!, label, col, badge.length, frame.width);
        break;
      }
    }
    if (!button || !uncovered(y, button.start, button.end)) {
      return;
    }
    const { start, end } = button;
    const label = stripTerminalSequences(sliceByColumn(line, start, end - start, true));
    screen[y] = compositeTuiLine(
      screen[y]!,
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
      if (shape) {
        tui.terminal.write("\x1b[0 q");
      }
      Reflect.deleteProperty(view, "scrollBy");
      Reflect.deleteProperty(view, "getShowHardwareCursor");
      Reflect.deleteProperty(view, "extractCursorPosition");
      Reflect.deleteProperty(view, "compositeScrollToEndIndicator");
    },
  };
}
