import { getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  decodePrintableKey,
  Editor,
  Input,
  matchesKey,
  truncateToWidth,
  type OverlayHandle,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { Target, WState } from "../blocks/types.ts";
import { keyViewport } from "../blocks/viewport.ts";

type Field = NonNullable<Target["input"]>;

function editorFor(tui: TUI, theme: Theme, field: Field) {
  if (field.multiline) {
    const editor = new Editor(tui, { borderColor: (s) => theme.fg("border", s), selectList: getSelectListTheme() });
    editor.disableSubmit = true;
    editor.setText(field.value);
    return editor;
  }
  const input = new Input({
    placeholder: field.placeholder?.replace(/\s+/g, " "),
    placeholderStyle: (s) => theme.fg("muted", s),
  });
  input.setValue(field.value);
  return input;
}

interface Editing {
  field: Field;
  initial: string;
  editor: Editor | Input;
  limitReached: boolean;
}

/** Pi owns focus restoration, including when the opener is a side conversation or a scrollback preview. */
export class WidgetFocus {
  private handle?: OverlayHandle;
  private editing?: Editing;
  private targets: readonly Target[] = [];
  private top = 0;
  private active = false;
  private terminal?: TUI;

  constructor(
    private readonly theme: Theme,
    private readonly state: WState,
    private readonly getTui: () => TUI | undefined,
    private readonly change: (action: number, value: string) => void,
    private readonly redraw: () => void,
  ) {}

  get focused() {
    return this.active;
  }
  set focused(value: boolean) {
    this.active = value;
    if (this.editing) {
      this.editing.editor.focused = value;
    }
    if (!value) {
      queueMicrotask(() => {
        if (!this.active) {
          this.close();
        }
      });
    }
  }

  close() {
    if (!this.handle) {
      return;
    }
    const handle = this.handle;
    this.handle = undefined;
    this.terminal = undefined;
    this.editing = undefined;
    const viewport = this.state.focusedViewport;
    this.state.focusedViewport = undefined;
    handle.hide();
    if (viewport) {
      this.redraw();
    }
  }

  private show(tui: TUI) {
    if (this.handle && this.terminal === tui) {
      this.handle.focus();
      return;
    }
    this.terminal = tui;
    this.handle = tui.showOverlay(this, { anchor: "bottom-center", width: "100%" });
  }

  edit(field: Field) {
    const tui = this.getTui();
    if (!tui) {
      return;
    }
    if (this.terminal !== tui) {
      this.close();
    }
    this.editing = { field, initial: field.value, editor: editorFor(tui, this.theme, field), limitReached: false };
    this.show(tui);
  }

  private finishEdit() {
    this.editing = undefined;
    if (!this.viewport()) {
      this.close();
    } else {
      this.terminal?.requestRender();
    }
  }

  get viewportFocused() {
    return this.active && !this.editing && this.state.focusedViewport !== undefined;
  }

  toggleViewport(key: string) {
    const tui = this.getTui();
    const exit = key === this.state.focusedViewport;
    this.close();
    if (!tui || exit) {
      return;
    }
    this.state.focusedViewport = key;
    this.show(tui);
    this.redraw();
  }

  private viewport() {
    if (this.state.focusedViewport === undefined) {
      return;
    }
    return this.targets.find(
      (t) => t.kind === "viewport" && !t.viewport?.action && t.viewport?.key === this.state.focusedViewport,
    );
  }

  update(targets: readonly Target[]) {
    this.targets = targets;
    if (!this.handle) {
      return;
    }
    if (this.terminal !== this.getTui()) {
      return this.close();
    }
    const edit = this.editing;
    if (!edit) {
      if (!this.viewport()) {
        this.close();
      }
      return;
    }
    const field = targets.find((t) => t.input?.action === edit.field.action)?.input;
    if (!field) {
      return this.finishEdit();
    }
    edit.field = field;
    const { editor } = edit;
    if (editor instanceof Input) {
      if (field.value !== editor.getValue()) {
        editor.setValue(field.value);
      }
    } else if (field.value !== editor.getExpandedText()) {
      editor.setText(field.value);
    }
  }

  handleInput(data: string) {
    const edit = this.editing;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      if (!edit) {
        return this.close();
      }
      this.finishEdit();
      if (edit.initial !== edit.field.value) {
        this.change(edit.field.action, edit.initial);
      }
      return;
    }
    if (!edit) {
      const target = this.viewport();
      if (!target) {
        return this.close();
      }
      const char = (decodePrintableKey(data) ?? data).toLowerCase();
      const key =
        char === "+" || char === "-" || char === "f"
          ? char
          : (["left", "right", "up", "down"] as const).find((k) => matchesKey(data, k));
      if (key && keyViewport(this.state, target, key)) {
        this.redraw();
      }
      return;
    }
    if (matchesKey(data, "enter")) {
      return this.finishEdit();
    }
    if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
      const fields = this.targets.flatMap((t) => (t.input ? [t.input] : []));
      const index = fields.indexOf(edit.field);
      const next = fields[index + (matchesKey(data, "tab") ? 1 : -1)];
      return next ? this.edit(next) : this.finishEdit();
    }
    const { field, editor } = edit;
    editor.handleInput(data);
    const raw = editor instanceof Input ? editor.getValue() : editor.getExpandedText();
    const value = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
    edit.limitReached = value.length > field.maxLength;
    const accepted = edit.limitReached ? field.value : value;
    if (accepted !== raw) {
      if (editor instanceof Input) {
        editor.setValue(accepted);
      } else {
        editor.setText(accepted);
      }
    }
    if (accepted !== field.value) {
      this.change(field.action, accepted);
    }
    this.terminal?.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    const editor = this.editing?.editor;
    if (editor && event.y > 0 && event.y < event.height - 1) {
      editor.handleMouse({ ...event, y: editor instanceof Input ? event.y - 1 : event.y + this.top });
    }
    return { handled: true };
  }

  render(width: number) {
    const { theme, editing: edit } = this;
    if (!edit) {
      return [theme.fg("accent", truncateToWidth(" Focus · Esc exit · ↑↓←→ pan · +/- zoom · F fit", width, "", true))];
    }
    const { editor, field } = edit;
    const lines = editor instanceof Input ? editor.render(width) : editor.render(width).slice(1, -1);
    const height = Math.max(1, Math.min(6, Math.floor(this.terminal!.terminal.rows / 3)));
    const cursor = lines.findIndex((line) => line.includes(CURSOR_MARKER));
    this.top = Math.max(0, Math.min(lines.length - height, (cursor < 0 ? lines.length : cursor) - height + 1));
    const label = field.label.replace(/\s+/g, " ");
    const title = ` ${edit.limitReached ? "Limit reached · " : ""}${label} · ${field.value.length}/${field.maxLength}`;
    const hint = " Enter done · Esc undo · Tab next" + (field.multiline ? " · Shift+Enter new line" : "");
    return [
      theme.fg(edit.limitReached ? "warning" : "accent", truncateToWidth(title, width, "", true)),
      ...lines.slice(this.top, this.top + height),
      theme.fg("muted", truncateToWidth(hint, width, "", true)),
    ];
  }

  invalidate() {
    this.editing?.editor.invalidate();
  }
}
