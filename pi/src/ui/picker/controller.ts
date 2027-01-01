import { Input, matchesKey, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { BottomPanel } from "../bottom-panel.js";
import { inspectorAction } from "../inspector/controls.js";
import { FilterMenu } from "./filter.js";
import { errorText, PreviewController } from "./preview.js";
import { ResultWindow } from "./results.js";
import type { Action, Context, PickerOptions, Ref } from "./types.js";
import { PickerView } from "./view.js";

interface Location<R> {
  index: number;
  text: string;
  filter?: string;
  focus?: R;
}

function move(cursor: number, size: number, delta: number, wrap: boolean) {
  if (size < 2) {
    return 0;
  }
  if (wrap && cursor === 0 && delta < 0) {
    return size - 1;
  }
  if (wrap && cursor === size - 1 && delta > 0) {
    return 0;
  }
  return Math.max(0, Math.min(size - 1, cursor + delta));
}

export class Picker<R extends Ref> implements BottomPanel {
  private readonly life = new AbortController();
  private readonly input: Input;
  private readonly results = new ResultWindow<R>(() => this.changed());
  private readonly preview: PreviewController<R>;
  private readonly view: PickerView<R>;
  private readonly selected = new Map<string, R>();
  private index = 0;
  private filter?: string;
  private parent?: Location<R> & { focus: R };
  private editing?: Location<R>;
  private menu?: FilterMenu;
  private pendingKeys: string[] = [];
  private busy = false;
  private message?: string;

  constructor(
    private readonly options: PickerOptions<R>,
    private readonly redraw: () => void,
  ) {
    this.preview = new PreviewController(options, redraw, this.life.signal);
    this.view = new PickerView(options, this.results);
    this.input = new Input({ prompt: options.prompt });
    this.input.setValue(options.query ?? "");
    this.search();
  }

  get closed() {
    return this.life.signal.aborted;
  }
  get focused() {
    return this.input.focused;
  }
  set focused(value: boolean) {
    this.input.focused = value;
    if (this.menu) {
      this.menu.input.focused = value;
    }
  }

  private get source() {
    return this.options.sources[this.index]!;
  }

  private context(): Context<R> {
    const { current } = this.results;
    let targets: R[] = [];
    if (this.selected.size) {
      targets = [...this.selected.values()];
    } else if (current) {
      targets = [current];
    }
    return {
      source: this.source,
      current,
      scope: this.parent?.focus,
      selected: this.selected.size,
      targets,
    };
  }

  private location(): Location<R> {
    return { index: this.index, text: this.input.getValue(), filter: this.filter, focus: this.results.current };
  }

  private restore(location: Location<R>) {
    this.index = location.index;
    this.filter = location.filter;
    this.input.setValue(location.text);
    this.search(location.focus);
  }

  private search(focus?: R) {
    this.pendingKeys = [];
    this.message = undefined;
    this.results.search(
      this.source,
      {
        text: this.input.getValue(),
        filter: this.filter,
        scope: this.parent?.focus,
        paused: () => !!(this.busy || this.menu || this.editing),
      },
      focus,
    );
    this.changed();
  }

  private changed() {
    if (this.closed) {
      return;
    }
    this.preview.show(this.results.current);
    this.redraw();
    if (this.results.current) {
      for (const key of this.pendingKeys.splice(0)) {
        this.handleInput(key);
      }
    } else if (!this.results.pending) {
      this.pendingKeys = [];
    }
  }

  private edit(data: string) {
    const old = this.input.getValue();
    this.input.handleInput(matchesKey(data, "alt+space") ? " " : data);
    if (old !== this.input.getValue()) {
      this.search();
    }
  }

  private switchTab(index: number) {
    if (index === this.index) {
      return;
    }
    this.parent = undefined;
    this.menu = undefined;
    this.restore({ index, text: this.input.getValue() });
  }

  private toggleFilters() {
    if (!this.source.filters) {
      return;
    }
    this.pendingKeys = [];
    this.menu = this.menu ? undefined : new FilterMenu(this.source.filters(this.parent?.focus));
    if (this.menu) {
      this.menu.input.focused = this.focused;
    }
  }

  private filterInput(data: string, escape: boolean, enter: boolean) {
    const menu = this.menu!;
    if (escape) {
      this.menu = undefined;
    } else if (enter) {
      const choice = menu.rows()[menu.cursor];
      if (!choice) {
        return;
      }
      if (choice.target) {
        this.index = this.options.sources.findIndex((s) => s.id === choice.target);
      }
      this.filter = choice.type || undefined;
      this.menu = undefined;
      this.search();
    } else {
      menu.input.handleInput(data);
      menu.cursor = 0;
    }
  }

  private open() {
    const ref = this.results.current;
    if (!ref) {
      return;
    }
    const next = this.options.open?.(ref);
    if (!next) {
      return;
    }
    this.parent ??= { ...this.location(), focus: ref };
    this.restore({ index: this.options.sources.findIndex((s) => s.id === next.source), text: "", focus: next.focus });
  }

  private back() {
    if (!this.parent) {
      return this.options.close();
    }
    const previous = this.parent;
    this.parent = undefined;
    this.restore(previous);
  }

  private async act(action: Action<R>) {
    this.busy = true;
    this.message = undefined;
    try {
      this.message =
        (await action.run(this.context(), this.life.signal, (ref) => this.selected.delete(ref.key))) || undefined;
    } catch (error) {
      this.message = errorText(error);
    } finally {
      this.busy = false;
      if (!this.closed) {
        this.redraw();
      }
    }
  }

  private select(index: number) {
    this.message = undefined;
    this.results.select(index);
  }

  private move(delta: number) {
    if (this.menu) {
      this.menu.cursor = move(this.menu.cursor, this.menu.rows().length, delta, true);
    } else {
      this.select(move(this.results.cursor, this.results.page.count, delta, !this.options.inspector));
    }
  }

  handleInput(data: string) {
    if (this.closed) {
      return;
    }
    const escape = matchesKey(data, "escape") || matchesKey(data, "ctrl+c");
    if (this.busy) {
      if (escape) {
        this.options.close();
      }
      return;
    }
    if (this.editing) {
      const previous = this.editing;
      if (escape || matchesKey(data, "enter")) {
        this.editing = undefined;
      } else {
        return this.edit(data);
      }
      if (escape) {
        this.restore(previous);
      }
      return;
    }
    if (matchesKey(data, "ctrl+h")) {
      data = "\x1b[D";
    } else if (matchesKey(data, "ctrl+l")) {
      data = "\x1b[C";
    }
    const { inspector, literal, sources, actions } = this.options;
    const nav = inspector && !this.menu ? inspectorAction(data) : undefined;
    const next = matchesKey(data, "down") || matchesKey(data, "tab") || matchesKey(data, "ctrl+j");
    const previous = matchesKey(data, "up") || matchesKey(data, "shift+tab") || matchesKey(data, "ctrl+k");
    // Legacy terminals send LF for Ctrl+J, which pi-tui also accepts as Enter.
    const enter = !next && matchesKey(data, "enter");
    let step = 0;
    if (nav?.type === "move") {
      step = nav.rows;
    } else if (next) {
      step = 1;
    } else if (previous) {
      step = -1;
    }
    let page = 0;
    if (matchesKey(data, "pageUp")) {
      page = -1;
    } else if (matchesKey(data, "pageDown")) {
      page = 1;
    }
    const edge = nav?.type === "first" || nav?.type === "last";
    const open = nav?.type === "open" || matchesKey(data, "ctrl+o");
    const toggle = !inspector && matchesKey(data, "space");
    const action = !next && actions.find((a) => matchesKey(data, a.key));
    const { current, pending } = this.results;
    const waiting = !current && pending;
    const unstable = this.results.page.provisional && !this.results.moved;
    if (
      !this.menu &&
      ((waiting && (step || page || edge || open)) ||
        ((waiting || unstable) && (toggle || (action && !this.selected.size))))
    ) {
      this.pendingKeys.push(data);
      return;
    }
    if (matchesKey(data, "ctrl+t")) {
      this.toggleFilters();
    } else if (step) {
      this.move(step);
    } else if (this.menu) {
      this.filterInput(data, escape, enter);
    } else if (nav?.type === "close") {
      this.options.close();
    } else if (escape || nav?.type === "back") {
      this.back();
    } else if (edge) {
      this.select(nav.type === "last" ? this.results.page.count - 1 : 0);
    } else if (inspector && (nav?.type === "filter" || matchesKey(data, "i"))) {
      this.pendingKeys = [];
      this.message = undefined;
      this.editing = this.location();
      this.input.setValue(this.editing.text);
    } else if (matchesKey(data, "ctrl+r") && this.source.refresh) {
      const focus = this.results.current;
      this.results.cancel();
      this.source.refresh();
      if (this.parent) {
        this.back();
      } else {
        this.search(focus);
      }
    } else if (open) {
      this.open();
    } else if (action) {
      if (current || this.selected.size || this.parent) {
        void this.act(action);
      }
    } else if (literal && data === literal.key && !this.input.getValue() && !this.selected.size) {
      literal.accept();
    } else if (toggle) {
      if (!current) {
        return;
      }
      this.results.moved = true;
      if (!this.selected.delete(current.key)) {
        this.selected.set(current.key, current);
        this.options.prepare?.(current, this.life.signal);
      }
    } else if (page) {
      this.move(page * this.results.height);
    } else if (
      matchesKey(data, "ctrl+d") ||
      matchesKey(data, "ctrl+u") ||
      matchesKey(data, "ctrl+f") ||
      matchesKey(data, "ctrl+b")
    ) {
      const half = matchesKey(data, "ctrl+d") || matchesKey(data, "ctrl+u");
      const distance = half ? Math.ceil(this.view.previewHeight / 2) : this.view.previewHeight;
      this.preview.pane.scroll(matchesKey(data, "ctrl+u") || matchesKey(data, "ctrl+b") ? -distance : distance);
    } else if (!inspector && (data === "[" || data === "]" || matchesKey(data, "left") || matchesKey(data, "right"))) {
      const delta = data === "[" || matchesKey(data, "left") ? -1 : 1;
      this.switchTab((this.index + delta + sources.length) % sources.length);
    } else if (!inspector) {
      this.edit(data);
    }
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.busy || this.closed) {
      return;
    }
    if (event.y === 0 && event.button === "left") {
      const target = this.view.target?.(event.x);
      if (target === undefined) {
        return;
      }
      if (event.type === "press") {
        return { handled: true, render: false };
      }
      if (event.type !== "click") {
        return;
      }
      if (target === "type") {
        this.toggleFilters();
      } else {
        this.switchTab(target);
      }
      return { handled: true };
    }
    if (event.type !== "wheel" || !event.wheelDelta) {
      return;
    }
    if (!this.menu && (event.x >= this.view.listWidth || event.y >= this.results.height + 3)) {
      this.preview.pane.scroll(event.wheelDelta);
    } else {
      this.move(event.wheelDelta);
    }
    return { handled: true };
  }

  render(width: number, height: number) {
    return this.view.render(width, height, {
      context: this.context(),
      index: this.index,
      filter: this.filter,
      input: this.input,
      menu: this.menu,
      editing: !!this.editing,
      busy: this.busy,
      message: this.message,
      selected: this.selected,
      preview: this.preview.pane,
    });
  }

  invalidate() {
    this.input.invalidate();
    this.menu?.input.invalidate();
  }

  dispose() {
    if (this.closed) {
      return;
    }
    this.life.abort();
    this.results.cancel();
    this.preview.cancel();
    this.options.dispose();
  }
}
