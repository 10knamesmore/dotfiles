import type { AgentToolResult, ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { divider, nameTint, preview, resultText, toolView } from "@dotfiles/pi-ui/tool-view";
import { Type, type Static } from "typebox";
import type { ParentContext } from "../runner/child.ts";
import type { SubagentRunner } from "../runner/runner.ts";
import type { ThinkingLevel, WorkflowPhase } from "../types.ts";
import { sanitizeTerminalText } from "../ui/sanitize.ts";
import { reportDiagnostic } from "../diagnostics.ts";
import { errorMessage } from "../util.ts";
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

/** The launch receipt stays fixed. Completion arrives separately and is inspectable in /agents. */
export interface WorkflowToolDetails {
  status: "running";
  name: string;
  workflowId: string;
  runDir: string;
  phases: WorkflowPhase[];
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
      const receipt = {
        workflowId: started.runId,
        runDir: started.runDir,
        phases: started.phases,
        status: "running" as const,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(receipt) }],
        details: { ...receipt, name: started.name },
      };
    },
    ...toolView<WorkflowToolInput, WorkflowToolDetails | undefined>(pi, (ctx) => {
      const { args, result, theme, expanded, scope, cwd, isError, isPartial } = ctx;
      const receipt = result?.details;
      const started =
        !isPartial && !isError && typeof receipt?.workflowId === "string" && typeof receipt.runDir === "string";
      const path = typeof args.scriptPath === "string" ? sanitizeTerminalText(args.scriptPath) : "";
      const file = path ? FileLink({ scope, location: { cwd, path }, children: path }) : undefined;
      const script = typeof args.script === "string" ? args.script : "";
      const name = started && typeof receipt.name === "string" && sanitizeTerminalText(receipt.name);
      const phases = started && Array.isArray(receipt.phases) ? receipt.phases : [];
      const steps = phases.map((phase) => {
        const title = sanitizeTerminalText(phase?.title ?? "");
        return expanded && phase?.detail
          ? `${title}: ${sanitizeTerminalText(phase.detail, phase.detail.length, true)}`
          : title;
      });
      const raw = started ? "" : resultText(result);
      const text = started ? steps.join(" → ") : sanitizeTerminalText(raw, raw.length, true);
      const output = Text({ children: theme.fg(isError ? "error" : "text", text) });
      const excerpt = preview(output, 2);
      return {
        name: "Workflow",
        expandable: started || !!script || excerpt.clipped,
        nameStyle: nameTint(theme, "customMessageLabel"),
        subject: name || file || (started ? sanitizeTerminalText(receipt.workflowId) : undefined),
        status: started ? theme.fg("muted", args.resumeWorkflowId ? "Resumed" : "Started") : undefined,
        body: Stack({
          children: [
            !!text && (expanded ? output : excerpt),
            expanded &&
              started &&
              Text({
                children: theme.fg(
                  "dim",
                  `Workflow  ${sanitizeTerminalText(receipt.workflowId)}\nRun directory  ${sanitizeTerminalText(receipt.runDir)}`,
                ),
              }),
            expanded && !!name && file && Row({ children: [Text({ children: theme.fg("dim", "Script  ") }), file] }),
            expanded && !!script && divider(theme, theme.fg("dim", "Submitted script")),
            expanded &&
              !!script &&
              Source({
                text: sanitizeTerminalText(script, script.length, true),
                language: "javascript",
                sourceId: `${ctx.toolCallId}:script`,
                theme,
              }),
          ],
        }),
        copies: [
          ...(started ? [{ label: "id", text: receipt.workflowId }] : []),
          ...(script ? [{ label: "script", text: script }] : []),
        ],
      };
    }),
  };
  pi.registerTool(tool);
}

export function normalizeWorkflowToolArgs(args: unknown): unknown {
  return args === undefined ? undefined : normalizeArgs(args);
}

export function resolveScriptSource(params: WorkflowToolInput): { script: string } {
  const hasScript = params.script !== undefined;
  const hasPath = params.scriptPath !== undefined;
  if (hasScript === hasPath) {
    throw new Error("Provide exactly one of workflow script or scriptPath, including when using resumeWorkflowId");
  }
  if (hasPath) {
    return { script: readAbsoluteScript(params.scriptPath!) };
  }
  return { script: params.script! };
}
