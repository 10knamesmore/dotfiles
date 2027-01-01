import type { BashToolDetails } from "@earendil-works/pi-coding-agent";
import type { BackgroundTerminal } from "./terminal.js";

export interface BashResultDetails extends BashToolDetails {
  background?: BackgroundStart;
  sudoApproval?: "pending" | "approved" | "denied";
  emptyOutput?: boolean;
  exitCode?: number;
}

/** The launch metadata persisted in tool results and exit messages. */
export interface BackgroundStart {
  pid: number;
  logPath: string;
  command: string;
  startedAt: number;
}

export interface BackgroundExit {
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  error?: string;
  endedAt: number;
}

export interface BackgroundProcess {
  started: BackgroundStart;
  terminal: BackgroundTerminal;
  timeout?: NodeJS.Timeout;
  exit?: BackgroundExit;
}

/** Mutable state for one Pi session. Completed processes remain available to the output browser. */
export interface BackgroundSession {
  active: boolean;
  processes: BackgroundProcess[];
  listeners: Set<() => void>;
}

export function createBackgroundSession(): BackgroundSession {
  return { active: true, processes: [], listeners: new Set() };
}

export function runningProcesses(session: BackgroundSession): BackgroundProcess[] {
  return session.processes.filter((process) => process.exit === undefined);
}

export function publishProcesses(session: BackgroundSession): void {
  for (const listener of session.listeners) {
    listener();
  }
}

export function subscribeToProcesses(session: BackgroundSession, listener: () => void): () => void {
  session.listeners.add(listener);
  return () => session.listeners.delete(listener);
}
