import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const identityType = "pi-collaboration";

interface SessionIdentity {
  sessionId: string;
  group?: string;
  label?: string;
}

export type PeerIdentity = SessionIdentity & { kind: "peer" };
export type SubagentIdentity = SessionIdentity & { kind: "subagent"; parentSessionId: string };
export type Identity = PeerIdentity | SubagentIdentity;

/** A fork keeps its source entries. Only an identity naming this session applies. */
export function identityOf(manager: ExtensionContext["sessionManager"]): Identity | undefined {
  const sessionId = manager.getSessionId();
  const entries = manager.getEntries();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "custom" || entry.customType !== identityType) {
      continue;
    }
    const data = entry.data as Identity | undefined;
    if (data?.sessionId !== sessionId) {
      continue;
    }
    if (data.kind === "peer" || (data.kind === "subagent" && typeof data.parentSessionId === "string")) {
      return data;
    }
  }
  return undefined;
}

/** The extension factory runs before the session manager is bound. A fresh session defaults to Peer. */
export function onPeerStart(pi: ExtensionAPI, start: (ctx: ExtensionContext) => void | Promise<void>): void {
  pi.on("session_start", (_event, ctx) => {
    if (identityOf(ctx.sessionManager)?.kind !== "subagent") {
      return start(ctx);
    }
  });
}

export function registerPeerCommand(pi: ExtensionAPI, ...args: Parameters<ExtensionAPI["registerCommand"]>): void {
  onPeerStart(pi, () => pi.registerCommand(...args));
}
