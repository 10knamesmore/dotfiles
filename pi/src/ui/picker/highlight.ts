import { paletteColors } from "../palette.js";
import { backgroundAnsi, foregroundAnsi, mixColors, rgbColor, type Color } from "@earendil-works/pi-tui";
import type { CellHighlight } from "./types.js";

const base = rgbColor(30, 30, 46);
export const activeRow = { bg: rgbColor(49, 50, 68) };
export const activeTab = { fg: base, bg: paletteColors.lavender };
export const matchHighlight = { fg: base, bg: paletteColors.green };

export function tint(fg: Color, strength = 0.14): CellHighlight {
  return { fg, bg: mixColors(base, fg, strength, "srgb") };
}

export function paint(text: string, { fg, bg }: CellHighlight): string {
  const open = (fg ? foregroundAnsi(fg, "truecolor") : "") + (bg ? backgroundAnsi(bg, "truecolor") : "");
  // Search matches and truncation both emit full resets inside a cell.
  return open ? open + text.replaceAll("\x1b[0m", "\x1b[0m" + open) + "\x1b[0m" : text;
}
