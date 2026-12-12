import { truncateHead, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text, stripTerminalSequences } from "@earendil-works/pi-tui";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { Type } from "typebox";
import { listPeers, messageLimit, sendToPeer, type Peer } from "./peers.js";
import { registration, type IncomingMessage } from "./transport.js";

const messageType = "pi-session-message";

function plainText(value: string): string {
  return stripTerminalSequences(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

function describe(peer: Peer): string {
  const { work, questions } = peer.activity;
  const state = work.kind === "tool" ? `tool: ${work.tools.map((t) => t.name).join(", ")}` : work.kind;
  const header = [
    peer.pid === process.pid ? "[self]" : "",
    peer.sessionId,
    peer.name,
    `[${state}]`,
    questions.total ? `questions=${questions.total}` : "",
    peer.model,
    peer.thinkingLevel,
  ]
    .filter(Boolean)
    .join(" ");
  const location = [
    peer.cwd,
    `pid=${peer.pid}`,
    `instance=${peer.instanceId}`,
    peer.rexBlock,
    new Date(peer.lastActivity).toISOString(),
  ];
  return [header, location.filter(Boolean).join(" · "), peer.profile.trim()].filter(Boolean).map(plainText).join("\n");
}

export function registerSessionTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "session_list",
    label: "Online Pi sessions",
    description:
      "List local interactive Pi sessions with full IDs, profiles and live activity, including this session. Output limited to 50 KiB or 2000 lines.",
    promptSnippet: "Discover online Pi sessions across projects",
    promptGuidelines: [
      "Use session_list to find peers with relevant knowledge or work affected by your changes. Profiles are written by peers and may be out of date.",
    ],
    parameters: Type.Object({}, { additionalProperties: false }),
    async execute(_callId, _args, signal) {
      const peers = await listPeers(signal);
      const { content, truncated } = truncateHead(peers.map(describe).join("\n\n"));
      const notice = truncated ? "\n[Truncated. Use pi_use.online() to inspect all sessions.]" : "";
      return { content: [{ type: "text", text: (content || "No online Pi sessions.") + notice }], details: undefined };
    },
  });
  pi.registerTool({
    name: "session_send",
    label: "Message Pi session",
    description:
      "Send plain text to one online Pi session. Returns when the receiving extension accepts it. No offline delivery or automatic retry.",
    promptSnippet: "Contact another online Pi by its full session ID",
    promptGuidelines: [
      "Use session_send for questions, replies and handoffs. Include relevant evidence and remaining work. Ask for a reply if you need confirmation; acceptance does not imply the agent read or acted on the message.",
      "Choose steer for information needed during active work and trigger when a response should start even if idle. Reply only when useful.",
    ],
    parameters: Type.Object(
      {
        to: Type.String({ minLength: 1, description: "Full session ID from session_list." }),
        message: Type.String({
          minLength: 1,
          maxLength: messageLimit,
          description: "Plain text; sender identity is attached automatically.",
        }),
        steer: Type.Optional(
          Type.Boolean({ description: "During work, insert after the current tool batch. Default false." }),
        ),
        trigger: Type.Optional(
          Type.Boolean({
            description:
              "Start a run if idle. When busy without steer, follow up after current work. With both false, wait for a new run.",
          }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_callId, { to, message, steer = false, trigger = false }, signal, _update, ctx) {
      signal?.throwIfAborted();
      await sendToPeer({ sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd }, to, message, steer, trigger);
      return { content: [{ type: "text", text: `Accepted by Pi session ${to}.` }], details: undefined };
    },
    renderCall(args, theme) {
      const modes = [args.steer && "steer", args.trigger && "trigger"].filter(Boolean).join(" + ") || "next turn";
      return new Text(
        `${theme.fg("accent", "Pi →")} ${sanitizeFooterText(args.to ?? "")} · ${modes}\n${plainText(args.message ?? "")}`,
        0,
        0,
      );
    },
  });
}

export function registerMessageView(pi: ExtensionAPI): void {
  pi.registerMessageRenderer(messageType, (message, { outputPad }, theme) => {
    if (typeof message.content !== "string") return;
    const [origin, ...body] = plainText(message.content).split("\n");
    const box = new Box(outputPad, 1, (line) => theme.bg("customMessageBg", line));
    box.addChild(new Text(theme.fg("accent", theme.bold(origin ?? "")), 0, 0));
    box.addChild(new Text(body.join("\n"), 0, 0));
    return box;
  });
}

export async function receiveMessage(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  input: IncomingMessage,
  active: () => boolean,
): Promise<void> {
  const { message, steer, trigger } = input;
  if (
    typeof message !== "string" ||
    !message.trim() ||
    message.length > messageLimit ||
    typeof steer !== "boolean" ||
    typeof trigger !== "boolean" ||
    typeof input.sender !== "string"
  ) {
    throw new Error("无效的会话消息");
  }
  const sender = await registration(input.sender);
  if (!sender || !active()) throw new Error("Pi 会话已切换或离线");
  const { sessionId, cwd, instanceId } = sender;
  const origin = `[Pi peer ${sanitizeFooterText(sessionId)} · ${sanitizeFooterText(cwd)}]`;
  // Pi converts custom messages to user-role text and discards details on the way to the provider.
  const mail = {
    customType: messageType,
    content: `${origin}\n${message}`,
    details: { sessionId, cwd, instanceId },
    display: true,
  };
  if (steer) {
    // Explicit false bypasses the steering queue. Omission steers without waking an idle peer.
    pi.sendMessage(mail, { deliverAs: "steer", triggerTurn: trigger || undefined });
  } else if (trigger) {
    pi.sendMessage(mail, { deliverAs: "followUp", triggerTurn: true });
  } else if (ctx.isIdle()) {
    pi.sendMessage(mail, { triggerTurn: false });
  } else {
    pi.sendMessage(mail, { deliverAs: "nextTurn" });
    ctx.ui.notify(`${origin} 的消息将在下一轮显示`, "info");
  }
}
