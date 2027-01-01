import {
  AssistantMessageComponent,
  BashExecutionComponent,
  CustomMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { regions, type Region } from "../annotations/locations.js";
import { SelectionLayout } from "../selection/layout.js";
import { toolOutcome } from "../transcript/tool-state.js";
import type { Point } from "./motion.js";

export interface Jump {
  backward: boolean;
  kind: "message" | "user" | "answer" | "tool" | "code" | "error";
}

function matches({ owner }: Region, kind: Jump["kind"]) {
  switch (kind) {
    case "message": {
      return owner instanceof UserMessageComponent || owner instanceof AssistantMessageComponent;
    }
    case "user": {
      return owner instanceof UserMessageComponent;
    }
    case "answer": {
      return owner instanceof AssistantMessageComponent;
    }
    case "tool": {
      return owner instanceof ToolExecutionComponent;
    }
    case "error": {
      if (owner instanceof ToolExecutionComponent) {
        return toolOutcome(owner) === "failed";
      }
      if (owner instanceof AssistantMessageComponent) {
        return owner["lastMessage"]?.stopReason === "error";
      }
      if (owner instanceof BashExecutionComponent) {
        return owner["status"] === "error";
      }
      if (owner instanceof CustomMessageComponent) {
        return owner["message"].customType === "pi-session-error";
      }
    }
  }
  return false;
}

/** Resolve against the last rendered parts so hidden calls and stale stream fragments never count. */
export function jumpTarget(
  document: Component,
  lines: readonly string[],
  row: number,
  { backward, kind }: Jump,
  count: number,
): Point | undefined {
  const owners = regions(document);
  if (backward) {
    owners.reverse();
  }
  const map = kind === "code" ? new SelectionLayout(document, lines) : undefined;
  let target: Point | undefined;
  for (const region of owners) {
    const { start, end, toolHeading } = region;
    if (backward ? start >= row : end <= row + 1) {
      continue;
    }
    if (map) {
      if (region.role !== "Assistant") {
        continue;
      }
      for (let y = backward ? end - 1 : start; y >= start && y < end; y += backward ? -1 : 1) {
        if (backward ? y >= row : y <= row) {
          continue;
        }
        const run = map
          .runs(y, false)
          .find(
            ({ offset, line }) => offset === 0 && line.origin.sourceLine === 1 && line.origin.language !== undefined,
          );
        if (!run) {
          continue;
        }
        target = { row: y, col: run.column };
        if (--count === 0) {
          return target;
        }
      }
      continue;
    }
    if (!matches(region, kind)) {
      continue;
    }
    let y = toolHeading ?? start;
    if (toolHeading === undefined) {
      const body = new SelectionLayout(document, lines, start, end - 1);
      while (y + 1 < end && !body.runs(y).some((run) => run.width && /[^\s─]/u.test(run.line.text))) {
        y++;
      }
    }
    if (backward ? y >= row : y <= row) {
      continue;
    }
    const line = stripTerminalSequences(lines[y] ?? "");
    const prefix = line.match(/^[\s│╭╰╶─├└]*/u)![0];
    target = { row: y, col: visibleWidth(prefix) };
    if (--count === 0) {
      return target;
    }
  }
  return target;
}
