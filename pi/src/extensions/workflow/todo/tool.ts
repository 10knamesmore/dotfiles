import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { todoCall, todoResult } from "#todo-view";
import { sanitizeTodoDisplayLine } from "./display.js";
import { applyTodoMutation } from "./mutation.js";
import { type TodoPhase } from "./model.js";
import { TodoPresentation } from "./presentation.js";
import { TodoParameters, type TodoOperation } from "./schema.js";
import { TodoSessionStore, TODO_STATE_VERSION } from "./session-store.js";
import { formatTodoSummary } from "./summary.js";

/** Details persisted on every successful todo tool result. */
export interface TodoToolDetails {
  /** Snapshot format version used during branch reconstruction. */
  version: typeof TODO_STATE_VERSION;

  /** Operation that produced this result. */
  op: TodoOperation;

  /** Complete canonical state after the operation. */
  phases: TodoPhase[];

  /** Non-fatal presentation failure after a successful state change. */
  uiWarning?: string;
}

function errorMessage(error: unknown): string {
  return sanitizeTodoDisplayLine(error instanceof Error ? error.message : String(error));
}

/** Register the parent-owned model-facing todo tool. */
export function registerTodoTool(pi: ExtensionAPI, store: TodoSessionStore, presentation: TodoPresentation): void {
  pi.registerTool<typeof TodoParameters, TodoToolDetails>({
    name: "todo",
    label: "Todo",
    description:
      "Apply one atomic operation to the parent session's phased todo list. init replaces the list; start selects one task; done and drop target a task, phase, or all tasks; rm removes one task, clears one phase, or clears all tasks; block and unblock require one task or phase; append adds tasks to a phase; view is read-only. Task content and phase names are stable exact identifiers. After each mutation, the first pending task becomes active when no task is active. Use view if an identifier is unknown.",
    promptSnippet: "Track multi-step work to help user and you to keep in pace",
    promptGuidelines: [
      "Use todo for multi-step work and keep every introduced task and phase string stable for later operations. make sure update todos once a task was done to help user keep in pace",
      "After a successful todo mutation, continue the real work in the same turn instead of spending a turn only updating progress.",
    ],
    parameters: TodoParameters,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (signal?.aborted) throw new Error("Todo operation was cancelled.");
      const operation = params.op as TodoOperation;
      const readOnly = operation === "view";
      try {
        if (!readOnly) store.install(applyTodoMutation(store.snapshot(), params));
      } catch (error) {
        throw new Error(`Todo operation rejected: ${errorMessage(error)}`, {
          cause: error,
        });
      }

      const phases = store.snapshot();
      const uiWarning = presentation.refresh(ctx, phases);
      const details: TodoToolDetails = {
        version: TODO_STATE_VERSION,
        op: operation,
        phases,
      };
      if (uiWarning !== undefined) details.uiWarning = uiWarning;
      const summary = formatTodoSummary(phases, readOnly);
      return {
        content: [
          {
            type: "text",
            text: uiWarning === undefined ? summary : `${summary}\n${uiWarning}`,
          },
        ],
        details,
      };
    },

    renderCall(args, theme, context) {
      return todoCall(args, theme, context.toolCallId);
    },

    renderResult(result, { expanded }, theme, context) {
      const first = result.content[0];
      return todoResult(result.details, first?.type === "text" ? first.text : "", expanded, theme, context.toolCallId);
    },
  });
}
