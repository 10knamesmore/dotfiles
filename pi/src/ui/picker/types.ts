import type { KeyId, TextStyle } from "@earendil-works/pi-tui";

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

export type CellHighlight = Pick<TextStyle, "fg" | "bg">;
export interface RowHighlight {
  source?: CellHighlight;
  type?: CellHighlight;
  name?: CellHighlight;
  detail?: CellHighlight;
  columns?: readonly (CellHighlight | undefined)[];
}

/** Selections can outlive both the result window and the query that produced it. */
export interface Ref {
  readonly key: string;
}

export interface Row<R extends Ref> {
  ref: R;
  name: string;
  source?: string;
  type?: string;
  detail?: string;
  status?: string;
  columns?: readonly string[];
  highlight?: RowHighlight;
  match?: { field: string; positions: number[] };
}

export interface Page<R extends Ref> {
  /** Absolute, zero-based ranks in the current query. */
  start: number;
  focus?: number;
  count: number;
  rows: Row<R>[];
  complete: boolean;
  /** More matches can still displace the first result. */
  provisional?: boolean;
  notice?: string;
  error?: string;
}

export interface Query<R extends Ref> {
  text: string;
  filter?: string;
  scope?: R;
  /** Ends this query, including its subscription to live results. */
  signal: AbortSignal;
  paused(): boolean;
  current(): R | undefined;
  anchor(): R | undefined;
}

export interface Results<R extends Ref> {
  /** Subscribe to a range. A supplied ref takes precedence over its old rank. */
  read(start: number, size: number, focus?: R): void;
}

export interface Filter {
  type: string;
  label: string;
  target?: string;
}

export interface Source<R extends Ref> {
  id: string;
  label: string;
  title?: string;
  headers?: readonly string[];
  /** Preserve the filename and line number when clipping. Zero denotes the name column. */
  pathColumn?: number;
  filters?(scope?: R): Filter[];
  query(request: Query<R>, publish: (page: Page<R>) => void): Results<R>;
  refresh?(): void;
}

export interface Context<R extends Ref> {
  current?: R;
  scope?: R;
  targets: R[];
  selected: number;
  source: Source<R>;
}

export interface Action<R extends Ref> {
  key: KeyId;
  run(context: Context<R>, signal: AbortSignal, deselect: (ref: R) => void): Promise<string | void>;
}

export interface PickerOptions<R extends Ref> {
  sources: Source<R>[];
  prompt: string;
  query?: string;
  inspector?: { title: string; footer(context: Context<R>): string };
  literal?: { key: string; accept(): void };
  actions: Action<R>[];
  open?(ref: R): { source: string; focus?: R } | undefined;
  summary?(ref: R): string;
  prepare?(ref: R, signal: AbortSignal): void;
  hint(context: Context<R>): string;
  preview(ref: R, signal: AbortSignal): Promise<Preview | RenderedPreview>;
  previewInterval?(ref: R): number | undefined;
  close(): void;
  dispose(): void;
}
