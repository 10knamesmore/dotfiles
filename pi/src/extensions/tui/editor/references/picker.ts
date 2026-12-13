import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { loadNative } from "@dotfiles/pi-native";
import { openBottomPanel, type BottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { inspectorAction } from "@dotfiles/pi-ui/inspector/controls";
import { palette as c } from "@dotfiles/pi-ui/palette";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { currentNeovim } from "../../../session/neovim/api.js";
import { neovimProvider } from "../../../session/neovim/references.js";
import type { PreviewRenderer } from "../../../session/neovim/renderer.js";
import { isPi, type PiCandidate, Sessions } from "../../../session/sessions/ui/provider.js";
import type { Peer } from "../../../session/sessions/peers.js";
import { gitProvider } from "./git.js";
import { rexProvider } from "./rex.js";
import { fit, marked, PreviewPane, tabBar, table } from "./presentation.js";
import { adjacentTab, Candidates, labels, results, type Row, type Tab } from "./search.js";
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
    picker = new Picker(providers, new Sessions(pi, ctx), () => tui.requestRender(), done);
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
  constructor(tab: Tab, providers: Provider[], inSession: boolean) {
    this.options = providers
      .filter((p) => tab === "all" || p.source === tab)
      .flatMap((p) => p.types.map((type) => ({ source: p.source, type })))
      .filter((o) => !inSession || o.type !== "session");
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

const pollMs = { neovim: 850, rex: 1500, git: 2200, pi: 2000 };

interface Browser {
  query: string;
  send(peer: Peer): Promise<boolean>;
  jump(block: string, signal: AbortSignal): Promise<void>;
}

interface FilterSnapshot {
  query: string;
  key?: string;
  rows?: Row[];
  preview?: PreviewPane;
}

export class Picker implements BottomPanel {
  private readonly life = new AbortController();
  private live = new AbortController();
  private readonly input: Input;
  private editing?: FilterSnapshot;
  private readonly providers: Provider[];
  private sessionRows?: Row[];
  private scope?: { item: PiCandidate; query: string; type?: string; tab: Tab; rows?: Row[] };
  private readonly batches = new Map<Source, Candidates>();
  private readonly loading = new Set<Source>();
  private readonly errors = new Map<Source, string>();
  private readonly selected = new Map<string, Candidate>();
  private readonly insertions = new WeakMap<Candidate, Promise<string>>();
  private readonly text = new WeakMap<Candidate, string>();
  private menu?: TypeMenu;
  private tabTarget?: (x: number) => Tab | "type" | undefined;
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

  private get pending() {
    return !!this.lookup || (this.tab === "all" ? this.loading.size > 0 : this.loading.has(this.tab));
  }

  constructor(
    providers: Provider[],
    private readonly sessions: Sessions,
    private readonly redraw: () => void,
    private readonly done: (text?: string) => void,
    private readonly browser?: Browser,
  ) {
    this.providers = [...providers, sessions];
    this.input = new Input({ prompt: browser ? "搜索 › " : "@ " });
    for (const provider of this.providers) {
      this.loading.add(provider.source);
      void this.load(provider);
    }
    if (browser) {
      this.tab = "pi";
      this.input.setValue(browser.query);
    }
    this.resetSearch();
  }

  private async loadItems(provider: Provider, signal: AbortSignal, live: boolean) {
    const notice = provider.notice;
    const replace = (items: Candidate[]) => {
      if (signal.aborted || this.batches.get(provider.source)?.matches(items)) return false;
      this.batches.set(provider.source, new Candidates(items));
      return true;
    };
    const items = await provider.load(signal, live, (partial) => {
      if (replace(partial)) this.refresh(live ? this.rows[this.cursor]?.key : undefined);
    });
    return replace(items) || notice !== provider.notice;
  }

  private async load(provider: Provider) {
    const { signal } = this.life;
    this.errors.delete(provider.source);
    try {
      await this.loadItems(provider, signal, false);
    } catch (error) {
      this.errors.set(provider.source, errorText(error));
    } finally {
      this.loading.delete(provider.source);
      if (!signal.aborted) this.refresh();
    }
  }

  private async watch(provider: Provider, signal: AbortSignal) {
    const { source } = provider;
    const query = this.input.getValue();
    let nextSymbols = Date.now() + 5000;
    while (!signal.aborted) {
      try {
        await delay(pollMs[source], undefined, { signal });
        if (this.committing || this.menu || this.editing || this.loading.has(source)) continue;
        if (this.lookup && (source === "pi" || source === "neovim")) continue;
        let changed = await this.loadItems(provider, signal, true);
        signal.throwIfAborted();
        if (this.errors.delete(source)) changed = true;
        if (source === "pi" && this.tab === "pi") {
          const rows = await this.sessions.rows(this.scope?.item.hit.session, query, this.type, signal);
          signal.throwIfAborted();
          if (!isDeepStrictEqual(this.sessionRows, rows)) {
            this.sessionRows = rows;
            changed = true;
          }
        } else if (
          provider.search &&
          (this.type === "symbol" || (!this.type && query)) &&
          (changed || Date.now() >= nextSymbols)
        ) {
          nextSymbols = Date.now() + 5000;
          const symbols = await provider.search(query, signal);
          signal.throwIfAborted();
          if (!this.symbols?.matches(symbols)) {
            this.symbols = new Candidates(symbols);
            changed = true;
          }
        }
        if (changed) {
          const row = this.rows[this.cursor];
          // An editor jump can turn the previous cursor position into a jump-list row with the same key.
          const follow = !this.moved && (this.scope || row?.item.type === "cursor" || row?.item.type === "selection");
          this.refresh(follow ? undefined : row?.key);
        }
      } catch (error) {
        if (signal.aborted) return;
        this.errors.set(source, errorText(error));
        this.redraw();
      }
    }
  }

  get focused() {
    return this.input.focused;
  }
  set focused(value: boolean) {
    this.input.focused = value;
    if (this.menu) this.menu.input.focused = value;
  }

  private beginFilter() {
    this.pendingKeys = [];
    this.message = undefined;
    const query = this.input.getValue();
    this.editing = {
      query,
      key: this.rows[this.cursor]?.key,
      rows: this.lookup ? undefined : this.sessionRows,
      preview: this.previewRequest ? undefined : this.preview,
    };
    this.input.setValue(query);
  }

  private finishFilter(accept: boolean) {
    const previous = this.editing!;
    this.editing = undefined;
    if (accept) return;
    this.input.setValue(previous.query);
    this.resetSearch(previous.key, previous.rows);
    if (previous.rows && previous.key && previous.preview) {
      this.previewRequest?.abort();
      this.previewRequest = undefined;
      this.preview = previous.preview;
    }
  }

  private editQuery(data: string) {
    const old = this.input.getValue();
    this.input.handleInput(this.tab === "pi" && matchesKey(data, "alt+space") ? " " : data);
    if (old !== this.input.getValue()) this.resetSearch();
  }

  private resetSearch(focus?: string, savedRows?: Row[]) {
    this.live.abort();
    this.live = new AbortController();
    for (const provider of this.providers) {
      if (this.type && !provider.types.includes(this.type)) continue;
      if (this.tab === "all" || this.tab === provider.source) void this.watch(provider, this.live.signal);
    }
    this.pendingKeys = [];
    this.moved = !!focus;
    this.message = undefined;
    this.lookup?.abort();
    this.lookup = undefined;
    clearTimeout(this.lookupTimer);
    this.symbols = undefined;
    this.sessionRows = savedRows;
    if (savedRows) return this.refresh(focus);
    const query = this.input.getValue();
    const editor = this.providers.find((p) => p.source === "neovim");
    const symbols = this.type === "symbol" || !this.type;
    if (this.tab === "pi") {
      const request = (this.lookup = new AbortController());
      const session = this.scope?.item.hit.session;
      if (this.browser || query || this.type || session) this.sessionRows = [];
      this.lookupTimer = setTimeout(
        async () => {
          try {
            const rows = await this.sessions.rows(session, query, this.type, request.signal);
            if (request.signal.aborted) return;
            this.sessionRows = rows;
          } catch (error) {
            if (request.signal.aborted) return;
            this.message = errorText(error);
          }
          this.lookup = undefined;
          this.refresh(focus);
        },
        query && !focus ? 210 : 0,
      );
    } else if (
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
    this.refresh(focus);
  }

  private refresh(focus?: string) {
    const query = this.input.getValue();
    const current = focus ?? (this.moved && this.rows[this.cursor]?.key);
    // Keep a fast @ Enter from taking a Git row while the editor position is in flight.
    const waiting = !query && !this.type && this.tab === "all" && this.loading.has("neovim");
    this.rows = this.sessionRows ?? (waiting ? [] : results(this.batches, this.symbols, this.tab, query, this.type));
    const index = current ? this.rows.findIndex((row) => row.key === current) : 0;
    this.cursor = index >= 0 ? index : Math.max(0, Math.min(this.cursor, this.rows.length - 1));
    if (this.selected.size) {
      for (const row of this.rows) {
        const selected = this.selected.get(row.key);
        if (!selected || selected === row.item) continue;
        this.selected.set(row.key, row.item);
        if (!isPi(row.item)) void this.insertion(row.item).catch(() => {});
      }
    }
    this.showPreview();
    if (this.rows.length) {
      for (const key of this.pendingKeys.splice(0)) this.handleInput(key);
    } else if (!this.pending) {
      this.pendingKeys = [];
    }
  }

  private showPreview() {
    const item = this.rows[this.cursor]?.item;
    const previous = this.previewItem;
    if (previous === item) return this.redraw();
    const same = item && previous?.provider === item.provider && previous.id === item.id;
    this.previewItem = item;
    this.previewRequest?.abort();
    this.previewRequest = undefined;
    if (!same) this.preview = new PreviewPane({ text: item ? "读取中…" : "" }, this.redraw);
    this.redraw();
    if (!item) return;
    const { signal } = (this.previewRequest = new AbortController());
    void this.readPreview(item, signal);
  }

  private async readPreview(item: Candidate, signal: AbortSignal) {
    const interval = item.provider === "rex" ? 350 : pollMs[item.provider];
    let first = true;
    while (!signal.aborted) {
      try {
        await delay(first ? 55 : interval, undefined, { signal });
        if (first && !isPi(item)) void this.insertion(item).catch(() => {});
        if (!this.preview.paused) {
          const content = await item.preview(signal);
          if (!signal.aborted && !this.preview.paused) this.preview.update(content);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (first) this.preview.update({ text: errorText(error) });
      }
      if (signal.aborted) return;
      if (isPi(item) || item.provider === "git") {
        this.previewRequest = undefined;
        return;
      }
      first = false;
    }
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

  private async commit(idsOnly = false) {
    const items = this.targets();
    if (!items.length) return;
    this.committing = true;
    try {
      const values = await Promise.all(items.map((item) => (idsOnly && isPi(item) ? item.ids : this.insertion(item))));
      if (!this.life.signal.aborted) this.done(values.join("\n"));
    } catch (error) {
      this.committing = false;
      this.message = errorText(error);
      this.redraw();
    }
  }

  private openSession(item: PiCandidate) {
    this.scope ??= { item, query: this.input.getValue(), type: this.type, tab: this.tab, rows: this.sessionRows };
    this.tab = "pi";
    this.type = undefined;
    this.input.setValue("");
    this.resetSearch(item.hit.message && `pi:${item.id}`);
  }

  private leaveSession() {
    const { item, query, type, tab, rows } = this.scope!;
    this.scope = undefined;
    this.tab = tab;
    this.type = type;
    this.input.setValue(query);
    this.resetSearch(`pi:${item.id}`, rows);
  }

  private async contact(jump: boolean) {
    const item = this.rows[this.cursor]?.item ?? this.scope?.item;
    if (!this.browser || !isPi(item)) return;
    const { peer } = item.hit.session;
    if (!peer || peer.pid === process.pid) {
      this.message = "请选择另一个在线会话";
      return;
    }
    this.committing = true;
    try {
      if (jump) {
        if (!peer.rexBlock) throw new Error("这个会话没有 Rex 窗格");
        await this.browser.jump(peer.rexBlock, this.life.signal);
        if (!this.closed) this.done();
      } else if (await this.browser.send(peer)) {
        this.message = `对方已接收 · ${clean(peer.sessionId)}`;
      }
    } catch (error) {
      this.message = errorText(error);
    } finally {
      this.committing = false;
      if (!this.closed) this.redraw();
    }
  }

  private select(index: number) {
    this.cursor = Math.max(0, Math.min(index, this.rows.length - 1));
    this.moved = true;
    this.message = undefined;
    this.showPreview();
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
    } else if (this.browser) {
      this.select(this.cursor + delta);
    } else {
      this.select(move(this.cursor, this.rows.length));
    }
  }

  private switchTab(tab: Tab) {
    if (tab === this.tab) return;
    this.menu = undefined;
    this.scope = undefined;
    this.tab = tab;
    this.type = undefined;
    this.resetSearch();
  }

  private toggleTypes() {
    this.pendingKeys = [];
    this.menu = this.menu ? undefined : new TypeMenu(this.tab, this.providers, !!this.scope);
    if (this.menu) this.menu.input.focused = this.focused;
  }

  handleInput(data: string) {
    if (this.life.signal.aborted) return;
    const escape = matchesKey(data, "escape") || matchesKey(data, "ctrl+c");
    if (this.committing) {
      if (escape) this.done();
      return;
    }
    if (this.editing) {
      if (escape) this.finishFilter(false);
      else if (matchesKey(data, "enter")) this.finishFilter(true);
      else this.editQuery(data);
      return;
    }
    if (matchesKey(data, "ctrl+h")) data = "\x1b[D";
    else if (matchesKey(data, "ctrl+l")) data = "\x1b[C";
    const action = this.browser && !this.menu ? inspectorAction(data) : undefined;
    const next = matchesKey(data, "down") || matchesKey(data, "tab") || matchesKey(data, "ctrl+j");
    const previous = matchesKey(data, "up") || matchesKey(data, "shift+tab") || matchesKey(data, "ctrl+k");
    // Legacy terminals send LF for Ctrl+J, which pi-tui also accepts as Enter.
    const enter = !next && matchesKey(data, "enter");
    const item = this.rows[this.cursor]?.item;
    const open = (this.browser && enter) || action?.type === "open" || matchesKey(data, "ctrl+o");
    const step = action?.type === "move" ? action.rows : next ? 1 : previous ? -1 : 0;
    const edge = action?.type === "first" || action?.type === "last";
    if (
      !this.menu &&
      !this.rows.length &&
      this.pending &&
      ((enter && !this.selected.size) ||
        step ||
        edge ||
        action?.type === "page" ||
        (!this.browser && matchesKey(data, "space")) ||
        (this.tab === "pi" && (open || (!this.browser && matchesKey(data, "ctrl+y")))))
    ) {
      this.pendingKeys.push(data);
      return;
    }
    if (matchesKey(data, "ctrl+t")) this.toggleTypes();
    else if (edge) this.select(action.type === "last" ? this.rows.length - 1 : 0);
    else if (step) this.move(step);
    else if (this.menu) {
      if (escape) this.menu = undefined;
      else if (enter) {
        const filter = this.menu.rows()[this.menu.cursor];
        if (!filter) return;
        if (filter.source === "pi") this.tab = "pi";
        this.type = filter.type || undefined;
        this.menu = undefined;
        this.resetSearch();
      } else {
        this.menu.input.handleInput(data);
        this.menu.cursor = 0;
      }
    } else if (action?.type === "close") this.done();
    else if (escape || action?.type === "back") {
      if (this.scope) this.leaveSession();
      else this.done();
    } else if (this.browser && (action?.type === "filter" || matchesKey(data, "i"))) this.beginFilter();
    else if (this.browser && (matchesKey(data, "ctrl+s") || matchesKey(data, "ctrl+g"))) {
      void this.contact(matchesKey(data, "ctrl+g"));
    } else if (matchesKey(data, "ctrl+r") && this.tab === "pi") {
      if (this.loading.has("pi")) return;
      if (this.scope) this.leaveSession();
      this.loading.add("pi");
      this.batches.delete("pi");
      void this.load(this.sessions);
      this.resetSearch();
    } else if (open) {
      if (isPi(item)) this.openSession(item);
    } else if (!this.browser && matchesKey(data, "ctrl+y") && this.targets().some(isPi)) {
      void this.commit(true);
    } else if (enter) void this.commit();
    else if (!this.browser && data === "@" && !this.input.getValue() && !this.selected.size) this.done("@");
    else if (!this.browser && matchesKey(data, "space")) {
      const row = this.rows[this.cursor];
      if (!row) return;
      this.moved = true;
      if (!this.selected.delete(row.key)) {
        this.selected.set(row.key, row.item);
        if (!isPi(row.item)) void this.insertion(row.item).catch(() => {});
      }
    } else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) {
      this.move(matchesKey(data, "pageUp") ? -this.listHeight : this.listHeight);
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
    } else if (
      !this.browser &&
      (data === "[" || data === "]" || matchesKey(data, "left") || matchesKey(data, "right"))
    ) {
      const step = data === "[" || matchesKey(data, "left") ? -1 : 1;
      this.switchTab(adjacentTab(this.tab, step));
    } else if (!this.browser) this.editQuery(data);
  }

  private hint(item?: Candidate) {
    if (this.committing) return this.browser ? "处理中…" : "正在插入…";
    if (this.editing) return "Enter 确认搜索 · Esc 取消";
    if (this.browser) {
      const back = this.scope ? "h/Esc 返回 · q 关闭" : "h/Esc/q 关闭";
      return `Enter/l 上下文 · ${back} · ^S 私信 · ^G Rex · ^R 刷新 · ^D/U/F/B 预览`;
    }
    const back = this.scope ? "Esc 返回" : "Esc 关闭";
    if (this.tab === "pi" || isPi(item)) {
      const action = this.selected.size ? "插入" : isPi(item) && item.hit.message ? "引用原文" : "插入 ID";
      return `Enter ${action} · ^O 上下文 · ^Y 仅 ID · Space 多选 · ${back} · ^D/U/F/B 预览`;
    }
    return "Tab 移动 · Space 多选 · Enter 插入 · Esc 取消 · ^D/U/F/B 预览";
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.y === 0 && event.button === "left" && !this.committing) {
      const target = this.tabTarget?.(event.x);
      if (!target) return;
      if (event.type === "press") return { handled: true, render: false };
      if (event.type !== "click") return;
      if (target === "type") this.toggleTypes();
      else this.switchTab(target);
      return { handled: true };
    }
    if (event.type !== "wheel" || !event.wheelDelta) return;
    if (!this.menu && (event.x >= this.listWidth || event.y >= this.listHeight + 3))
      this.preview.scroll(event.wheelDelta);
    else this.move(event.wheelDelta);
    return { handled: true };
  }

  render(width: number, height: number): string[] {
    const wide = width >= 112;
    const pending = this.pending;
    const capped = this.tab === "pi" && this.type !== "session" && (this.type || this.input.getValue());
    const context = this.scope
      ? ` › 当前分支 · ${clean(this.scope.item.hit.session.sessionId)}`
      : capped
        ? ` · ${this.sessions.limits}`
        : (this.providers.find((provider) => provider.source === this.tab)?.notice ?? "");
    const progress = pending ? "…" : "";
    const lines: string[] = [];
    if (this.browser) {
      const position = this.rows.length ? this.cursor + 1 : 0;
      const title = `${c.lavender("◆ Pi 会话")}  ${c.sky(`^T ${this.type || "All"}`)}`;
      lines.push(fit(`${title}  ${position}/${this.rows.length}${progress}${context}`, width));
    } else {
      const count = `${String(this.rows.length).padStart(3)} 项${progress}`;
      const tabs = tabBar(width, this.tab, this.type, count, context);
      this.tabTarget = tabs.target;
      lines.push(tabs.text);
    }
    if (this.browser && !this.editing && !this.menu) {
      const query = clean(this.input.getValue());
      const search = query ? `/ ${query}` : "/ 搜索";
      lines.push(fit(`${c.green("NORMAL")}  ${search}  ${c.overlay2("j/k 移动 · J/K 跳 7 项 · g/G 首尾")}`, width));
    } else lines.push(...(this.menu?.input ?? this.input).render(width));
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
    const targets = this.browser ? [] : this.targets();
    const label = targets.length > 1 ? `将插入 (${targets.length}) ` : "将插入 ";
    const summaries = targets.slice(0, Math.max(1, Math.min(3, height - 9))).map((item, i) => {
      const prefix = i === 0 ? c.green(label) : " ".repeat(visibleWidth(label));
      return prefix + clean(isPi(item) ? item.summary : (this.text.get(item) ?? item.name));
    });
    const remaining = Math.max(1, height - lines.length - Math.max(1, summaries.length) - 1);
    this.listWidth = wide ? Math.floor(width * 0.53) : width;
    this.listHeight = Math.max(1, (wide ? remaining : Math.floor(remaining / 2)) - 1);
    const list = table(this.listWidth, this.providers, this.tab, !!this.type, !!this.input.getValue());
    const top = Math.max(
      0,
      Math.min(this.cursor - Math.floor(this.listHeight / 2), this.rows.length - this.listHeight),
    );
    const left = [
      list.header,
      ...this.rows
        .slice(top, top + this.listHeight)
        .map((row, i) => list.row(row, top + i === this.cursor, this.selected.has(row.key))),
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
    const current = this.rows[this.cursor]?.item;
    const session = isPi(current) ? current.hit.session : this.scope?.item.hit.session;
    if (this.browser) {
      const label = session ? [session.sessionId, session.model, session.cwd].filter(Boolean).join(" · ") : "";
      lines.push(c.sky(clean(label)));
    } else lines.push(...(summaries.length ? summaries : [""]));
    lines.push(this.message ? c.peach(this.message) : c.overlay2(this.hint(current)));
    return lines.slice(0, height).map((line) => truncateToWidth(line, width, "…"));
  }

  invalidate() {
    this.input.invalidate();
  }
  dispose() {
    this.life.abort();
    this.live.abort();
    this.lookup?.abort();
    this.previewRequest?.abort();
    clearTimeout(this.lookupTimer);
    for (const provider of this.providers) provider.dispose?.();
  }
}
