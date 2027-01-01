import type { FileEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Peer } from "../peers.js";

export interface Session {
  sessionId: string;
  cwd: string;
  file?: string;
  name?: string;
  kind?: Peer["kind"];
  label?: string;
  group?: string;
  parentSessionId?: string;
  question?: string;
  model?: string;
  thinkingLevel?: string;
  lastActivity: number;
  profile: string;
  peer?: Peer;
}

export interface Message {
  id: string;
  timestamp: string;
  type: "user" | "assistant" | "tool" | "custom" | "summary";
  label: string;
  snippet: string;
  offset: number;
  bytes: number;
  length: number;
}

export interface Hit {
  session: Session;
  message?: Message;
}

export const searchLimit = 300;
export const perSessionLimit = 8;

export type HistoryRequest =
  | { job: "list"; root: string; directories: string[]; peers: Peer[]; exclude?: string; cached?: Session[] }
  | { job: "search"; sessions: Session[]; query: string; type?: string }
  | { job: "branch"; session: Session; query: string; type?: string };

export function parseLine(line: Buffer): FileEntry | undefined {
  try {
    const entry: FileEntry = JSON.parse(line.toString("utf8"));
    if (typeof entry?.id === "string" && typeof entry.type === "string") {
      return entry;
    }
  } catch {
    // Another Pi may still be appending the last line.
  }
  return undefined;
}

function text(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((b) => b?.type === "text" && b.display !== false && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

/** The transcript preserves original text across compaction and model-only context edits. */
export function visible(entry: SessionEntry): { type: Message["type"]; label: string; body: string } | undefined {
  if ("display" in entry && entry.display === false) {
    return;
  }
  if (entry.type === "branch_summary" || entry.type === "compaction") {
    return { type: "summary", label: entry.type === "compaction" ? "压缩摘要" : "分支摘要", body: text(entry.summary) };
  }
  if (entry.type === "custom_message" && entry.display === true) {
    return { type: "custom", label: String(entry.customType), body: text(entry.content) };
  }
  if (entry.type !== "message") {
    return;
  }
  const m = entry.message;
  if (!m || typeof m !== "object" || ("display" in m && m.display === false)) {
    return;
  }
  switch (m?.role) {
    case "assistant":
    case "user": {
      return { type: m.role, label: m.role, body: text(m.content) };
    }
    case "toolResult": {
      return { type: "tool", label: `${m.toolName}${m.isError ? " · error" : ""}`, body: text(m.content) };
    }
    case "bashExecution": {
      if (!m.excludeFromContext) {
        return { type: "tool", label: "bash", body: `$ ${m.command}\n${m.output}` };
      }
      return;
    }
    case "custom": {
      if (m.display === true) {
        return { type: "custom", label: String(m.customType), body: text(m.content) };
      }
    }
  }
  return;
}
