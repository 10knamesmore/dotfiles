import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SubagentIdentity } from "./role.ts";
import type { SessionRuntime } from "./runtime.ts";

export function subagentRuntime(pi: ExtensionAPI, self: SubagentIdentity, delegated: boolean): SessionRuntime {
  return {
    prompt: [
      "You are a one-shot Subagent. Complete the assigned task using the available tools. Do not delegate work.",
      delegated
        ? "Your final response is returned automatically. Report blockers or missing decisions in that response."
        : "This session was reopened without an automatic result channel.",
    ].join("\n"),
    receive(source, message, initial) {
      if (initial && source.sessionId !== self.parentSessionId) {
        throw new Error("委托人不匹配");
      }
      pi.sendMessage(
        {
          customType: "pi-session-message",
          content: initial
            ? message
            : `[Additional instructions from ${source.sessionId === self.parentSessionId ? "the delegating Peer" : "another Peer"}]\n${message}`,
          details: { sessionId: source.sessionId, ...(initial ? { startedSessionId: self.sessionId } : {}) },
          display: true,
        },
        { deliverAs: "steer", triggerTurn: true },
      );
    },
  };
}
