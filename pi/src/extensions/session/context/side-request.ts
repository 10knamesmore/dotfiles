import { currentFastMode, openAIServiceTier } from "@dotfiles/pi-config/openai-service-tier";
import { toToolDeclaration, type Context, type Message } from "@earendil-works/pi-ai";
import {
  convertToLlm,
  type ContextWithSystemEvent,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

interface MainRequest {
  sessionId: string;
  leafId: string;
  messages: ContextWithSystemEvent["messages"];
}

function readMainMessages(ctx: ExtensionContext, main: MainRequest | undefined): MainRequest["messages"] {
  const session = ctx.sessionManager;
  const projection = session.buildSessionProjection();
  if (main?.sessionId === session.getSessionId()) {
    if (main.leafId === session.getLeafId()) {
      return main.messages;
    }
    const branch = session.getBranch();
    const anchor = branch.findIndex((entry) => entry.id === main.leafId);
    const tail = branch.slice(anchor + 1);
    // A compaction or edit after the captured request can replace messages before the anchor.
    if (anchor >= 0 && tail.every((entry) => entry.type !== "compaction" && entry.type !== "context_edit")) {
      const ids = new Set(tail.map((entry) => entry.id));
      return [
        ...main.messages,
        ...projection.entries.flatMap(({ sourceEntry, messages }) => (ids.has(sourceEntry.id) ? messages : [])),
      ];
    }
  }
  return projection.messages;
}

function withoutImages(message: Message): Message {
  if (
    (message.role !== "user" && message.role !== "toolResult") ||
    typeof message.content === "string" ||
    !message.content.some((block) => block.type === "image")
  ) {
    return message;
  }

  const placeholder = "Image reading is disabled.";
  const content = message.content
    .map((block) => (block.type === "image" ? { type: "text" as const, text: placeholder } : block))
    .filter((block, index, blocks) => {
      const previous = blocks[index - 1];
      return !(block.text === placeholder && previous?.text === placeholder);
    });
  return { ...message, content };
}

/** Reuse the main request prefix for one model response outside the agent loop. */
export function registerSideRequest(pi: ExtensionAPI, outputSchema?: Record<string, unknown>) {
  const format = outputSchema && {
    type: "json_schema",
    name: "codex_output_schema",
    strict: true,
    schema: outputSchema,
  };
  let main: MainRequest | undefined;
  const clearMain = () => {
    main = undefined;
  };
  pi.on("session_start", clearMain);
  pi.on("session_tree", clearMain);
  pi.on("session_shutdown", clearMain);
  pi.on("context_with_system", (event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    const leafId = ctx.sessionManager.getLeafId();
    if (leafId) {
      main = { sessionId: ctx.sessionManager.getSessionId(), leafId, messages: event.messages };
    }
  });

  return (ctx: ExtensionContext, prompt: string, signal: AbortSignal) => {
    const model = ctx.model;
    if (!model) {
      throw new Error("Select a model first.");
    }

    const settings = pi.getSettings();
    const transcript = convertToLlm(readMainMessages(ctx, main));
    const messages = settings.images?.blockImages ? transcript.map(withoutImages) : transcript;
    const context: Context = { messages };
    if (messages[0]?.role !== "system") {
      const definitions = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
      context.systemPrompt = ctx.getSystemPrompt();
      context.tools = pi.getActiveTools().flatMap((name) => {
        const tool = definitions.get(name);
        return tool ? [toToolDeclaration(tool)] : [];
      });
    }

    messages.push({ role: "user", content: prompt, timestamp: Date.now() });

    const fastMode = currentFastMode(ctx);
    const thinkingLevel = ctx.thinkingLevel ?? pi.getThinkingLevel();
    return ctx.modelRegistry.streamSimple(model, context, {
      signal,
      sessionId: ctx.sessionManager.getSessionId(),
      disableContinuation: true,
      // Codex WebSocket continuation uses the session's cache key for its connection state.
      transport: model.api === "openai-codex-responses" ? "sse" : settings.transport,
      reasoning: thinkingLevel === "off" ? undefined : thinkingLevel,
      thinkingBudgets: settings.thinkingBudgets,
      onPayload(payload) {
        if (!fastMode && !format) {
          return;
        }
        const body = payload as { text?: object };
        return {
          ...body,
          ...(fastMode && { service_tier: openAIServiceTier(fastMode) }),
          ...(format && { text: { ...body.text, format } }),
        };
      },
    });
  };
}
