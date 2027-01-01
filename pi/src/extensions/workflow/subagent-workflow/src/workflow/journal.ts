import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isRecord } from "../util.ts";
import type { WorkflowAgentResult } from "../workflow-api.d.ts";
import type { WorkflowCallIdentity, WorkflowCallScopeSegment } from "./vm.ts";

/**
 * The resolved execution environment a completed call ran under. Replay
 * requires it to match the environment the call would resolve to now.
 *
 * The fingerprint verifies STATICALLY DECLARED capability shape, not
 * implementation identity or runtime behavior. Deliberately OUTSIDE it:
 * repository contents (a workflow's own children mutate them, so hashing
 * them would invalidate the run's completed work and re-run side effects;
 * authored state that matters must be interpolated into the prompt), extension
 * implementation changes (an upgrade must not discard completed work during
 * recovery), tools an extension registers dynamically during session_start (observing them requires
 * constructing a live session, which executes third-party side effects; they
 * change with extension behavior, so relevant authored state likewise belongs
 * in the prompt), and external web state (unknowable).
 */
export interface CallFingerprint {
  provider: string;
  modelId: string;
  thinkingLevel: string;
  cwd: string;
  /** Sorted, deduped tool names provided by extensions that reach the child. */
  extensionTools: string[];
}

export interface JournalEntry {
  call: WorkflowCallIdentity;
  hash: string;
  fingerprint: CallFingerprint;
  result: WorkflowAgentResult;
}

/** Latest durable success for each stable call identity. */
export type WorkflowJournal = Map<string, JournalEntry>;

export class JournalUnreadableError extends Error {
  constructor(
    readonly path: string,
    readonly lineNumber: number,
    reason: string,
  ) {
    super(
      `Cannot resume workflow: journal ${path} line ${lineNumber} ${reason}. Start a new workflow without resumeWorkflowId.`,
    );
    this.name = "JournalUnreadableError";
  }
}

export function hashAgentPayload(payload: unknown): string {
  return createHash("sha256").update(stableJson(payload)).digest("hex");
}

export function journalCallKey(call: WorkflowCallIdentity): string {
  return stableJson(call);
}

export function readJournal(path: string, events: readonly unknown[] = []): WorkflowJournal {
  const journal: WorkflowJournal = new Map();
  let contents: string | undefined;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const lines = (contents ?? "").split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      // Only successes are appended. Skipping even a partial last line could
      // dispatch a completed Subagent again and repeat its side effects.
      throw new JournalUnreadableError(path, index + 1, "is unreadable because it contains invalid JSON");
    }
    if (isJournalEntry(value)) {
      journal.set(journalCallKey(value.call), value);
      continue;
    }
    throw new JournalUnreadableError(
      path,
      index + 1,
      "is unreadable because the entry does not match the current format",
    );
  }
  // A crash can persist the child result before the journal append. Only
  // older generations can have been invalidated by edits. Invalidation always
  // replaces the journal, even when empty, so a missing file loses all history.
  const saved = new Set([...journal.values()].map((entry) => entry.result.sessionId));
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (!isRecord(event)) {
      continue;
    }
    if (event.type === "workflow_started" && contents !== undefined) {
      break;
    }
    if (event.type !== "status" && event.type !== "result") {
      continue;
    }
    const status = isRecord(event.result) ? event.result.status : event.status;
    if (status === "completed" && typeof event.id === "string" && !saved.has(event.id)) {
      throw new Error(
        `Cannot resume workflow: journal ${path} is missing completed session ${event.id}. Start a new workflow without resumeWorkflowId.`,
      );
    }
  }
  return journal;
}

/**
 * Whether `candidate` depends causally on a miss at `origin`.
 *
 * A miss invalidates later calls and branch groups in its own logical scope,
 * but never a sibling branch. This preserves successful parallel work while
 * retaining the old guarantee that a changed sequential call cannot splice in
 * a stale downstream result after a crash.
 */
export function isInCausalTail(candidate: WorkflowCallIdentity, origin: WorkflowCallIdentity): boolean {
  if (scopeStartsWith(candidate.scope, origin.scope)) {
    if (candidate.scope.length === origin.scope.length) {
      return candidate.operation >= origin.operation;
    }
    if (candidate.scope[origin.scope.length]!.operation >= origin.operation) {
      return true;
    }
  }

  // A changed branch also invalidates work after each ancestor join. Siblings
  // in the same group remain reusable, while a root call after `await
  // parallel(...)` cannot splice in state from the pre-change generation.
  for (let depth = 0; depth < origin.scope.length; depth += 1) {
    const ancestor = origin.scope.slice(0, depth);
    if (!scopeStartsWith(candidate.scope, ancestor)) {
      continue;
    }
    const groupOperation = origin.scope[depth]!.operation;
    if (candidate.scope.length === depth) {
      if (candidate.operation >= groupOperation) {
        return true;
      }
    } else if (candidate.scope[depth]!.operation > groupOperation) {
      return true;
    }
  }
  return false;
}

function scopeStartsWith(candidate: WorkflowCallScopeSegment[], prefix: WorkflowCallScopeSegment[]): boolean {
  if (candidate.length < prefix.length) {
    return false;
  }
  return prefix.every((segment, index) => {
    const other = candidate[index];
    return other?.operation === segment.operation && other.branch === segment.branch && other.kind === segment.kind;
  });
}

function isWorkflowCallIdentity(value: unknown): value is WorkflowCallIdentity {
  if (!isRecord(value)) {
    return false;
  }
  const call = value as Partial<WorkflowCallIdentity>;
  if (!Number.isSafeInteger(call.operation) || call.operation! < 0 || !Array.isArray(call.scope)) {
    return false;
  }
  return call.scope.every((segment) => {
    if (!isRecord(segment)) {
      return false;
    }
    const item = segment as Partial<WorkflowCallScopeSegment>;
    return (
      Number.isSafeInteger(item.operation) &&
      item.operation! >= 0 &&
      Number.isSafeInteger(item.branch) &&
      item.branch! >= 0 &&
      (item.kind === "parallel" || item.kind === "pipeline")
    );
  });
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isWorkflowCallIdentity(value.call) &&
    typeof value.hash === "string" &&
    isCallFingerprint(value.fingerprint) &&
    isRecord(value.result) &&
    typeof value.result.sessionId === "string" &&
    value.result.sessionId.trim().length > 0 &&
    typeof value.result.content === "string"
  );
}

export function isCallFingerprint(value: unknown): value is CallFingerprint {
  if (!isRecord(value)) {
    return false;
  }
  const fingerprint = value as Partial<CallFingerprint>;
  return (
    typeof fingerprint.provider === "string" &&
    typeof fingerprint.modelId === "string" &&
    typeof fingerprint.thinkingLevel === "string" &&
    typeof fingerprint.cwd === "string" &&
    isStringArray(fingerprint.extensionTools)
  );
}

/**
 * Human-readable per-field drift between the environment a call ran under and
 * the environment it would resolve to now. Empty when replay is sound.
 */
export function describeFingerprintDrift(persisted: CallFingerprint, current: CallFingerprint): string[] {
  const drift: string[] = [];
  const scalars = ["provider", "modelId", "thinkingLevel", "cwd"] as const;
  for (const field of scalars) {
    if (persisted[field] !== current[field]) {
      drift.push(`${field} was ${JSON.stringify(persisted[field])} and is now ${JSON.stringify(current[field])}`);
    }
  }
  const lists = ["extensionTools"] as const;
  for (const field of lists) {
    if (
      persisted[field].length !== current[field].length ||
      persisted[field].some((item, index) => item !== current[field][index])
    ) {
      drift.push(`${field} was ${JSON.stringify(persisted[field])} and is now ${JSON.stringify(current[field])}`);
    }
  }
  return drift;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function stableJson(value: unknown): string {
  if (value === undefined) {
    return "undefined";
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`)
    .join(",")}}`;
}
