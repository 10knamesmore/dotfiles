import { palette, paletteColors } from "@dotfiles/pi-ui/palette";
import { fitByDropping, sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import {
  CURSOR_MARKER,
  rgbColor,
  sliceByColumn,
  stripTerminalSequences,
  styleText,
  truncateToWidth,
  visibleWidth,
  type Color,
} from "@earendil-works/pi-tui";

/** Row and column are one-based, and query includes the leading / or ?. */
export type VimStatus = {
  mode: "INSERT" | "NORMAL" | "VISUAL" | "V-LINE" | "V-BLOCK" | "SEARCH";
  showcmd?: string;
  progress?: "Bot" | `${number}%`;
  row?: number;
  col?: number;
  selection?: string;
  query?: string;
  matches?: string;
};

const CRUST = rgbColor(17, 17, 27);
const VISUAL_HINTS = ` ${palette.mauve("y")} Copy ${palette.mauve("t")} Quote ${palette.mauve("c")} Comment`;
const MIN_QUERY_WIDTH = 4; // Direction, ellipsis and one wide grapheme.

function searchLabel(status: VimStatus, width: number): string {
  const query = stripTerminalSequences(status.query ?? "").replace(/[\p{Cc}\u2028\u2029]/gu, " ");
  const count = status.matches ? ` ${palette.yellow(sanitizeFooterText(status.matches))}` : "";
  const length = visibleWidth(query);
  const matches = width >= visibleWidth(count) + Math.min(length, MIN_QUERY_WIDTH) ? count : "";
  const room = width - visibleWidth(matches);
  const prefix = room >= MIN_QUERY_WIDTH ? query.slice(0, 1) + "…" : "";
  const tail = room - visibleWidth(prefix);
  const text = length <= room ? query : prefix + sliceByColumn(query, length - tail, tail);
  return palette.yellow(text) + CURSOR_MARKER + matches;
}

type BorderInfo = { activity: string; timing: string; hint: string; action: string; accent: Color };

export function fitVimStatus(
  status: VimStatus,
  { activity, timing, hint, action, accent }: BorderInfo,
  width: number,
): { label: string; rightLabel: string } {
  const { mode, selection, showcmd, progress, row, col } = status;
  const visual = mode === "VISUAL" || mode === "V-LINE" || mode === "V-BLOCK";
  const bg = {
    INSERT: paletteColors.green,
    NORMAL: accent,
    VISUAL: paletteColors.mauve,
    "V-LINE": paletteColors.mauve,
    "V-BLOCK": paletteColors.mauve,
    SEARCH: paletteColors.yellow,
  }[mode];
  const badgeWidth = mode === "SEARCH" ? Math.max(1, width - MIN_QUERY_WIDTH - 1) : width;
  let badge: string;
  if (badgeWidth >= mode.length + 2) {
    badge = ` ${mode} `;
  } else if (badgeWidth >= mode.length) {
    badge = mode;
  } else {
    badge = mode[0]!;
  }
  let label = styleText(badge, { fg: CRUST, bg, bold: true }, "truecolor");
  if (mode === "SEARCH") {
    const room = width - visibleWidth(label);
    label += room > 0 ? ` ${searchLabel(status, room - 1)}` : CURSOR_MARKER;
  }

  // A right label needs three extra columns for the gap and trailing border.
  const available = width - visibleWidth(label) - 3;
  const position = fitByDropping(
    [
      visual && selection ? palette.mauve(sanitizeFooterText(selection)) : "",
      showcmd ? palette.yellow(sanitizeFooterText(showcmd)) : "",
      progress ? palette.overlay2(progress) : "",
      row === undefined || col === undefined ? "" : palette.sky(`${row}:${col}`),
    ],
    [2, 3, 0],
    available,
  );
  const feedback = truncateToWidth(
    action,
    available - visibleWidth(position) - (position ? 1 : 0),
    palette.overlay2("…"),
  );
  const rightLabel = [feedback, position].filter(Boolean).join(" ");
  const remaining = width - visibleWidth(label) - (rightLabel ? visibleWidth(rightLabel) + 3 : 0);
  label += fitByDropping(
    [visual ? VISUAL_HINTS : "", ` ${activity}`, timing, hint ? ` ${hint}` : ""],
    hint ? [2, 0, 1, 3] : [2, 0],
    remaining,
    "",
  );
  return { label, rightLabel };
}
