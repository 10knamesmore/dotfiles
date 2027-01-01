import {
  getCapabilities,
  getCellDimensions,
  getImageDimensions,
  hyperlink,
  Image,
  truncateToWidth,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import type { ActionScope } from "./actions.ts";
import { buttonBounds, cursorAction } from "./code-block-pointer.ts";
import { imageRow, placementFor, supportsImageRows, type Placement } from "./image-placements.ts";
import type { Selectable } from "./selection.ts";
import { sanitizeFooterText } from "./status-format.ts";
import { LinkScope } from "./terminal-links.ts";

interface Attachment {
  data: string;
  mimeType: string;
}

class Picture {
  readonly dimensions;
  name?: string;
  private image?: Image;
  private cells?: string;
  private previous?: readonly string[];
  placement?: Placement;
  constructor(readonly source: Attachment) {
    this.dimensions = getImageDimensions(source.data, source.mimeType);
  }

  get label() {
    const format = sanitizeFooterText(this.source.mimeType.split("/").pop() ?? "").toUpperCase();
    const dims = this.dimensions;
    return [format, dims && `${dims.widthPx}×${dims.heightPx}`].filter(Boolean).join(" · ");
  }

  render(width: number) {
    const { data, mimeType } = this.source;
    const cell = getCellDimensions();
    const size = `${cell.widthPx}:${cell.heightPx}:${getCapabilities().images}`;
    if (!this.image || size !== this.cells) {
      this.cells = size;
      this.image = new Image(
        data,
        mimeType,
        { fallbackColor: (s) => s },
        {
          maxWidthCells: Infinity,
          maxHeightCells: 8,
        },
        this.dimensions ?? undefined,
      );
    }
    const lines = this.image.render(width + 2);
    if (this.previous !== lines) {
      this.previous = lines;
      this.placement = placementFor(lines, { data, mimeType, name: this.name });
    }
    return lines;
  }

  invalidate() {
    this.image?.invalidate();
  }
}

/** A tool owns its attachments across renderer rebuilds and parent folds. */
export class ToolImages {
  readonly pictures: Picture[];
  open = true;
  widthLimit = 60;
  group?: readonly ToolImages[];
  private cursor = 0;
  private constructor(
    attachments: Attachment[],
    private show: boolean,
    private global: boolean,
  ) {
    this.pictures = attachments.map((source) => new Picture(source));
  }

  static forResult(previous: ToolImages | undefined, attachments: Attachment[], show: boolean, global: boolean) {
    if (
      !previous ||
      previous.pictures.length !== attachments.length ||
      attachments.some((source, i) => source !== previous.pictures[i]!.source)
    ) {
      return new ToolImages(attachments, show, global);
    }
    previous.show = show;
    if (previous.global !== global) {
      previous.open = previous.global = global;
    }
    for (const picture of previous.pictures) {
      if (!picture.placement) {
        picture.invalidate();
      }
    }
    return previous;
  }

  get enabled() {
    return this.show && !!getCapabilities().images;
  }

  private inspect(scope: ActionScope, selected: Picture) {
    const all = this.group?.flatMap((gallery) => gallery.pictures) ?? this.pictures;
    const available: Placement[] = [];
    let index = -1;
    for (const picture of all) {
      if (!picture.placement) {
        picture.render(this.widthLimit);
      }
      if (!picture.placement) {
        continue;
      }
      if (picture === selected) {
        index = available.length;
      }
      available.push(picture.placement);
    }
    if (index >= 0) {
      void scope.viewImages(available, index);
    } else {
      scope.host.error("Image preview unavailable");
    }
  }

  preview(scope: ActionScope, standalone = false): Selectable {
    const { theme, pointer } = scope.host;
    const hits: { x: number; y: number; width: number; height: number; kind: "button" | "link"; activate(): void }[] =
      [];
    let strip: ReturnType<typeof imageRow>;
    let links: LinkScope | undefined;
    let cached: { width: number; view?: object; lines: string[] } | undefined;
    const rows = new Map<number, never[]>();
    const release = () => {
      links?.dispose();
      links = undefined;
      strip?.dispose();
      strip = undefined;
      cached = undefined;
    };
    const mounted = scope.onUnmount(release);
    const layout = (width: number, tui?: TUI) => {
      const lines: string[] = [];
      const regular = tui?.mode === "regular";
      if (regular) {
        links = new LinkScope(tui);
      }
      const count = this.pictures.length;
      const horizontal = this.enabled && tui && supportsImageRows(tui);
      const columns = horizontal ? Math.max(1, Math.min(count, 3, Math.floor((width + 2) / 22))) : 1;
      const slot = Math.max(1, Math.floor((width + 2) / columns) - 2);
      const gap = 2;
      const start = horizontal ? Math.floor(this.cursor / columns) * columns : 0;
      const end = horizontal ? Math.min(count, start + columns) : count;
      if (horizontal && count > columns) {
        const range = `${columns > 1 && start + 1 < end ? `${start + 1}–` : ""}${end} / ${count}`;
        const advance = (to: number) => {
          this.cursor = to;
          cached = undefined;
          scope.host.requestRender();
        };
        const button = (label: string, x: number, to: number) => {
          const active = to >= 0 && to < count;
          if (active) {
            hits.push({ x, y: 0, width: 3, height: 1, kind: "button", activate: () => advance(to) });
          }
          return theme.fg(active ? "mdLink" : "dim", label);
        };
        const middle = `  ${range}  `;
        lines.push(
          truncateToWidth(
            button("[‹]", 0, start - 1) + theme.fg("muted", middle) + button("[›]", 3 + middle.length, end),
            width,
          ),
        );
      }
      for (let i = start; i < end; i += columns) {
        const group = this.pictures.slice(i, i + columns);
        const parts = group.map((picture) => (this.enabled ? picture.render(Math.min(this.widthLimit, slot)) : []));
        const tiles = group.flatMap((picture, j) =>
          picture.placement ? [{ ...picture.placement, x: j * (slot + gap) }] : [],
        );
        strip = tui && group.length > 1 && tiles.length === group.length ? imageRow(tui, tiles) : undefined;
        const heading = (picture: Picture, j: number) => {
          const number = String(i + j + 1).padStart(2, "0");
          const label = standalone ? "[view]" : `[${number}] ${picture.label}`;
          const url = this.enabled && picture.placement && links?.url(number, () => this.inspect(scope, picture));
          const caption = truncateToWidth(
            theme.fg(picture.placement && this.enabled ? "mdLink" : "muted", label),
            slot,
          );
          return url ? hyperlink(caption, url) : caption;
        };
        if (strip) {
          let labels = "";
          for (const [j, picture] of group.entries()) {
            const tile = tiles[j]!;
            labels += " ".repeat(tile.x - visibleWidth(labels)) + heading(picture, j);
            hits.push({
              x: tile.x,
              y: lines.length,
              width: slot,
              height: tile.rows + 1,
              kind: "link",
              activate: () => this.inspect(scope, picture),
            });
          }
          lines.push(labels, ...strip.lines);
        } else {
          for (const [j, picture] of group.entries()) {
            const y = lines.length;
            if (!standalone || (regular && picture.placement)) {
              lines.push(heading(picture, j));
            }
            if (!this.enabled) {
              continue;
            }
            const part = parts[j]!;
            if (picture.placement) {
              lines.push(picture.placement.sequence, ...part.slice(1));
            } else {
              lines.push(...part);
            }
            if (picture.placement) {
              hits.push({
                x: 0,
                y,
                width: Math.max(picture.placement.cols, standalone ? 0 : visibleWidth(lines[y]!)),
                height: lines.length - y,
                kind: "link",
                activate: () => this.inspect(scope, picture),
              });
            }
          }
        }
      }
      return lines;
    };
    return {
      render: (width) => {
        mounted();
        const tui = pointer.tui;
        if (cached?.width === width && cached.view === tui?.valueOf()) {
          return cached.lines;
        }
        release();
        hits.length = 0;
        rows.clear();
        const lines = layout(width, tui);
        lines.forEach((_, i) => rows.set(i, []));
        cached = { width, view: tui?.valueOf(), lines };
        return lines;
      },
      selectionRows: () => rows,
      handleMouse: (event) => {
        if (event.type === "wheel") {
          return;
        }
        const hit = hits.find(
          ({ x, y, width, height }) => event.x >= x && event.x < x + width && event.y >= y && event.y < y + height,
        );
        if (!hit) {
          return;
        }
        const cursor = cursorAction(event);
        if (cursor) {
          return hit.kind === "button"
            ? cursor("button", hit.activate, buttonBounds(event, hit.x, hit.width))
            : cursor("link", hit.activate);
        }
        if (event.type === "move") {
          pointer.hover(() => {}, true);
          return { handled: true, render: false };
        }
        if (event.type === "click" && event.button === "left") {
          hit.activate();
          return { handled: true };
        }
        return;
      },
      invalidate: () => {
        for (const picture of this.pictures) {
          picture.invalidate();
        }
        cached = undefined;
      },
    };
  }
}
