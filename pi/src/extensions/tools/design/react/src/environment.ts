import type { RuntimeMessage } from "./types.js";

export interface EditorEnvironment {
  origin: string;
  artboard: string;
}

const query = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
const endpoint = query?.get("__pi_design");
const artboard = query?.get("__pi_artboard");

export const editorEnvironment: EditorEnvironment | null = (() => {
  if (!endpoint || !artboard || window.parent === window) {
    return null;
  }
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    const origin = document.referrer ? new URL(document.referrer).origin : url.origin;
    return { origin, artboard };
  } catch {
    return null;
  }
})();

type MessageBody<T> = T extends RuntimeMessage ? Omit<T, "source" | "artboard"> : never;

export function send(message: MessageBody<RuntimeMessage>) {
  if (!editorEnvironment) {
    return;
  }
  const { origin, artboard } = editorEnvironment;
  window.parent.postMessage({ ...message, source: "pi-design", artboard }, origin);
}
