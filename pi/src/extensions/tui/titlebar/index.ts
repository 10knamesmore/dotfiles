import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { IDLE_ACTIVITY, onSessionActivity } from "@dotfiles/pi-ui/session-activity";
import { baseTitle, sessionTitle } from "./title.ts";
import { SPINNER_INTERVAL_MS } from "./spinner.ts";

export function registerTitlebar(pi: ExtensionAPI): void {
  let activity = IDLE_ACTIVITY;
  let ui: ExtensionContext["ui"] | undefined;
  let identity = "";
  let renderedTitle: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  function render(): void {
    if (!ui) {
      return;
    }
    const next = sessionTitle(activity, identity);
    if (next === renderedTitle) {
      return;
    }
    renderedTitle = next;
    ui.setTitle(next);
  }

  function updateIdentity(ctx: ExtensionContext): void {
    if (ctx.mode !== "tui") {
      return;
    }
    ui = ctx.ui;
    identity = baseTitle(ctx.cwd, pi.getSessionName());
    // Pi writes its base title on rename, even while we are animating.
    renderedTitle = undefined;
    render();
  }

  onSessionActivity(pi, (next) => {
    if (!ui) {
      return;
    }
    activity = next;
    if (activity.work.kind === "ready") {
      clearInterval(timer);
      timer = undefined;
    } else {
      timer ??= setInterval(render, SPINNER_INTERVAL_MS);
    }
    render();
  });
  pi.on("session_start", (_event, ctx) => updateIdentity(ctx));
  pi.on("session_info_changed", (_event, ctx) => updateIdentity(ctx));
  pi.on("session_shutdown", () => {
    clearInterval(timer);
    timer = undefined;
    activity = IDLE_ACTIVITY;
    render();
    ui = undefined;
  });
}

export default registerTitlebar;
