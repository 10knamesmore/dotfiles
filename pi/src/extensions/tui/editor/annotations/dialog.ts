import { getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  visibleWidth,
  Editor,
  getKeybindings,
  isKeyRelease,
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  wrapTextWithAnsi,
  type OverlayHandle,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { expandedTab } from "@dotfiles/pi-ui/selection";
import { Buttons } from "@dotfiles/pi-ui/buttons";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import type { Annotation, Annotations, Quote } from "./draft.ts";
import { inline, numberLabel, type Position } from "./panel.ts";

function place(tui: TUI, { x, y }: Position, desired: number) {
  const width = Math.min(68, tui.terminal.columns);
  const height = Math.min(desired, tui.terminal.rows);
  const col = Math.max(0, Math.min(x - 2, tui.terminal.columns - width));
  const row = y + height < tui.terminal.rows ? y + 1 : Math.max(0, y - height);
  return { width, row, col, maxHeight: height };
}

function frame(theme: Theme, width: number, header: string, rows: readonly string[], footer: string) {
  const edge = (s: string) => theme.fg("border", s);
  const inner = Math.max(1, width - 2);
  const rail = (a: string, b: string, text: string) => {
    const label = truncateToWidth(text, inner);
    return edge(a) + label + edge("─".repeat(inner - visibleWidth(label)) + b);
  };
  return [
    rail("╭", "╮", header),
    ...rows.map((line) => edge("│") + truncateToWidth(line, inner, "", true) + edge("│")),
    rail("╰", "╯", footer),
  ];
}

export class AnnotationDialog {
  private handle?: OverlayHandle;
  private readonly buttons: Buttons;
  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    pointer: CodeBlockPointer,
    private readonly state: Annotations,
    private readonly saved: (note: Annotation) => void,
  ) {
    this.buttons = new Buttons(tui, theme, pointer);
  }

  private footer(width: number, y: number, actions: readonly [string, string, () => void][], hint: string) {
    this.buttons.begin();
    const inner = width - 2;
    const compact = actions.reduce((n, [label]) => n + visibleWidth(label) + 1, -1) > inner;
    let text = "";
    let x = 1;
    for (const [id, short, activate] of actions) {
      const label = compact ? short : id;
      if (x > 1) {
        text += " ";
        x++;
      }
      if (x + visibleWidth(label) > width - 1) {
        break;
      }
      text += this.buttons.button({ id, x, y, label, activate });
      x += visibleWidth(label);
    }
    if (visibleWidth(hint) + x - 1 <= inner) {
      text += this.theme.fg("muted", hint);
    }
    return text;
  }

  get active() {
    return !!this.handle;
  }
  contains({ x, y }: Position) {
    const bounds = this.handle?.getBounds();
    return (
      bounds && x >= bounds.col && x < bounds.col + bounds.width && y >= bounds.row && y < bounds.row + bounds.height
    );
  }
  close() {
    this.buttons.reset();
    this.handle?.hide();
    this.handle = undefined;
    this.tui.requestRender();
  }

  edit(quote: Quote, at: Position, note?: Annotation) {
    const { tui, theme, state, buttons } = this;
    const options = place(tui, at, Math.min(12, Math.max(6, Math.floor(tui.terminal.rows / 3))));
    const editor = new Editor(tui, {
      borderColor: (text) => theme.fg("border", text),
      selectList: getSelectListTheme(),
    });
    editor.setText(note?.comment ?? "");
    const save = (comment = editor.getExpandedText().trim()) => {
      if (note) {
        note.comment = comment;
      }
      this.saved(note ?? state.add(quote, comment));
      this.close();
    };
    editor.onSubmit = save;
    let footer = 0;
    let top = 0;
    const overlay = {
      get focused() {
        return editor.focused;
      },
      set focused(value: boolean) {
        editor.focused = value;
      },
      handleInput: (data: string) => {
        if (isKeyRelease(data)) {
          return;
        }
        if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
          return this.close();
        }
        if (getKeybindings().matches(data, "app.message.followUp")) {
          return save();
        }
        editor.handleInput(data);
        tui.requestRender();
      },
      render: (width: number) => {
        const header =
          theme.fg("accent", `Comment${note ? ` ${numberLabel(note.id)}` : ""} · `) +
          theme.fg("muted", inline(quote.text));
        const input = editor.render(Math.max(1, width - 2)).slice(1, -1);
        const size = Math.max(1, Math.min(tui.terminal.rows, options.maxHeight) - 2);
        const cursor = input.findIndex((row) => row.includes(CURSOR_MARKER));
        top = Math.max(0, Math.min(input.length - size, (cursor < 0 ? input.length : cursor) - size + 1));
        const lines = input.slice(top, top + size);
        footer = lines.length + 1;
        const actions = this.footer(
          width,
          footer,
          [
            ["[save]", "[✓]", () => save()],
            ["[cancel]", "[×]", () => this.close()],
          ],
          "  Enter save · Shift+Enter new line · Esc cancel",
        );
        return frame(theme, width, header, lines, actions);
      },
      handleMouse: (event: TuiMouseEvent) => {
        if (!buttons.handle(event) && event.y > 0 && event.y < footer) {
          editor.handleMouse({ ...event, x: event.x - 1, width: Math.max(1, event.width - 2), y: event.y + top });
        }
        return { handled: true };
      },
      invalidate: () => editor.invalidate(),
    };
    this.handle = tui.showOverlay(overlay, options);
  }

  details(note: Annotation, at: Position, jump?: () => void) {
    const { theme, tui } = this;
    const opts = place(tui, at, Math.min(16, Math.max(5, Math.floor(tui.terminal.rows * 0.6))));
    let offset = 0,
      last = 0,
      footer = 0;
    const scroll = (amount: number) => {
      offset = Math.max(0, Math.min(last, offset + amount));
      tui.requestRender();
    };
    const source = () => {
      this.close();
      jump?.();
    };
    this.handle = tui.showOverlay(
      {
        handleInput: (data: string) => {
          if (isKeyRelease(data)) {
            return;
          }
          if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
            return this.close();
          }
          if (matchesKey(data, "enter")) {
            return source();
          }
          if (matchesKey(data, "up")) {
            scroll(-1);
          }
          if (matchesKey(data, "down")) {
            scroll(1);
          }
          if (matchesKey(data, "pageUp")) {
            scroll(-footer + 1);
          }
          if (matchesKey(data, "pageDown")) {
            scroll(footer - 1);
          }
        },
        render: (width: number) => {
          const caption = `${numberLabel(note.id)} ${inline(note.source)}`;
          const quote = stripTerminalSequences(note.text).replaceAll("\t", expandedTab);
          const inner = Math.max(1, width - 2);
          const rows = [
            ...wrapTextWithAnsi(quote, inner),
            ...(note.comment
              ? wrapTextWithAnsi(theme.fg("accent", `↳ ${stripTerminalSequences(note.comment)}`), inner)
              : []),
          ];
          const page = Math.max(1, Math.min(tui.terminal.rows, opts.maxHeight) - 2);
          last = Math.max(0, rows.length - page);
          offset = Math.min(last, offset);
          const lines = rows.slice(offset, offset + page);
          footer = lines.length + 1;
          const controls: [string, string, () => void][] = [["[close]", "[×]", () => this.close()]];
          if (jump) {
            controls.push(["[source]", "[↗]", source]);
          }
          const actions = this.footer(
            width,
            footer,
            controls,
            last ? ` · ${offset + 1}–${offset + page}/${rows.length}` : "",
          );
          return frame(theme, width, theme.fg("accent", caption), lines, actions);
        },
        handleMouse: (event: TuiMouseEvent) => {
          if (event.type === "wheel") {
            scroll(event.wheelDelta ?? 0);
          }
          this.buttons.handle(event);
          return { handled: true };
        },
        invalidate() {},
      },
      opts,
    );
  }
}
