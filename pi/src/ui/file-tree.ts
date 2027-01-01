import { stripTerminalSequences } from "@earendil-works/pi-tui";

export type FileTreeRow<T> = { branch: string; continuation: string } & (
  | { kind: "file"; item: T; depth: number }
  | { kind: "directory"; key: string; label: string; closed: boolean; items: T[] }
);

/** Directory labels include their separators. A leaf keeps every segment not shown by its ancestors. */
export function fileTree<T>(
  items: readonly T[],
  directories: (item: T) => readonly string[],
  folded: ReadonlySet<string>,
  indent = "",
): FileTreeRow<T>[] {
  const rows: FileTreeRow<T>[] = [];
  const entries = items.map((item) => ({ item, parts: directories(item) }));
  function visit(siblings: typeof entries, depth: number, pad: string) {
    // Insertion order places each folder at its first occurrence. Repeated reads stay separate leaves.
    const groups = new Map<string | number, typeof entries>();
    for (const [i, entry] of siblings.entries()) {
      const key = entry.parts[depth] ?? i;
      const group = groups.get(key);
      if (group) {
        group.push(entry);
      } else {
        groups.set(key, [entry]);
      }
    }
    let remaining = groups.size;
    for (const group of groups.values()) {
      const last = --remaining === 0;
      const branch = pad + (last ? "└─ " : "├─ ");
      const continuation = pad + (last ? "   " : "│  ");
      const { item, parts } = group[0]!;
      if (group.length === 1) {
        rows.push({ kind: "file", item, depth, branch, continuation });
        continue;
      }
      let end = depth + 1;
      while (end < parts.length && group.every((entry) => entry.parts[end] === parts[end])) {
        end++;
      }
      const key = stripTerminalSequences(parts.slice(0, end).join(""));
      const closed = folded.has(key);
      rows.push({
        kind: "directory",
        key,
        label: parts.slice(depth, end).join("").trimEnd(),
        closed,
        items: group.map((entry) => entry.item),
        branch,
        continuation,
      });
      if (!closed) {
        visit(group, end, continuation);
      }
    }
  }
  visit(entries, 0, indent);
  return rows;
}
