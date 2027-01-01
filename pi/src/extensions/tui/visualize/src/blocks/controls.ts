import type { El } from "../lang/library.ts";
import type { Block, Target } from "./types.ts";
import { fromRows, hstack, textCells, vstack, wrapText } from "./util.ts";

function option(id: string, label: string, width: number, role: string, change?: Target["change"]): Block {
  const rows = wrapText(label, width, role);
  const w = Math.min(width, Math.max(1, ...rows.map((row) => row.length)));
  const rect = { x: 0, y: 0, w, h: rows.length };
  return fromRows(w, rows, change ? [{ id, kind: "change", label, rect, change }] : []);
}

export function checkbox({ props: p }: El, width: number, path: string) {
  return option(path, `${p.checked ? "[✓]" : "[ ]"} ${p.label}`, width, p.checked ? "choice.picked" : "choice", {
    action: p.onChange,
    value: !p.checked,
  });
}

export function radioGroup({ props: p }: El, width: number, path: string): Block {
  const lines = [fromRows(width, wrapText(p.label, width, "choice.q"))];
  let row: Block[] = [];
  let used = 0;
  (p.options as string[]).forEach((name, i) => {
    const selected = p.value === name;
    const item = option(
      `${path}:${i}`,
      `${selected ? "●" : "○"} ${name}`,
      width,
      selected ? "choice.picked" : "choice",
      selected ? undefined : { action: p.onChange, value: name },
    );
    if (row.length && used + 2 + item.w > width) {
      lines.push(hstack(row, 2));
      row = [];
      used = 0;
    }
    used += (row.length ? 2 : 0) + item.w;
    row.push(item);
  });
  lines.push(hstack(row, 2));
  return vstack(lines, 0, width);
}

interface Range {
  min: number;
  max: number;
  step: number;
}

function decimalPlaces(n: number): number {
  const [mantissa, exponent = "0"] = String(n).split("e");
  return Math.max(0, (mantissa.split(".")[1]?.length ?? 0) - Number(exponent));
}

function tickValue({ min, max, step }: Range, index: number) {
  const digits = Math.max(decimalPlaces(min), decimalPlaces(step));
  const tick = min + index * step;
  return Math.max(min, Math.min(max, digits <= 100 ? Number(tick.toFixed(digits)) : tick));
}

export function sliderValue(range: Range, fraction: number): number {
  if (fraction <= 0) {
    return range.min;
  }
  if (fraction >= 1) {
    return range.max;
  }
  const raw = range.min + fraction * (range.max - range.min);
  const tick = tickValue(range, Math.round((raw - range.min) / range.step));
  return range.max - raw < Math.abs(raw - tick) ? range.max : tick;
}

export function numberControl(el: El, width: number, path: string): Block {
  const { label, value, min = 0, max = 100, step = 1, onChange: action } = el.props;
  const range = { min, max, step };
  const title = fromRows(width, wrapText(`${label}: ${value}`, width, "choice.q"));
  if (el.type === "Slider") {
    const knob = Math.round(((value - min) / (max - min)) * (width - 1));
    const track = [
      ...textCells("━".repeat(knob) + "●", "color.accent"),
      ...textCells("─".repeat(width - 1 - knob), "color.muted"),
    ];
    return vstack(
      [
        title,
        fromRows(
          width,
          [track],
          [
            {
              kind: "slider",
              id: path,
              label,
              rect: { x: 0, y: 0, w: width, h: 1 },
              slider: { action, value, ...range },
            },
          ],
        ),
      ],
      0,
      width,
    );
  }
  const position = Number(((value - min) / step).toPrecision(15));
  const buttons = ([-1, 1] as const).map((dir) => {
    const index = dir < 0 ? Math.ceil(position) - 1 : Math.floor(position) + 1;
    const next = tickValue(range, index);
    return option(
      `${path}:${dir}`,
      dir < 0 ? "[−]" : "[+]",
      width,
      next === value ? "color.dim" : "action",
      next === value ? undefined : { action, value: next },
    );
  });
  return vstack([title, width >= 7 ? hstack(buttons, 1) : vstack(buttons, 0)], 0, width);
}
