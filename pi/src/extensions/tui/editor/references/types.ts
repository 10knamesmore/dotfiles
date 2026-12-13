import type { TextStyle } from "@earendil-works/pi-tui";

export type Source = "neovim" | "git" | "rex" | "pi";

export interface Preview {
  text: string;
  format?: "vt";
  title?: string;
  language?: string;
  bottom?: boolean;
  anchor?: { query: string; skipLines?: number };
}

export interface PreviewFrame {
  lines: string[];
  /** One-based display rows in the rendered frame. */
  first?: number;
  last?: number;
}

export interface RenderedPreview {
  title: string;
  draw(width: number, height: number, publish: (frame: PreviewFrame) => void): void;
}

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

export type CellHighlight = Pick<TextStyle, "fg" | "bg">;

export interface RowHighlight {
  /** Falls back to the type column, then to the name foreground when both columns are hidden. */
  source?: CellHighlight;
  type?: CellHighlight;
  name?: CellHighlight;
  detail?: CellHighlight;
  /** Indexed like Candidate.columns, regardless of which columns fit. */
  columns?: readonly (CellHighlight | undefined)[];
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
