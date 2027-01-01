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
import { Buttons } from "@dotfiles/pi-ui/buttons";
import { FEEDBACK_DURATION_MS } from "@dotfiles/pi-ui/action-feedback";
import { type Annotation, type Annotations } from "./draft.ts";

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

type Change = "Quoted" | "Saved" | "Removed";

export class AnnotationPanel {
  private readonly buttons: Buttons<Annotation>;
  private feedback?: { note: Annotation; action: Change; timer: NodeJS.Timeout };
  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    pointer: CodeBlockPointer,
    private readonly draft: Annotations,
    private readonly actions: PanelActions,
  ) {
    this.buttons = new Buttons(tui, theme, pointer, (note) => {
      draft.hover = note;
    });
  }

  changed(note: Annotation, action: Change) {
    clearTimeout(this.feedback?.timer);
    this.feedback = this.draft.notes.length
      ? {
          note,
          action,
          timer: setTimeout(() => {
            this.feedback = undefined;
            this.tui.requestRender();
          }, FEEDBACK_DURATION_MS).unref(),
        }
      : undefined;
    this.tui.requestRender();
  }

  render(width: number): string[] {
    const { theme, draft, buttons } = this;
    buttons.begin();
    const { notes, collapsed } = draft;
    if (!notes.length) {
      return [];
    }
    const maxRows = Math.min(7, Math.max(2, Math.floor(this.tui.terminal.rows / 4)));
    const page = maxRows - 1;
    const shown: string[] = [];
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
    const pages = entries.length > page;
    draft.first = Math.max(0, Math.min(draft.first, entries.length - page));
    const arrows = pages && !collapsed && width >= 20;
    const available = width - (arrows ? 8 : 0);
    const marker = collapsed ? "▸" : "▾";
    const title = `${marker} Annotations · ${notes.length}`;
    const short = `${marker} Notes · ${notes.length}`;
    const count = pages && !collapsed ? ` · ${draft.first + 1}–${draft.first + page}/${entries.length}` : "";
    const label =
      [title + count, title, short].find((text) => visibleWidth(text) <= available) ??
      truncateToWidth(`${marker} ${notes.length}`, available);
    const toggle = buttons.button({
      id: collapsed ? "expand" : "collapse",
      x: 0,
      y: 0,
      width: available,
      label,
      style: { fg: "accent" },
      activate: () => {
        draft.collapsed = !collapsed;
        this.tui.requestRender();
      },
    });
    const notice = this.feedback;
    const message =
      notice && (notice.action === "Removed" || notes.includes(notice.note))
        ? ` ✓ ${notice.action} ${numberLabel(notice.note.id)} `
        : "";
    const free = Math.max(0, available - visibleWidth(label));
    const compact = notice && message ? ` ✓ ${numberLabel(notice.note.id)} ` : "";
    let status = "";
    if (visibleWidth(message) <= free) {
      status = message;
    } else if (visibleWidth(compact) <= free) {
      status = compact;
    }
    const fill = "─".repeat(free - visibleWidth(status));
    let header = toggle + theme.fg("success", status) + theme.fg("borderMuted", fill);
    if (arrows) {
      const arrow = (label: string, x: number, delta: number, enabled: boolean) =>
        enabled ? buttons.button({ id: label, x, y: 0, label, activate: () => jump(delta) }) : theme.fg("dim", label);
      header +=
        " " +
        arrow("[↑]", width - 7, -page, draft.first > 0) +
        " " +
        arrow("[↓]", width - 3, page, draft.first + page < entries.length);
    }
    shown.push(header);
    if (collapsed) {
      return shown;
    }
    for (const { note, comment } of entries.slice(draft.first, draft.first + page)) {
      const y = shown.length;
      const edit = width >= 24 ? "[edit]" : "[✎]";
      const remove = "[×]";
      const controls = !comment && width >= 9;
      const room = controls ? width - visibleWidth(edit) - visibleWidth(remove) - 2 : width;
      const name = note.source
        .split(" → ")
        .map((name) => basename(name))
        .join(" → ");
      const line = comment ? `  ↳ ${inline(note.comment)}` : `${numberLabel(note.id)} ${name}  ${inline(note.text)}`;
      const preview = truncateToWidth(line, room);
      const recent = notice?.note === note;
      const text = buttons.button({
        id: comment ? "comment" : "quote",
        owner: note,
        x: 0,
        y,
        width: room,
        label: preview,
        style: recent ? { fg: "success", bold: true } : { fg: comment ? "muted" : "text" },
        activate: (at) => this.actions.jump(note, at),
      });
      let row = text + " ".repeat(Math.max(0, room - visibleWidth(preview)));
      if (controls) {
        row +=
          " " +
          buttons.button({
            id: "edit",
            owner: note,
            x: room + 1,
            y,
            label: edit,
            activate: (at) => this.actions.edit(note, at),
          });
        row +=
          " " +
          buttons.button({
            id: "remove",
            owner: note,
            x: width - visibleWidth(remove),
            y,
            label: remove,
            style: { fg: "error" },
            activate: () => {
              draft.remove(note);
              this.changed(note, "Removed");
            },
          });
      }
      shown.push(row);
    }
    return shown;
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta && !this.draft.collapsed) {
      this.draft.first = Math.max(0, this.draft.first + event.wheelDelta);
      this.tui.requestRender();
      return { handled: true };
    }
    this.buttons.handle(event);
    return { handled: true };
  }
  dispose() {
    clearTimeout(this.feedback?.timer);
    this.buttons.reset();
  }
}
