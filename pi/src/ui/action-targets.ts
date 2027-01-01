import { hyperlink, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { getGraphemeCellRange } from "@earendil-works/pi-tui/dist/utils.js";
import { ACTION_STYLES } from "./action-feedback.ts";
import { TargetBindings, type Action, type ActionBinding, type ActionScope } from "./actions.ts";
import { targetAt, type CodeBlockTarget } from "./code-block.ts";
import { visibleRuns, type Selectable, type SelectionRows, type SourceRow } from "./selection.ts";

export interface ActionTarget extends CodeBlockTarget {
  action: Action;
  /** Defaults to true for file links. Other controls consume the press. */
  selectable?: boolean;
}

function selectable(target: ActionTarget) {
  return target.selectable ?? target.action.kind === "open";
}

export interface TargetLayout {
  /** Change this when a view or its content is replaced. A translation can keep the version. */
  version: string | number;
  lines: readonly string[];
  targets: readonly ActionTarget[];
  rows?: SelectionRows;
}

interface BoundTarget extends ActionTarget {
  binding: ActionBinding;
  url?: string;
}

/** Only target edges can change the winner. Keep wide graphemes with their leading cell. */
function targetEdges(line: string, y: number, targets: BoundTarget[]) {
  const width = visibleWidth(line);
  const edges = new Set([0, width]);
  const edge = (x: number) => {
    if (x <= 0 || x >= width) {
      return;
    }
    const cell = getGraphemeCellRange(line, x);
    edges.add(cell && cell.start < x ? cell.end : x);
  };
  for (const { rect, cells } of targets) {
    if (y >= rect.y && y < rect.y + rect.h) {
      edge(rect.x);
      edge(rect.x + rect.w);
    }
    for (const [column, row] of cells ?? []) {
      if (y !== row) {
        continue;
      }
      edge(column);
      edge(column + 1);
    }
  }
  return [...edges].sort((a, b) => a - b);
}

function drawLine(
  line: string,
  y: number,
  targets: BoundTarget[],
  scope: ActionScope,
  rows: Map<number, readonly SourceRow[]>,
) {
  if (!line || isImageLine(line)) {
    return line;
  }
  const edges = targetEdges(line, y, targets);
  const fallback: SourceRow[] = [];
  let selectableStart = 0;
  const selectUntil = (end: number) => {
    if (selectableStart >= end || rows.has(y)) {
      return;
    }
    for (const run of visibleRuns(sliceByColumn(line, selectableStart, end - selectableStart, true))) {
      fallback.push({ ...run, column: selectableStart + run.column });
    }
  };
  let start = 0;
  let result = "";
  for (const end of edges) {
    if (!end) {
      continue;
    }
    const target = targetAt(targets, start, y);
    if (target && !selectable(target)) {
      selectUntil(start);
      selectableStart = end;
    }
    let segment = sliceByColumn(line, start, end - start, true);
    if (target) {
      const state = target.binding.appearance;
      if (state !== "idle") {
        segment = scope.host.theme.style(segment, ACTION_STYLES[state]);
      }
      if (target.url && !segment.includes("\x1b]8;")) {
        segment = hyperlink(segment, target.url);
      }
    }
    result += segment;
    start = end;
  }
  if (selectableStart && !rows.has(y)) {
    selectUntil(start);
    rows.set(y, fallback);
  }
  return result;
}

/** Supply already clipped, body-local geometry. No offsets from the frame or transcript belong here. */
export function bindTargets(
  scope: ActionScope,
  layout: (width: number) => TargetLayout,
): Selectable & { dispose(): void } {
  const bindings = new TargetBindings();
  let targets: BoundTarget[] = [];
  let rows: SelectionRows = new Map();
  let lines: readonly string[] = [];
  let disposed = false;
  return {
    render(width) {
      if (disposed) {
        return [];
      }
      const current = layout(width);
      bindings.update(current.targets, { scope, version: current.version, resolve: (target) => target.action });
      targets = current.targets.map((target) => ({ ...target, ...bindings.get(target.id)! }));
      const mapped = new Map(current.rows);
      rows = mapped;
      lines = current.lines;
      if (!targets.length) {
        return lines;
      }
      return lines.map((line, y) => {
        const active = targets.filter(
          ({ rect, cells }) => (y >= rect.y && y < rect.y + rect.h) || cells?.some(([, row]) => row === y),
        );
        if (!active.some((t) => t.url || t.binding.appearance !== "idle" || (!mapped.has(y) && !selectable(t)))) {
          return line;
        }
        return drawLine(line, y, active, scope, mapped);
      });
    },
    selectionRows: () => rows,
    handleMouse(event) {
      const line = lines[event.y];
      if (!line || event.x < 0 || event.x >= visibleWidth(line)) {
        return;
      }
      const x = getGraphemeCellRange(line, event.x)?.start ?? event.x;
      const target = targetAt(targets, x, event.y);
      return target?.binding.mouse(event, selectable(target), target.rect);
    },
    invalidate() {},
    dispose() {
      disposed = true;
      bindings.clear();
      targets = [];
      rows = new Map();
      lines = [];
    },
  };
}
