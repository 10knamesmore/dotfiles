import { openBrowser } from "@dotfiles/pi-ui/open-browser";
import type { TUI, TuiAltScreenOptions } from "@earendil-works/pi-tui";

// Pi resets its multi-click history when the browser takes focus.
const DOUBLE_CLICK_INTERVAL_MS = 500;

export function attachWebLinks(tui: TUI, report: (message: string) => void) {
  if (tui.mode !== "fullscreen" || !process.env.REX_BLOCK) return;
  // Pi resolves OSC 8 targets after ruling out drags. Its private callback belongs to the renderer, not the proxy.
  const view = tui.valueOf() as Pick<TuiAltScreenOptions, "openUrl">;
  const original = view.openUrl;
  if (!original) return;

  let last: { url: string; time: number } | undefined;
  const open = (url: string) => {
    if (!/^https?:\/\//i.test(url)) return original.call(view, url);
    const time = performance.now();
    if (last?.url === url && time - last.time <= DOUBLE_CLICK_INTERVAL_MS) return;
    last = { url, time };
    void openBrowser(url).catch((error: Error) => {
      if (view.openUrl === open) report(error.message);
    });
  };
  view.openUrl = open;
  return () => {
    if (view.openUrl === open) view.openUrl = original;
  };
}
