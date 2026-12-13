import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { todoView } from "#todo-view";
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
  /** Identifiers of tasks changed by this operation, including tasks no longer in the snapshot. */
  changed?: string[];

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
      const before = store.snapshot();
      try {
        if (!readOnly) store.install(applyTodoMutation(before, params));
      } catch (error) {
        throw new Error(`Todo operation rejected: ${errorMessage(error)}`, {
          cause: error,
        });
      }

      const phases = store.snapshot();
      const previous = new Map(before.flatMap((phase) => phase.tasks.map((task) => [task.content, task] as const)));
      const changed: string[] = [];
      for (const task of phases.flatMap((phase) => phase.tasks)) {
        const old = previous.get(task.content);
        if (!old || task.status !== old.status || task.reason !== old.reason) changed.push(task.content);
        previous.delete(task.content);
      }
      const uiWarning = presentation.refresh(ctx, phases);
      const details: TodoToolDetails = {
        version: TODO_STATE_VERSION,
        op: operation,
        phases,
        changed: operation === "init" ? [] : [...changed, ...previous.keys()],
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

    ...toolView(pi, todoView),
  });
}
