import { basename } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { type Annotation, type Annotations } from "./draft.js";

export interface Position {
  x: number;
  y: number;
}
export interface PanelActions {
  jump(note: Annotation, at: Position): void;
  edit(note: Annotation, at: Position): void;
}

export const numberLabel = (id: number) => (id <= 20 ? String.fromCodePoint(0x245f + id) : `#${id}`);
export const inline = (text: string) => stripTerminalSequences(text).replace(/\s+/gu, " ").trim();

type Hit = { row: number; start: number; end: number; note?: Annotation; click: (at: Position) => void };

export class AnnotationPanel {
  private hits: Hit[] = [];
  private page = 1;
  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly pointer: CodeBlockPointer,
    private readonly draft: Annotations,
    private readonly actions: PanelActions,
  ) {}

  private readonly leave = () => {
    this.draft.hover = undefined;
    this.tui.requestRender();
  };

  render(width: number): string[] {
    this.hits = [];
    const { theme, draft } = this;
    const { notes, collapsed } = draft;
    if (!notes.length) return [];
    const maxRows = Math.min(7, Math.max(2, Math.floor(this.tui.terminal.rows / 4)));
    this.page = maxRows - 1;
    const shown: string[] = [];
    const hit = (start: number, end: number, click: Hit["click"], note?: Annotation) =>
      this.hits.push({ row: shown.length, start, end, click, note });
    const jump = (delta: number) => {
      draft.first = Math.max(0, draft.first + delta);
      this.tui.requestRender();
    };
    const entries = notes.flatMap((note) =>
      note.comment
        ? [
            { note, comment: false },
            { note, comment: true },
          ]
        : [{ note, comment: false }],
    );
    const pages = entries.length > this.page;
    draft.first = Math.max(0, Math.min(draft.first, entries.length - this.page));
    const count = pages && !collapsed ? ` · ${draft.first + 1}–${draft.first + this.page}/${entries.length}` : "";
    const title = `${collapsed ? "▸" : "▾"} Annotations · ${notes.length}${count}`;
    const arrows = pages && !collapsed && width > 32 ? " [↑] [↓]" : "";
    const label = truncateToWidth(title, Math.max(1, width - arrows.length));
    const fill = "─".repeat(Math.max(0, width - visibleWidth(label) - arrows.length));
    hit(0, width - arrows.length, () => {
      draft.collapsed = !collapsed;
      this.tui.requestRender();
    });
    if (arrows) {
      hit(width - 8, width - 4, () => jump(-this.page));
      hit(width - 4, width, () => jump(this.page));
    }
    shown.push(theme.fg("accent", label) + theme.fg("borderMuted", fill) + theme.fg("mdLink", arrows));
    if (collapsed) return shown;
    for (const { note, comment } of entries.slice(draft.first, draft.first + this.page)) {
      const hover = draft.hover === note;
      const edit = comment ? "" : width >= 24 ? " [edit]" : " [✎]";
      const remove = comment ? "" : " [×]";
      const room = Math.max(0, width - edit.length - remove.length);
      const name = note.source
        .split(" → ")
        .map((name) => basename(name))
        .join(" → ");
      const line = comment ? `  ↳ ${inline(note.comment)}` : `${numberLabel(note.id)} ${name}  ${inline(note.text)}`;
      const preview = truncateToWidth(line, room);
      hit(0, room, (at) => this.actions.jump(note, at), note);
      if (!comment) {
        hit(room, room + edit.length, (at) => this.actions.edit(note, at), note);
        hit(
          room + edit.length,
          width,
          () => {
            draft.remove(note);
            this.pointer.leave(this.leave);
            this.tui.requestRender();
          },
          note,
        );
      }
      const text = theme.fg(hover ? "accent" : comment ? "muted" : "text", preview);
      shown.push(
        truncateToWidth(
          text +
            " ".repeat(Math.max(0, room - visibleWidth(preview))) +
            theme.fg("mdLink", edit) +
            theme.fg("error", remove),
          width,
          "",
        ),
      );
    }
    return shown;
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta && !this.draft.collapsed) {
      this.draft.first = Math.max(0, this.draft.first + event.wheelDelta);
      this.tui.requestRender();
      return { handled: true };
    }
    const target = this.hits.find((h) => h.row === event.y && h.start <= event.x && event.x < h.end);
    if (!target) return;
    if (event.type === "move") {
      this.pointer.hover(this.leave, true);
      if (this.draft.hover !== target.note) {
        this.draft.hover = target.note;
        this.tui.requestRender();
      }
    }
    if (event.type === "click" && event.button === "left") target.click({ x: event.screenX, y: event.screenY });
    return { handled: true };
  }
  dispose() {
    this.pointer.leave(this.leave);
  }
}
