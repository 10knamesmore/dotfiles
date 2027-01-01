// Dispatcher: a compiled element tree -> a Block (rows of cells and mouse targets).
import { LIMITS, type El } from "../lang/library.ts";
import { ERROR_ELEMENT } from "../lang/diagnostic.ts";
import { errorBlock } from "./error.ts";
import { barChart, lineArea, pieChart, radarChart } from "./charts.ts";
import { canvasBlock } from "./canvas.ts";
import { codeBlock } from "./code.ts";
import { checkbox, numberControl, radioGroup } from "./controls.ts";
import {
  addWholeItem,
  answerBar,
  button,
  callout,
  card,
  collapsible,
  choice,
  faq,
  image,
  metric,
  row,
  stack,
  tabs,
  text,
  withTips,
  type Anchor,
} from "./core.ts";
import { dagBlock, erdBlock, infraBlock, linkedDiagram, panBlock } from "./diagrams.ts";
import { geoMap } from "./geo.ts";
import { textInput } from "./input.ts";
import { markdownBlock } from "./markdown.ts";
import { sequence } from "./sequence.ts";
import { collectChoices } from "./choice.ts";
import { decorateNotes, widgetTitle } from "./notes.ts";
import { tableBlock, tableCsv } from "./table.ts";
import { timeline } from "./timeline/index.ts";
import type { Block, Ctx, Services, WState } from "./types.ts";
import { fromRows, textCells, vstack } from "./util.ts";
import { viewport } from "./viewport.ts";
import { COPIED_LABEL } from "@dotfiles/pi-ui/action-feedback";

/** Most rows one widget may have. The validation limits keep a widget far below this; it is the backstop, not the plan. */
const MAX_ROWS = LIMITS.rows;

function capRows(block: Block, warnings: string[]): Block {
  if (block.rows.length <= MAX_ROWS) {
    return block;
  }
  warnings.push(
    `${block.rows.length - MAX_ROWS} more rows are not drawn: a widget is limited to ${MAX_ROWS} rows. Show less`,
  );
  return {
    w: block.w,
    rows: block.rows.slice(0, MAX_ROWS),
    targets: block.targets.filter((t) => t.rect.y + t.rect.h <= MAX_ROWS),
  };
}

export function renderTree(
  root: El,
  width: number,
  state: WState,
  services: Services = {},
  sendNotes = false,
): { block: Block; warnings: string[] } {
  const warnings: string[] = [];
  const w = Math.max(20, width);
  const ctx: Ctx = {
    state,
    warnings,
    services,
    tabs: [],
    levels: new Set(),
    canvasCells: w * MAX_ROWS,
    render: (el, w, path, zoom) => renderEl(el, w, path, ctx, zoom),
  };
  let base = capRows(renderEl(root, w, "0", ctx), warnings);
  // every Choice of the widget, also on tabs nobody opened, shares one bar under the widget (after the row cap, so it is never cut)
  const choices = collectChoices(root, ctx.levels);
  if (choices.length) {
    base = vstack([base, answerBar(choices, state, widgetTitle(root), w)], 1, Math.max(base.w, w));
  }
  const block = decorateNotes(base, state, w, sendNotes);
  return { block, warnings };
}

export function renderEl(el: El, width: number, path: string, ctx: Ctx, zoom?: number): Block {
  if (el.instance !== undefined) {
    path = String(el.instance);
  }
  try {
    const block = renderInner(el, width, path, ctx, zoom);
    addWholeItem(el, block, path, ctx);
    return el.diagnostics?.length
      ? vstack([block, ...el.diagnostics.map((message, i) => errorBlock(message, width, `${path}.${i}`))], 0, width)
      : block;
  } catch (e) {
    return errorBlock(`${el.type}${el.line ? ` at JSX line ${el.line}` : ""}: ${String(e)}`, width, path);
  }
}

function renderInner(el: El, width: number, path: string, ctx: Ctx, zoom?: number): Block {
  const p = el.props;
  switch (el.type) {
    case ERROR_ELEMENT: {
      return errorBlock(p.message, width, path);
    }
    case "Viewport": {
      return viewport(el, width, path, ctx);
    }
    case "TextInput":
    case "TextArea": {
      return textInput(el, width, path);
    }
    case "Row": {
      return row(el, width, ctx, path);
    }
    case "Stack": {
      return stack(el, width, ctx, path);
    }
    case "Theme": {
      return vstack(
        p.children.map((child: El, i: number) => ctx.render(child, width, `${path}.${i}`)),
        0,
        width,
      );
    }
    case "Text": {
      return text(el, width, path);
    }
    case "Canvas": {
      return canvasBlock(el, width, path, ctx);
    }
    case "Card": {
      return card(el, width, ctx, path);
    }
    case "Callout": {
      return callout(el, width);
    }
    case "Button": {
      return button(el, width, path, ctx);
    }
    case "Checkbox": {
      return checkbox(el, width, path);
    }
    case "RadioGroup": {
      return radioGroup(el, width, path);
    }
    case "Slider":
    case "NumberStepper": {
      return numberControl(el, width, path);
    }
    case "Collapsible": {
      return collapsible(el, width, ctx, path);
    }
    case "Choice": {
      return choice(el, width, ctx, path);
    }
    case "Tabs": {
      return tabs(el, width, ctx, path);
    }
    case "Faq": {
      return faq(el, width, ctx, path);
    }
    case "Markdown": {
      return markdownBlock(String(p.text ?? ""), width, ctx, path, el.imageErrors);
    }
    case "CodeBlock": {
      const id = `copy:${path}`;
      return codeBlock(String(p.code ?? ""), p.language, p.title, width, id, ctx.state.copied === id);
    }
    case "Metric": {
      const m = metric(el, width, path);
      return withTips(el, m.block, m.anchors as Map<string, Anchor>, path, ctx, width);
    }
    case "Image": {
      const m = image(el, width, path, ctx);
      return withTips(el, m.block, m.anchors, path, ctx, width);
    }
    case "Table": {
      const t = tableBlock(p.columns ?? [], p.rows ?? [], width, ctx.state.tableSort[path]);
      const anchors = new Map<string, Anchor>();
      const cols: string[] = (p.columns ?? []).map(String);
      const pad = (c: { x: number; w: number }, y: number): [number, number] => [c.x + c.w, y];
      const lastCol = t.anchors.cols[t.anchors.cols.length - 1];
      t.anchors.rows.forEach((r, i) =>
        anchors.set(`row:${i + 1}`, { rect: r, badge: lastCol ? pad(lastCol, r.y) : undefined }),
      );
      t.anchors.cols.forEach((r, i) => {
        const id = `sort:${path}:${i}`;
        t.block.targets.push({ id, kind: "sort", rect: r, label: cols[i], sort: { table: path, column: i } });
        anchors.set(`col:${cols[i]}`, { rect: r, badge: pad(r, r.y), targetId: id });
      });
      t.anchors.cells.forEach((rs, ri) =>
        rs.forEach((r, ci) => {
          const id = `cell:${path}:${ri}:${ci}`;
          t.block.targets.push({
            id,
            kind: "cell",
            rect: r,
            label: `${cols[ci]} · row ${ri + 1}`,
            copy: String(p.rows[ri][ci]),
          });
          anchors.set(`cell:${ri + 1}.${cols[ci]}`, { rect: r, badge: pad(r, r.y), targetId: id });
        }),
      );
      const pb = panBlock(t.block, width, `pan:${path}`, ctx, anchors, zoom);
      const table = withTips(el, pb, anchors, path, ctx, width);
      const copyId = `csv:${path}`;
      const copied = ctx.state.copied === copyId;
      const label = copied ? COPIED_LABEL.padEnd(12) : "-[copy CSV]-";
      const toolbar = fromRows(
        width,
        [textCells(label, copied ? "action.success" : "action")],
        [
          {
            id: copyId,
            kind: "copy",
            rect: { x: 0, y: 0, w: 12, h: 1 },
            label: "copy table as CSV",
            copy: tableCsv(p.columns ?? [], p.rows ?? [], t.order),
          },
        ],
      );
      return vstack([toolbar, table], 0);
    }
    case "BarChart": {
      const b = barChart(el, width);
      return withTips(el, b.block, b.anchors, path, ctx, width);
    }
    case "LineChart":
    case "AreaChart": {
      const c = lineArea(el, width, el.type === "AreaChart");
      return withTips(el, c.block, c.anchors, path, ctx, width);
    }
    case "PieChart": {
      const c = pieChart(el, width);
      return withTips(el, c.block, c.anchors, path, ctx, width);
    }
    case "RadarChart": {
      const c = radarChart(el, width);
      return withTips(el, c.block, c.anchors, path, ctx, width);
    }
    case "GeoMap": {
      const g = geoMap(el, width);
      return withTips(el, g.block, g.anchors, path, ctx, width);
    }
    case "Timeline": {
      return timeline(el, width, path, ctx);
    }
    case "Dag": {
      const d = dagBlock(el, width, path, ctx, zoom);
      return withTips(el, d.block, d.anchors, path, ctx, width);
    }
    case "Erd": {
      const d = erdBlock(el, width, path, ctx, zoom);
      return withTips(el, d.block, d.anchors, path, ctx, width);
    }
    case "InfraMap": {
      const d = infraBlock(el, width, path, ctx, zoom);
      return withTips(el, d.block, d.anchors, path, ctx, width);
    }
    case "SequenceDiagram": {
      const s = sequence(el, width, path, zoom);
      const d = linkedDiagram(el, s.block, s.anchors, width, path, ctx, zoom);
      return withTips(el, d.block, d.anchors, path, ctx, width);
    }
    default: {
      return errorBlock(`${el.type} cannot be drawn on its own`, width, path);
    }
  }
}
