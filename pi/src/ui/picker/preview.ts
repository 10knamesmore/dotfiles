import { setTimeout as delay } from "node:timers/promises";
import { sanitizeFooterText as clean } from "../status-format.js";
import { PreviewPane } from "./presentation.js";
import type { PickerOptions, Ref } from "./types.js";

export function errorText(error: unknown) {
  return clean(error instanceof Error ? error.message : String(error));
}

export class PreviewController<R extends Ref> {
  pane: PreviewPane;
  private item?: R;
  private request?: AbortController;

  constructor(
    private readonly options: PickerOptions<R>,
    private readonly redraw: () => void,
    private readonly life: AbortSignal,
  ) {
    this.pane = new PreviewPane(redraw);
  }

  show(item?: R) {
    if (item === this.item) {
      return;
    }
    const same = item && item.key === this.item?.key;
    this.item = item;
    this.cancel();
    if (!same) {
      this.pane = new PreviewPane(this.redraw);
    }
    if (item) {
      this.request = new AbortController();
      void this.load(item, this.request.signal);
    }
  }

  cancel() {
    this.request?.abort();
    this.request = undefined;
  }

  private async load(item: R, signal: AbortSignal) {
    const interval = this.options.previewInterval?.(item);
    let first = true;
    do {
      try {
        await delay(first ? 55 : interval, undefined, { signal });
        if (first) {
          this.options.prepare?.(item, this.life);
        }
        if (!this.pane.paused) {
          const content = await this.options.preview(item, signal);
          if (!signal.aborted && !this.pane.paused) {
            this.pane.update(content);
          }
        }
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (first) {
          this.pane.update({ text: errorText(error) });
        }
      }
      first = false;
    } while (interval && !signal.aborted);
  }
}
