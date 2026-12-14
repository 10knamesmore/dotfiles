import type { Preview, RenderedPreview, RowHighlight } from "@dotfiles/pi-ui/picker/types";

export type { Preview, RowHighlight } from "@dotfiles/pi-ui/picker/types";

export type Source = "neovim" | "git" | "rex" | "pi";

export interface Candidate {
  provider: Source;
  type: string;
  /** Stable within the provider, shared by equivalent references such as Jump and Window. */
  id: string;
  name: string;
  detail: string;
  /** Searchable status, independent of the formatted summary. */
  status?: string;
  fields?: string[];
  columns?: string[];
  preview(signal: AbortSignal): Promise<Preview | RenderedPreview>;
  insert(signal: AbortSignal): string | Promise<string>;
}

export interface Provider {
  source: Source;
  types: readonly string[];
  headers: string[];
  readonly notice?: string;
  highlight?: RowHighlight | ((item: Candidate) => RowHighlight);
  /** Publish intermediate snapshots when parts of the list arrive independently. */
  load(signal: AbortSignal, live?: boolean, publish?: (items: Candidate[]) => void): Promise<Candidate[]>;
  dispose?(): void;
  /** Extra candidates whose discovery depends on the query, e.g. workspace symbols. */
  search?(query: string, signal: AbortSignal): Promise<Candidate[]>;
}
