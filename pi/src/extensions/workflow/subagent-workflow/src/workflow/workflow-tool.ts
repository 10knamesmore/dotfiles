import type { AgentToolResult, ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import type { ParentContext } from "../runner/child.ts";
import type { SubagentRunner } from "../runner/runner.ts";
import type { ThinkingLevel, WorkflowPhase } from "../types.ts";
import { sanitizeTerminalText, sanitizeTerminalTextChunks, UNTRUSTED_FIELD_MAX } from "../ui/sanitize.ts";
import { reportDiagnostic } from "../diagnostics.ts";
import { errorMessage, isRecord } from "../util.ts";
import { linesComponent } from "../ui/component.ts";
import type { LaunchPlan, WorkflowApprovalPolicy } from "./approval.ts";
import {
  completeWorkflowFailureInline,
  completeWorkflowInline,
  deliverWorkflowInBackground,
  launchWorkflow,
  type StartedWorkflow,
} from "./launch.ts";
import { normalizeArgs, readAbsoluteScript, type WorkflowRunResult } from "./workflow-runner.ts";
import { parseWorkflowScript } from "./parser.ts";

const WorkflowToolParameters = Type.Object(
  {
    script: Type.Optional(
      Type.String({
        description:
          "Inline workflow module source. Provide exactly one of script or scriptPath, including when resuming.",
      }),
    ),
    scriptPath: Type.Optional(
      Type.String({
        description:
          "Absolute path to a workflow module. Provide exactly one of script or scriptPath, including when resuming.",
      }),
    ),
    args: Type.Optional(
      Type.Unknown({
        description:
          "JSON-serializable deterministic input exposed as deep-frozen args. On resume, omit to reuse persisted args; an explicit value overrides them.",
      }),
    ),
    resumeWorkflowId: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "workflowId from this Peer session. Supply script or scriptPath again. Matching successful agent calls replay.",
      }),
    ),
  },
  { additionalProperties: false },
);

type WorkflowToolInput = Static<typeof WorkflowToolParameters>;

interface WorkflowToolServices {
  runner: SubagentRunner;
  approvalPolicy: WorkflowApprovalPolicy;
  observeRun?: (run: StartedWorkflow, ctx: ExtensionContext) => void;
}

const DESCRIPTION = `Only a Peer can launch a workflow. Read the workflow-authoring skill before calling workflow. Use deterministic JavaScript to coordinate one-shot Subagents when steps depend on earlier results or need phases, pipelines, bounded concurrency, or resume. For independent sessions, use session_spawn directly.

With a UI, workflow returns a workflowId and delivers completion to this Peer later. Do not poll. Use sessions with a sessionId for individual children. Stopping one child makes its agent() resolve to null. The user can stop the whole workflow in /agents. Closing the parent session stops the workflow. Headless calls return the outcome inline.`;

/**
 * UI-side launch receipt rendered for the workflow tool row.
 *
 * The run is always background, so the row describes the workflow that started;
 * its outcome arrives as a steered message and is inspectable in /agents.
 */
export interface WorkflowToolDetails {
  status: "running";
  workflowId: string;
  runDir: string;
  phases: WorkflowPhase[];
}

/** Compact tool-row summary; the model reads the result content, not this. */
export function workflowSummaryLines(details: WorkflowToolDetails): string[] {
  const safe = (value: string | number): string => sanitizeTerminalText(String(value));
  const lines = [`${safe(details.workflowId)} - ${safe(details.status)}`];
  // Persisted details are untrusted; keep the summary usable if phases are absent.
  const phases = Array.isArray(details.phases) ? details.phases : [];
  if (phases.length > 0) lines.push(`phases: ${phases.map((phase) => safe(phase.title)).join(", ")}`);
  lines.push(`run dir: ${safe(details.runDir)}`);
  return lines;
}

/**
 * A details payload is drawable only if it carries the identity the summary
 * needs. A call this tool rejected arrives as a truthy `{}`, which must fall
 * through to the result text rather than being treated as a run.
 */
export function isWorkflowDetails(value: unknown): value is WorkflowToolDetails {
  return isRecord(value) && typeof value.workflowId === "string" && typeof value.runDir === "string";
}

export function registerWorkflowTool(pi: ExtensionAPI, services: WorkflowToolServices): void {
  const { runner } = services;
  const tool: ToolDefinition<typeof WorkflowToolParameters, WorkflowToolDetails | undefined> = {
    name: "workflow",
    label: "Workflow",
    exposure: "model-only",
    description: DESCRIPTION,
    parameters: WorkflowToolParameters,
    async execute(
      _toolCallId,
      params,
      signal,
      onUpdate,
      ctx,
    ): Promise<AgentToolResult<WorkflowToolDetails | undefined>> {
      const { script } = resolveScriptSource(params);
      const parsed = parseWorkflowScript(script);
      // Undefined means "reuse persisted args" on resume. Converting it to
      // null here would make the documented recovery invocation hash-miss.
      const args = normalizeWorkflowToolArgs(params.args);
      const plan: LaunchPlan = { workflow: parsed, args };
      const parent: ParentContext = {
        ctx,
        thinkingLevel: pi.getThinkingLevel() as ThinkingLevel,
      };
      // Headless hosts (print/json mode) end the session when this turn ends,
      // which aborts the run - there is no later turn to steer a result into.
      // Only there does the call wait inline; only there is the turn's abort
      // signal bound, and only there do script log() lines stream to the tool
      // row (a background call has returned before any log can fire).
      const headless = !ctx.hasUI;
      const { started, execution } = await launchWorkflow(
        pi,
        runner,
        parent,
        {
          plan,
          resumeWorkflowId: params.resumeWorkflowId,
          ...(headless
            ? {
                signal,
                onLog: (message: string) =>
                  onUpdate?.({ content: [{ type: "text", text: message }], details: undefined }),
              }
            : {}),
        },
        { ctx, policy: services.approvalPolicy },
      );
      try {
        services.observeRun?.(started, ctx);
      } catch (error) {
        reportDiagnostic(`[subagent-workflow] workflow observer failed: ${sanitizeTerminalText(errorMessage(error))}`);
      }
      const sessionId = ctx.sessionManager.getSessionId();
      if (headless) {
        let result: WorkflowRunResult;
        try {
          result = await execution;
        } catch (error) {
          throw completeWorkflowFailureInline(runner, error, sessionId);
        }
        return {
          content: [{ type: "text", text: completeWorkflowInline(pi, runner, result, sessionId) }],
          details: undefined,
        };
      }
      // A background workflow outlives the turn: a later Esc must not abort
      // it - stop it from /agents instead.
      deliverWorkflowInBackground(pi, runner, execution, sessionId);
      const details: WorkflowToolDetails = {
        workflowId: started.runId,
        runDir: started.runDir,
        phases: started.phases,
        status: "running",
      };
      return { content: [{ type: "text", text: JSON.stringify(details) }], details };
    },
    renderResult(result, _options, theme) {
      const textParts = (result.content ?? []).filter((part) => part.type === "text").map((part) => part.text);
      const lines = isWorkflowDetails(result.details)
        ? workflowSummaryLines(result.details).map((line, index) => (index === 0 ? line : theme.fg("dim", line)))
        : textParts.length === 0
          ? []
          : sanitizeTerminalTextChunks(textParts, UNTRUSTED_FIELD_MAX, true).split("\n");
      return linesComponent((width) => lines.map((line) => truncateToWidth(line, width)), "workflow summary");
    },
  };
  pi.registerTool(tool);
}

export function normalizeWorkflowToolArgs(args: unknown): unknown {
  return args === undefined ? undefined : normalizeArgs(args);
}

export function resolveScriptSource(params: WorkflowToolInput): { script: string } {
  const hasScript = params.script !== undefined;
  const hasPath = params.scriptPath !== undefined;
  if (hasScript === hasPath)
    throw new Error("Provide exactly one of workflow script or scriptPath, including when using resumeWorkflowId");
  if (hasPath) return { script: readAbsoluteScript(params.scriptPath!) };
  return { script: params.script! };
}
