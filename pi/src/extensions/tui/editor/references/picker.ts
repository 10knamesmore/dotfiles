import { loadNative } from "@dotfiles/pi-native";
import { openBottomPanel, type BottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { palette as c } from "@dotfiles/pi-ui/palette";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { currentNeovim } from "../../../session/neovim/api.js";
import { neovimProvider } from "../../../session/neovim/references.js";
import type { PreviewRenderer } from "../../../session/neovim/renderer.js";
import { gitProvider } from "./git.js";
import { rexProvider } from "./rex.js";
import { fit, marked, PreviewPane, table } from "./presentation.js";
import { Candidates, labels, results, sources, type Row, type Tab } from "./search.js";
import type { Candidate, Provider, Source } from "./types.js";

export function pickReference(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  openingKeys: string[],
  renderer: PreviewRenderer,
): Promise<string | undefined> {
  const providers: Provider[] = [];
  if (currentNeovim(pi)) providers.push(neovimProvider(pi, ctx.cwd, renderer));
  providers.push(gitProvider(ctx.cwd));
  if (process.env.REX_BLOCK) providers.push(rexProvider(process.env.REX_BLOCK));
  let picker: Picker;
  const result = openBottomPanel<string | undefined>(ctx.ui, (tui, _theme, _keys, done) => {
    picker = new Picker(providers, () => tui.requestRender(), done);
    return picker;
  });
  queueMicrotask(() => {
    while (openingKeys.length && picker && !picker.closed) picker.handleInput(openingKeys.shift()!);
  });
  return result;
}

function errorText(error: unknown): string {
  return clean(error instanceof Error ? error.message : String(error));
}

class TypeMenu {
  readonly input = new Input({ prompt: "Type › " });
  private readonly options: { source: Source; type: string }[];
  private readonly matcher;
  cursor = 0;
  constructor(tab: Tab, providers: Provider[]) {
    this.options = providers
      .filter((p) => tab === "all" || p.source === tab)
      .flatMap((p) => p.types.map((type) => ({ source: p.source, type })));
    const { FuzzyMatcher } = loadNative();
    this.matcher = new FuzzyMatcher(this.options.map((o) => o.type));
  }
  rows() {
    const query = this.input.getValue();
    if (!query)
      return [
        { source: "all" as const, type: "", positions: [] },
        ...this.options.map((o) => ({ ...o, positions: [] })),
      ];
    return this.matcher
      .find(query)
      .sort((a, b) => b.score - a.score)
      .map((hit) => ({ ...this.options[hit.index]!, positions: hit.positions }));
  }
}

class Picker implements BottomPanel {
  private readonly life = new AbortController();
  private readonly input = new Input({ prompt: "@ " });
  private readonly batches = new Map<Source, Candidates>();
  private readonly loading = new Set<Source>();
  private readonly errors = new Map<Source, string>();
  private readonly selected = new Map<string, Candidate>();
  private readonly insertions = new WeakMap<Candidate, Promise<string>>();
  private readonly text = new WeakMap<Candidate, string>();
  private menu?: TypeMenu;
  private tab: Tab = "all";
  private type?: string;
  private rows: Row[] = [];
  private cursor = 0;
  private moved = false;
  private symbols?: Candidates;
  private lookup?: AbortController;
  private lookupTimer?: NodeJS.Timeout;
  private preview = new PreviewPane({ text: "" });
  private previewRequest?: AbortController;
  private previewTimer?: NodeJS.Timeout;
  private previewItem?: Candidate;
  private previewHeight = 1;
  private listWidth = 1;
  private listHeight = 1;
  private committing = false;
  private pendingKeys: string[] = [];
  private message?: string;

  get closed() {
    return this.life.signal.aborted;
  }

  constructor(
    private readonly providers: Provider[],
    private readonly redraw: () => void,
    private readonly done: (text?: string) => void,
  ) {
    for (const provider of providers) {
      this.loading.add(provider.source);
      void this.load(provider);
    }
  }

  private async load(provider: Provider) {
    const { signal } = this.life;
    try {
      const items = await provider.load(signal);
      if (!signal.aborted) this.batches.set(provider.source, new Candidates(items));
    } catch (error) {
      this.errors.set(provider.source, errorText(error));
    } finally {
      this.loading.delete(provider.source);
      if (!signal.aborted) this.refresh();
    }
  }

  get focused() {
    return this.input.focused;
  }
  set focused(value: boolean) {
    this.input.focused = value;
    if (this.menu) this.menu.input.focused = value;
  }

  private resetSearch() {
    this.pendingKeys = [];
    this.moved = false;
    this.message = undefined;
    this.lookup?.abort();
    this.lookup = undefined;
    clearTimeout(this.lookupTimer);
    this.symbols = undefined;
    const query = this.input.getValue();
    const editor = this.providers.find((p) => p.source === "neovim");
    const symbols = this.type === "symbol" || !this.type;
    if (
      (query || this.type === "symbol") &&
      editor?.search &&
      symbols &&
      (this.tab === "all" || this.tab === "neovim")
    ) {
      const request = (this.lookup = new AbortController());
      this.lookupTimer = setTimeout(async () => {
        try {
          const items = await editor.search!(query, request.signal);
          if (!request.signal.aborted) this.symbols = new Candidates(items);
        } catch (error) {
          if (!request.signal.aborted) this.message = errorText(error);
        }
        if (!request.signal.aborted) {
          this.lookup = undefined;
          this.refresh();
        }
      }, 90);
    }
    this.refresh();
  }

  private refresh() {
    const query = this.input.getValue();
    const current = this.moved && this.rows[this.cursor]?.key;
    // Keep a fast @ Enter from taking a Git row while the editor position is in flight.
    const waiting = !query && !this.type && this.tab === "all" && this.loading.has("neovim");
    this.rows = waiting ? [] : results(this.batches, this.symbols, this.tab, query, this.type);
    this.cursor = current
      ? Math.max(
          0,
          this.rows.findIndex((row) => row.key === current),
        )
      : 0;
    this.showPreview();
    if (this.rows.length) {
      for (const key of this.pendingKeys.splice(0)) this.handleInput(key);
    } else if (!this.loading.size && !this.lookup) {
      this.pendingKeys = [];
    }
  }

  private showPreview() {
    const item = this.rows[this.cursor]?.item;
    if (this.previewItem === item) return this.redraw();
    this.previewItem = item;
    this.previewRequest?.abort();
    clearTimeout(this.previewTimer);
    this.preview = new PreviewPane({ text: item ? "读取中…" : "" });
    this.redraw();
    if (!item) return;
    const { signal } = (this.previewRequest = new AbortController());
    this.previewTimer = setTimeout(async () => {
      void this.insertion(item).catch(() => {});
      try {
        const content = await item.preview(signal);
        if (!signal.aborted) this.preview = new PreviewPane(content, this.redraw);
      } catch (error) {
        if (!signal.aborted) this.preview = new PreviewPane({ text: errorText(error) });
      }
      if (!signal.aborted) this.redraw();
    }, 55);
  }

  private insertion(item: Candidate): Promise<string> {
    const existing = this.insertions.get(item);
    if (existing) return existing;
    const result = Promise.resolve()
      .then(() => item.insert(this.life.signal))
      .then(
        (text) => {
          this.text.set(item, text);
          if (!this.life.signal.aborted) this.redraw();
          return text;
        },
        (error) => {
          this.insertions.delete(item);
          this.text.set(item, errorText(error));
          throw error;
        },
      );
    this.insertions.set(item, result);
    return result;
  }

  private targets(): Candidate[] {
    const item = this.rows[this.cursor]?.item;
    return this.selected.size ? [...this.selected.values()] : item ? [item] : [];
  }

  private async commit() {
    const items = this.targets();
    if (!items.length) return;
    this.committing = true;
    try {
      const values = await Promise.all(items.map((item) => this.insertion(item)));
      if (!this.life.signal.aborted) this.done(values.join("\n"));
    } catch (error) {
      this.committing = false;
      this.message = errorText(error);
      this.redraw();
    }
  }

  private move(delta: number) {
    const move = (i: number, size: number) => {
      if (size < 2) return 0;
      if (i === 0 && delta < 0) return size - 1;
      if (i === size - 1 && delta > 0) return 0;
      return Math.max(0, Math.min(size - 1, i + delta));
    };
    if (this.menu) {
      this.menu.cursor = move(this.menu.cursor, this.menu.rows().length);
    } else {
      this.cursor = move(this.cursor, this.rows.length);
      this.moved = true;
      this.message = undefined;
      this.showPreview();
    }
  }

  handleInput(data: string) {
    if (this.life.signal.aborted) return;
    if (matchesKey(data, "ctrl+h")) data = "\x1b[D";
    else if (matchesKey(data, "ctrl+l")) data = "\x1b[C";
    const escape = matchesKey(data, "escape") || matchesKey(data, "ctrl+c");
    const next = matchesKey(data, "down") || matchesKey(data, "tab") || matchesKey(data, "ctrl+j");
    const previous = matchesKey(data, "up") || matchesKey(data, "shift+tab") || matchesKey(data, "ctrl+k");
    // Legacy terminals send LF for Ctrl+J, which pi-tui also accepts as Enter.
    const enter = !next && matchesKey(data, "enter");
    if (
      !this.menu &&
      !this.rows.length &&
      (this.loading.size || this.lookup) &&
      ((enter && !this.selected.size) || next || previous || matchesKey(data, "space"))
    ) {
      this.pendingKeys.push(data);
      return;
    }
    if (this.committing) {
      if (escape) this.done();
      return;
    }
    if (matchesKey(data, "ctrl+t")) {
      this.menu = this.menu ? undefined : new TypeMenu(this.tab, this.providers);
      if (this.menu) this.menu.input.focused = this.focused;
    } else if (next) this.move(1);
    else if (previous) this.move(-1);
    else if (this.menu) {
      if (escape) this.menu = undefined;
      else if (enter) {
        const filter = this.menu.rows()[this.menu.cursor];
        if (!filter) return;
        this.type = filter.type || undefined;
        this.menu = undefined;
        this.resetSearch();
      } else {
        this.menu.input.handleInput(data);
        this.menu.cursor = 0;
      }
    } else if (escape) this.done();
    else if (enter) void this.commit();
    else if (data === "@" && !this.input.getValue() && !this.selected.size) this.done("@");
    else if (matchesKey(data, "space")) {
      const row = this.rows[this.cursor];
      if (!row) return;
      this.moved = true;
      if (!this.selected.delete(row.key)) {
        this.selected.set(row.key, row.item);
        void this.insertion(row.item).catch(() => {});
      }
    } else if (
      matchesKey(data, "ctrl+d") ||
      matchesKey(data, "ctrl+u") ||
      matchesKey(data, "ctrl+f") ||
      matchesKey(data, "ctrl+b")
    ) {
      const distance =
        matchesKey(data, "ctrl+d") || matchesKey(data, "ctrl+u")
          ? Math.ceil(this.previewHeight / 2)
          : this.previewHeight;
      this.preview.scroll(matchesKey(data, "ctrl+u") || matchesKey(data, "ctrl+b") ? -distance : distance);
    } else if (data === "[" || data === "]" || matchesKey(data, "left") || matchesKey(data, "right")) {
      const step = data === "[" || matchesKey(data, "left") ? -1 : 1;
      this.tab = sources[(sources.indexOf(this.tab) + sources.length + step) % sources.length]!;
      this.type = undefined;
      this.resetSearch();
    } else {
      const old = this.input.getValue();
      this.input.handleInput(data);
      if (old !== this.input.getValue()) this.resetSearch();
    }
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || !event.wheelDelta) return;
    if (!this.menu && (event.x >= this.listWidth || event.y >= this.listHeight + 3))
      this.preview.scroll(event.wheelDelta);
    else this.move(event.wheelDelta);
    return { handled: true };
  }

  render(width: number, height: number): string[] {
    const wide = width >= 112;
    const filter = this.type || "All";
    const tabs = sources.map((s) => (s === this.tab ? c.lavender(`◆ ${labels[s]}`) : c.overlay2(labels[s]))).join("  ");
    const pending = this.loading.size || this.lookup;
    const heading = `${tabs}  ${c.sky(`^T ${filter}`)}  ${this.rows.length}${pending ? "…" : ""}`;
    const lines = [fit(heading, width), ...(this.menu?.input ?? this.input).render(width)];
    if (this.menu) {
      const { cursor } = this.menu;
      const types = this.menu.rows();
      const top = Math.max(0, cursor - height + 4);
      for (const [i, row] of types.slice(top, top + height - 3).entries()) {
        const name = row.type ? marked(row.type, row.positions, width) : "全部类型";
        lines.push(`${i + top === cursor ? "→" : " "}  ${fit(labels[row.source], 8)} ${name}`);
      }
      if (!types.length) lines.push("  没有匹配的类型");
      lines.push(c.overlay2("Enter 应用类型 · Esc 取消"));
      return lines.map((line) => truncateToWidth(line, width));
    }
    const targets = this.targets();
    const summaries = targets.slice(0, Math.max(1, Math.min(3, height - 9))).map((item, i) => {
      const suffix = i === 0 && targets.length > 1 ? ` (${targets.length})` : "";
      const prefix = i === 0 ? `将插入${suffix} ` : `     ${i + 1}. `;
      return c.green(prefix) + clean(this.text.get(item) ?? item.name);
    });
    const remaining = Math.max(1, height - lines.length - Math.max(1, summaries.length) - 1);
    this.listWidth = wide ? Math.floor(width * 0.53) : width;
    this.listHeight = Math.max(1, (wide ? remaining : Math.floor(remaining / 2)) - 1);
    const headers = this.providers.find((p) => p.source === this.tab)?.headers;
    const list = table(this.listWidth, headers, !!this.type, !!this.input.getValue());
    const top = Math.max(
      0,
      Math.min(this.cursor - Math.floor(this.listHeight / 2), this.rows.length - this.listHeight),
    );
    const order = [...this.selected.keys()];
    const left = [
      list.header,
      ...this.rows
        .slice(top, top + this.listHeight)
        .map((row, i) => list.row(row, top + i === this.cursor, order.indexOf(row.key) + 1)),
    ];
    if (!this.rows.length) {
      const status = this.tab === "all" ? undefined : this.errors.get(this.tab);
      left.push(status ?? (pending ? "读取中…" : "没有匹配项"));
    }
    const rightWidth = wide ? width - this.listWidth - 3 : width;
    const rightHeight = wide ? remaining : Math.max(1, remaining - this.listHeight - 1);
    this.previewHeight = Math.max(1, rightHeight - 1);
    const right = this.preview.render(rightWidth, rightHeight);
    for (let i = 0; i < remaining; i++) {
      lines.push(
        wide
          ? fit(left[i] ?? "", this.listWidth) + c.overlay2(" │ ") + (right[i] ?? "")
          : ((i <= this.listHeight ? left[i] : right[i - this.listHeight - 1]) ?? ""),
      );
    }
    lines.push(...(summaries.length ? summaries : [""]));
    const hint = this.committing
      ? "正在插入…"
      : "Ctrl+T 类型 · Tab 移动 · Space 多选 · Enter 插入 · Esc 取消 · ^D/U/F/B 预览";
    lines.push(this.message ? c.peach(this.message) : c.overlay2(hint));
    return lines.slice(0, height).map((line) => truncateToWidth(line, width, "…"));
  }

  invalidate() {
    this.input.invalidate();
  }
  dispose() {
    this.life.abort();
    this.lookup?.abort();
    this.previewRequest?.abort();
    clearTimeout(this.lookupTimer);
    clearTimeout(this.previewTimer);
  }
}
