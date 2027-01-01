import { UserMessageComponent, type Theme, type ThemeStyle } from "@earendil-works/pi-coding-agent";
import {
  backgroundAnsi,
  getTerminalColorMode,
  compositeTuiLine,
  parseColor,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { getScrollViewBox, type LayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { Buttons, type ButtonEvent } from "@dotfiles/pi-ui/buttons";
import { Locations, type Mark } from "./locations.ts";
import type { Annotation } from "./draft.ts";
import { inline, numberLabel } from "./panel.ts";
import type { AnnotationView } from "./view.ts";

interface Hit extends Mark {
  note: Annotation;
}

type Uncovered = (row: number, start: number, end: number) => { start: number; end: number }[];

const colors = {
  dark: [parseColor("#443855"), parseColor("#645083")],
  light: [parseColor("#e8def8"), parseColor("#c7b5ee")],
};

export class Highlights {
  private hits: Hit[] = [];
  private over?: Hit;
  private readonly badges: Buttons<Annotation>;
  private shown?: Annotation;
  private timer?: NodeJS.Timeout;
  private shownInDraft = false;
  private readonly linked = new Map<Component, Annotation[]>();
  private readonly historyEnd = new WeakMap<Annotation, number>();
  private readonly restored = new WeakMap<Annotation, number>();
  private readonly marks = new Map<Annotation, Mark[]>();
  private previous?: Locations;
  private dirty = true;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly pointer: CodeBlockPointer,
    private readonly annotations: AnnotationView,
  ) {
    this.badges = new Buttons(tui, theme, pointer);
  }

  invalidate() {
    this.dirty = true;
  }

  private locations(frame: LayoutFrame) {
    const scroll = frame.primaryScrollView;
    const box = scroll && getScrollViewBox(frame, scroll);
    if (!box?.scrollContentLines) {
      return;
    }
    if (!this.previous || this.dirty || this.previous.lines !== box.scrollContentLines) {
      this.previous = new Locations(box.children[0]!.component, box.scrollContentLines);
      this.dirty = false;
      this.marks.clear();
      this.linked.clear();
      let thread: Annotation[] = [];
      for (const { owner, start, role } of this.previous.owners) {
        if (owner instanceof UserMessageComponent) {
          thread = this.annotations.draft.thread(owner);
          for (const note of thread) {
            this.historyEnd.set(note, start);
          }
        }
        if (thread.length && (role === "Assistant" || owner instanceof UserMessageComponent)) {
          this.linked.set(owner, thread);
        }
      }
    }
    return this.previous;
  }

  private ranges(locations: Locations, note: Annotation) {
    let marks = this.marks.get(note);
    if (!marks) {
      if (!note.anchors.length && this.restored.get(note) !== locations.lines.length) {
        locations.recover(note, this.historyEnd.get(note) ?? locations.lines.length);
        this.restored.set(note, locations.lines.length);
      }
      marks = locations.locate(note);
      this.marks.set(note, marks);
    }
    return marks;
  }

  locate(frame: () => LayoutFrame | undefined, note: Annotation) {
    const target = () => {
      const layout = frame();
      const scroll = layout?.primaryScrollView;
      const map = layout && this.locations(layout);
      const first = map && this.ranges(map, note)[0];
      return scroll && first ? { scroll, first } : undefined;
    };
    if (!note.anchors.length) {
      this.marks.delete(note);
      this.restored.delete(note);
    }
    if (!target()) {
      return;
    }
    return () => {
      const current = target();
      if (!current) {
        return;
      }
      const { scroll, first } = current;
      scroll.scrollTo(first.row - Math.floor(scroll.viewportHeight / 3), { disableFollow: true });
      clearTimeout(this.timer);
      this.shown = note;
      const live = this.annotations.draft.notes.includes(note);
      this.shownInDraft = live;
      this.timer = setTimeout(() => {
        this.shown = undefined;
        this.tui.requestRender();
      }, 2500).unref();
      this.tui.requestRender();
    };
  }

  private readonly leave = () => {
    this.over = undefined;
    this.tui.requestRender();
  };

  mouse(event: ButtonEvent) {
    if (this.badges.handle(event)) {
      return true;
    }
    if (event.type !== "move") {
      return false;
    }
    const hit = this.hits.find((h) => h.row === event.y && h.start <= event.x && h.end > event.x);
    if (hit) {
      this.pointer.hover(this.leave, false);
      if (this.over?.note !== hit.note || this.over.row !== hit.row) {
        this.over = hit;
        this.tui.requestRender();
      }
      return true;
    }
    return false;
  }

  paint(screen: string[], frame: LayoutFrame, visible: Uncovered, selecting: boolean) {
    this.hits = [];
    this.badges.begin();
    const hovered = this.badges.hovered;
    const over = hovered?.owner ? { note: hovered.owner, row: hovered.y, start: hovered.x } : this.over;
    const { draft } = this.annotations;
    const scroll = frame.primaryScrollView;
    const box = scroll && getScrollViewBox(frame, scroll);
    if (!scroll || !box?.scrollContentLines) {
      return screen;
    }
    const top = box.rect.y - scroll.scrollTop;
    const bottom = box.clip.y + box.clip.height;
    const notes = this.shown && !this.shownInDraft ? [...draft.notes, this.shown] : draft.notes;
    if (!notes.length && !screen.some((line) => line.includes("[#"))) {
      return screen;
    }
    const locations = this.locations(frame);
    if (!locations) {
      return screen;
    }
    const output = screen.slice();
    const free = (row: number, x: number, n: number) =>
      visible(row, x, x + n).some((r) => r.start === x && r.end === x + n);
    const paint = (row: number, x: number, label: string, size: number) => {
      output[row] = compositeTuiLine(output[row]!, label, x, size, frame.width);
    };
    const badge = (note: Annotation, label: string, x: number, y: number, style: ThemeStyle) => {
      const size = visibleWidth(label);
      const text = this.badges.button({
        id: label,
        owner: note,
        x,
        y,
        label,
        style,
        activate: (at) => this.annotations.dialog.details(note, at, this.annotations.locate?.(note)),
      });
      paint(y, x, text, size);
      this.hits.unshift({ row: y, start: x, end: x + size, note });
    };
    for (const note of notes) {
      let numbered = false;
      const active = note === draft.hover || over?.note === note || this.shown === note;
      const bg = colors[this.theme.appearance][active ? 1 : 0]!;
      const fill = backgroundAnsi(bg, getTerminalColorMode());
      for (const range of this.ranges(locations, note)) {
        const row = top + range.row;
        if (row < box.clip.y || row >= bottom || isImageLine(output[row]!)) {
          continue;
        }
        const x = box.rect.x + range.start,
          end = box.rect.x + range.end;
        for (const segment of visible(row, x, end)) {
          const n = segment.end - segment.start;
          const text = sliceByColumn(screen[row]!, segment.start, n, true);
          if (visibleWidth(text) !== n) {
            continue;
          }
          // Read and user messages carry their own background inside the sliced ANSI text.
          paint(row, segment.start, fill + text.replace(/\x1b\[[\d;:]*m/g, `$&${fill}`) + "\x1b[49m", n);
          this.hits.push({ ...segment, row, note });
          if (numbered || selecting) {
            continue;
          }
          const label = numberLabel(note.id);
          const size = visibleWidth(label);
          const left = box.clip.x,
            right = left + box.clip.width - size;
          // A strict column slice through half of a wide glyph is empty too. Only use the
          // margins of the original row: badges must never replace source text or indentation.
          const plain = stripTerminalSequences(screen[row]!);
          const tail = visibleWidth(plain.trimEnd());
          const leading = visibleWidth(plain.slice(0, plain.length - plain.trimStart().length));
          const slot = [tail + 1, left, right, tail].find(
            (col) =>
              col >= left &&
              col <= right &&
              (col >= tail || col + size <= leading) &&
              free(row, col, size) &&
              !this.hits.some((hit) => hit.row === row && hit.start < col + size && hit.end > col),
          );
          if (slot === undefined) {
            continue;
          }
          badge(
            note,
            label,
            slot,
            row,
            this.shown === note ? { fg: "accent", bold: true, inverse: true } : { fg: "accent", bold: true, bg },
          );
          numbered = true;
        }
      }
    }
    for (const region of locations.owners) {
      const notes = this.linked.get(region.owner);
      if (!notes) {
        continue;
      }
      for (let y = Math.max(box.clip.y, top + region.start); y < Math.min(bottom, top + region.end); y++) {
        const raw = locations.lines[y - top] ?? "";
        if (!raw.includes("[#") || isImageLine(raw)) {
          continue;
        }
        const text = stripTerminalSequences(raw);
        for (const match of text.matchAll(/\[#([1-9]\d*)\]/g)) {
          const note = notes.find((n) => n.id === Number(match[1]));
          if (!note) {
            continue;
          }
          const x = box.rect.x + visibleWidth(text.slice(0, match.index)),
            n = match[0].length;
          if (!free(y, x, n)) {
            continue;
          }
          badge(note, match[0], x, y, { fg: "mdLink", underline: true });
        }
      }
    }
    if (
      over &&
      !selecting &&
      !this.annotations.dialog.active &&
      this.hits.some((h) => h.row === over.row && h.note === over.note)
    ) {
      const note = over.note;
      const preview = truncateToWidth(
        ` ${numberLabel(note.id)} ${inline(note.comment || note.text)} `,
        Math.min(72, box.clip.width),
      );
      const width = visibleWidth(preview);
      const x = Math.min(over.start, box.clip.x + box.clip.width - width);
      const y = [over.row - 1, over.row + 1].find(
        (y) => y >= box.clip.y && y < bottom && free(y, x, width) && !isImageLine(output[y]!),
      );
      if (y !== undefined) {
        paint(y, x, this.theme.style(preview, { fg: "text", bg: "selectedBg", bold: true }), width);
      }
    }
    return output;
  }

  dispose() {
    this.badges.reset();
    this.pointer.leave(this.leave);
    clearTimeout(this.timer);
    this.annotations.locate = undefined;
  }
}
