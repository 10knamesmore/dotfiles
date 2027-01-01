/**
 * Shared workflow launch path: approve, start, record the transcript marker,
 * and (in background mode) deliver completion by steering the parent turn.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createDeliveryBody, type DeliveryRunResult } from "../delivery-message.ts";
import type { ParentContext } from "../runner/child.ts";
import type { SubagentRunner } from "../runner/runner.ts";
import { activityFoldFromSnapshot, type RunActivityFold } from "../store/activity-fold.ts";
import { queueAcknowledgedDelivery, writeDeliveryMarker, type RunDeliveryIdentity } from "../store/delivery-marker.ts";
import { readRunSnapshot } from "../store/run-snapshot.ts";
import type { WorkflowPhase } from "../types.ts";
import { buildDeliveryEnvelope } from "../ui/delivery-envelope.ts";
import { chunkDeliveryText, formatFailureText, safeDeliveryValue, stringifyDeliveryJson } from "../ui/delivery-safe.ts";
import { appendEntrySafely } from "../ui/entry-markers.ts";
import { reportDiagnostic } from "../diagnostics.ts";
import { errorMessage, isRecord } from "../util.ts";
import { readPersonalConfig, resolveTierModel, type ModelTiers } from "@dotfiles/pi-config";
import { approveLaunch, type ApprovalContext, type LaunchPlan, type WorkflowApprovalPolicy } from "./approval.ts";
import {
  readWorkflowResumeArgs,
  startParsedWorkflow,
  WorkflowRunError,
  type WorkflowRunResult,
} from "./workflow-runner.ts";

interface WorkflowLaunchInput {
  plan: LaunchPlan;
  resumeWorkflowId?: string;
  signal?: AbortSignal;
  onLog?: (message: string) => void;
}

interface WorkflowApproval {
  ctx: ApprovalContext;
  policy: WorkflowApprovalPolicy;
}

export interface StartedWorkflow {
  runId: string;
  runDir: string;
  name: string;
  phases: WorkflowPhase[];
}

interface LaunchedWorkflow {
  started: StartedWorkflow;
  execution: Promise<WorkflowRunResult>;
}

/**
 * Approve (throws on deny), start the run, and append the run-started marker.
 * Delivery and live observation are the caller's choice after this resolves.
 */
export async function launchWorkflow(
  pi: ExtensionAPI,
  runner: SubagentRunner,
  parent: ParentContext,
  input: WorkflowLaunchInput,
  approval: WorkflowApproval,
): Promise<LaunchedWorkflow> {
  const approvedPlan = await approveLaunch(input.plan, approval.ctx, approval.policy, () => {
    if (input.plan.args !== undefined) {
      return input.plan.args;
    }
    return input.resumeWorkflowId
      ? readWorkflowResumeArgs(parent.ctx.sessionManager.getSessionId(), input.resumeWorkflowId)
      : null;
  });
  const { workflow, args } = approvedPlan;
  const modelTiers = readPersonalConfig()["model-tier"];
  const modelError = validateLiteralModels(workflow.literalModels, modelTiers, parent.ctx.modelRegistry);
  if (modelError) {
    const recovery = input.resumeWorkflowId
      ? " If the original model is unavailable, start a new workflow without resumeWorkflowId after fixing the binding."
      : "";
    throw new Error(modelError + recovery);
  }
  const launch = startParsedWorkflow(runner, { workflow, args, resumeWorkflowId: input.resumeWorkflowId }, parent, {
    modelTiers,
    onLog: input.onLog,
    signal: input.signal,
  });
  const phases: WorkflowPhase[] = (workflow.meta.phases ?? []).map((phase) => ({ ...phase }));
  const started: StartedWorkflow = {
    runId: launch.runId,
    runDir: launch.runDir,
    name: workflow.meta.name,
    phases,
  };
  appendEntrySafely(
    pi,
    "subagent-workflow:run-started",
    workflowStartedMarker(started, approval.ctx.mode === "tui" && approval.policy === "auto"),
  );
  return { started, execution: launch.execution };
}

export function workflowStartedMarker(started: StartedWorkflow, autoApproved: boolean): Record<string, unknown> {
  return {
    runId: started.runId,
    runDir: started.runDir,
    phases: started.phases,
    ...(autoApproved ? { approval: "auto" } : {}),
  };
}

/** Wire background delivery and wait for the host's consumed-message acknowledgement. */
export function deliverWorkflowInBackground(
  pi: ExtensionAPI,
  runner: SubagentRunner,
  execution: Promise<WorkflowRunResult>,
  sessionId: string,
): void {
  const startedAt = performance.now();
  function snapshot(run: DeliveryRunResult): DeliveryRunResult {
    const durationMs = performance.now() - startedAt;
    const summary = runner.sessionRuns().find((row) => row.runId === run.runId);
    if (!summary || summary.corrupt) {
      return { ...run, durationMs };
    }
    const { label, completed, total, usage } = summary;
    return { ...run, label, durationMs, usage, children: total ? { completed, total } : undefined };
  }
  void execution
    .then(
      (result) => {
        recordWorkflowCompleted(pi, result, { backgroundDelivery: true });
        const message = formatWorkflowDelivery(runner, result);
        queueAcknowledgedDelivery(pi, {
          sessionId,
          message,
          runs: [snapshot(workflowDeliveryResult(runner, result))],
          targets: [{ runDir: result.runDir, identity: workflowDeliveryIdentity(result.generation) }],
        });
      },
      (error) => {
        const message = formatWorkflowFailure(runner, error);
        queueAcknowledgedDelivery(pi, {
          sessionId,
          message,
          runs: [snapshot(workflowFailureResult(runner, error))],
          targets:
            error instanceof WorkflowRunError && error.generation !== undefined
              ? [{ runDir: error.runDir, identity: workflowDeliveryIdentity(error.generation) }]
              : [],
        });
      },
    )
    .catch((error) => {
      reportDiagnostic(`[subagent-workflow] workflow delivery failed: ${safeDeliveryValue(errorMessage(error))}`);
    });
}

function workflowRecovery(outcome: WorkflowRunResult | WorkflowRunError): string[] {
  const suggestResume =
    outcome instanceof WorkflowRunError ? outcome.reason === "failed" : outcome.failedChildren.length > 0;
  if (!suggestResume) {
    return [];
  }
  const workflowId = safeDeliveryValue(outcome.runId);
  const runDir = safeDeliveryValue(outcome.runDir);
  return [
    `workflow({ scriptPath: ${stringifyDeliveryJson(`${runDir}/script.js`)}, resumeWorkflowId: ${stringifyDeliveryJson(workflowId)} })`,
  ];
}

function workflowDeliveryArtifacts(runDir: string, hasResult: boolean): NonNullable<DeliveryRunResult["artifacts"]> {
  return [
    { label: "Run artifacts", path: runDir },
    { label: "Workflow script", path: join(runDir, "script.js") },
    { label: "Run record", path: join(runDir, "run.json") },
    { label: "Full activity and child results", path: join(runDir, "events.jsonl") },
    ...(hasResult ? [{ label: "Full workflow result", path: join(runDir, "result.json") }] : []),
  ].filter((artifact) => existsSync(artifact.path));
}

function workflowDeliveryActivity(runner: SubagentRunner, runId: string): DeliveryRunResult["activity"] {
  const fold = runner.runActivityFold(runId);
  if (!fold) {
    return undefined;
  }
  const tools: Record<string, number> = {};
  for (const child of fold.children.values()) {
    for (const [tool, count] of Object.entries(child.tools)) {
      tools[tool] = (tools[tool] ?? 0) + count;
    }
  }
  return { tools, complete: fold.complete };
}

function workflowDeliveryResult(runner: SubagentRunner, result: WorkflowRunResult): DeliveryRunResult {
  return {
    kind: "workflow",
    runId: result.runId,
    label: result.meta.name,
    status: result.failedChildren.length > 0 ? "completed-with-failures" : "completed",
    ...(result.result === undefined
      ? {}
      : { body: createDeliveryBody(result.result, typeof result.result === "string" ? "markdown" : "json") }),
    failures: formatGroupedFailures(result.failedChildren),
    recovery: workflowRecovery(result),
    warnings: result.persistenceWarning ? [result.persistenceWarning] : [],
    activity: workflowDeliveryActivity(runner, result.runId),
    artifacts: workflowDeliveryArtifacts(result.runDir, result.result !== undefined),
  };
}

function workflowFailureResult(runner: SubagentRunner, error: unknown): DeliveryRunResult {
  if (!(error instanceof WorkflowRunError)) {
    return {
      kind: "workflow",
      label: "workflow",
      status: "failed",
      failures: [formatFailureText(errorMessage(error))],
    };
  }
  const aborted = error.status === "aborted";
  return {
    kind: "workflow",
    runId: error.runId,
    label: "workflow",
    status: error.status,
    failures: [formatFailureText(error.message), ...formatGroupedFailures(error.failedChildren)],
    recovery: workflowRecovery(error),
    warnings: [
      ...(aborted ? ["The workflow was intentionally stopped. Do not resume it unless the user explicitly asks."] : []),
      ...(error.persistenceWarning ? [error.persistenceWarning] : []),
    ],
    activity: workflowDeliveryActivity(runner, error.runId),
    artifacts: workflowDeliveryArtifacts(error.runDir, false),
  };
}

function workflowFailureSections(error: WorkflowRunError): string[] {
  const failures = formatGroupedFailures(error.failedChildren);
  if (error.status !== "aborted" && error.failedChildren.length > 0) {
    failures.push("Note: a failed agent() call resolves to null in the script; guard results before dereferencing.");
  }
  return error.status === "aborted" ? failures : [`Error: ${formatFailureText(error.message)}`, ...failures];
}

export function formatWorkflowFailure(runner: SubagentRunner, error: unknown): string {
  const message = formatFailureText(errorMessage(error));
  if (!(error instanceof WorkflowRunError)) {
    return buildDeliveryEnvelope({
      header: ["Workflow", "Status: failed"],
      failures: [`Error: ${message}`],
    });
  }
  const runId = safeDeliveryValue(error.runId);
  const runDir = safeDeliveryValue(error.runDir);
  const aborted = error.status === "aborted";
  // The child errors are usually the actionable part: a script-level TypeError
  // like "cannot read properties of null" is the SYMPTOM of an agent() call
  // failing and resolving to null.
  const failures = workflowFailureSections(error);
  const activity = formatWorkflowActivity(runner, error.runId, error.runDir);
  return buildDeliveryEnvelope({
    header: [
      `workflowId: ${runId}`,
      `Run directory: ${runDir}`,
      `Status: ${error.status}`,
      ...(aborted ? ["The workflow was intentionally stopped. Do not resume it unless the user explicitly asks."] : []),
    ],
    failures,
    recovery: workflowRecovery(error).map((command) => `Recovery: ${command}`),
    warnings: error.persistenceWarning ? [`Warning: ${safeDeliveryValue(error.persistenceWarning)}`] : [],
    artifacts: [`Run artifacts: ${runDir}`, ...(activity.artifact ? [activity.artifact] : [])],
    toolActivity: activity.text,
  });
}

/**
 * Inline (headless) completion: record, deliver the same envelope background
 * mode would have steered, and fence redelivery. Headless hosts end the
 * session when the turn ends, so this is the only path a result can take
 * there.
 */
export function completeWorkflowInline(
  pi: ExtensionAPI,
  runner: SubagentRunner,
  result: WorkflowRunResult,
  sessionId: string,
): string {
  recordWorkflowCompleted(pi, result);
  const message = formatWorkflowDelivery(runner, result);
  if (!writeDeliveryMarker(result.runDir, sessionId, workflowDeliveryIdentity(result.generation))) {
    throw new Error(`Workflow run ${result.runId} changed generation before inline delivery could be recorded`);
  }
  return message;
}

/** Inline (headless) failure: format the failure envelope and fence redelivery. */
export function completeWorkflowFailureInline(runner: SubagentRunner, error: unknown, sessionId: string): Error {
  const message = formatWorkflowFailure(runner, error);
  if (
    error instanceof WorkflowRunError &&
    error.generation !== undefined &&
    !writeDeliveryMarker(error.runDir, sessionId, workflowDeliveryIdentity(error.generation))
  ) {
    return new Error(`Workflow run ${error.runId} changed generation before inline failure delivery could be recorded`);
  }
  return new Error(message);
}

function recordWorkflowCompleted(
  pi: ExtensionAPI,
  result: WorkflowRunResult,
  { backgroundDelivery = false }: { backgroundDelivery?: boolean } = {},
): void {
  appendEntrySafely(pi, "subagent-workflow:run-completed", {
    runId: result.runId,
    runDir: result.runDir,
    generation: result.generation,
    backgroundDelivery,
    failedChildCount: result.failedChildren.length,
    phases: result.meta.phases ?? [],
  });
}

function workflowDeliveryIdentity(generation: number | undefined): RunDeliveryIdentity {
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1) {
    throw new Error("Workflow completion has no valid delivery generation");
  }
  return { generation };
}

function validateLiteralModels(
  models: readonly string[],
  tiers: Readonly<ModelTiers>,
  registry: ParentContext["ctx"]["modelRegistry"],
): string | undefined {
  const problems = [
    ...new Set(
      models.flatMap((value) => {
        try {
          resolveTierModel(value, tiers, registry);
          return [];
        } catch (error) {
          return [errorMessage(error)];
        }
      }),
    ),
  ];
  if (problems.length === 0) {
    return undefined;
  }
  return `Workflow was not launched; fix the script's model values first. ${problems.join(" ")}`;
}

/** Group identical child failures so 13 copies of one bad model read as one line. */
export function groupFailedChildren(
  failedChildren: WorkflowRunResult["failedChildren"],
): Array<{ count: number; error: string; labels: string[] }> {
  const groups = new Map<string, { count: number; error: string; labels: string[] }>();
  for (const child of failedChildren) {
    const error = child.error ?? "Unknown error";
    const group = groups.get(error) ?? { count: 0, error, labels: [] };
    group.count += 1;
    if (group.labels.length < 3) {
      group.labels.push(child.resolved.label);
    }
    groups.set(error, group);
  }
  return [...groups.values()];
}

function formatGroupedFailures(failedChildren: WorkflowRunResult["failedChildren"]): string[] {
  return groupFailedChildren(failedChildren).map((group) => {
    const labels = `${group.labels.map(safeDeliveryValue).join(", ")}${group.count > group.labels.length ? ", ..." : ""}`;
    return `${group.count} failed child${group.count === 1 ? "" : "ren"} (${labels}): ${formatFailureText(group.error)}`;
  });
}

const TOOL_ACTIVITY_GROUP_CAP = 64;
const TOOL_ACTIVITY_EXAMPLE_CAP = 5;
const TOOL_ACTIVITY_LABEL_MAX = 60;
/** Byte budget for the activity block inside the 16 KB background delivery. */
const TOOL_ACTIVITY_TEXT_BUDGET = 4_000;

export interface ChildToolActivityExample {
  /** The Subagent's Session ID. */
  id: string;
  /** The authored label: readable but neither unique nor stable. */
  label: string;
}

export interface ChildToolActivityGroup {
  /** Children sharing exactly this tool profile. */
  count: number;
  /** Up to five member identities; for small runs this is full per-child identity. */
  examples: ChildToolActivityExample[];
  /** Per-child tool-call counts shared by every member of the group. */
  tools: Record<string, number>;
}

export interface ChildToolActivitySummary {
  groups: ChildToolActivityGroup[];
  totalChildren: number;
  /** Children not represented in groups (distinct-profile overflow only). */
  omittedChildren: number;
  /** Tool calls made by children not represented in groups. */
  omittedToolCalls: number;
  /** False when the run records could not be fully read; counts may be missing data. */
  complete: boolean;
}

/**
 * Per-child tool-call counts folded from the run's persisted activity events
 * and grouped by identical tool profile, so the orchestrator can verify what
 * children actually ran instead of trusting their prose. Large fan-outs are
 * usually homogeneous, so grouping keeps the summary complete at any scale
 * while making anomalies stand out: a "research" child that called no tools
 * answered from model memory and surfaces as its own group. Verification
 * data must never lie by omission - overflow beyond the group cap is
 * counted, unreadable records mark the summary incomplete, and a read
 * failure yields an incomplete empty summary rather than an ambiguous empty
 * list. Delivery itself must never fail on this aid.
 */
export function summarizeChildToolActivity(runDir: string): ChildToolActivitySummary {
  try {
    return summarizeActivityFold(activityFoldFromSnapshot(readRunSnapshot(runDir)));
  } catch {
    return { groups: [], totalChildren: 0, omittedChildren: 0, omittedToolCalls: 0, complete: false };
  }
}

function groupToolCalls(group: ChildToolActivityGroup): number {
  return group.count * Object.values(group.tools).reduce((sum, count) => sum + count, 0);
}

export function summarizeActivityFold(fold: RunActivityFold): ChildToolActivitySummary {
  const groups = new Map<string, ChildToolActivityGroup>();
  for (const [id, child] of fold.children) {
    const label = safeDeliveryValue(child.label).slice(0, TOOL_ACTIVITY_LABEL_MAX);
    const key = JSON.stringify(
      Object.entries(child.tools).sort(([left], [right]) => {
        if (left < right) {
          return -1;
        }
        if (left > right) {
          return 1;
        }
        return 0;
      }),
    );
    const group = groups.get(key) ?? { count: 0, examples: [], tools: child.tools };
    group.count += 1;
    // The id is the identity: labels are author-chosen and freely collide,
    // so an anomalous child must be nameable by its unique persisted id.
    if (group.examples.length < TOOL_ACTIVITY_EXAMPLE_CAP) {
      group.examples.push({ id, label });
    }
    groups.set(key, group);
  }
  const ordered = [...groups.values()].sort((left, right) => right.count - left.count);
  const kept = ordered.slice(0, TOOL_ACTIVITY_GROUP_CAP);
  const omittedGroups = ordered.slice(TOOL_ACTIVITY_GROUP_CAP);
  const omittedChildren = omittedGroups.reduce((sum, group) => sum + group.count, 0);
  const omittedToolCalls = omittedGroups.reduce((sum, group) => sum + groupToolCalls(group), 0);
  return {
    groups: kept,
    totalChildren: fold.children.size,
    omittedChildren,
    omittedToolCalls,
    complete: fold.complete,
  };
}

/**
 * One physical line per bounded activity chunk. Omitted groups are counted at
 * group boundaries, and the final line always points to the durable event log.
 */
export function formatToolActivity(
  summary: ChildToolActivitySummary,
  budget = TOOL_ACTIVITY_TEXT_BUDGET,
  eventsPath = "events.jsonl in the run directory",
): string {
  if (summary.groups.length === 0 && summary.omittedChildren === 0) {
    return summary.complete ? "" : "\nTool activity: unavailable (run records could not be fully read)";
  }
  const incomplete = summary.complete ? "" : " [incomplete: some run records were unreadable]";
  const header = `Tool activity${incomplete}:`;
  const entries = summary.groups.map((group) => {
    const members = `${group.examples.map((example) => `${example.label} [${example.id}]`).join(", ")}${group.count > group.examples.length ? ", ..." : ""}`;
    const tools =
      Object.entries(group.tools)
        .map(([tool, count]) => `${tool} x${count}`)
        .join(", ") || "no tool calls";
    const text = group.count === 1 ? `${members}: ${tools}` : `${group.count} children (${members}): ${tools} each`;
    return { group, lines: chunkDeliveryText(text).split("\n") };
  });
  const limit = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : Number.POSITIVE_INFINITY;
  const shown: typeof entries = [];
  for (const entry of entries) {
    const candidate = [header, ...shown.flatMap((item) => item.lines), ...entry.lines].join("\n");
    if (candidate.length + 1 > limit) {
      break;
    }
    shown.push(entry);
  }

  const omittedEntries = entries.slice(shown.length);
  let omittedToolCalls =
    summary.omittedToolCalls + omittedEntries.reduce((sum, entry) => sum + groupToolCalls(entry.group), 0);
  let omittedChildren = summary.omittedChildren + omittedEntries.reduce((sum, entry) => sum + entry.group.count, 0);
  const marker = () =>
    `[+${omittedToolCalls} more tool calls across ${omittedChildren} more children; full activity in ${eventsPath}]`;
  while (
    omittedChildren > 0 &&
    shown.length > 0 &&
    [header, ...shown.flatMap((item) => item.lines), marker()].join("\n").length + 1 > limit
  ) {
    const removed = shown.pop()!;
    omittedToolCalls += groupToolCalls(removed.group);
    omittedChildren += removed.group.count;
  }
  const lines = [header, ...shown.flatMap((item) => item.lines), ...(omittedChildren > 0 ? [marker()] : [])];
  return `\n${lines.join("\n")}`;
}

export function formatWorkflowDelivery(runner: SubagentRunner, result: WorkflowRunResult): string {
  return formatWorkflowEnvelope(runner, result);
}

function workflowActivitySummary(runner: SubagentRunner, runId: string, runDir: string): ChildToolActivitySummary {
  const incremental = runner.runActivityFold(runId);
  return incremental ? summarizeActivityFold(incremental) : summarizeChildToolActivity(runDir);
}

function formatWorkflowActivity(
  runner: SubagentRunner,
  runId: string,
  runDir: string,
): { text: string; artifact?: string } {
  const eventsPath = `${safeDeliveryValue(runDir)}/events.jsonl`;
  const text = formatToolActivity(
    workflowActivitySummary(runner, runId, runDir),
    TOOL_ACTIVITY_TEXT_BUDGET,
    eventsPath,
  );
  return {
    text,
    ...(text.includes(`full activity in ${eventsPath}`) ? { artifact: `Activity log: ${eventsPath}` } : {}),
  };
}

function workflowStatus(result: WorkflowRunResult): string {
  const failedCount = result.failedChildren.length;
  return failedCount === 0
    ? "completed"
    : `completed with ${failedCount} failed child${failedCount === 1 ? "" : "ren"}`;
}

type ResumeChildStatus = "completed" | "failed";

function terminalChildEvent(value: unknown): { id: string; status: ResumeChildStatus } | undefined {
  if (!isRecord(value) || typeof value.id !== "string") {
    return undefined;
  }
  let status: unknown;
  if (value.type === "status") {
    status = value.status;
  } else if (value.type === "result" && isRecord(value.result)) {
    status = value.result.status;
  }
  if (status === "completed" || status === "failed") {
    return { id: value.id, status };
  }
  return undefined;
}

function resumeChildLabels(record: unknown): Map<string, string> {
  const labels = new Map<string, string>();
  if (!isRecord(record) || !Array.isArray(record.children)) {
    return labels;
  }
  for (const value of record.children) {
    if (!isRecord(value) || typeof value.id !== "string") {
      continue;
    }
    const resolved = isRecord(value.resolved) ? value.resolved : undefined;
    const spec = isRecord(value.spec) ? value.spec : undefined;
    let label: string;
    if (typeof resolved?.label === "string") {
      label = resolved.label;
    } else if (typeof spec?.label === "string") {
      label = spec.label;
    } else {
      label = value.id;
    }
    labels.set(value.id, label);
  }
  return labels;
}

function formatResumeSummary(result: WorkflowRunResult): string[] {
  if (result.generation === undefined || result.generation < 2) {
    return [];
  }
  const prefix = [`Workflow resumed (generation ${result.generation})`, "Resume outcome:"];
  try {
    const snapshot = readRunSnapshot(result.runDir);
    let currentStart = -1;
    let currentEnd = snapshot.events.length;
    for (let index = 0; index < snapshot.events.length; index += 1) {
      const value = snapshot.events[index];
      if (!isRecord(value) || value.type !== "workflow_started") {
        continue;
      }
      if (currentStart >= 0) {
        currentEnd = index;
        break;
      }
      if (value.generation === result.generation) {
        currentStart = index;
      }
    }
    if (currentStart < 0) {
      return [...prefix, `Unavailable; inspect ${safeDeliveryValue(result.runDir)}/events.jsonl`];
    }

    const current = new Map<string, ResumeChildStatus>();
    for (const value of snapshot.events.slice(currentStart + 1, currentEnd)) {
      const terminal = terminalChildEvent(value);
      if (terminal) {
        current.set(terminal.id, terminal.status);
      }
    }

    const labels = resumeChildLabels(snapshot.record);
    const outcomes = [...current.entries()]
      .map(([id, status]) => ({ id, label: labels.get(id) ?? id, status }))
      .sort((left, right) => left.id.localeCompare(right.id));
    if (outcomes.length === 0) {
      return [...prefix, "No child reached a terminal status in this resume."];
    }
    return [
      ...prefix,
      ...outcomes.map(
        (child) => `Child ${safeDeliveryValue(child.id)} (${safeDeliveryValue(child.label)}): ${child.status}`,
      ),
    ];
  } catch {
    return [...prefix, `Unavailable; inspect ${safeDeliveryValue(result.runDir)}/events.jsonl`];
  }
}

function formatWorkflowEnvelope(runner: SubagentRunner, result: WorkflowRunResult): string {
  const runId = safeDeliveryValue(result.runId);
  const runDir = safeDeliveryValue(result.runDir);
  const resultJson = chunkDeliveryText(stringifyDeliveryJson({ type: "workflow_result", result: result.result }));
  const artifact = result.result === undefined ? runDir : `${runDir}/result.json`;
  const status = workflowStatus(result);
  const resumeSummary = formatResumeSummary(result);
  const activity = formatWorkflowActivity(runner, result.runId, result.runDir);
  return buildDeliveryEnvelope({
    header: [
      `workflowId: ${runId}`,
      `Run directory: ${runDir}`,
      `Status: ${status}`,
      `Phases: ${stringifyDeliveryJson(result.meta.phases ?? [])}`,
      ...resumeSummary,
      ...(resumeSummary.length === 0 ? [] : [`Result artifact: ${artifact}`]),
    ],
    failures: formatGroupedFailures(result.failedChildren),
    recovery: workflowRecovery(result).map((command) => `Recovery: ${command}`),
    warnings: result.persistenceWarning ? [`Warning: ${safeDeliveryValue(result.persistenceWarning)}`] : [],
    artifacts: [
      ...(resumeSummary.length === 0 ? [`Result artifact: ${artifact}`] : []),
      ...(activity.artifact ? [activity.artifact] : []),
    ],
    toolActivity: activity.text,
    resultPreview: resultJson,
    truncationMarker: `[truncated - full result persisted at ${artifact}]`,
  });
}
