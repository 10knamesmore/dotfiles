import { relative, resolve } from "node:path";

export type Operation = "Add" | "Delete" | "Update" | "Move";

export function patchHeader(line: string, cwd: string): { operation: Operation; path: string } | undefined {
  // A leading space marks a context line, even when its contents look like a file header.
  const header = /^\*\*\* (?:(Add|Delete|Update) File|Move to): (.+)$/.exec(line.trimEnd());
  if (!header) {
    return;
  }
  return { operation: (header[1] ?? "Move") as Operation, path: resolve(cwd, header[2]!) };
}

export function displayPath(path: string, cwd: string): string {
  const local = relative(cwd, path);
  return local && !local.startsWith("../") ? local : path;
}
