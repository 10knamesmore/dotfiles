import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { cleanUrl, isRecord } from "./search/response.js";

function indexBranch(entries: SessionEntry[]) {
  const requests = new Map<string, string>();
  const originals = new Map<string, string>();
  const searches = new Map<string, number>();
  const latestFetch = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== "message") {
      continue;
    }
    const { message } = entry;
    if (message.role === "assistant") {
      for (const call of message.content) {
        if (call.type !== "toolCall" || call.name !== "webfetch") {
          continue;
        }
        const { url, responseId } = call.arguments;
        if (typeof url === "string" && responseId == null) {
          requests.set(call.id, url);
        }
      }
    }
    if (message.role !== "toolResult" || message.isError) {
      continue;
    }
    if (message.toolName === "websearch") {
      searches.set(message.toolCallId, index);
    }
    if (message.toolName !== "webfetch") {
      continue;
    }
    const url = requests.get(message.toolCallId);
    if (!url) {
      continue;
    }
    const key = cleanUrl(url);
    if (key) {
      latestFetch.set(key, index);
    }
    if (isRecord(message.details) && typeof message.details.responseId === "string") {
      originals.set(message.details.responseId, url);
    }
  }
  return {
    originals,
    fetchedAfter(searchId: string, url: string) {
      const index = searches.get(searchId);
      return index !== undefined && (latestFetch.get(url) ?? -1) > index;
    },
  };
}

export type WebHistory = ReturnType<typeof indexBranch>;

export function trackWebHistory(pi: ExtensionAPI) {
  let session: ExtensionContext["sessionManager"] | undefined;
  let history: WebHistory | undefined;
  const restore = (_event: unknown, ctx: ExtensionContext) => {
    session = ctx.sessionManager;
    history = undefined;
  };
  pi.on("session_start", restore);
  pi.on("session_tree", restore);
  // Parallel calls finish out of order. At turn_end their results are on the branch in transcript order.
  pi.on("turn_end", (event, ctx) => {
    if (event.toolResults.some((result) => result.toolName === "webfetch" && !result.isError)) {
      restore(event, ctx);
    }
  });
  return () => (history ??= indexBranch(session?.getBranch() ?? []));
}
