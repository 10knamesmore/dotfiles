import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resultMessage, resultView } from "../../../session/sessions/results.ts";
import type { SubagentResult } from "../src/types.ts";
import { reportWork } from "../../../session/sessions/work.ts";
import { createDeliveryBody, DELIVERY_MESSAGE_TYPE, type DeliveryMessageDetails } from "../src/delivery-message.ts";
import { SubagentRunner } from "../src/runner/runner.ts";
import {
  acknowledgeDeliveryMessage,
  claimRunDelivery,
  deliveryMarkerMatches,
  hasQueuedDelivery,
  markSessionClosed,
  markSessionOpen,
  parseRunDeliveryIdentity,
  queueAcknowledgedDelivery,
  retryDeferredPublications,
  releasePendingDeliveries,
  type ClaimedDeliveryTarget,
  type RunDeliveryIdentity,
} from "../src/store/delivery-marker.ts";
import { runOwnerIsLive } from "../src/store/lease.ts";
import {
  isLiveStatus,
  projectRunSnapshot,
  reconcileDeadOwnerProjection,
  snapshotSaysLive,
  type RunProjection,
} from "../src/store/run-projection.ts";
import { persistReconciledProjection } from "../src/store/run-store.ts";
import { runDirectory, sessionRunIds } from "../src/store/run-paths.ts";
import { jsonObject, readRunMetadata, readRunSnapshot, type RunSnapshot } from "../src/store/run-snapshot.ts";
import { readPersonalConfig } from "@dotfiles/pi-config";
import { applyWorkflowSettings } from "../src/settings/runtime.ts";
import { registerModelTiersCommand } from "../src/settings/model-tiers-command.ts";
import { registerModelTierGuidance } from "../src/settings/model-tier-guidance.ts";
import { registerNavigator, type NavigatorOpenTarget } from "../src/ui/navigator/navigator.ts";
import { PROMPT_EDITOR_CONFIGURE, type PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { SubagentStatusWidget } from "../src/ui/status-widget.ts";
import { safeDeliveryValue } from "../src/ui/delivery-safe.ts";
import { SubagentUsageFooter } from "../src/ui/usage-footer.ts";
import { reportDiagnostic } from "../src/diagnostics.ts";
import { childLabel, errorMessage } from "../src/util.ts";
import type { StartedWorkflow } from "../src/workflow/launch.ts";
import { parseWorkflowScript } from "../src/workflow/parser.ts";
import { registerWorkflowTool } from "../src/workflow/workflow-tool.ts";

const CATCH_UP_RUN_CAP = 10;

type TerminalStatus = "completed" | "failed" | "aborted";

export interface CatchUpRun {
  runId: string;
  runDir: string;
  label: string;
  status: TerminalStatus;
  interruptedChildCount: number;
  lastActivityAt?: number;
  reason: string;
  recommendedAction: string;
  createdAt: number;
  generation: number;
  result?: SubagentResult;
  group?: string;
}

/** Claim terminal runs using the same ownership lock as workflow resume. */
function claimCatchUpRuns(sessionId: string, runsRoot?: string): CatchUpRun[] {
  const candidates: Pick<CatchUpRun, "runId" | "runDir" | "createdAt" | "generation">[] = [];
  for (const runId of sessionRunIds(sessionId, runsRoot)) {
    const runDir = runDirectory(sessionId, runId, runsRoot);
    try {
      const metadata = readRunMetadata(runDir);
      if (metadata.generationPending) {
        continue;
      }
      const record = jsonObject(metadata.record);
      const identity = parseRunDeliveryIdentity(record);
      if (!identity || deliveryMarkerMatches(runDir, identity)) {
        continue;
      }
      const parent = jsonObject(record?.parent);
      if (parent?.sessionId !== sessionId || runOwnerIsLive(runDir)) {
        continue;
      }
      const createdAt = typeof record?.createdAt === "string" ? Date.parse(record.createdAt) : NaN;
      candidates.push({
        runId,
        runDir,
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
        generation: identity.generation,
      });
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] catch-up scan skipped ${runDir}: ${errorMessage(error)}`);
    }
  }

  candidates.sort((left, right) => right.createdAt - left.createdAt || right.runId.localeCompare(left.runId));
  const claimed: CatchUpRun[] = [];
  for (const candidate of candidates) {
    let claim: ClaimedDeliveryTarget | "conflict" | undefined;
    try {
      if (runOwnerIsLive(candidate.runDir)) {
        continue;
      }
      const identity = catchUpIdentity(candidate);
      claim = claimRunDelivery(candidate.runDir, identity);
      if (claim === "conflict" || !claim) {
        continue;
      }
      const snapshot = readRunSnapshot(candidate.runDir);
      const record = jsonObject(snapshot.record);
      const parent = jsonObject(record?.parent);
      const currentIdentity = parseRunDeliveryIdentity(record);
      if (
        snapshot.generationPending ||
        parent?.sessionId !== sessionId ||
        !currentIdentity ||
        currentIdentity.generation !== identity.generation ||
        deliveryMarkerMatches(candidate.runDir, identity)
      ) {
        continue;
      }
      const evaluation = evaluateCatchUpRun(snapshot, candidate.runId);
      if (!evaluation) {
        continue;
      }
      const { liveProjection, projection, ownerWasDead, status, interruptedChildIds } = evaluation;
      if (ownerWasDead) {
        try {
          persistReconciledProjection(snapshot, projection, identity.generation, interruptedChildIds);
        } catch (error) {
          reportDiagnostic(
            `[subagent-workflow] catch-up reconcile failed for ${candidate.runDir}: ${errorMessage(error)}`,
          );
          continue;
        }
      }
      const terminal =
        record?.kind === "subagent"
          ? [...snapshot.events]
              .reverse()
              .map(jsonObject)
              .find((e) => e?.type === "result" && e.id === candidate.runId)
          : undefined;
      const result = jsonObject(terminal?.result);
      claimed.push({
        ...candidate,
        ...(result?.id === candidate.runId &&
        result.status === status &&
        typeof result.text === "string" &&
        jsonObject(result.resolved) &&
        jsonObject(result.usage)
          ? { result: result as unknown as SubagentResult, group: projection.detail.children[0]?.spec.group }
          : {}),
        label: persistedRunLabel(record),
        status,
        ...catchUpDetails(snapshot, liveProjection, status, interruptedChildIds),
      });
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] catch-up claim failed for ${candidate.runDir}: ${errorMessage(error)}`);
    } finally {
      if (claim !== "conflict") {
        claim?.ownership.release();
      }
    }
  }
  return claimed;
}

export function formatCatchUpMessage(runs: readonly CatchUpRun[]): string {
  const shown = runs.slice(0, CATCH_UP_RUN_CAP);
  const lines = shown.map((run) =>
    [
      run.runId,
      run.label,
      `${run.status}: ${run.reason}`,
      run.lastActivityAt === undefined
        ? "last activity unknown"
        : `last activity ${new Date(run.lastActivityAt).toISOString()}`,
      `${run.recommendedAction} ${run.runDir}`,
    ]
      .map(safeDeliveryValue)
      .join(" | "),
  );
  if (runs.length > shown.length) {
    lines.push(`and ${runs.length - shown.length} more; see /agents`);
  }
  return `Recovered background run deliveries:\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

export function catchUpUndeliveredRuns(pi: ExtensionAPI, ctx: ExtensionContext, runsRoot?: string): CatchUpRun[] {
  // Settle acknowledged-but-conflicted publications first so a delivery that
  // was consumed in a previous session cannot be re-queued as undelivered.
  retryDeferredPublications();
  const sessionId = ctx.sessionManager.getSessionId();
  const runs = claimCatchUpRuns(sessionId, runsRoot);
  const summaries: CatchUpRun[] = [];
  for (const run of runs) {
    if (!run.result) {
      summaries.push(run);
      continue;
    }
    queueAcknowledgedDelivery(pi, {
      sessionId,
      catchUp: true,
      message: `[Recovered Subagent result]\n${resultMessage(run.result)}`,
      runs: [resultView(run.result, run.group)],
      targets: [{ runDir: run.runDir, identity: catchUpIdentity(run) }],
    });
  }
  for (let i = 0; i < summaries.length; i += CATCH_UP_RUN_CAP) {
    const batch = summaries.slice(i, i + CATCH_UP_RUN_CAP);
    queueAcknowledgedDelivery(pi, {
      sessionId,
      message: formatCatchUpMessage(batch),
      catchUp: true,
      runs: batch.map((run) => ({
        kind: "run",
        runId: run.runId,
        label: run.label,
        status: run.status,
        body: createDeliveryBody(`${run.reason}\n\n${run.recommendedAction} ${run.runDir}`, "markdown"),
        artifacts: [{ label: "Run artifacts", path: run.runDir }],
      })),
      targets: batch.map((run) => ({ runDir: run.runDir, identity: catchUpIdentity(run) })),
    });
  }
  return runs;
}

function catchUpIdentity(run: Pick<CatchUpRun, "generation">): RunDeliveryIdentity {
  return { generation: run.generation };
}

function evaluateCatchUpRun(snapshot: RunSnapshot, runId: string) {
  const liveProjection = projectRunSnapshot(snapshot, runId);
  const ownerWasDead = snapshotSaysLive(snapshot);
  const projection = ownerWasDead ? reconcileDeadOwnerProjection(liveProjection) : liveProjection;
  const status = projection.summary.corrupt ? undefined : terminalStatus(projection.summary.status);
  if (!status) {
    return undefined;
  }
  const interruptedChildIds = ownerWasDead ? projectionInterruptedChildIds(liveProjection, projection) : [];
  return { liveProjection, projection, ownerWasDead, status, interruptedChildIds };
}

function catchUpDetails(
  snapshot: RunSnapshot,
  liveProjection: RunProjection,
  status: TerminalStatus,
  interruptedChildIds: readonly string[],
): Pick<CatchUpRun, "interruptedChildCount" | "lastActivityAt" | "reason" | "recommendedAction"> {
  const interruptedChildCount = interruptedChildIds.length;
  const lastActivityAt = projectionLastActivityAt(snapshot, liveProjection);
  if (interruptedChildCount > 0) {
    const agent = interruptedChildCount === 1 ? "agent was" : "agents were";
    return {
      interruptedChildCount,
      ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
      reason: `parent process exited while ${interruptedChildCount} ${agent} running`,
      recommendedAction: status === "completed" ? "review result from" : "restart or resume from",
    };
  }
  return {
    interruptedChildCount,
    ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    reason: "run finished before its result was delivered",
    recommendedAction: status === "completed" ? "review result from" : "inspect or resume from",
  };
}

function projectionInterruptedChildIds(liveProjection: RunProjection, projection: RunProjection): string[] {
  const reconciledStatuses = new Map(projection.detail.children.map((child) => [child.id, child.status]));
  return liveProjection.detail.children.flatMap((child) => {
    return isLiveStatus(child.status) &&
      !liveProjection.terminalStatuses.has(child.id) &&
      reconciledStatuses.get(child.id) === "aborted"
      ? [child.id]
      : [];
  });
}

function projectionLastActivityAt(snapshot: RunSnapshot, projection: RunProjection): number | undefined {
  const timestamps = [
    ...projection.detail.children.flatMap((child) => [child.startedAt, child.endedAt]),
    ...projection.detail.narrator.map((line) => line.timestamp),
    ...snapshot.events.flatMap((value) => {
      const event = jsonObject(value);
      if (!event || event.type === "crash_reconciled") {
        return [];
      }
      const timestamp = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : event.timestamp;
      return [timestamp];
    }),
  ].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
  return timestamps.length > 0 ? Math.max(...timestamps) : undefined;
}

function terminalStatus(value: unknown): TerminalStatus | undefined {
  return value === "completed" || value === "failed" || value === "aborted" ? value : undefined;
}

function persistedRunLabel(record: Record<string, unknown> | undefined): string {
  const children = Array.isArray(record?.children) ? record.children : [];
  if (record?.kind === "workflow") {
    return "workflow";
  }
  const child = jsonObject(children[0]);
  const resolvedLabel = jsonObject(child?.resolved)?.label;
  if (typeof resolvedLabel === "string" && resolvedLabel.trim()) {
    return resolvedLabel.trim();
  }
  const spec = jsonObject(child?.spec);
  if (typeof spec?.prompt === "string") {
    return childLabel({ prompt: spec.prompt, ...(typeof spec.label === "string" ? { label: spec.label } : {}) });
  }
  return "subagent";
}

export function registerDelegation(pi: ExtensionAPI, editor?: PromptEditorApi) {
  // Pi creates a new extension runtime for each session start, switch and reload.
  const runner = new SubagentRunner();
  reportWork(pi, () => ({ subagents: runner.sessionRuns() }));
  const widget = new SubagentStatusWidget(runner);
  const usageFooter = new SubagentUsageFooter(runner);
  const settings = readPersonalConfig()["subagent-workflow"];
  applyWorkflowSettings(settings, runner, widget);
  registerModelTiersCommand(pi);
  registerModelTierGuidance(pi);
  const observeRun = (run: StartedWorkflow, ctx: ExtensionContext) => usageFooter.trackRun(run.runId, ctx);

  // /agents is the canonical name; /workflows stays registered as a public alias.
  const openNavigator = registerNavigator(pi, { runner });
  pi.registerShortcut("shift+down", {
    description: "Open the agent navigator (/agents)",
    handler: async (ctx) => {
      if (!ctx.hasUI) {
        return;
      }
      await openNavigator(ctx);
    },
  });
  function openTask(target: NavigatorOpenTarget) {
    const ctx = editorContext;
    if (!ctx) {
      return false;
    }
    void openNavigator(ctx, target).catch((error: unknown) => {
      const message = `Could not open agent view: ${errorMessage(error)}`;
      ctx.ui.notify(message, "error");
      reportDiagnostic(`[subagent-workflow] ${message}`);
    });
    return true;
  }
  function configureEditor(editor: PromptEditorApi) {
    editor.useAgentNavigation({
      selectNext: () => widget.selectRun(1),
      selectPrevious: () => widget.selectRun(-1),
      hasSelection: () => widget.hasSelectedRun(),
      openSelection: () => {
        const target = widget.takeSelectedRun();
        return !!target && openTask(target);
      },
      setExpanded: (expanded) => widget.setExpanded(expanded),
      clearSelection: () => widget.clearSelectedRun(),
    });
  }
  if (editor) {
    configureEditor(editor);
  }
  pi.events.on(PROMPT_EDITOR_CONFIGURE, (value) => configureEditor(value as PromptEditorApi));
  let editorContext: ExtensionContext | undefined;
  // Both message_start and message_end run before Pi appends the custom entry.
  const acknowledgeSaved = (ctx: ExtensionContext) => {
    const id = ctx.sessionManager.getSessionId();
    if (!hasQueuedDelivery(id)) {
      return;
    }
    for (const entry of ctx.sessionManager.getBranch().reverse()) {
      if (entry.type !== "custom_message" || entry.customType !== DELIVERY_MESSAGE_TYPE) {
        continue;
      }
      const details = entry.details as DeliveryMessageDetails | undefined;
      if (details?.deliveryId) {
        acknowledgeDeliveryMessage(id, details.deliveryId);
      }
      if (!hasQueuedDelivery(id)) {
        break;
      }
    }
  };
  pi.on("before_provider_request", (_event, ctx) => acknowledgeSaved(ctx));
  pi.on("agent_settled", (event, ctx) => {
    acknowledgeSaved(ctx);
    if (event.aborted) {
      releasePendingDeliveries(ctx.sessionManager.getSessionId());
    }
  });
  function startPeer(ctx: ExtensionContext): void {
    registerWorkflowTool(pi, { runner, approvalPolicy: settings.workflowApproval, observeRun });
    const sessionId = ctx.sessionManager.getSessionId();
    markSessionOpen(sessionId);
    editorContext = ctx;
    try {
      catchUpUndeliveredRuns(pi, ctx);
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] startup catch-up failed: ${errorMessage(error)}`);
    }
    runner.restoreSession(sessionId, (script) => parseWorkflowScript(script).meta.name);
    if (ctx.mode !== "tui") {
      return;
    }
    widget.attach(ctx);
    usageFooter.attach(ctx);
  }
  pi.on("session_shutdown", async (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    acknowledgeSaved(ctx);
    markSessionClosed(sessionId);
    editorContext = undefined;
    try {
      widget.dispose();
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] status widget disposal failed: ${errorMessage(error)}`);
    }
    try {
      usageFooter.dispose();
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] usage footer disposal failed: ${errorMessage(error)}`);
    }
    try {
      await runner.dispose();
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] child disposal failed: ${errorMessage(error)}`);
    }
  });
  return { runner, startPeer, openTask };
}
