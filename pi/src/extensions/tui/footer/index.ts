import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { performance } from "node:perf_hooks";
import { PROMPT_EDITOR_CONFIGURE, type PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { onSessionActivity } from "@dotfiles/pi-ui/session-activity";
import { ClaudeFooterComponent } from "./component.js";
import { GitStatusCache } from "./git-status.js";
import {
  ActiveSessionDurationTracker,
  ModelDurationTracker,
  RecentHitRateTracker,
  RecentTokensPerSecondTracker,
} from "./metrics.js";
import { SessionMetrics } from "./session-metrics.js";

/** Own the footer component and supply timing and throughput metrics to the editor. */
export function registerFooter(pi: ExtensionAPI): void {
  const metrics = new SessionMetrics((type, data) => pi.appendEntry(type, data));
  const sessionDuration = new ActiveSessionDurationTracker();
  const modelDuration = new ModelDurationTracker();
  const hitRate = new RecentHitRateTracker();
  const throughput = new RecentTokensPerSecondTracker();
  let component: ClaudeFooterComponent | undefined;
  let context: ExtensionContext;
  let lastTurnModelMilliseconds = 0;
  let idleStartedAt: number | undefined;
  let idleTimer: ReturnType<typeof setInterval> | undefined;

  function stopIdle(): void {
    clearInterval(idleTimer);
    idleTimer = undefined;
    idleStartedAt = undefined;
  }

  function updateContext(_event: unknown, ctx: ExtensionContext): void {
    context = ctx;
    component?.updateContext(ctx);
    component?.requestRender();
  }

  pi.events.on(PROMPT_EDITOR_CONFIGURE, (requested) => {
    (requested as PromptEditorApi).useMetrics(() => ({
      sessionMilliseconds: sessionDuration.elapsedMilliseconds(),
      idleMilliseconds: idleStartedAt === undefined ? undefined : performance.now() - idleStartedAt,
      apiMilliseconds: modelDuration.elapsedMilliseconds(),
      tokensPerSecond: throughput.tokensPerSecond(),
    }));
  });
  onSessionActivity(pi, ({ requestActive }) => {
    if (requestActive) {
      modelDuration.start();
    } else {
      modelDuration.finish();
    }
  });
  pi.on("session_start", (_event, ctx) => {
    context = ctx;
    modelDuration.reset();
    metrics.reset();
    sessionDuration.reset();
    hitRate.reset();
    throughput.reset();
    lastTurnModelMilliseconds = 0;
    stopIdle();
    if (ctx.mode !== "tui") {
      return;
    }
    ctx.ui.setFooter((tui, theme, footerData) => {
      const git = new GitStatusCache(ctx.sessionManager.getCwd() || ctx.cwd, () => tui.requestRender());
      component = new ClaudeFooterComponent({
        getContext: () => context,
        footerData,
        git,
        metrics,
        hitRate,
        requestRender: () => tui.requestRender(),
        selectedBg: (text) => theme.bg("selectedBg", text),
      });
      return component;
    });
  });
  pi.on("before_agent_start", (event, ctx) => {
    stopIdle();
    updateContext(event, ctx);
  });
  pi.on("agent_start", (event, ctx) => {
    stopIdle();
    metrics.startRun(ctx);
    updateContext(event, ctx);
  });
  pi.on("message_end", (event, ctx) => {
    if (event.message.role === "assistant") {
      hitRate.record(event.message.usage);
      throughput.record(event.message.usage);
    }
    updateContext(event, ctx);
  });
  pi.on("turn_end", (event, ctx) => {
    const milliseconds = modelDuration.elapsedMilliseconds();
    throughput.endTurn(milliseconds - lastTurnModelMilliseconds);
    lastTurnModelMilliseconds = milliseconds;
    hitRate.endTurn();
    component?.refreshGit();
    updateContext(event, ctx);
  });
  pi.on("agent_settled", (event, ctx) => {
    metrics.finishRun();
    stopIdle();
    idleStartedAt = performance.now();
    if (ctx.mode === "tui") {
      idleTimer = setInterval(() => component?.requestRender(), 1_000);
    }
    updateContext(event, ctx);
  });
  pi.on("session_tree", updateContext);
  pi.on("session_compact", updateContext);
  pi.on("session_compact_failed", updateContext);
  pi.on("model_select", updateContext);
  pi.on("thinking_level_select", updateContext);
  pi.on("session_shutdown", (_event, ctx) => {
    modelDuration.finish();
    metrics.finishRun();
    stopIdle();
    component?.dispose();
    component = undefined;
    ctx.ui.setFooter(undefined);
  });
}

export default registerFooter;
