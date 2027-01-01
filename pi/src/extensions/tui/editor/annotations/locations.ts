import {
  AssistantMessageComponent,
  BashExecutionComponent,
  ToolExecutionComponent,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Container, visibleWidth, type Component } from "@earendil-works/pi-tui";
import {
  childHeight,
  expandedTab,
  type Origin,
  type SelectionPart,
  type SourceLine,
  type SourceRow,
} from "@dotfiles/pi-ui/selection";
import { SelectionLayout, type RowColumns } from "../selection/layout.ts";
import { GuidedRow } from "../transcript/rows.ts";
import { ToolItem, ToolList } from "../transcript/tool-list.ts";
import { describe, type Quote } from "./draft.ts";

export interface Region {
  owner: Component;
  start: number;
  end: number;
  role: string;
  toolHeading?: number;
}

export interface Anchor {
  owner: WeakRef<Component>;
  row: number;
  line: SourceLine;
  part: SelectionPart;
}

export interface Mark {
  row: number;
  start: number;
  end: number;
}

/** Use the rendered container parts, not live children that may already have been replaced. */
export function regions(document: Component): Region[] {
  const result: Region[] = [];
  function visit(owner: Component, start: number, height: number) {
    if (owner instanceof ToolItem || owner instanceof ToolExecutionComponent) {
      const tool = owner instanceof ToolItem ? owner.tool : owner;
      // A grouped tool omits the leading spacer of a standalone call.
      const toolHeading = owner instanceof ToolItem ? start : Math.min(start + 1, start + height - 1);
      result.push({ owner: tool, start, end: start + height, role: tool["toolName"], toolHeading });
      return;
    }
    if (owner instanceof GuidedRow) {
      if (
        owner.child instanceof ToolExecutionComponent ||
        owner.child instanceof UserMessageComponent ||
        owner.child instanceof ToolList
      ) {
        return visit(owner.child, start, height);
      }
      const role = owner.kind === "activity" ? "Transcript" : "Assistant";
      result.push({ owner: owner.child, start, end: start + height, role });
      return;
    }
    let role: string | undefined;
    if (owner instanceof AssistantMessageComponent) {
      role = "Assistant";
    } else if (owner instanceof UserMessageComponent) {
      role = "User";
    } else if (owner instanceof BashExecutionComponent) {
      role = "Transcript";
    }
    const layout = !role && owner instanceof Container ? owner["childLines"] : undefined;
    if (!layout) {
      if (height) {
        result.push({ owner, start, end: start + height, role: role ?? "Transcript" });
      }
      return;
    }
    for (const [index, child] of layout.children.entries()) {
      const count = childHeight(layout, index);
      if (count) {
        visit(child, start, count);
      }
      start += count;
    }
  }
  visit(document, 0, 0);
  return result;
}

export function capture(document: Component, map: SelectionLayout, columns: RowColumns): Quote | undefined {
  return captureRange(map, columns, regions(document), 0, map.first, map.last);
}

function captureRange(
  map: SelectionLayout,
  columns: RowColumns,
  owners: readonly Region[],
  index: number,
  first: number,
  last: number,
) {
  const anchors: Anchor[] = [];
  const roles: string[] = [];
  const snapshot = map.extract(first, last, columns, (row, line, part) => {
    while (owners[index] && owners[index]!.end <= row) {
      index++;
    }
    const region = owners[index];
    roles.push(region?.role ?? "Transcript");
    if (region && part.text) {
      anchors.push({ owner: new WeakRef(region.owner), row: row - region.start, line, part });
    }
  });
  return snapshot && { text: snapshot.text, source: describe(snapshot, roles), anchors };
}

function sameSource(a: Origin, b: Origin) {
  return (
    a.sourceId === b.sourceId &&
    a.sourceLine === b.sourceLine &&
    a.language === b.language &&
    a.location?.path === b.location?.path &&
    a.location?.cwd === b.location?.cwd &&
    a.location?.line === b.location?.line
  );
}

function intersect(run: SourceRow, row: number, start: number, end: number): Mark[] {
  const lo = Math.max(run.offset, start);
  const hi = Math.min(run.end, end);
  if (lo >= hi) {
    return [];
  }
  const column = (at: number) => run.column + visibleWidth(run.line.expanded.slice(run.offset, at));
  return [{ row, start: column(lo), end: column(hi) }];
}

/** Reflow may move a quote within its own message. Never search other messages for identical text. */
export class Locations {
  readonly owners: Region[];
  private readonly maps = new Map<Component, SelectionLayout>();
  constructor(
    private readonly document: Component,
    readonly lines: readonly string[],
  ) {
    this.owners = regions(document);
  }

  private index?: ReturnType<Locations["indexBefore"]>;

  private indexBefore(before: number) {
    const map = new SelectionLayout(this.document, this.lines, 0, before - 1);
    const chunks: { regionIndex: number; row: number; run: SourceRow; offset: number }[] = [];
    let text = "";
    const entireRow = () => ({ start: 0, end: Infinity });
    for (const [regionIndex, region] of this.owners.entries()) {
      if (region.start >= before) {
        break;
      }
      for (let y = region.start; y < region.end; y++) {
        const { fragments, lastRow } = map.readingOrder(y, region.end - 1, entireRow);
        y = lastRow;
        for (const { run, row } of fragments) {
          const value = run.line.expanded.slice(run.offset, run.end).replace(/\s/g, "");
          if (!value) {
            continue;
          }
          chunks.push({ regionIndex, row, run, offset: text.length });
          text += value;
        }
      }
    }
    return { before, map, chunks, text };
  }

  /** History previews may repeat a quote verbatim. Only matches from its original source count. */
  recover(quote: Quote, before: number) {
    const needle = quote.text.replace(/\s/g, "");
    if (!needle) {
      return;
    }
    if (this.index?.before !== before) {
      this.index = this.indexBefore(before);
    }
    const { map, chunks, text } = this.index;
    const endpoint = (index: number, end: boolean) => {
      let low = 0,
        high = chunks.length;
      while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2);
        if (chunks[mid]!.offset <= index) {
          low = mid;
        } else {
          high = mid;
        }
      }
      const chunk = chunks[low]!;
      const { run, row } = chunk;
      const segment = run.line.expanded.slice(run.offset, run.end);
      const units = Array.from(segment.matchAll(/\S/g), (match) => match.index);
      let pos = units[index - chunk.offset]! + Number(end);
      const spaces = (end ? /\s*$/ : /^\s*/).exec(quote.text)![0].replaceAll("\t", expandedTab).length;
      pos = Math.max(0, Math.min(segment.length, pos + (end ? spaces : -spaces)));
      return {
        row,
        chunkIndex: low,
        regionIndex: chunk.regionIndex,
        col: run.column + visibleWidth(segment.slice(0, pos)),
      };
    };
    let unique: Anchor[] | undefined;
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      const left = endpoint(at, false);
      const right = endpoint(at + needle.length - 1, true);
      // The last cell in reading order may finish above an earlier wrapped column.
      // Recover the physical extent of the drag, then verify it with the usual extractor.
      for (let i = left.chunkIndex; i <= right.chunkIndex; i++) {
        const { run, row } = chunks[i]!;
        if (row < left.row || (row === left.row && i !== left.chunkIndex && run.column < left.col)) {
          left.row = row;
          left.col = run.column;
        }
        if (row > right.row || (row === right.row && i !== right.chunkIndex && run.column + run.width > right.col)) {
          right.row = row;
          right.col = run.column + run.width;
        }
      }
      const found = captureRange(
        map,
        (line, row) => ({
          start: row === left.row ? left.col : 0,
          end: row === right.row ? right.col : visibleWidth(line),
        }),
        this.owners,
        left.regionIndex,
        left.row,
        right.row,
      );
      if (!found || found.source !== quote.source) {
        continue;
      }
      if (found.text !== quote.text) {
        if (found.anchors.some(({ part }) => part.sourceId || part.sourceLine)) {
          continue;
        }
        if (found.text.replaceAll("\n", " ") !== quote.text.replaceAll("\n", " ")) {
          continue;
        }
      }
      if (unique) {
        return;
      }
      unique = found.anchors;
    }
    if (unique) {
      quote.anchors = unique;
    }
  }

  locate(quote: Quote): Mark[] {
    const byOwner = new Map<Component, Anchor[]>();
    for (const anchor of quote.anchors) {
      const owner = anchor.owner.deref();
      if (!owner) {
        continue;
      }
      const anchors = byOwner.get(owner) ?? [];
      anchors.push(anchor);
      byOwner.set(owner, anchors);
    }
    const marks: Mark[] = [];
    for (const region of this.owners) {
      const anchors = byOwner.get(region.owner);
      if (!anchors) {
        continue;
      }
      let map = this.maps.get(region.owner);
      if (!map) {
        map = new SelectionLayout(this.document, this.lines, region.start, region.end - 1);
        this.maps.set(region.owner, map);
      }
      const mapped = new Map<string, Anchor[]>();
      const plain: Anchor[] = [];
      for (const anchor of anchors) {
        if (!anchor.part.sourceId && !anchor.part.sourceLine) {
          const row = region.start + anchor.row;
          const exact =
            row < region.end
              ? map
                  .runs(row)
                  .filter((run) => run.line.text === anchor.line.text && sameSource(run.line.origin, anchor.part))
              : [];
          if (exact.length === 1) {
            marks.push(...intersect(exact[0]!, row, anchor.part.start, anchor.part.end));
          } else {
            plain.push(anchor);
          }
          continue;
        }
        const key = `${anchor.part.sourceId}:${anchor.part.sourceLine}`;
        const group = mapped.get(key) ?? [];
        group.push(anchor);
        mapped.set(key, group);
      }
      if (!plain.length && !mapped.size) {
        continue;
      }
      // Sibling Text components can have identical source IDs, line numbers and text. Soft wraps
      // share a SourceLine object; prefer that identity and decline ambiguous replacements.
      const matches = new Map<Anchor, Map<SourceLine, Mark[]>>();
      const fallback: { row: number; run: SourceRow; offset: number }[] = [];
      let compact = "";
      for (let row = region.start; row < region.end; row++) {
        for (const run of map.runs(row, plain.length > 0)) {
          const { origin, expanded } = run.line;
          if (!origin.sourceId && !origin.sourceLine) {
            if (!plain.length) {
              continue;
            }
            fallback.push({ row, run, offset: compact.length });
            compact += expanded.replace(/\s/g, "");
            continue;
          }
          for (const anchor of mapped.get(`${origin.sourceId}:${origin.sourceLine}`) ?? []) {
            if (anchor.line.text !== run.line.text || !sameSource(anchor.part, origin)) {
              continue;
            }
            const candidates = matches.get(anchor) ?? new Map<SourceLine, Mark[]>();
            const segments = candidates.get(run.line) ?? [];
            segments.push(...intersect(run, row, anchor.part.start, anchor.part.end));
            candidates.set(run.line, segments);
            matches.set(anchor, candidates);
          }
        }
      }
      for (const [anchor, candidates] of matches) {
        const exact = candidates.get(anchor.line);
        if (exact) {
          marks.push(...exact);
        } else if (candidates.size === 1) {
          marks.push(...candidates.values().next().value!);
        }
      }
      for (const anchor of plain) {
        const { start, end } = anchor.part;
        const original = anchor.line.expanded;
        const full = original.replace(/\s/g, "");
        const offset = compact.indexOf(full);
        if (!full || offset < 0) {
          continue;
        }
        if (compact.indexOf(full, offset + 1) >= 0) {
          continue;
        }
        const first = offset + original.slice(0, start).replace(/\s/g, "").length;
        const last = offset + original.slice(0, end).replace(/\s/g, "").length;
        for (const item of fallback) {
          if (item.offset >= last) {
            break;
          }
          const text = item.run.line.expanded;
          if (item.offset + text.length <= first) {
            continue;
          }
          if (text === original && item.offset === offset) {
            marks.push(...intersect(item.run, item.row, start, end));
            continue;
          }
          const offsets = Array.from(text.matchAll(/\S/g), (m) => m.index);
          const lo = Math.max(0, first - item.offset),
            hi = Math.min(offsets.length, last - item.offset);
          if (lo < hi) {
            marks.push(...intersect(item.run, item.row, offsets[lo]!, offsets[hi - 1]! + 1));
          }
        }
      }
    }
    return marks.sort((a, b) => a.row - b.row || a.start - b.start);
  }
}
