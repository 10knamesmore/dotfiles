import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  decodePrintableKey,
  getCellDimensions,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type ImageDimensions,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { sanitizeFooterText } from "./status-format.ts";

export interface ViewerImage {
  sequence: string;
  dims: ImageDimensions;
  data: string;
  mimeType: string;
  name?: string;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

async function saveOriginal({ data, mimeType }: ViewerImage) {
  const extensions = new Map([
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
    ["image/gif", "gif"],
    ["image/webp", "webp"],
    ["image/avif", "avif"],
    ["image/bmp", "bmp"],
  ]);
  const directory = join(homedir(), "Downloads");
  const name = `pi-${randomBytes(6).toString("hex")}.${extensions.get(mimeType.toLowerCase()) ?? "bin"}`;
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, name), data, { encoding: "base64", flag: "wx" });
  return `~/Downloads/${name}`;
}

function placement(pixels: number, center: number, cells: number, cellPx: number, scale: number) {
  const capacity = cells * cellPx;
  const length = clamp(Math.round(capacity / scale), 1, pixels);
  const start = clamp(Math.round(center - length / 2), 0, pixels - length);
  const size = clamp(Math.round(pixels * scale), 1, capacity);
  // Kitty anchors the far edge to a cell boundary. X/Y inset the near edge without changing c/r.
  const span = Math.ceil(size / cellPx);
  const offset = span * cellPx - size;
  const origin = Math.floor((cells - span) / 2);
  return { start, length, span, offset, origin };
}

export async function showImageViewer(
  ui: ExtensionUIContext,
  images: readonly ViewerImage[],
  initial: number,
  signal: AbortSignal,
): Promise<void> {
  if (!images[initial] || signal.aborted) {
    return;
  }

  await ui.custom<void>(
    (tui, theme, keys, done) => {
      const multiple = images.length > 1;
      let index = initial;
      let { dims, sequence } = images[index]!;
      let zoom: number | "native" = 1;
      let fit = 1;
      let height = 1;
      let centerX = dims.widthPx / 2;
      let centerY = dims.heightPx / 2;
      let cropWidth = dims.widthPx;
      let cropHeight = dims.heightPx;
      let renderSize = "";
      let lines: string[] | undefined;
      let drag: { x: number; y: number } | undefined;
      let disposed = false;
      const saves = new Map<number, { pending: boolean; message: string }>();

      function redraw() {
        lines = undefined;
        tui.requestRender();
      }
      function navigate(delta: number) {
        index = (index + delta + images.length) % images.length;
        ({ dims, sequence } = images[index]!);
        centerX = dims.widthPx / 2;
        centerY = dims.heightPx / 2;
        drag = undefined;
        setZoom(1);
      }
      async function save() {
        const target = index;
        if (saves.get(target)?.pending) {
          return;
        }
        saves.set(target, { pending: true, message: "Saving..." });
        redraw();
        try {
          const path = await saveOriginal(images[target]!);
          saves.set(target, { pending: false, message: `Saved ${path}` });
        } catch (error) {
          const reason = (error as NodeJS.ErrnoException).code ?? "Cannot write to ~/Downloads";
          saves.set(target, { pending: false, message: `Save failed: ${reason}` });
        }
        if (!disposed && target === index) {
          redraw();
        }
      }
      function scale() {
        return zoom === "native" ? 1 : fit * zoom;
      }
      function setZoom(value: typeof zoom) {
        zoom = value;
        redraw();
      }
      function magnify(factor: number, pointer?: TuiMouseEvent) {
        const current = scale();
        const next = clamp(current * factor, Math.min(1, fit), Math.max(1, fit * 16));
        if (next === current) {
          return;
        }
        if (pointer) {
          const cell = getCellDimensions();
          const dx = (pointer.x + 0.5 - pointer.width / 2) * cell.widthPx;
          const dy = (pointer.y + 0.5 - height / 2) * cell.heightPx;
          const offset = 1 / current - 1 / next;
          centerX += clamp(dx, (-dims.widthPx * current) / 2, (dims.widthPx * current) / 2) * offset;
          centerY += clamp(dy, (-dims.heightPx * current) / 2, (dims.heightPx * current) / 2) * offset;
        }
        let value: typeof zoom;
        if (next === fit) {
          value = 1;
        } else if (next === 1) {
          value = "native";
        } else {
          value = next / fit;
        }
        setZoom(value);
      }
      const close = () => done();
      const controls = [
        ...(multiple
          ? [
              { label: "Prev", short: "<", click: () => navigate(-1) },
              { label: "Next", short: ">", click: () => navigate(1) },
            ]
          : []),
        { label: "Fit", short: "Fit", click: () => setZoom(1) },
        { label: "1:1", short: "1:1", click: () => setZoom("native") },
        { label: "Save", short: "Save", click: save },
        { label: "-", short: "-", click: () => magnify(0.5) },
        { label: "+", short: "+", click: () => magnify(2) },
        { label: "Close", short: "X", click: close },
      ];
      const full = controls.map(({ label }) => `[${label}]`);
      const compact = controls.map(({ short }) => short);
      const minimal = compact.map((label) => label.charAt(0));
      let labels: string[] = [];
      signal.addEventListener("abort", close, { once: true });
      return {
        render(width) {
          const cell = getCellDimensions();
          const size = `${width}:${tui.terminal.rows}:${cell.widthPx}:${cell.heightPx}`;
          if (lines && size === renderSize) {
            return lines;
          }
          renderSize = size;
          labels = [full, compact].find((row) => row.join(" ").length <= width) ?? minimal;
          const buttons = theme.fg("accent", labels.join(" "));
          const page = multiple ? `${index + 1}/${images.length} ` : "";
          let mode: string;
          if (zoom === "native") {
            mode = "1:1";
          } else if (zoom === 1) {
            mode = "Fit";
          } else {
            mode = `${Number(zoom.toPrecision(3))}× fit`;
          }
          const message = saves.get(index)?.message;
          const separate = tui.terminal.rows > 2 && width < full.join(" ").length + 56;
          const available = separate ? width : width - visibleWidth(buttons) - 2;
          const name = sanitizeFooterText(images[index]!.name ?? "");
          const sizeLabel = `${dims.widthPx}×${dims.heightPx}`;
          let status = `${page}${mode} · ${message ?? sizeLabel}`;
          if (!message) {
            for (const part of [name, "wheel to zoom · drag to pan"]) {
              if (part && visibleWidth(status + " · " + part) <= available) {
                status += ` · ${part}`;
              }
            }
          }
          const statusLines = message ? wrapTextWithAnsi(status, width) : [truncateToWidth(status, width)];
          const details = separate ? statusLines.slice(0, tui.terminal.rows - 2) : [];
          height = Math.max(1, tui.terminal.rows - details.length - 1);
          fit = Math.min((width * cell.widthPx) / dims.widthPx, (height * cell.heightPx) / dims.heightPx);
          const x = placement(dims.widthPx, centerX, width, cell.widthPx, scale());
          const y = placement(dims.heightPx, centerY, height, cell.heightPx, scale());
          cropWidth = x.length;
          cropHeight = y.length;
          centerX = clamp(centerX, cropWidth / 2, dims.widthPx - cropWidth / 2);
          centerY = clamp(centerY, cropHeight / 2, dims.heightPx - cropHeight / 2);
          const seq = sequence.replace(
            /,c=\d+,r=\d+/,
            `,c=${x.span},r=${y.span},X=${x.offset},Y=${y.offset},x=${x.start},y=${y.start},w=${cropWidth},h=${cropHeight}`,
          );
          lines = Array<string>(height).fill("");
          lines[y.origin] = " ".repeat(x.origin) + seq + " ";
          for (const line of details) {
            lines.push(theme.fg("muted", line));
          }
          lines.push(truncateToWidth(separate ? buttons : `${buttons}  ${theme.fg("muted", status)}`, width));
          return lines;
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) {
            return close();
          }
          const key = decodePrintableKey(data) ?? data;
          if (key === "+" || key === "=") {
            return magnify(2);
          }
          if (key === "-") {
            return magnify(0.5);
          }
          if (key === "1") {
            return setZoom("native");
          }
          if (key === "f" || key === "0") {
            return setZoom(1);
          }
          if (key === "s") {
            return void save();
          }
          if (multiple && matchesKey(data, "left")) {
            return navigate(-1);
          }
          if (multiple && matchesKey(data, "right")) {
            return navigate(1);
          }
          const stepX = Math.max(1, cropWidth / 4);
          const stepY = Math.max(1, cropHeight / 4);
          if (matchesKey(data, "left")) {
            centerX -= stepX;
          } else if (matchesKey(data, "right")) {
            centerX += stepX;
          } else if (matchesKey(data, "up")) {
            centerY -= stepY;
          } else if (matchesKey(data, "down")) {
            centerY += stepY;
          } else {
            return;
          }
          redraw();
        },
        handleMouse(event) {
          const footer = event.y >= height;
          if (event.type === "wheel" && event.wheelDelta) {
            magnify(event.wheelDelta < 0 ? 2 : 0.5, footer ? undefined : event);
          } else if (event.type === "press" && event.button === "left" && !footer) {
            drag = { x: event.x, y: event.y };
            return { handled: true, capture: true, render: false };
          } else if (drag && (event.type === "drag" || event.type === "release")) {
            const cell = getCellDimensions();
            centerX -= ((event.x - drag.x) * cell.widthPx) / scale();
            centerY -= ((event.y - drag.y) * cell.heightPx) / scale();
            drag = event.type === "release" ? undefined : { x: event.x, y: event.y };
            redraw();
          } else if (event.type === "click" && event.button === "left" && event.y === event.height - 1) {
            let start = 0;
            for (const [i, label] of labels.entries()) {
              if (event.x >= start && event.x < start + label.length) {
                controls[i]!.click();
                break;
              }
              start += label.length + 1;
            }
          }
          return { handled: true, render: false };
        },
        invalidate() {
          lines = undefined;
        },
        dispose() {
          disposed = true;
          signal.removeEventListener("abort", close);
        },
      };
    },
    { overlay: true, overlayOptions: { width: "100%" } },
  );
}
