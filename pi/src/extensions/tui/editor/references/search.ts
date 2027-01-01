import { isDeepStrictEqual } from "node:util";
import { loadNative, type FuzzyMatcher } from "@dotfiles/pi-native";
import type { Candidate, Source } from "./types.js";

interface Match {
  field: string;
  positions: number[];
  score: number;
  rank: number;
}

function compare(a: Match, b: Match) {
  return b.rank - a.rank || b.score - a.score;
}

export interface Row {
  item: Candidate;
  key: string;
  match?: Match;
}

/** Keep one native index per batch so a late LSP reply never rebuilds Git history. */
export class Candidates {
  private readonly fields: { item: Candidate; text: string }[] = [];
  private readonly matcher: FuzzyMatcher;

  constructor(private readonly items: Candidate[]) {
    for (const item of items) {
      const values = new Set([
        item.name,
        item.type,
        item.detail,
        ...(item.columns ?? []),
        item.status,
        ...(item.fields ?? []),
      ]);
      for (const text of values) {
        if (text) {
          this.fields.push({ item, text });
        }
      }
    }
    const { FuzzyMatcher } = loadNative();
    this.matcher = new FuzzyMatcher(this.fields.map(({ text }) => text));
  }

  matches(items: Candidate[]): boolean {
    if (this.items === items) {
      return true;
    }
    if (items.length !== this.items.length) {
      return false;
    }
    return items.every((item, i) => {
      const old = this.items[i]!;
      if (item === old) {
        return true;
      }
      if (item.provider === "pi" || item.provider === "git") {
        return false;
      }
      return (
        item.id === old.id &&
        item.type === old.type &&
        item.name === old.name &&
        item.status === old.status &&
        item.detail === old.detail &&
        isDeepStrictEqual(item.fields, old.fields) &&
        isDeepStrictEqual(item.columns, old.columns)
      );
    });
  }

  filter(query: string, type?: string): Row[] {
    const best = new Map<Candidate, Match>();
    if (query) {
      const normalized = query.toLowerCase();
      for (const { index, positions, score } of this.matcher.find(query)) {
        const { item, text } = this.fields[index]!;
        const lower = text.toLowerCase();
        let rank = 0;
        if (lower === normalized) {
          rank = 2;
        } else if (lower.startsWith(normalized)) {
          rank = 1;
        }
        const match = { field: text, positions, score, rank };
        const previous = best.get(item);
        if (!previous || compare(match, previous) < 0) {
          best.set(item, match);
        }
      }
    }
    const rows: Row[] = [];
    for (const item of this.items) {
      if (type && type !== item.type) {
        continue;
      }
      const hit = best.get(item);
      if (query && !hit) {
        continue;
      }
      const key = `${item.provider}:${item.id}`;
      rows.push({ item, key, match: hit });
    }
    return rows;
  }
}

function interleave(editor: Row[], git: Row[], rex: Row[], pi: Row[]): Row[] {
  const current = editor.find((r) => r.item.type === "selection") ?? editor.find((r) => r.item.type === "cursor");
  const jump = editor.find((r) => r.item.type === "jump" && r.key !== current?.key);
  const rows: Row[] = [];
  if (current) {
    rows.push(current);
  }
  if (jump) {
    rows.push(jump);
  }
  const rest = editor.filter((r) => r !== current && r !== jump);
  for (let i = 0; i < Math.max(rest.length, git.length, rex.length, pi.length); i++) {
    for (const row of [git[i], rex[i], rest[i], pi[i]]) {
      if (row) {
        rows.push(row);
      }
    }
  }
  return rows;
}

export function results(
  sources: ReadonlyMap<Source, { batch?: Candidates }>,
  symbols: Candidates | undefined,
  tab: "all" | Source,
  query: string,
  type?: string,
): Row[] {
  const from = (source: Source) => sources.get(source)?.batch?.filter(query, type) ?? [];
  const editor = () => [...from("neovim"), ...(symbols?.filter(query, type) ?? [])];
  let rows: Row[];
  if (tab === "all") {
    rows = interleave(editor(), from("git"), from("rex"), from("pi"));
  } else if (tab === "neovim") {
    rows = editor();
  } else {
    rows = from(tab);
  }
  if (query) {
    rows.sort((a, b) => compare(a.match!, b.match!));
  }
  // Filter aliases before collapsing them: a Window can also be the current Jump.
  const seen = new Set<string>();
  return rows.filter(({ key }) => {
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
