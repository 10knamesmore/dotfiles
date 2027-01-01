import { BashExecutionComponent, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  Container,
  decodePrintableKey,
  isKeyRepeat,
  matchesKey,
  parseKey,
  visibleWidth,
  type Component,
  type ScrollView,
  type TUI,
} from "@earendil-works/pi-tui";
import { getScrollViewBox, type LayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import type { PromptEditor } from "../component.ts";
import { SelectionLayout, type Columns } from "../selection/layout.ts";
import { Fold } from "../transcript/guide.ts";
import { Interaction } from "./interaction.ts";
import { jumpTarget } from "./jumps.ts";
import { bindingFor, type KeyGroup } from "./keymap.ts";
import { Motion, type Point } from "./motion.ts";
import { codeRange, compare, range, selectionSize, type Span, type VisualMode } from "./range.ts";
import { SmoothScroll } from "./scroll.ts";
import type { VimStatus } from "./status.ts";
import { WhichKey } from "./which-key.ts";

type Target = { start: Point; end: Point };
type Search = { prefix: "/" | "?"; query: string; origin: Point; top: number | "bottom" };
type Visual = { mode: VisualMode; anchor: Point };
type Action = "copy" | "quote" | "comment";
const graphemes = new Intl.Segmenter();

function printable(data: string) {
  const text = decodePrintableKey(data);
  // Kitty can report Shift without a separate shifted codepoint.
  if (text && /^[a-z]$/.test(text) && parseKey(data) === `shift+${text}`) {
    return text.toUpperCase();
  }
  return text ?? (/^[^\p{Cc}]+$/u.test(data) ? data : undefined);
}

function runningBash(component: Component): boolean {
  if (component instanceof BashExecutionComponent) {
    return component["status"] === "running";
  }
  return component instanceof Container && component.children.some(runningBash);
}

export class Vim {
  private readonly interaction: Interaction;
  private readonly whichKey: WhichKey;
  private motion!: Motion;
  private preparing?: NodeJS.Immediate;
  private document!: Component;
  private scroll!: ScrollView;
  private smooth!: SmoothScroll;
  private x = 0;
  private y = 0;
  private cursor: Point = { row: 0, col: 0 };
  private desired = 0;
  private insert = true;
  private insertStatus: VimStatus = { mode: "INSERT" };
  private restore = false;
  private lastMax = 0;
  private foldShift?: (delta: number) => number;
  private pending = "";
  private hoverPending = false;
  private visual?: Visual;
  private search?: Search;
  private previous?: { query: string; wholeWord: boolean };
  private matches: Target[] = [];
  private match = -1;
  private showMatchCount = false;
  private back: Point[] = [];
  private forward: Point[] = [];
  private paste?: string;
  private size?: string;
  private button?: Columns;
  private inspected?: { x: number; y: number; line: string };
  mouseSelection = false;

  constructor(
    private readonly tui: TUI,
    private readonly ctx: ExtensionContext,
    pointer: CodeBlockPointer,
    readonly editor: PromptEditor,
    private readonly action: (tool: Action, span: Span, at: { x: number; y: number }) => void,
  ) {
    this.interaction = new Interaction(tui, pointer);
    this.whichKey = new WhichKey(tui, ctx.ui.theme, () =>
      this.blockCursor ? { ...this.position, bottom: this.y + this.scroll.viewportHeight } : undefined,
    );
    editor.vim = this;
  }

  dispose() {
    clearImmediate(this.preparing);
    this.whichKey.hide();
    this.smooth?.cancel();
    this.editor.vim = undefined;
    this.interaction.dispose();
  }

  get active() {
    return !this.insert;
  }

  get hasMatches() {
    return this.matches.length > 0 && (!this.visual || !!this.search);
  }

  get matchBadge() {
    if (this.showMatchCount && this.hasMatches && !this.search && !this.smooth.moving) {
      return `[${this.match + 1}/${this.matches.length}]`;
    }
    return;
  }

  get blockCursor() {
    return !this.insert && !this.search && this.editor.focused;
  }

  private get paintedCursor() {
    return this.smooth.moving ? this.clamp(this.smooth.cursor(this.cursor)) : this.cursor;
  }

  get position() {
    const point = this.paintedCursor;
    return { x: this.x + point.col, y: this.y + point.row - this.scroll.scrollTop };
  }

  get focusedButton() {
    if (!this.blockCursor || this.smooth.moving || this.visual || !this.button) {
      return undefined;
    }
    const { x, y } = this.position;
    return this.inspected?.x === x && this.inspected.y === y ? this.button : undefined;
  }

  private inspectButton() {
    if (!this.blockCursor || this.visual) {
      return;
    }
    const { x, y } = this.position;
    const line = this.motion.lines[this.cursor.row] ?? "";
    if (this.inspected?.x === x && this.inspected.y === y && this.inspected.line === line) {
      return;
    }
    this.inspected = { x, y, line };
    const button = this.interaction.buttonAt(x, y);
    if (!button && !this.button) {
      return;
    }
    this.button = button;
    this.tui.requestRender();
  }

  get selection() {
    return this.visual && range(this.motion, this.visual.mode, this.visual.anchor, this.cursor);
  }

  get paintedSelection() {
    if (!this.visual || !this.smooth.moving) {
      return this.selection;
    }
    const span = range(this.motion, this.visual.mode, this.visual.anchor, this.paintedCursor);
    // Only the visible part needs a source map on intermediate animation frames.
    span.first = Math.max(span.first, this.scroll.scrollTop);
    span.last = Math.min(span.last, this.scroll.scrollTop + this.scroll.viewportHeight - 1);
    return span;
  }

  clearVisual() {
    if (this.visual) {
      this.normal();
    }
  }

  private positionStatus({ row, col }: Point): Pick<VimStatus, "row" | "col" | "progress"> {
    const length = this.motion.lines.length;
    return {
      row: row + 1,
      col: col + 1,
      progress: this.smooth.atEnd ? "Bot" : `${length <= 1 ? 100 : Math.round((100 * row) / (length - 1))}%`,
    };
  }

  status(): VimStatus {
    if (this.insert) {
      return this.insertStatus;
    }
    const point = this.paintedCursor;
    return {
      mode: this.search ? "SEARCH" : (this.visual?.mode ?? "NORMAL"),
      showcmd: this.pending,
      ...this.positionStatus(point),
      selection: this.visual && this.smooth.moving ? this.selectionSizeAt(point) : this.size,
      query: this.search && this.search.prefix + this.search.query,
      matches: this.search && `${this.match + 1}/${this.matches.length}`,
    };
  }

  /** Layout rows are absolute in the scroll view. Only hover and the terminal cursor use viewport coordinates. */
  layout(frame: LayoutFrame) {
    const scroll = frame.primaryScrollView;
    const box = scroll && getScrollViewBox(frame, scroll);
    if (!scroll || !box?.scrollContentLines || !box.children[0]) {
      return;
    }
    if (scroll !== this.scroll) {
      this.smooth?.cancel();
      this.scroll = scroll;
      this.smooth = new SmoothScroll(scroll);
    }
    this.smooth.sync();
    if (!this.editor.focused) {
      this.smooth.cancel();
      this.setPending("");
    }
    this.x = box.rect.x;
    this.y = box.rect.y;
    this.document = box.children[0].component;
    const lines = box.scrollContentLines;
    const shift = this.foldShift?.(lines.length - this.motion.lines.length);
    this.foldShift = undefined;
    if (!this.motion) {
      this.motion = new Motion(lines, this.document);
    } else if (lines !== this.motion.lines) {
      this.motion.update(lines, this.document);
    }
    if (!this.preparing && !this.motion.searchReady && (this.search || this.ctx.isIdle())) {
      this.prepareSearch();
    }
    const max = this.smooth.max;
    const previousMax = this.lastMax;
    if (!this.smooth.moving) {
      this.lastMax = max;
    }
    const atEnd = this.smooth.atEnd;
    if (atEnd && !scroll.isFollowingEnd) {
      scroll.scrollToEnd();
    }
    if (this.insert) {
      const next = this.positionStatus(this.entryPoint());
      const prev = this.insertStatus;
      if (next.row !== prev.row || next.col !== prev.col || next.progress !== prev.progress) {
        this.insertStatus = { mode: "INSERT", ...next };
        this.tui.requestRender();
      }
      return;
    }
    if (!this.editor.focused || !lines.length) {
      return;
    }
    // A scroll-only frame can change follow mode without moving the cursor.
    // Refresh the editor on the next frame while retaining the transcript cache.
    for (const component of frame.renderCache.keys()) {
      if (component instanceof Container && component.children.includes(this.editor)) {
        frame.renderCache.delete(component);
        break;
      }
    }
    if (this.smooth.moving) {
      return;
    }
    const { row, col } = this.cursor;
    // Closing a long tool from its body can bring back a heading above the viewport.
    if (shift !== undefined && row + shift < scroll.scrollTop) {
      scroll.scrollTo(row + shift);
    }
    // Keep selection endpoints and search matches attached to their text as output grows.
    const pinned = shift === undefined && atEnd && (this.visual || this.search);
    const added = shift ?? (atEnd ? max - previousMax : 0);
    const next = this.clamp({ row: pinned ? row : this.visibleRow(row + added), col });
    if (compare(next, this.cursor)) {
      this.showMatchCount = false;
      this.cursor = next;
      this.updateSize();
      this.tui.requestRender();
    }
    if (this.blockCursor && (this.hoverPending || !this.visual)) {
      const hover = this.hoverPending;
      this.hoverPending = false;
      // pi-tui publishes the new hit-test layout only after the frame has been written.
      queueMicrotask(() => {
        if (!this.blockCursor || this.editor.vim !== this) {
          return;
        }
        if (hover) {
          const { x, y } = this.position;
          this.interaction.hover(x, y);
        }
        this.inspectButton();
      });
    }
  }

  // Warm the index between frames when the transcript settles. Typing can use
  // the completed prefix immediately and finish the remaining rows on demand.
  private prepareSearch() {
    this.preparing = setImmediate(() => {
      this.preparing = undefined;
      if (!this.search && !this.ctx.isIdle()) {
        return;
      }
      this.motion.prepareSearch();
      if (!this.motion.searchReady) {
        this.prepareSearch();
      }
    });
  }

  private visibleRow(row: number, top = this.scroll.scrollTop) {
    return Math.max(top, Math.min(row, top + this.scroll.viewportHeight - 1));
  }

  private clamp(point: Point) {
    const cell = this.motion.clamp(point);
    if (this.visual?.mode !== "V-BLOCK" || point.col < this.motion.end(cell)) {
      return cell;
    }
    return { row: cell.row, col: Math.min(this.tui.terminal.columns - 1, point.col) };
  }

  private normal() {
    this.insert = false;
    this.visual = undefined;
    this.showMatchCount = false;
    this.mouseSelection = false;
    this.setPending("");
    this.size = undefined;
  }

  private entryPoint(): Point {
    if (this.restore && this.visibleRow(this.cursor.row) === this.cursor.row) {
      return this.cursor;
    }
    const { scrollTop } = this.scroll;
    const lines = this.motion.lines;
    let row = Math.max(0, this.visibleRow(lines.length - 1));
    const map = new SelectionLayout(this.document, lines, scrollTop, row);
    while (row > scrollTop && !map.runs(row).some((run) => run.width)) {
      row--;
    }
    const point = this.motion.move({ row, col: 0 }, "^", undefined, 0);
    return point.row < scrollTop ? this.motion.clamp({ row, col: 0 }) : point;
  }

  private enter() {
    this.smooth.cancel();
    this.normal();
    this.cursor = this.entryPoint();
    this.desired = this.cursor.col;
    this.hoverPending = true;
  }

  follow() {
    if (this.active) {
      this.smooth.to(Infinity, this.cursor);
    } else {
      this.smooth?.cancel();
      this.scroll?.scrollToEnd();
    }
    this.restore = false;
  }

  mouse(anchor: Point, focus?: Point) {
    if (!this.motion || this.search || !this.editor.focused) {
      return;
    }
    this.smooth.cancel();
    if (this.insert && !focus) {
      return;
    }
    this.normal();
    this.hoverPending = false;
    this.cursor = this.motion.clamp(focus ?? anchor);
    this.desired = this.cursor.col;
    if (focus) {
      this.visual = { mode: "VISUAL", anchor: this.motion.clamp(anchor) };
      this.mouseSelection = true;
      this.updateSize();
    }
    this.tui.requestRender();
  }

  private selectionSizeAt(point: Point) {
    if (!this.visual) {
      return undefined;
    }
    const { mode, anchor } = this.visual;
    return selectionSize(mode, range(this.motion, mode, anchor, point), this.motion);
  }

  private updateSize() {
    this.size = this.selectionSizeAt(this.cursor);
  }

  private go(point: Point, keepColumn = false, adjust = true, scrollTop = this.smooth.top) {
    const from = this.smooth.cursor(this.cursor);
    const next = this.clamp(keepColumn ? { row: point.row, col: this.desired } : point);
    if (compare(next, this.cursor)) {
      this.showMatchCount = false;
    }
    this.cursor = next;
    if (!keepColumn) {
      this.desired = this.cursor.col;
    }
    const { viewportHeight } = this.scroll;
    const margin = Math.min(4, Math.floor((viewportHeight - 1) / 2));
    const top = adjust
      ? Math.max(this.cursor.row + margin + 1 - viewportHeight, Math.min(scrollTop, this.cursor.row - margin))
      : scrollTop;
    if (this.search) {
      this.smooth.cancel();
      this.scroll.scrollTo(top);
    } else {
      this.smooth.to(top, from);
    }
    this.hoverPending = true;
    this.updateSize();
  }

  private toggleFolds(kind: "work" | "section") {
    this.smooth.finish();
    const relocate = Fold.toggleAll(this.document, kind);
    if (!relocate) {
      return;
    }
    const { row, col } = this.cursor;
    const offset = row - this.scroll.scrollTop;
    const following = this.smooth.atEnd;
    this.matches = [];
    this.tui.renderNow();
    const target = relocate(row);
    if (!following) {
      this.scroll.scrollTo(target - offset);
    }
    this.cursor = this.clamp({ row: this.visibleRow(target), col });
    if (this.visual) {
      this.visual.anchor = this.clamp({ ...this.visual.anchor, row: relocate(this.visual.anchor.row) });
      this.updateSize();
    }
    this.hoverPending = true;
    this.tui.requestRender();
  }

  private jump(point: Point, origin = this.cursor) {
    if (compare(point, origin)) {
      this.back.push(origin);
      this.forward = [];
    }
    this.go(point);
  }

  private history(backward: boolean, count: number) {
    const [from, to] = backward ? [this.back, this.forward] : [this.forward, this.back];
    while (count-- && from.length) {
      to.push(this.cursor);
      this.go(from.pop()!);
    }
  }

  private scrollBy(key: string, count?: number) {
    const height = this.scroll.viewportHeight;
    const direction = ["ctrl+u", "ctrl+b", "ctrl+y"].includes(key) ? -1 : 1;
    const line = key === "ctrl+e" || key === "ctrl+y";
    const page = key === "ctrl+b" || key === "ctrl+f";
    const amount = page ? (count ?? 1) * Math.max(1, height - 2) : (count ?? (line ? 1 : Math.max(1, height >> 1)));
    const delta = direction * amount;
    this.scrollLines(delta, line);
  }

  scrollLines(delta: number, line = false) {
    if (!this.motion || this.search) {
      return false;
    }
    const max = this.smooth.max;
    const top = Math.max(0, Math.min(max, this.smooth.top + delta));
    if (this.insert) {
      this.smooth.to(top, this.cursor);
      return true;
    }
    const row = this.visibleRow(this.cursor.row + (line ? 0 : delta), top);
    this.go({ row, col: this.desired }, true, !line, top);
    this.tui.requestRender();
    return true;
  }

  private find(query: string, backward: boolean, origin: Point, count = 1, wholeWord = false) {
    this.matches = query ? this.motion.search(query, wholeWord) : [];
    const n = this.matches.length;
    this.match = -1;
    if (!n) {
      return;
    }
    const index = this.matches.findIndex(({ start }) => compare(start, origin) >= (backward ? 0 : 1));
    const first = (index < 0 ? n : index) - Number(backward);
    this.match = (first + (backward ? -1 : 1) * ((count - 1) % n) + n) % n;
    if (this.search) {
      this.go(this.matches[this.match]!.start);
    } else {
      this.jumpToMatch();
    }
  }

  private jumpToMatch(origin = this.cursor) {
    const target = this.matches[this.match];
    this.jump(target?.start ?? origin, origin);
    this.showMatchCount = !!target;
  }

  highlights(row: number) {
    if (this.insert) {
      return [];
    }
    const spans: (Columns & { current: boolean })[] = [];
    let low = 0;
    let high = this.matches.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.matches[mid]!.end.row < row) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    for (let i = low; i < this.matches.length; i++) {
      const { start, end } = this.matches[i]!;
      if (start.row > row) {
        break;
      }
      const from = start.row === row ? start.col : 0;
      const to = end.row === row ? this.motion.end(end) : Infinity;
      const current = i === this.match;
      const previous = spans.at(-1);
      if (previous && previous.end === from && !previous.current && !current) {
        previous.end = to;
      } else {
        spans.push({ start: from, end: to, current });
      }
    }
    return spans;
  }

  private searchInput(data: string, text?: string) {
    const search = this.search!;
    const top = search.top === "bottom" ? this.smooth.max : search.top;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.matches = [];
      this.go(search.origin, false, false, top);
      this.search = undefined;
      return;
    }
    if (matchesKey(data, "enter")) {
      this.search = undefined;
      if (!search.query && this.previous) {
        this.find(this.previous.query, search.prefix === "?", search.origin, 1, this.previous.wholeWord);
      } else if (search.query) {
        this.previous = { query: search.query, wholeWord: false };
        this.jumpToMatch(search.origin);
      }
      return;
    }
    if (matchesKey(data, "backspace")) {
      search.query = search.query.slice(0, Array.from(graphemes.segment(search.query)).at(-1)?.index ?? 0);
    } else if (matchesKey(data, "ctrl+u")) {
      search.query = "";
    } else if (text) {
      search.query += text;
    } else {
      return;
    }
    this.find(search.query, search.prefix === "?", search.origin);
    if (!this.matches.length) {
      this.go(search.origin, false, false, top);
    }
  }

  handleInput(data: string): boolean {
    if (!this.motion) {
      return false;
    }
    const escape = matchesKey(data, "escape");
    if (this.insert) {
      if (!escape || this.editor.isShowingAutocomplete() || this.editor["isInPaste"]) {
        return false;
      }
      this.editor["cancelAutocomplete"]();
      this.enter();
      return true;
    }
    if (escape && isKeyRepeat(data)) {
      return true;
    }
    if (this.paste !== undefined || data.startsWith("\x1b[200~")) {
      this.paste = (this.paste ?? "") + data.replace(/^\x1b\[200~/, "");
      if (this.paste.endsWith("\x1b[201~")) {
        if (this.search) {
          this.searchInput("", this.paste.slice(0, -6).replace(/\p{Cc}/gu, " "));
        }
        this.paste = undefined;
      }
      return true;
    }
    const text = printable(data);
    if (this.search) {
      this.searchInput(data, text);
      return true;
    }
    if (escape) {
      this.smooth.finish();
      if (this.pending) {
        this.setPending("");
      } else if (this.visual) {
        this.normal();
      } else if (!this.ctx.isIdle() || runningBash(this.document)) {
        this.editor.onEscape?.();
      } else {
        this.editor.actionHandlers.get("app.session.tree")?.();
      }
      this.matches = [];
      return true;
    }
    const key = text ?? parseKey(data);
    if (!key) {
      return true;
    }
    if (["ctrl+g", "ctrl+x", "ctrl+o", "ctrl+t", "ctrl+l", "ctrl+z"].includes(key)) {
      this.setPending("");
      this.smooth.finish();
      return false;
    }
    this.mouseSelection = false;
    return this.command(key) !== "submit";
  }

  private setPending(keys: string, group?: KeyGroup) {
    if (keys === this.pending) {
      return;
    }
    this.pending = keys;
    if (group) {
      this.whichKey.show(keys, group);
    } else {
      this.whichKey.hide();
    }
  }

  private command(key: string): void | "submit" {
    const command = this.pending + key;
    if (this.visual && ["y", "t", "c"].includes(command)) {
      this.smooth.finish();
      let action: Action = "comment";
      if (key === "y") {
        action = "copy";
      } else if (key === "t") {
        action = "quote";
      }
      this.action(action, this.selection!, this.position);
      this.normal();
      return;
    }
    const [, before, operator, after, keys] = /^([1-9]\d*)?(?:(y)([1-9]\d*)?)?(.*)$/u.exec(command)!;
    const motion = bindingFor(keys!, !!operator, !!this.visual);
    if (typeof motion === "object" && "entries" in motion) {
      return this.setPending(command, motion);
    }
    if (motion === "" || motion === "f" || motion === "t" || motion === "T") {
      return this.setPending(command);
    }
    this.setPending("");
    if (motion === undefined) {
      return;
    }
    const count =
      before || after
        ? Math.min(this.motion.lines.length * this.tui.terminal.columns + 1, Number(before || 1) * Number(after || 1))
        : undefined;
    const times = count ?? 1;
    if (typeof motion === "object") {
      const target = jumpTarget(this.document, this.motion.lines, this.cursor.row, motion, times);
      if (target) {
        this.jump(target);
      }
      return;
    }
    if (operator) {
      return this.yank(motion, count);
    }
    switch (motion) {
      case "a":
      case "i":
      case "W": {
        if (motion === "W" && this.visual) {
          return;
        }
        this.smooth.finish();
        this.normal();
        this.insert = true;
        if (motion !== "W") {
          this.editor.moveToDraftEdge(motion === "a" ? "end" : "start");
        }
        this.restore = true;
        this.matches = [];
        this.interaction.leave();
        return;
      }
      case "v":
      case "V":
      case "ctrl+v": {
        this.smooth.finish();
        let mode: VisualMode;
        if (motion === "v") {
          mode = "VISUAL";
        } else if (motion === "V") {
          mode = "V-LINE";
        } else {
          mode = "V-BLOCK";
        }
        if (this.visual?.mode === mode) {
          this.normal();
        } else {
          this.visual = { mode, anchor: this.visual?.anchor ?? this.cursor };
        }
        this.updateSize();
        return;
      }
      case "o": {
        if (this.visual) {
          const { anchor } = this.visual;
          this.visual.anchor = this.cursor;
          this.go(anchor);
        }
        return;
      }
      case "iw":
      case "ic": {
        const object = this.object(motion);
        if (object) {
          this.visual = { mode: "VISUAL", anchor: object.start };
          this.go(object.end);
        }
        return;
      }
      case "zw":
      case "zs": {
        return this.toggleFolds(motion === "zw" ? "work" : "section");
      }
      case "enter":
      case "gd":
      case "za":
      case "zo":
      case "zc": {
        if (this.smooth.moving) {
          this.smooth.finish();
          this.tui.renderNow();
        }
        const { x, y } = this.position;
        const result = this.interaction.activate(x, y, motion === "enter" ? "Enter" : motion);
        this.foldShift = result.foldShift;
        this.hoverPending = true;
        if (command === "enter" && !this.visual && !result.activated) {
          return "submit";
        }
        return;
      }
      case "/":
      case "?": {
        this.smooth.finish();
        this.search = {
          prefix: motion,
          query: "",
          origin: this.cursor,
          top: this.smooth.atEnd ? "bottom" : this.scroll.scrollTop,
        };
        this.matches = [];
        this.match = -1;
        return;
      }
      case "F":
      case "*": {
        const word = this.motion.word(this.cursor);
        if (word) {
          this.previous = { query: word.text, wholeWord: true };
          this.find(word.text, false, word.start, times, true);
        }
        return;
      }
      case "n":
      case "N": {
        if (this.previous) {
          this.find(this.previous.query, motion === "N", this.cursor, times, this.previous.wholeWord);
        }
        return;
      }
      case "H":
      case "L": {
        return this.history(motion === "H", times);
      }
      case "ctrl+e":
      case "ctrl+y":
      case "ctrl+d":
      case "ctrl+u":
      case "ctrl+f":
      case "ctrl+b": {
        return this.scrollBy(motion, count);
      }
      case "zz":
      case "zt":
      case "zb": {
        const height = this.scroll.viewportHeight;
        let offset: number;
        if (motion === "zt") {
          offset = 0;
        } else if (motion === "zb") {
          offset = height - 1;
        } else {
          offset = height >> 1;
        }
        const top = this.cursor.row - offset;
        this.smooth.to(top, this.smooth.cursor(this.cursor));
        this.hoverPending = true;
        return;
      }
    }
    if (!isMotion(motion)) {
      return;
    }
    const target = this.move(motion, count);
    if (["gg", "G", "%", "{", "}"].includes(motion)) {
      this.jump(target);
    } else {
      this.go(target, /^(?:g?[jk]|[JK])$/.test(motion));
    }
    if (motion === "G" && !count) {
      this.follow();
    }
  }

  private move(key: string, count?: number): Point {
    if (this.visual?.mode === "V-BLOCK" && (key === "h" || key === "l")) {
      const { row, col } = this.cursor;
      const width = visibleWidth(this.motion.lines[row] ?? "");
      if (col >= width || (key === "l" && this.motion.end(this.cursor) === width)) {
        const to = key === "l" ? Math.max(col + 1, width) + (count ?? 1) - 1 : col - (count ?? 1);
        return { row, col: Math.max(0, to) };
      }
    }
    if (this.visual || this.smooth.moving || !/^[hlwbe]$/.test(key)) {
      return this.motion.move(this.cursor, key, count, this.desired);
    }
    let point = this.cursor;
    for (let i = 0; i < (count ?? 1); i++) {
      const y = this.y + point.row - this.scroll.scrollTop;
      if (y < this.y || y >= this.y + this.scroll.viewportHeight) {
        return this.motion.move(point, key, (count ?? 1) - i, this.desired);
      }
      const button = this.interaction.buttonAt(this.x + point.col, y);
      const col = button ? (key === "h" || key === "b" ? button.start : button.end - 1) - this.x : point.col;
      const next = this.motion.move({ row: point.row, col }, key, undefined, this.desired);
      if (next.row === point.row && next.col === col) {
        break;
      }
      point = next;
    }
    return point;
  }

  private object(key: string) {
    return key === "iw" ? this.motion.word(this.cursor) : codeRange(this.document, this.motion, this.cursor);
  }

  private yank(key: string, count?: number) {
    if (key === "iw" || key === "ic") {
      const object = this.object(key);
      if (object) {
        this.action("copy", range(this.motion, "VISUAL", object.start, object.end), this.position);
      }
      return;
    }
    const line = key === "y" || ["j", "k", "gg", "G", "J", "K"].includes(key);
    if (!line && !isMotion(key)) {
      return;
    }
    let end: Point;
    if (key === "y") {
      if (count && count > 1) {
        end = this.motion.move(this.cursor, "j", count - 1, this.desired);
      } else {
        end = this.cursor;
      }
    } else {
      end = this.motion.move(this.cursor, key, count, this.desired);
    }
    const exclusive = ["w", "b", "h", "l", "0", "^", "B", "+"].includes(key);
    this.action("copy", range(this.motion, line ? "V-LINE" : "VISUAL", this.cursor, end, exclusive), this.position);
  }
}

function isMotion(key: string) {
  return /^(?:[hjklJKwbe0^$B+EG{}%;,]|g[gjk]|[ftT].)$/u.test(key);
}
