import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  decodePrintableKey,
  getCellDimensions,
  matchesKey,
  truncateToWidth,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { Placement } from "./images.ts";

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export async function showImageViewer(ui: ExtensionUIContext, picture: Placement, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const { dims, sequence } = picture;

  await ui.custom<void>(
    (tui, theme, keys, done) => {
      let zoom = 1;
      let centerX = dims.widthPx / 2;
      let centerY = dims.heightPx / 2;
      let cropWidth = dims.widthPx;
      let cropHeight = dims.heightPx;
      let fit: { columns: number; rows: number } | undefined;
      let fitSize = "";
      let lines: string[] | undefined;
      let drag: { x: number; y: number } | undefined;

      function redraw() {
        lines = undefined;
        tui.requestRender();
      }
      function setZoom(value: number, pointer?: TuiMouseEvent) {
        const next = clamp(value, 1, 16);
        if (next === zoom) return;
        if (pointer && fit) {
          // Keep the source pixel under the pointer at the same screen position.
          const offset = 1 / zoom - 1 / next;
          const dx = clamp(pointer.x + 0.5 - pointer.width / 2, (-fit.columns * zoom) / 2, (fit.columns * zoom) / 2);
          const dy = clamp(pointer.y + 0.5 - (pointer.height - 1) / 2, (-fit.rows * zoom) / 2, (fit.rows * zoom) / 2);
          centerX += ((dx * dims.widthPx) / fit.columns) * offset;
          centerY += ((dy * dims.heightPx) / fit.rows) * offset;
        }
        zoom = next;
        redraw();
      }
      const close = () => done();
      const controls = [
        { label: "[Close]", click: close },
        { label: "[-]", click: () => setZoom(zoom / 2) },
        { label: "[+]", click: () => setZoom(zoom * 2) },
        { label: "[Fit]", click: () => setZoom(1) },
      ];
      const toolbar = controls.map((control) => control.label).join(" ");
      signal.addEventListener("abort", close, { once: true });
      return {
        render(width) {
          const height = Math.max(1, tui.terminal.rows - 1);
          const cell = getCellDimensions();
          const size = `${width}:${height}:${cell.widthPx}:${cell.heightPx}`;
          if (size !== fitSize || !fit) {
            const scale = Math.min((width * cell.widthPx) / dims.widthPx, (height * cell.heightPx) / dims.heightPx);
            fit = {
              columns: Math.max(1, Math.round((dims.widthPx * scale) / cell.widthPx)),
              rows: Math.max(1, Math.round((dims.heightPx * scale) / cell.heightPx)),
            };
            fitSize = size;
            lines = undefined;
          }
          if (lines) return lines;
          const cols = Math.min(width, fit.columns * zoom);
          const rows = Math.min(height, fit.rows * zoom);
          cropWidth = Math.max(1, Math.round((dims.widthPx * cols) / (fit.columns * zoom)));
          cropHeight = Math.max(1, Math.round((dims.heightPx * rows) / (fit.rows * zoom)));
          centerX = clamp(centerX, cropWidth / 2, dims.widthPx - cropWidth / 2);
          centerY = clamp(centerY, cropHeight / 2, dims.heightPx - cropHeight / 2);
          const x = Math.round(centerX - cropWidth / 2);
          const y = Math.round(centerY - cropHeight / 2);

          // Kitty's first command specifies the source rectangle in pixels and the destination in cells.
          // Keep the PNG payload and its Pi image ID across changes to the placement.
          const seq = sequence.replace(
            /,c=\d+,r=\d+/,
            `,c=${cols},r=${rows},x=${x},y=${y},w=${cropWidth},h=${cropHeight}`,
          );
          lines = Array<string>(height).fill("");
          lines[Math.floor((height - rows) / 2)] = " ".repeat(Math.floor((width - cols) / 2)) + seq + " ";
          lines.push(
            truncateToWidth(
              theme.fg("accent", toolbar) + theme.fg("muted", `  ${zoom}× fit · wheel to zoom · drag to pan`),
              width,
            ),
          );
          return lines;
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) return close();
          const key = decodePrintableKey(data) ?? data;
          if (key === "+" || key === "=") return setZoom(zoom * 2);
          if (key === "-") return setZoom(zoom / 2);
          const stepX = Math.max(1, cropWidth / 4);
          const stepY = Math.max(1, cropHeight / 4);
          if (matchesKey(data, "left")) centerX -= stepX;
          else if (matchesKey(data, "right")) centerX += stepX;
          else if (matchesKey(data, "up")) centerY -= stepY;
          else if (matchesKey(data, "down")) centerY += stepY;
          else return;
          redraw();
        },
        handleMouse(event) {
          const footer = event.y === event.height - 1;
          if (event.type === "wheel" && event.wheelDelta) {
            setZoom(event.wheelDelta < 0 ? zoom * 2 : zoom / 2, footer ? undefined : event);
          } else if (event.type === "press" && event.button === "left" && !footer) {
            drag = { x: event.x, y: event.y };
            return { handled: true, capture: true, render: false };
          } else if (drag && fit && (event.type === "drag" || event.type === "release")) {
            centerX -= ((event.x - drag.x) * dims.widthPx) / (fit.columns * zoom);
            centerY -= ((event.y - drag.y) * dims.heightPx) / (fit.rows * zoom);
            drag = event.type === "release" ? undefined : { x: event.x, y: event.y };
            redraw();
          } else if (event.type === "click" && event.button === "left" && footer) {
            let start = 0;
            for (const control of controls) {
              if (event.x >= start && event.x < start + control.label.length) {
                control.click();
                break;
              }
              start += control.label.length + 1;
            }
          }
          return { handled: true, render: false };
        },
        invalidate() {
          lines = undefined;
        },
        dispose() {
          signal.removeEventListener("abort", close);
        },
      };
    },
    { overlay: true, overlayOptions: { width: "100%" } },
  );
}
