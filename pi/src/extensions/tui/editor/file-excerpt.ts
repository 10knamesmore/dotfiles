import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { SourceFile } from "@dotfiles/pi-ui/selection";

export type FileExcerpt = { file: SourceFile; text: string; ranges: [number, number][] } | { error: string };

function parseRanges(lines: string | undefined, count: number): [number, number][] {
  if (lines === undefined) {
    return count ? [[1, count]] : [];
  }
  const ranges = lines.split(",").map<[number, number]>((part) => {
    const [from, to = from] = part.split("-");
    const start = Number(from);
    const end = Number(to);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new Error(`Invalid line range: ${part.trim()}`);
    }
    if (end > count) {
      throw new Error(`Line ${end} is past the end of the file (${count} lines).`);
    }
    return [start, end];
  });
  ranges.sort(([a], [b]) => a - b);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = merged.at(-1);
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

export function readExcerpt(cwd: string, path: string, lines?: string): FileExcerpt {
  try {
    if (!path) {
      throw new Error("Missing file path.");
    }
    if (path.startsWith("~/")) {
      path = resolve(homedir(), path.slice(2));
    }
    const absolute = resolve(cwd, path);
    if (!statSync(absolute).isFile()) {
      throw new Error("Expected a regular file.");
    }
    const content = readFileSync(absolute, "utf8");
    if (content.includes("\0")) {
      throw new Error("Expected a text file.");
    }
    const source = content.split(/\r\n?|\n/u);
    if (source.at(-1) === "") {
      source.pop();
    }
    const ranges = parseRanges(lines, source.length);
    const text = ranges.map(([start, end]) => source.slice(start - 1, end).join("\n")).join("\n");
    return { file: { cwd, path }, text, ranges };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
