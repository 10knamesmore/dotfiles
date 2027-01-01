import type { AssistantMessage, TextSignatureV1 } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerSideRequest } from "../../session/context/side-request.js";
import { getPredictionPrompt, PREDICTION_SCHEMA } from "./prediction-prompt.js";

function parseSuggestion(content: AssistantMessage["content"]): string | undefined {
  let response = "";
  for (const block of content) {
    if (block.type !== "text") {
      continue;
    }
    if (block.textSignature?.startsWith("{")) {
      const signature: TextSignatureV1 = JSON.parse(block.textSignature);
      if (signature.phase === "commentary") {
        continue;
      }
    }
    response += block.text;
  }

  const value = JSON.parse(response)?.suggestion;
  if (value === null) {
    return;
  }
  if (typeof value !== "string") {
    throw new Error("Invalid suggestion format");
  }
  const text = value.trim();
  if (!text || [...text].length > 240 || /[\p{Cc}\u2028\u2029]/u.test(text) || /^[!/]/.test(text)) {
    return;
  }
  return text;
}

export function registerPrediction(pi: ExtensionAPI, hasNotes: () => boolean, render: () => void) {
  const request = registerSideRequest(pi, PREDICTION_SCHEMA);
  let completed = false;
  let pending: AbortController | undefined;
  let text: string | undefined;
  let failure: { reason: string; timer: NodeJS.Timeout } | undefined;

  function cancel() {
    if (!pending && !text && !failure) {
      return;
    }
    pending?.abort();
    pending = undefined;
    text = undefined;
    clearTimeout(failure?.timer);
    failure = undefined;
    render();
  }

  async function predict(ctx: ExtensionContext, controller: AbortController) {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    try {
      const prompt = await getPredictionPrompt(signal);
      signal.throwIfAborted();
      const result = await request(ctx, prompt.text, signal).result();
      signal.throwIfAborted();
      if (result.stopReason === "toolUse" || result.content.some((part) => part.type === "toolCall")) {
        throw new Error("Unexpected tool call");
      }
      if (result.stopReason === "length") {
        throw new Error("Output limit reached");
      }
      if (result.stopReason !== "stop") {
        throw new Error(result.errorMessage || `Request ended: ${result.stopReason}`);
      }
      pi.appendUsage({
        kind: "prompt_prediction",
        provider: result.provider,
        model: result.model,
        usage: result.usage,
        note: [result.durationMs === undefined ? undefined : `${result.durationMs} ms`, `prompt ${prompt.version}`]
          .filter(Boolean)
          .join(" · "),
      });
      text = parseSuggestion(result.content);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      let reason = error instanceof Error ? error.message : String(error);
      if (signal.aborted) {
        reason = "Timed out after 30s";
      } else if (error instanceof SyntaxError) {
        reason = "Invalid JSON response";
      }
      failure = { reason, timer: setTimeout(cancel, 3_000).unref() };
    } finally {
      if (pending === controller) {
        pending = undefined;
        render();
      }
    }
  }

  pi.on("agent_start", () => {
    completed = false;
    cancel();
  });
  pi.on("model_select", cancel);
  pi.on("thinking_level_select", cancel);
  pi.on("session_tree", cancel);
  pi.on("session_shutdown", cancel);
  pi.on("agent_end", ({ messages }) => {
    const last = messages.at(-1);
    completed = last?.role === "assistant" && last.provider === "openai" && last.stopReason === "stop";
  });
  pi.on("agent_settled", ({ aborted }, ctx) => {
    if (ctx.mode !== "tui" || ctx.model?.provider !== "openai" || aborted || !completed) {
      return;
    }
    if (ctx.hasPendingMessages() || hasNotes() || ctx.ui.getEditorText()) {
      return;
    }
    pending = new AbortController();
    render();
    void predict(ctx, pending);
  });

  return {
    cancel,
    get pending() {
      return pending !== undefined;
    },
    get error() {
      return failure?.reason;
    },
    get text() {
      return hasNotes() ? undefined : text;
    },
  };
}

export type PromptPrediction = ReturnType<typeof registerPrediction>;
