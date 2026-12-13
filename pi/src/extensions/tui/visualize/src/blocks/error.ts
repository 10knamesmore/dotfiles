import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";
import { truncateText } from "../diagram/canvas.ts";
import type { Block } from "./types.ts";
import { fromRows, textCells } from "./util.ts";

export function errorBlock(error: string, width: number, path: string): Block {
  const message = stripTerminalSequences(error)
    .split(/\r\n?|\n/)
    .map(replaceControlCharacters)
    .join("\n");
  const summary = message.split("\n", 1)[0] || "Render error";
  const cells = textCells(truncateText(`[! ${summary.slice(0, width * 4)}]`, width), "action.error");
  return fromRows(
    cells.length,
    [cells],
    [
      {
        id: `error:${path}`,
        kind: "error",
        rect: { x: 0, y: 0, w: cells.length, h: 1 },
        label: "Add error to editor",
        error: message,
      },
    ],
  );
}
