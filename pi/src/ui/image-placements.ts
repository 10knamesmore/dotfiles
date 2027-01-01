import {
  allocateImageId,
  getCapabilities,
  getCellDimensions,
  getPngDimensions,
  renderImage,
  type TUI,
} from "@earendil-works/pi-tui";
import type { ViewerImage } from "./image-viewer.ts";

export interface Placement extends ViewerImage {
  cols: number;
  rows: number;
}

// Explicit t=d lets the transport substitute SHM when available and replay the same lines without it.
export const DIRECT_UPLOAD = "\x1b_Ga=T,t=d,";

export function placementFor(
  lines: readonly string[],
  source: Pick<ViewerImage, "data" | "mimeType" | "name">,
): Placement | undefined {
  const seq = lines[0] ?? "";
  const cols = Number(/\x1b_G[^;]*,c=(\d+)/.exec(seq)?.[1]);
  if (!cols) {
    return;
  }
  // Pi may rotate a JPEG during conversion. Crop in the transmitted PNG's coordinates.
  const start = seq.indexOf(";") + 1;
  const dims = getPngDimensions(seq.slice(start, start + 32));
  if (!dims?.widthPx || !dims.heightPx) {
    return;
  }
  return { ...source, dims, cols, rows: lines.length, sequence: seq.replace("\x1b_Ga=T,", DIRECT_UPLOAD) };
}

interface Tile extends Placement {
  x: number;
  /** Optional styled cells between this placement and the next (e.g. Visualize borders). */
  gap?: string;
}

const registryKey = Symbol.for("dotfiles.pi.image-rows");

interface Screen {
  [registryKey]?: Map<number, Strip>;
  prepareKittyScreen(lines: string[]): { lines: string[]; evictedImageDeletion: string };
}

interface Strip {
  tiles: readonly Tile[];
  cellHeight: number;
}

/** Layout clips one rectangle per row. Before Pi resolves its upload cache,
 * fan that rectangle out into the original, independently cached placements. */
export function installImageRows(tui: TUI) {
  const view = tui.valueOf() as Screen;
  if (tui.mode !== "fullscreen" || getCapabilities().images !== "kitty" || !view.prepareKittyScreen) {
    return;
  }
  const registry = new Map<number, Strip>();
  // Tools and the editor may load separate copies of this module.
  view[registryKey] = registry;
  const prepare = view.prepareKittyScreen;
  view.prepareKittyScreen = function (screen) {
    if (!registry.size) {
      return prepare.call(this, screen);
    }
    const expanded = screen.slice();
    const joins: { row: number; start: number; end: number; tail: string }[] = [];
    screen.forEach((line, row) => {
      const match = /\x1b_Ga=p,i=(\d+),([^;]*);\x1b\\/.exec(line);
      if (!match) {
        return;
      }
      const strip = registry.get(Number(match[1]));
      if (!strip) {
        return;
      }
      const top = Number(/(?:^|,)y=(\d+)/.exec(match[2]!)?.[1] ?? 0) / strip.cellHeight;
      const height = Number(/(?:^|,)r=(\d+)/.exec(match[2]!)?.[1]);
      const start = expanded.length;
      for (const [index, tile] of strip.tiles.entries()) {
        const rows = Math.min(height, tile.rows - top);
        const next = strip.tiles[index + 1];
        const advance = next && tile.gap === undefined ? next.x - tile.x : tile.cols;
        const after = `\x1b[${advance}C` + (tile.gap ?? "");
        if (rows <= 0) {
          expanded.push(after);
          continue;
        }
        const y = Math.floor((tile.dims.heightPx * top) / tile.rows);
        const end = Math.ceil((tile.dims.heightPx * (top + rows)) / tile.rows);
        const seq =
          rows === tile.rows ? tile.sequence : tile.sequence.replace(/,r=\d+/, `,r=${rows},y=${y},h=${end - y}`);
        expanded.push(seq + after);
      }
      expanded[row] = line.slice(0, match.index);
      joins.push({ row, start, end: expanded.length, tail: line.slice(match.index + match[0].length) });
    });
    const prepared = prepare.call(this, expanded);
    const { lines } = prepared;
    for (const { row, start, end, tail } of joins) {
      lines[row] += lines.slice(start, end).join("") + tail;
    }
    lines.length = screen.length;
    return prepared;
  };
  return () => {
    delete view[registryKey];
    registry.clear();
    Reflect.deleteProperty(view, "prepareKittyScreen");
  };
}

export function supportsImageRows(tui: TUI) {
  return !!(tui.valueOf() as Screen)[registryKey];
}

/** The layout marker reserves cells only. No image data is sent under its ID. */
export function imageRow(tui: TUI, tiles: readonly Tile[]) {
  const registry = (tui.valueOf() as Screen)[registryKey];
  if (!registry) {
    return;
  }
  const id = allocateImageId();
  const cell = getCellDimensions();
  const cols = Math.max(...tiles.map((t) => t.x + t.cols));
  const rows = Math.max(...tiles.map((t) => t.rows));
  renderImage(
    "",
    { widthPx: cols * cell.widthPx, heightPx: rows * cell.heightPx },
    {
      imageId: id,
      maxWidthCells: cols,
      maxHeightCells: rows,
    },
  );
  registry.set(id, { tiles, cellHeight: cell.heightPx });
  return {
    lines: [`\x1b_Ga=p,i=${id},c=${cols},r=${rows};\x1b\\`, ...Array<string>(rows - 1).fill("")],
    dispose: () => registry.delete(id),
  };
}
