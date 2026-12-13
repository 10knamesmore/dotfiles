import { truncateText } from "../diagram/canvas.ts";
import { LIMITS, type El } from "../lang/library.ts";
import type { Block } from "./types.ts";
import { boxed, fromRows, textCells } from "./util.ts";

export function textInput(el: El, width: number, path: string): Block {
  const { value, label, placeholder, onChange, maxLength = LIMITS.input } = el.props;
  const multiline = el.type === "TextArea";
  const count = multiline ? (el.props.rows ?? 3) : 1;
  const inner = Math.max(1, width - 4);
  const lines = (value || placeholder || "").split(/\r\n?|\n/, count + 1);
  const rows = Array.from({ length: count }, (_, i) => {
    const s = (lines[i] ?? "").replaceAll("\t", "  ");
    const more = i === count - 1 && lines.length > count;
    return textCells(truncateText(s + (more ? "…" : ""), inner), value ? "text" : "text.muted");
  });
  const block = boxed(fromRows(inner, rows), { role: "card", title: label, titleRole: "card.title", tag: "edit" });
  block.targets.push({
    id: `input:${path}`,
    kind: "button",
    rect: { x: 0, y: 0, w: block.w, h: block.rows.length },
    label,
    input: { value, label, placeholder, multiline, maxLength, action: onChange },
  });
  return block;
}
