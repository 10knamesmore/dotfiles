import type { Component } from "@earendil-works/pi-tui";
import { Stack, Text } from "@dotfiles/pi-ui/components";
import { divider, nameTint, resultText, type ToolViewContext } from "@dotfiles/pi-ui/tool-view";
import { sanitizeTodoDisplayLine, sanitizeTodoDisplayText } from "./display.ts";
import { isClosedTodo, parseTodoPhases } from "./model.ts";
import type { TodoParams } from "./schema.ts";

const markers = { in_progress: "→", completed: "✓", abandoned: "−", blocked: "!", pending: "○" };
const colors = {
  in_progress: "accent",
  completed: "success",
  abandoned: "dim",
  blocked: "warning",
  pending: "dim",
} as const;
type Snapshot = { phases: unknown; uiWarning?: string; changed?: string[] };

export function todoView(ctx: ToolViewContext<TodoParams, Snapshot>) {
  const { args, result, expanded, theme, toolCallId: id } = ctx;
  const details = result?.details;
  const phases = parseTodoPhases(details?.phases);
  const op = typeof args.op === "string" ? sanitizeTodoDisplayLine(args.op) : "";
  const title = op.charAt(0).toUpperCase() + op.slice(1);
  const header = { name: "Todo", nameStyle: nameTint(theme, "syntaxString"), subject: title };
  const fallback = resultText(result);
  if (!phases) {
    return {
      ...header,
      body: fallback ? <Text sourceId={id}>{sanitizeTodoDisplayText(fallback)}</Text> : undefined,
    };
  }
  const tasks = phases.flatMap((phase) => phase.tasks);
  const progress = `${tasks.filter(isClosedTodo).length}/${tasks.length}`;
  const changed = new Set(details?.changed ?? [args.task, ...(args.items ?? [])]);
  const lines: Component[] = [];
  if (expanded) {
    lines.push(divider(theme, `Snapshot · ${progress}`));
  } else if (op === "rm") {
    const target = args.task ?? args.phase ?? "All tasks";
    lines.push(
      <Text sourceId={`${id}:removed`} prefix={theme.fg("dim", "− ")}>
        {sanitizeTodoDisplayLine(target)}
      </Text>,
    );
  }
  let line = 0;
  for (const phase of phases) {
    line++;
    if (expanded) {
      const closed = phase.tasks.filter(isClosedTodo).length;
      lines.push(
        <Text sourceId={id} sourceLine={line} suffix={theme.fg("dim", ` · ${closed}/${phase.tasks.length}`)}>
          {phase.name}
        </Text>,
      );
    }
    for (const task of phase.tasks) {
      line++;
      if (!expanded && task.status !== "in_progress" && !changed.has(task.content)) {
        continue;
      }
      const prefix = theme.fg(colors[task.status], `${markers[task.status]} `);
      const reason = task.reason ? ` — ${task.reason}` : "";
      lines.push(
        <Text sourceId={id} sourceLine={line} prefix={prefix}>
          {task.content + reason}
        </Text>,
      );
    }
  }
  if (details?.uiWarning) {
    lines.push(
      <Text sourceId={id} sourceLine={line + 1}>
        {theme.fg("warning", sanitizeTodoDisplayLine(details.uiWarning))}
      </Text>,
    );
  }
  const text = tasks.map((task) => task.content + (task.reason ? ` — ${task.reason}` : "")).join("\n");
  return {
    ...header,
    expandable: true,
    status: theme.fg("muted", op === "init" ? `${tasks.length} task${tasks.length === 1 ? "" : "s"}` : progress),
    body: <Stack>{lines}</Stack>,
    copies: text ? [{ label: "tasks", text }] : [],
  };
}
