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
  fields?: string[];
  columns?: string[];
  preview(signal: AbortSignal): Promise<Preview | RenderedPreview>;
  insert(signal: AbortSignal): string | Promise<string>;
}

export interface Provider {
  source: Source;
  types: readonly string[];
  headers: string[];
  load(signal: AbortSignal): Promise<Candidate[]>;
  /** Extra candidates whose discovery depends on the query, e.g. workspace symbols. */
  search?(query: string, signal: AbortSignal): Promise<Candidate[]>;
}
