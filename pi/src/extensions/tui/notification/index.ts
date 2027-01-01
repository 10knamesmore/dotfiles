import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { onSessionActivity } from "@dotfiles/pi-ui/session-activity";
import { sendSystemNotification } from "./backend.js";
import { createSettledNotificationMessage } from "./message.js";

/** Register one settled notification per completed top-level TUI run sequence. */
export function registerSettledNotification(pi: ExtensionAPI): void {
  let armed = false;
  let pendingQuestions = 0;
  onSessionActivity(pi, ({ questions }) => {
    pendingQuestions = questions.total;
  });
  pi.on("agent_start", (_event, ctx) => {
    armed = ctx.mode === "tui";
  });
  pi.on("agent_settled", (_event, ctx) => {
    if (!armed || ctx.mode !== "tui" || !ctx.isIdle() || ctx.hasPendingMessages()) {
      return;
    }
    armed = false;
    if (pendingQuestions) {
      return;
    }
    const message = createSettledNotificationMessage(ctx.cwd);

    // Delivery owns a bounded child-process lifetime; Pi must not await the OS notification service.
    void sendSystemNotification(message);
  });
}

export default registerSettledNotification;
