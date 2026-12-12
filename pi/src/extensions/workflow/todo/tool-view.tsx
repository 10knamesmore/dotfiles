import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { Stack, Text } from "@dotfiles/pi-ui/components";
import { sanitizeTodoDisplayLine, sanitizeTodoDisplayText } from "./display.js";
import { isClosedTodo, parseTodoPhases } from "./model.js";
import { selectTodoPreview } from "./preview.js";

export function todoCall(args: { op?: unknown; task?: string; phase?: string }, theme: Theme, id: string) {
  const op = typeof args.op === "string" ? sanitizeTodoDisplayLine(args.op) : "…";
  const name = typeof args.task === "string" ? args.task : args.phase;
  const target = typeof name === "string" ? ` ${JSON.stringify(sanitizeTodoDisplayLine(name))}` : "";
  return (
    <Text sourceId={`${id}:call`} selectable={!!args.op}>
      {theme.fg("toolTitle", theme.bold("todo ")) + theme.fg("muted", op + target)}
    </Text>
  );
}

const markers = { in_progress: "→", completed: "✓", abandoned: "-", blocked: "!", pending: "○" };

export function todoResult(
  details: { op?: string; phases?: unknown; uiWarning?: unknown } | undefined,
  fallback: string,
  expanded: boolean,
  theme: Theme,
  id: string,
) {
  const phases = parseTodoPhases(details?.phases);
  if (!phases) return <Text sourceId={id}>{sanitizeTodoDisplayText(fallback)}</Text>;
  const selected = expanded ? undefined : selectTodoPreview(phases, 8);
  const title = details?.op === "view" ? "Todo" : "✓ Todo updated";
  const lines: Component[] = [<Text selectable={false}>{theme.fg("success", title)}</Text>];
  let hidden = 0;
  // Number the whole snapshot so expansion cannot move an anchor to a different task.
  let line = 0;
  for (const phase of phases) {
    line++;
    if (!selected || phase.tasks.some((task) => selected.has(task))) {
      const closed = phase.tasks.filter(isClosedTodo).length;
      lines.push(
        <Text sourceId={id} sourceLine={line} suffix={` (${closed}/${phase.tasks.length}):`}>
          {phase.name}
        </Text>,
      );
    }
    for (const task of phase.tasks) {
      line++;
      if (selected && !selected.has(task)) {
        hidden++;
        continue;
      }
      const reason = task.reason ? ` — ${task.reason}` : "";
      lines.push(
        <Text sourceId={id} sourceLine={line} prefix={`  ${markers[task.status]} `}>
          {task.content + reason}
        </Text>,
      );
    }
  }
  if (hidden) lines.push(<Text selectable={false}>{`… ${hidden} more`}</Text>);
  const warning = details?.uiWarning;
  if (typeof warning === "string" && warning)
    lines.push(
      <Text sourceId={id} sourceLine={line + 1}>
        {theme.fg("warning", sanitizeTodoDisplayLine(warning))}
      </Text>,
    );
  return <Stack>{lines}</Stack>;
}
