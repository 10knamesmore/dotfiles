import { readFile, realpath } from "node:fs/promises";
import { generateUnifiedPatch, withFileMutationQueue, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { displayPath, patchHeader } from "./patch.ts";

export interface PatchFileChange {
  path: string;
  destination?: string;
  existsAfter: boolean;
  /** Unified diff, including both path headers even for an empty file or a pure move. */
  diff: string;
}

export interface PatchDetails {
  status: "applying" | "applied" | "cancelled" | "failed";
  changes: PatchFileChange[];
}

interface PatchResult {
  details: PatchDetails;
  text: string;
  isError: boolean;
}

function targets(patch: string, cwd: string) {
  const paths = new Set<string>();
  const moves = new Map<string, string>();
  const reused = new Set<string>();
  let source: string | undefined;
  for (const line of patch.split("\n")) {
    const header = patchHeader(line, cwd);
    if (!header) {
      continue;
    }
    const { operation, path } = header;
    if (paths.has(path)) {
      reused.add(path);
    }
    paths.add(path);
    if (operation === "Move" && source) {
      moves.set(source, path);
    }
    source = operation === "Update" ? path : undefined;
  }
  // Snapshots alone cannot tell which operation produced a reused path after a partial failure.
  for (const [path, destination] of moves) {
    if (reused.has(path) || reused.has(destination)) {
      moves.delete(path);
    }
  }
  return { paths: [...paths], moves };
}

/** Hold the file locks through both snapshots so the displayed diff belongs to this call. */
export async function runPatch(
  pi: ExtensionAPI,
  patch: string,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<PatchResult> {
  const { paths, moves } = targets(patch, cwd);
  // Resolve aliases before nesting locks: two names for one file must not lock it twice.
  const files = [...new Set(await Promise.all(paths.map(mutationPath)))].sort();
  const apply = async (index: number): Promise<PatchResult> => {
    if (signal?.aborted) {
      return cancelled();
    }
    const file = files[index];
    if (file !== undefined) {
      return withFileMutationQueue(file, () => apply(index + 1));
    }
    const before = new Map(await Promise.all(paths.map(async (path) => [path, await fileContents(path)] as const)));
    if (signal?.aborted) {
      return cancelled();
    }

    let status: PatchDetails["status"];
    let text: string;
    try {
      const result = await pi.exec("codex", ["--codex-run-as-apply-patch", patch], { cwd, signal });
      if (result.killed) {
        status = "cancelled";
      } else if (result.code === 0) {
        status = "applied";
      } else {
        status = "failed";
      }
      text =
        [result.stdout, result.stderr].filter(Boolean).join("\n") ||
        `codex apply_patch ${status} (exit ${result.code}).`;
    } catch (error) {
      status = signal?.aborted ? "cancelled" : "failed";
      text = String(error);
    }

    // A nonzero exit or cancellation can follow successful writes. Check every path without the aborted signal.
    const after = new Map<string, string | null>();
    const errors: string[] = [];
    const snapshots = await Promise.allSettled(paths.map(fileContents));
    for (const [i, snapshot] of snapshots.entries()) {
      if (snapshot.status === "fulfilled") {
        after.set(paths[i]!, snapshot.value);
      } else {
        errors.push(`Could not verify ${paths[i]}: ${snapshot.reason}`);
      }
    }
    const changes = changedFiles(before, after, moves, cwd);
    return {
      details: { status, changes },
      text: [text, ...errors].join("\n"),
      isError: status !== "applied" || errors.length > 0,
    };
  };
  return apply(0);
}

function cancelled(): PatchResult {
  return { details: { status: "cancelled", changes: [] }, text: "Patch cancelled before execution.", isError: true };
}

function changedFiles(
  before: Map<string, string | null>,
  after: Map<string, string | null>,
  moves: Map<string, string>,
  cwd: string,
): PatchFileChange[] {
  const completed = new Map<string, string>();
  const moved = new Set<string>();
  for (const [path, destination] of moves) {
    // An overwritten destination needs its own diff against its previous contents.
    if (
      before.get(path) != null &&
      after.get(path) === null &&
      before.get(destination) === null &&
      after.get(destination) != null
    ) {
      completed.set(path, destination);
      moved.add(destination);
    }
  }
  const changes: PatchFileChange[] = [];
  for (const [path, original] of before) {
    if (moved.has(path)) {
      continue;
    }
    const destination = completed.get(path);
    const current = after.get(destination ?? path);
    if (current === undefined || (!destination && current === original)) {
      continue;
    }
    const from = original === null ? "/dev/null" : displayPath(path, cwd);
    const to = current === null ? "/dev/null" : displayPath(destination ?? path, cwd);
    const diff = generateUnifiedPatch(from, original ?? "", current ?? "").replace(/^\+\+\+ .*$/m, () => `+++ ${to}`);
    changes.push({ path, destination, existsAfter: current !== null, diff });
  }
  return changes;
}

async function fileContents(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function mutationPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return path;
    }
    throw error;
  }
}
