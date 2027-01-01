import { setTimeout as delay } from "node:timers/promises";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import { Candidates, results, type Row } from "./search.ts";
import type { Candidate, Provider, Source } from "./types.ts";

const pollMs = { neovim: 850, rex: 1500, git: 2200, pi: 2000 };

function errorText(error: unknown) {
  return clean(error instanceof Error ? error.message : String(error));
}

interface SourceState {
  provider: Provider;
  batch?: Candidates;
  error?: string;
  loading?: { signal: AbortSignal; done: Promise<void> };
  polling?: AbortController;
}

class Symbols {
  pending = true;
  batch?: Candidates;
  error?: string;

  constructor(private readonly search: () => Promise<Candidate[]>) {}

  async update(signal: AbortSignal) {
    const previous = this.error;
    try {
      if (this.pending) {
        await delay(90, undefined, { signal });
      }
      signal.throwIfAborted();
      const items = await this.search();
      if (signal.aborted) {
        return false;
      }
      this.error = undefined;
      if (this.batch?.matches(items)) {
        return previous !== undefined;
      }
      this.batch = new Candidates(items);
      return true;
    } catch (error) {
      if (signal.aborted) {
        return false;
      }
      this.error = errorText(error);
      return previous !== this.error;
    } finally {
      this.pending = false;
    }
  }
}

export class LiveReferences {
  private readonly life = new AbortController();
  private readonly sources = new Map<Source, SourceState>();
  private active?: { controller: AbortController; update(state: SourceState, live: boolean): void };

  constructor(providers: Provider[]) {
    for (const provider of providers) {
      this.sources.set(provider.source, { provider });
    }
  }

  private async load(state: SourceState, signal: AbortSignal, live: boolean) {
    const { provider } = state;
    // A manual reload can supersede an in-flight peer poll.
    state.polling?.abort();
    const poll = live ? new AbortController() : undefined;
    state.polling = poll;
    if (poll) {
      signal = AbortSignal.any([signal, poll.signal]);
    }
    const notice = state.error ?? provider.notice;
    const replace = (items: Candidate[]) => {
      if (signal.aborted || state.batch?.matches(items)) {
        return false;
      }
      state.batch = new Candidates(items);
      return true;
    };
    try {
      const items = await provider.load(signal, live, (partial) => {
        if (replace(partial)) {
          this.active?.update(state, live);
        }
      });
      if (signal.aborted) {
        return false;
      }
      state.error = undefined;
      return replace(items) || notice !== provider.notice;
    } catch (error) {
      if (signal.aborted) {
        return false;
      }
      state.error = errorText(error);
      return state.error !== notice;
    } finally {
      if (state.polling === poll) {
        state.polling = undefined;
      }
    }
  }

  // Sessions stores the initial peers promise for history lookups, even across tab changes.
  async ready(source: Source): Promise<void> {
    const state = this.sources.get(source);
    if (!state || (!state.loading && (state.batch || state.error !== undefined))) {
      return;
    }
    return this.reload(source, this.life.signal);
  }

  async reload(source: Source, signal: AbortSignal): Promise<void> {
    const state = this.sources.get(source);
    signal = AbortSignal.any([signal, this.life.signal]);
    if (!state || signal.aborted) {
      return;
    }
    if (state.loading && !state.loading.signal.aborted) {
      return state.loading.done;
    }
    state.batch = undefined;
    state.error = undefined;
    const done = this.load(state, signal, false).then(() => {
      if (state.loading?.signal !== signal) {
        return;
      }
      state.loading = undefined;
      if (signal.aborted) {
        state.batch = undefined;
      }
      this.active?.update(state, false);
    });
    state.loading = { signal, done };
    this.active?.update(state, false);
    return done;
  }

  async poll(source: Source, signal: AbortSignal): Promise<void> {
    const state = this.sources.get(source);
    signal = AbortSignal.any([signal, this.life.signal]);
    if (!state || signal.aborted) {
      return;
    }
    if (state.loading) {
      return state.loading.done;
    }
    if ((await this.load(state, signal, true)) && !signal.aborted) {
      this.active?.update(state, true);
    }
  }

  private async watch(state: SourceState, signal: AbortSignal, paused: () => boolean, symbols?: Symbols) {
    const { source } = state.provider;
    let nextSymbols = Date.now() + 5000;
    while (!signal.aborted) {
      await delay(pollMs[source], undefined, { signal }).catch(() => {});
      if (signal.aborted) {
        return;
      }
      if (paused() || state.loading || (symbols?.pending && (source === "pi" || source === "neovim"))) {
        continue;
      }
      let changed = await this.load(state, signal, true);
      if (signal.aborted) {
        return;
      }
      if (symbols && source === "neovim" && (changed || Date.now() >= nextSymbols)) {
        nextSymbols = Date.now() + 5000;
        changed = (await symbols.update(signal)) || changed;
      }
      if (changed && !signal.aborted) {
        this.active?.update(state, true);
      }
    }
  }

  /** Replacing the query cancels its watchers and LSP lookup. Base loads belong to the panel. */
  query(
    tab: "all" | Source,
    text: string,
    type: string | undefined,
    signal: AbortSignal,
    paused: () => boolean,
    publish: (rows: Row[], complete: boolean, notice?: string, live?: boolean) => void,
  ): void {
    this.active?.controller.abort();
    const controller = new AbortController();
    signal = AbortSignal.any([signal, controller.signal, this.life.signal]);
    if (signal.aborted) {
      return;
    }
    const sources = [...this.sources.values()].filter(
      ({ provider }) => (tab === "all" || tab === provider.source) && (!type || provider.types.includes(type)),
    );
    for (const { provider } of sources) {
      void this.ready(provider.source);
    }
    const editor = sources.find(({ provider }) => provider.source === "neovim")?.provider;
    const search = editor?.search?.bind(editor);
    const symbols =
      search && (type === "symbol" || (!type && text)) ? new Symbols(() => search(text, signal)) : undefined;

    const refresh = (live = false) => {
      if (signal.aborted) {
        return;
      }
      // Keep a fast @ Enter from taking a Git row while the editor position is in flight.
      const waiting = tab === "all" && !text && !type && this.sources.get("neovim")?.loading;
      const rows = waiting ? [] : results(this.sources, symbols?.batch, tab, text, type);
      const current = tab === "all" ? undefined : this.sources.get(tab);
      const complete = !symbols?.pending && !sources.some((s) => s.loading);
      publish(rows, complete, symbols?.error ?? current?.error ?? current?.provider.notice, live);
    };
    this.active = {
      controller,
      update(state, live) {
        if (sources.includes(state)) {
          refresh(live);
        }
      },
    };
    signal.addEventListener("abort", () => (this.active = undefined), { once: true });

    if (symbols) {
      void symbols.update(signal).then(() => refresh());
    }
    for (const state of sources) {
      void this.watch(state, signal, paused, symbols);
    }
    refresh();
  }

  dispose(): void {
    if (this.life.signal.aborted) {
      return;
    }
    this.life.abort();
    for (const { provider } of this.sources.values()) {
      provider.dispose?.();
    }
    this.sources.clear();
  }
}
