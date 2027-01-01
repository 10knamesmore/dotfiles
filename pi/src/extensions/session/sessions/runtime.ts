import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { currentWork } from "./work.ts";
import type { Peer } from "./peers.ts";

export interface SessionRuntime {
  prompt: string;
  receive(source: Peer, message: string, initial: boolean): void;
  ready?(): void;
  settled?(error: string | undefined): void;
}

/** Pi exposes the origins of registered tools and commands, but no list of hook-only extensions. */
export function runtimeSnapshot(pi: ExtensionAPI) {
  const active = new Set(pi.getActiveTools());
  const tools = pi.getAllTools().map((tool) => ({ ...tool, active: active.has(tool.name) }));
  const commands = pi.getCommands();
  const origins = [
    ...tools.filter((tool) => !["builtin", "sdk"].includes(tool.sourceInfo.source)),
    ...commands.filter((command) => command.source === "extension"),
  ];
  const { todo, subagents } = currentWork(pi);
  return {
    tools,
    commands,
    skills: commands.filter((command) => command.source === "skill"),
    extensions: [...new Set(origins.map(({ sourceInfo }) => sourceInfo.path))],
    todo,
    subagents: subagents.map(({ runId, runDir, kind, ...summary }) =>
      kind === "workflow" ? { kind, workflowId: runId, runDir, ...summary } : { kind, sessionId: runId, ...summary },
    ),
  };
}

/** Keep entry IDs after compaction and context edits; the provider payload stays in /context. */
export function visibleContext(ctx: ExtensionContext) {
  return ctx.sessionManager.buildSessionProjection().entries.map(({ sourceEntry, messages }) => {
    const visible: unknown[] = [];
    for (const msg of messages) {
      if (msg.role === "system" || (msg.role === "custom" && !msg.display)) {
        continue;
      }
      if (msg.role === "bashExecution" && msg.excludeFromContext) {
        continue;
      }
      if (msg.role === "assistant") {
        visible.push({
          ...msg,
          content: msg.content.filter((block) => block.type === "text" || block.type === "toolCall"),
        });
      } else {
        visible.push(msg);
      }
    }
    return { id: sourceEntry.id, messages: visible };
  });
}
