import { openBrowser } from "@dotfiles/pi-ui/open-browser";
import type { ActionHost } from "@dotfiles/pi-ui/actions";
import type { TUI, TuiAltScreenOptions } from "@earendil-works/pi-tui";
import { fileTarget } from "./file-links.js";

// Pi resets its multi-click history when the browser takes focus.
const DOUBLE_CLICK_INTERVAL_MS = 500;

export function attachWebLinks(tui: TUI, host: ActionHost, cwd: string) {
  if (tui.mode !== "fullscreen") {
    return;
  }
  // Pi resolves OSC 8 targets after ruling out drags. Its private callback belongs to the renderer, not the proxy.
  const view = tui.valueOf() as Pick<TuiAltScreenOptions, "openUrl">;
  const original = view.openUrl;
  if (!original) {
    return;
  }

  let last: { url: string; time: number } | undefined;
  const open = (url: string) => {
    // Pi hit-tests the original OSC 8 link before the terminal output transform runs.
    const target = fileTarget(url, cwd);
    const file = target && host.file(target);
    if (file) {
      void host.open(file).catch((error: Error) => host.error(error.message));
      return;
    }
    if (!process.env.REX_BLOCK || !/^https?:\/\//i.test(url)) {
      return original.call(view, url);
    }
    const time = performance.now();
    if (last?.url === url && time - last.time <= DOUBLE_CLICK_INTERVAL_MS) {
      return;
    }
    last = { url, time };
    void openBrowser(url).catch((error: Error) => {
      if (view.openUrl === open) {
        host.error(error.message);
      }
    });
  };
  view.openUrl = open;
  return () => {
    if (view.openUrl === open) {
      view.openUrl = original;
    }
  };
}
