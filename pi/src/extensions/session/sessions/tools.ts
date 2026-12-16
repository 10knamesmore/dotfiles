import { truncateHead, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { readPersonalConfig } from "@dotfiles/pi-config";
import { Type, type Static } from "typebox";
import { resolveTierSpec } from "../../workflow/subagent-workflow/src/runner/model-tier.ts";
import type { SubagentRunner } from "../../workflow/subagent-workflow/src/runner/runner.ts";
import { hasQueuedDelivery, writeDeliveryMarker } from "../../workflow/subagent-workflow/src/store/delivery-marker.ts";
import {
  choices,
  PublicSubagentOptionFields,
  SubagentPromptSchema,
} from "../../workflow/subagent-workflow/src/subagent-spec.ts";
import { bindAbort, errorMessage } from "../../workflow/subagent-workflow/src/util.ts";
import { groupPath } from "./identity.js";
import type { PeerIdentity } from "./role.js";
import { launchPeer } from "./launch.js";
import { listPeers, messageLimit, sendToPeer, type Peer } from "./peers.js";
import { deliverResult } from "./results.js";
import { renderSend, renderSessions, renderSpawn, spawnSummary, type createSessionViews } from "./ui/messages.js";

const text = (value: string) => [{ type: "text" as const, text: value }];

const sessionsParameters = Type.Object(
  {
    action: choices(["list", "wait", "stop", "close"]),
    sessionId: Type.Optional(Type.String({ minLength: 1 })),
    group: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: "Group name, not a path." })),
  },
  { additionalProperties: false },
);
const sendParameters = Type.Object(
  {
    to: Type.String({ minLength: 1, description: "Full session ID from sessions." }),
    message: Type.String({ minLength: 1, maxLength: messageLimit }),
  },
  { additionalProperties: false },
);
const spawnParameters = Type.Object(
  {
    kind: choices(["peer", "subagent"]),
    prompt: SubagentPromptSchema,
    ...PublicSubagentOptionFields,
    group: Type.Optional(
      Type.String({ minLength: 1, maxLength: 80, description: "Peer only. Defaults to your group." }),
    ),
  },
  { additionalProperties: false },
);

export type SessionsArgs = Static<typeof sessionsParameters>;
export type SendArgs = Static<typeof sendParameters>;
export type SpawnArgs = Static<typeof spawnParameters>;
export type SessionsDetails = { peers: Peer[]; capturedAt: number; selfPid: number } | undefined;
export type SendDetails = { peer: Peer; acceptedAt: number };
export type SpawnDetails = Pick<
  Peer,
  "sessionId" | "kind" | "label" | "group" | "cwd" | "parentSessionId" | "model" | "thinkingLevel" | "rexBlock"
> & { status: "started" };

function describe(peer: Peer): string {
  const { work, questions } = peer.activity;
  const state = work.kind === "tool" ? `tool: ${work.tools.map((t) => t.name).join(", ")}` : work.kind;
  return JSON.stringify({
    sessionId: peer.sessionId,
    self: peer.pid === process.pid || undefined,
    kind: peer.kind,
    label: peer.label || peer.name,
    group: peer.group,
    parentSessionId: peer.parentSessionId,
    cwd: peer.cwd,
    activity: state,
    questions: questions.total || undefined,
    lastError: peer.lastError,
    model: peer.model,
    thinkingLevel: peer.thinkingLevel,
    lastActivity: new Date(peer.lastActivity).toISOString(),
    profile: peer.profile.trim() || undefined,
  });
}

async function control(
  runner: SubagentRunner,
  action: "wait" | "stop" | "close",
  sessionId: string,
  ctx: ExtensionContext,
  hasMail: () => boolean,
  signal?: AbortSignal,
): Promise<string> {
  const handle = runner.get(sessionId);
  if (!handle) {
    for (const run of runner.sessionRuns()) {
      const child = runner.runDetail(run.runId).children.find((row) => row.id === sessionId);
      if (child && !["pending", "running"].includes(child.status))
        return JSON.stringify({ sessionId, status: child.status });
    }
    throw new Error("You can only wait for or stop a Subagent you started.");
  }
  if (action !== "wait") await handle.abort();
  else {
    // Pi's pendingMessageCount covers text prompts only. Custom steering uses a separate queue.
    const pending = () =>
      ctx.hasPendingMessages() || hasMail() || hasQueuedDelivery(ctx.sessionManager.getSessionId()) || signal?.aborted;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      const interrupted = new Promise<undefined>((resolve) => {
        if (pending()) resolve(undefined);
        else
          timer = setInterval(() => {
            if (pending()) resolve(undefined);
          }, 100);
      });
      if (!(await Promise.race([handle.result, interrupted])))
        return JSON.stringify({ sessionId, status: "interrupted" });
    } finally {
      clearInterval(timer);
    }
  }
  const { status } = await handle.result;
  return JSON.stringify({ sessionId, status });
}

export function registerSessionTools(
  pi: ExtensionAPI,
  runner: SubagentRunner,
  self: PeerIdentity,
  views: ReturnType<typeof createSessionViews> | undefined,
  hasMail: () => boolean,
): void {
  pi.registerTool({
    name: "sessions",
    label: "Pi sessions",
    description:
      "List online sessions and activity, optionally filtered by group. Wait for or stop your own Subagent by full sessionId. Wait yields to incoming messages. A one-shot Subagent closes on stop. Peers cannot control one another.",
    promptSnippet: "Find online Peers and Subagents across projects",
    parameters: sessionsParameters,
    async execute(_callId, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      if (args.action !== "list") {
        if (!args.sessionId || args.group !== undefined)
          throw new Error("Specify your Subagent's sessionId and omit group.");
        return {
          content: text(await control(runner, args.action, args.sessionId, ctx, hasMail, signal)),
          details: undefined,
        };
      }
      if (args.sessionId !== undefined) throw new Error("List accepts only the optional group filter.");
      const peers = (await listPeers(signal)).filter((peer) => args.group === undefined || args.group === peer.group);
      const details = { peers, capturedAt: Date.now(), selfPid: process.pid };
      const { content, truncated } = truncateHead(peers.map(describe).join("\n"));
      const notice = truncated ? "\n[Truncated. Use pi_use.online() to inspect all sessions.]" : "";
      return { content: text((content || "No online Pi sessions.") + notice), details };
    },
    ...toolView<SessionsArgs, SessionsDetails>(pi, (ctx) => renderSessions(ctx, views)),
  });
  pi.registerTool({
    name: "session_send",
    label: "Message Pi session",
    description:
      "Message an online Peer or steer a running Subagent by full ID. Only Peers can reply by message. Accepted means received by its extension. No offline delivery or automatic retry.",
    promptSnippet: "Contact another online Pi by its full session ID",
    promptGuidelines: [
      "Use session_send for questions, replies and handoffs. Every message wakes an idle recipient. Ask for confirmation when needed; reply only when useful.",
    ],
    parameters: sendParameters,
    async execute(_callId, { to, message }, signal, _update, ctx) {
      signal?.throwIfAborted();
      const peer = await sendToPeer({ sessionId: self.sessionId, cwd: ctx.cwd }, to, message);
      return {
        content: text(JSON.stringify({ sessionId: to, status: "accepted" })),
        details: { peer, acceptedAt: Date.now() },
      };
    },
    ...toolView<SendArgs, SendDetails>(pi, (ctx) => renderSend(ctx, views)),
  });
  // Until the receipt arrives, queued children only have a tool call ID in the transcript.
  const launching = new Map<string, string>();
  pi.registerTool({
    name: "session_spawn",
    label: "Start Pi session",
    description:
      "Start an independent Peer in Rex for collaboration or a one-shot Subagent for a self-contained task. Subagents automatically return their final answer, cannot ask the user or message others, and inherit your group. Include any required shared file paths in the prompt. A started receipt means the initial message was accepted.",
    promptSnippet: "Start a Peer or delegate one task to a Subagent",
    parameters: spawnParameters,
    async execute(callId, { kind, ...input }, signal, _update, ctx) {
      signal?.throwIfAborted();
      if (!input.prompt.trim()) throw new Error("Provide initial instructions.");
      if (input.group !== undefined) {
        if (kind === "subagent") throw new Error("Subagents inherit your group. Omit group.");
        groupPath(input.group);
      }
      if (input.label !== undefined && (!input.label.trim() || input.label !== sanitizeFooterText(input.label))) {
        throw new Error("Use a nonempty, single-line label.");
      }
      const spec = resolveTierSpec(
        { ...input, group: input.group ?? self.group },
        readPersonalConfig()["model-tier"],
        ctx.modelRegistry,
      );
      const parent = { ctx, thinkingLevel: pi.getThinkingLevel() };
      let peer: Peer;
      if (kind === "peer") peer = await launchPeer(spec, parent, signal);
      else {
        const handle = runner.spawnRun(spec, parent);
        const unbind = bindAbort(
          signal,
          () => void handle.abort().catch((error) => ctx.ui.notify(errorMessage(error), "error")),
        );
        launching.set(callId, handle.id);
        const started = await handle.started.finally(() => {
          launching.delete(callId);
          unbind();
        });
        if (!started) {
          const failure = await handle.result;
          runner.markDelivered(handle.runId);
          writeDeliveryMarker(handle.runDir, self.sessionId, { generation: handle.generation! });
          throw new Error(`Could not start Subagent ${handle.id}: ${failure.error ?? "Aborted"}`);
        }
        void handle.result
          .then((result) => deliverResult(pi, runner, self.sessionId, handle, result))
          .catch((error) => ctx.ui.notify(`Could not deliver Subagent result: ${errorMessage(error)}`, "error"));
        peer = started;
      }
      const { sessionId, label, group, cwd, rexBlock, parentSessionId, model, thinkingLevel } = peer;
      const receipt: SpawnDetails = {
        sessionId,
        status: "started",
        kind,
        label,
        group,
        cwd,
        parentSessionId,
        model,
        thinkingLevel,
      };
      return { content: text(JSON.stringify(receipt)), details: { ...receipt, rexBlock } };
    },
    ...toolView<SpawnArgs, SpawnDetails>(pi, (ctx) => renderSpawn(ctx, views), {
      listSummary: spawnSummary,
      background({ toolCallId, result, isError, isPartial }) {
        if (isPartial) {
          const id = launching.get(toolCallId);
          return id ? runner.directTask(id) : undefined;
        }
        const receipt = result?.details;
        if (isError || receipt?.status !== "started" || !receipt.sessionId) return;
        if (receipt.kind === "subagent") return runner.directTask(receipt.sessionId) ?? receipt;
        return receipt;
      },
    }),
  });
}
