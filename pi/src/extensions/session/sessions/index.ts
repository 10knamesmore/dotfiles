import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PROMPT_EDITOR_CONFIGURE, type PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { IDLE_ACTIVITY, onSessionActivity } from "@dotfiles/pi-ui/session-activity";
import { registerDeliveryMessageRenderer } from "../../workflow/subagent-workflow/src/ui/delivery-message.ts";
import { registerEntryMarkers } from "../../workflow/subagent-workflow/src/ui/entry-markers.ts";
import { BOOT_ENV } from "./identity.js";
import { identityOf, identityType, type Identity } from "./role.js";
import { describePeer, messageLimit, type Peer } from "./peers.js";
import { runtimeSnapshot, visibleContext, type SessionRuntime } from "./runtime.js";
import { subagentRuntime } from "./subagent.js";
import { listen, registration, request } from "./transport.js";
import { registerSessionRenderers } from "./ui/messages.js";

export default function sessions(pi: ExtensionAPI): void {
  // /reload restores transcript components before session_start binds the Peer runtime.
  const attachViews = registerSessionRenderers(pi);
  registerDeliveryMessageRenderer(pi);
  registerEntryMarkers(pi);
  let runtime: SessionRuntime | undefined;
  let activity = IDLE_ACTIVITY;
  let lastActivity = Date.now();
  let lastError: string | undefined;
  let sealed = false;
  let acceptingInitial = false;
  const touch = () => {
    lastActivity = Date.now();
  };
  onSessionActivity(pi, (next) => {
    activity = next;
    touch();
  });
  pi.on("message_update", touch);
  pi.on("session_tree", touch);
  pi.registerFlag("group", { type: "string", description: "Shared collaboration directory name for this Peer" });

  // The editor can publish its bindings before this extension receives session_start.
  let editor: PromptEditorApi | undefined;
  const stopCapture = pi.events.on(PROMPT_EDITOR_CONFIGURE, (api) => {
    editor = api as PromptEditorApi;
  });
  pi.on("session_start", async (_event, ctx) => {
    const sm = ctx.sessionManager;
    const sessionId = sm.getSessionId();
    const saved = identityOf(sm);
    const group = pi.getFlag("group");
    const self: Identity = saved ? { ...saved } : { kind: "peer", sessionId };
    if (self.kind === "peer" && typeof group === "string") {
      self.group = group;
    }
    const launched = process.env[BOOT_ENV] === sessionId;
    const role =
      self.kind === "subagent"
        ? subagentRuntime(pi, self, launched)
        : await (await import("./peer.ts")).peerRuntime(pi, ctx, self, attachViews, editor);
    stopCapture();
    editor = undefined;
    if (!saved || saved.group !== self.group) {
      pi.appendEntry(identityType, self);
    }
    acceptingInitial =
      launched &&
      !sm
        .getEntries()
        .some(
          (entry) =>
            entry.type === "custom_message" &&
            entry.customType === "pi-session-message" &&
            (entry.details as { startedSessionId?: string } | undefined)?.startedSessionId === sessionId,
        );
    const close = await listen(sessionId, ctx.cwd, async (input, local) => {
      const info = () => describePeer(local, ctx, activity, lastActivity, self, lastError);
      switch (input.op) {
        case "info": {
          return info();
        }
        case "runtime": {
          return runtimeSnapshot(pi);
        }
        case "context": {
          return visibleContext(ctx);
        }
        case "entries": {
          return { header: sm.getHeader(), entries: sm.getEntries() };
        }
        case "branch": {
          return { file: sm.getSessionFile(), branch: sm.getBranch() };
        }
        case "lastReply": {
          return sm
            .getBranch()
            .reverse()
            .find((e) => e.type === "message" && e.message.role === "assistant")?.id;
        }
        case "seal": {
          const sender = await registration(input.sender);
          if (self.kind !== "subagent" || sender?.sessionId !== self.parentSessionId) {
            throw new Error("无权停止此会话");
          }
          sealed = true;
          return;
        }
        case "start":
        case "send": {
          const initial = input.op === "start";
          const { message } = input;
          if (typeof message !== "string" || !message.trim() || (!initial && message.length > messageLimit)) {
            throw new Error("无效的会话消息");
          }
          const sender = await registration(input.sender);
          if (!sender || sender.sessionId === sessionId) {
            throw new Error("发送方已离线或无效");
          }
          const [source, receipt] = await Promise.all([request<Peer>(sender, { op: "info" }), info()]);
          if (sealed || runtime !== role) {
            throw new Error("会话已切换或正在退出");
          }
          if (source.kind !== "peer") {
            throw new Error("只有 Peer 可以发送消息");
          }
          if (initial !== acceptingInitial) {
            throw new Error(initial ? "已接收初始说明" : "会话正在启动");
          }
          role.receive(source, message, initial);
          acceptingInitial = false;
          return receipt;
        }
        default: {
          throw new Error("未知 Pi 会话请求");
        }
      }
    });
    runtime = role;
    pi.on("agent_settled", () => {
      if (self.kind === "subagent" && launched) {
        sealed = true;
      }
      role.settled?.(lastError);
    });
    pi.on("session_shutdown", async () => {
      runtime = undefined;
      await close();
    });
    // A recovered result can immediately start a turn. Install the session tools and endpoint first.
    role.ready?.();
  });
  pi.on("agent_start", () => {
    lastError = undefined;
    acceptingInitial = false;
  });
  pi.on("message_end", ({ message }) => {
    touch();
    if (message.role === "assistant") {
      lastError = message.stopReason === "error" ? message.errorMessage || "模型请求失败" : undefined;
    }
  });
  pi.on("before_agent_start", ({ systemPromptOptions }) => {
    if (runtime) {
      systemPromptOptions.sections.pi_session = runtime.prompt;
    }
  });
}
