import type { Theme, ThemeStyle } from "@earendil-works/pi-coding-agent";
import { mixColors, parseColor, type Color } from "@earendil-works/pi-tui";

/** Keep the outer bar separate from padding so a work group can recolor it after layout. */
export function workBar(theme: Theme) {
  return theme.fg("dim", "│");
}

export function guideEnd(theme: Theme) {
  return mixColors(theme.colors.toolPendingBg, theme.colors.dim, 0.25, "srgb");
}

const mint = { dark: parseColor("#72ebcb"), light: parseColor("#087d68") };

export function progressInk(theme: Theme) {
  return mint[theme.appearance];
}

/** Keep the number of color changes bounded even for wide banners and long tool results. */
export function fade(theme: Theme, ink: NonNullable<ThemeStyle["fg"]>, length: number, strength = 0.8) {
  const end = guideEnd(theme);
  const color = typeof ink === "string" ? theme.colors[ink] : ink;
  const start = mixColors(end, color, strength, "srgb");
  const steps = Math.min(48, Math.max(1, length));
  const colors: Color[] = [];
  const bars: string[] = [];
  const index = (offset: number) => Math.min(steps - 1, Math.round((offset * (steps - 1)) / Math.max(1, length - 1)));
  const at = (step: number) => (colors[step] ??= mixColors(start, end, step / Math.max(1, steps - 1), "srgb"));
  return {
    color: (offset: number) => at(index(offset)),
    bar(offset: number) {
      const step = index(offset);
      return (bars[step] ??= theme.style("│", { fg: at(step) }));
    },
    first: start,
    last: end,
    rule() {
      let line = "";
      for (let x = 0; x < length;) {
        const step = index(x);
        const from = x++;
        while (x < length && index(x) === step) {
          x++;
        }
        line += theme.style("─".repeat(x - from), { fg: at(step) });
      }
      return line;
    },
  };
}
