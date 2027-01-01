import type { Page, Query, Ref, Results, Row, Source } from "./types.ts";

/** Small sources retain ranked records. Only the subscribed range needs display cells. */
export class ArrayResults<T extends { key: string }, R extends Ref> implements Results<R> {
  private records?: readonly T[];
  private start = 0;
  private size = 0;
  private focus?: R;
  private status: Pick<Page<R>, "complete" | "notice" | "error"> = { complete: false };

  constructor(
    private readonly query: Query<R>,
    private readonly publish: (page: Page<R>) => void,
    private readonly row: (item: T) => Row<R>,
  ) {}

  update(records: readonly T[], status: typeof this.status, anchor = this.query.anchor()) {
    this.records = records;
    this.status = status;
    this.focus = anchor ?? this.focus;
    this.emit();
  }

  read(start: number, size: number, focus?: R) {
    this.start = start;
    this.size = size;
    this.focus = focus;
    this.emit();
  }

  private emit() {
    const records = this.records;
    if (!records || !this.size || this.query.signal.aborted) {
      return;
    }
    const index = this.focus ? records.findIndex((r) => r.key === this.focus!.key) : -1;
    if (index >= 0 || this.status.complete) {
      this.focus = undefined;
    }
    if (index >= 0) {
      this.start = index - Math.floor(this.size / 2);
    }
    const start = Math.max(0, Math.min(this.start, records.length - this.size));
    this.publish({
      ...this.status,
      start,
      count: records.length,
      focus: index >= 0 ? index : undefined,
      rows: records.slice(start, start + this.size).map(this.row),
    });
  }
}

function empty<R extends Ref>(): Page<R> {
  return { start: 0, count: 0, rows: [], complete: false };
}

/** Cursor positions are absolute. A pending read must never commit the row at the old cursor. */
export class ResultWindow<R extends Ref> {
  page = empty<R>();
  cursor = 0;
  moved = false;
  height = 20;
  private request?: AbortController;
  private results?: Results<R>;
  private reading = false;
  private restoring?: R;

  constructor(private readonly change: () => void) {}

  get current() {
    return this.page.rows[this.cursor - this.page.start]?.ref;
  }

  get pending() {
    return this.reading || !this.page.complete;
  }

  get top() {
    return Math.max(0, Math.min(this.cursor - Math.floor(this.height / 2), this.page.count - this.height));
  }

  visible() {
    const { rows, start } = this.page;
    const first = Math.max(this.top, start);
    return { first, rows: rows.slice(first - start, Math.max(0, this.top + this.height - start)) };
  }

  cancel() {
    this.request?.abort();
    this.results = undefined;
    this.reading = false;
  }

  search(source: Source<R>, options: Omit<Query<R>, "signal" | "anchor" | "current">, focus?: R) {
    this.cancel();
    this.page = empty();
    this.cursor = 0;
    this.moved = !!focus;
    this.restoring = focus;
    const { signal } = (this.request = new AbortController());
    const anchor = () => (this.moved ? this.current : undefined);
    this.results = source.query({ ...options, signal, anchor, current: () => this.current }, (page) => {
      if (signal.aborted) {
        return;
      }
      if (page.focus !== undefined || page.complete) {
        this.restoring = undefined;
      }
      const previous = anchor();
      const index = previous ? page.rows.findIndex((r) => r.ref.key === previous.key) : -1;
      const requested = this.reading;
      this.reading = false;
      if (previous && index < 0 && !requested && page.count) {
        this.read(previous);
        return;
      }
      this.page = page;
      this.cursor =
        index >= 0 ? page.start + index : (page.focus ?? Math.max(0, Math.min(this.cursor, page.count - 1)));
      if (!this.current && page.count && this.results) {
        this.read();
        return;
      }
      this.change();
    });
    this.read(focus);
  }

  private read(focus?: R) {
    if (!this.results) {
      return;
    }
    this.reading = true;
    const size = this.height * 3;
    this.results.read(Math.max(0, this.cursor - Math.floor(size / 2)), size, focus);
  }

  resize(height: number) {
    if (this.height === height) {
      return;
    }
    this.height = height;
    if (this.page.rows.length < height && (this.page.count > this.page.rows.length || this.pending)) {
      this.read(this.restoring ?? this.current);
    } else {
      this.prefetch();
    }
  }

  select(index: number) {
    this.cursor = Math.max(0, Math.min(index, this.page.count - 1));
    this.moved = true;
    this.prefetch();
    this.change();
  }

  private prefetch() {
    const { start, count, rows } = this.page;
    if (!count) {
      return;
    }
    if (!this.current) {
      return this.read();
    }
    if (this.reading) {
      return;
    }
    const margin = Math.ceil(this.height / 2);
    if (
      (start > 0 && this.top - start < margin) ||
      (start + rows.length < count && start + rows.length - this.top - this.height < margin)
    ) {
      this.read(this.current);
    }
  }
}
