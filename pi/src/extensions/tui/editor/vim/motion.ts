import type { Component } from "@earendil-works/pi-tui";
import { MatchPoint, TextLines, type Line, type Point } from "./text.ts";

export type { Point } from "./text.ts";

type Range = { start: Point; end: Point };

const pairs = "()[]{}";

function firstNonblank(line: Line): Point {
  return line.cells.find((cell) => cell.kind !== "space")?.point ?? line.point(0);
}

export class Motion {
  private text: TextLines;
  private lastSearch?: { query: string; wholeWord: boolean; matches: Range[] };
  private find?: { char: string; direction: number; till: boolean };

  /** Without a source document, each physical terminal row is one logical line. */
  constructor(lines: readonly string[], document?: Component) {
    this.text = new TextLines(lines, document);
  }

  get lines() {
    return this.text.lines;
  }

  /** Retain the last character search for ; and , across renders. */
  update(lines: readonly string[], document: Component) {
    if (this.lines !== lines || this.text.document !== document) {
      this.text = this.text.update(lines, document);
      this.lastSearch = undefined;
    }
  }

  private row(row: number) {
    return Math.max(0, Math.min(row, this.lines.length - 1));
  }

  clamp(p: Point): Point {
    const row = this.row(p.row);
    const line = this.text.screen(row);
    return line.point(line.index({ row, col: p.col }));
  }

  /** Exclusive terminal column after the grapheme, or zero on an empty row. */
  end(p: Point): number {
    if (p instanceof MatchPoint) {
      return p.after;
    }
    const row = this.row(p.row);
    const line = this.text.screen(row);
    return line.cells[line.index({ row, col: p.col })]?.end ?? 0;
  }

  /** Inclusive screen rows belonging to one logical line. */
  lineRange(row: number): [number, number] {
    return this.text.range(this.row(row));
  }

  private vertical(row: number, delta: number) {
    const direction = Math.sign(delta);
    for (let n = Math.abs(delta); n > 0; n--) {
      const [first, last] = this.lineRange(row);
      const next = direction > 0 ? last + 1 : first - 1;
      if (next < 0 || next >= this.lines.length) {
        break;
      }
      row = next;
    }
    return delta < 0 ? this.lineRange(row)[0] : row;
  }

  /** Pass undefined for an uncounted motion; 1j and j differ on wrapped lines. */
  move(p: Point, key: string, count: number | undefined, desiredCol: number): Point {
    p = this.clamp(p);
    if (!this.lines.length) {
      return p;
    }
    const n = count ?? 1;
    switch (key) {
      case "j":
      case "k":
      case "gj":
      case "gk":
      case "J":
      case "K": {
        const delta = (key.toLowerCase().endsWith("j") ? n : -n) * (key === "J" || key === "K" ? 7 : 1);
        const logical = count !== undefined && (key === "j" || key === "k");
        const row = logical ? this.vertical(p.row, delta) : this.row(p.row + delta);
        return this.clamp({ row, col: desiredCol });
      }
      case "gg":
      case "G": {
        const row = count === undefined && key === "G" ? this.row(Infinity) : this.vertical(0, n - 1);
        return firstNonblank(this.text.line(row));
      }
      case "$":
      case "E": {
        const line = this.text.line(this.vertical(p.row, n - 1));
        return line.point(line.cells.length - 1);
      }
      case "^":
      case "B":
      case "+": {
        return firstNonblank(this.text.line(p.row));
      }
      case "0": {
        return { row: this.lineRange(p.row)[0], col: 0 };
      }
      case "h":
      case "l": {
        const line = this.text.line(p.row, "display");
        const i = line.index(p) + (key === "l" ? n : -n);
        return line.point(Math.max(0, Math.min(i, line.cells.length - 1)));
      }
      case "w":
      case "b":
      case "e": {
        return this.byWord(p, key, n);
      }
      case "{":
      case "}": {
        return this.paragraph(p, key === "}" ? 1 : -1, n);
      }
      case "%": {
        return count === undefined ? this.matchPair(p) : this.percent(p, count);
      }
      case ";":
      case ",": {
        return this.findChar(p, n, true, key === ",");
      }
      default: {
        if (key.length > 1 && /^[ftT]/u.test(key)) {
          this.find = { char: key.slice(1), direction: key[0] === "T" ? -1 : 1, till: key[0] !== "f" };
          return this.findChar(p, n, false, false);
        }
        return p;
      }
    }
  }

  private findChar(p: Point, count: number, repeat: boolean, reverse: boolean): Point {
    if (!this.find) {
      return p;
    }
    const { char, till, direction } = this.find;
    const step = reverse ? -direction : direction;
    const line = this.text.line(p.row, "display");
    // A repeated t/T must get past the adjacent target that stopped the previous motion.
    const start = line.index(p) + step * (repeat && till ? 2 : 1);
    for (let i = start; line.cells[i]; i += step) {
      if (line.cells[i]!.char === char && --count === 0) {
        return line.point(till ? i - step : i);
      }
    }
    return p;
  }

  private byWord(p: Point, key: "w" | "b" | "e", count: number): Point {
    const step = key === "b" ? -1 : 1;
    let line = this.text.line(p.row, "display");
    let i = line.index(p) + step;
    while (true) {
      for (; line.cells[i]; i += step) {
        if (line.cells[i]!.kind === "space") {
          continue;
        }
        if (line.boundary(key === "e" ? i + 1 : i) && --count === 0) {
          return line.point(i);
        }
      }
      const next = step > 0 ? line.last + 1 : line.first - 1;
      if (next < 0 || next >= this.lines.length) {
        return line.point(step > 0 ? line.cells.length - 1 : 0);
      }
      line = this.text.line(next, "display");
      if (!line.cells.length && key !== "e" && --count === 0) {
        return line.point(0);
      }
      i = step > 0 ? 0 : line.cells.length - 1;
    }
  }

  private paragraph(p: Point, step: number, count: number): Point {
    let line = this.text.line(p.row);
    let content = false;
    while (true) {
      if (line.text.trim()) {
        content = true;
      } else if (content) {
        if (--count === 0) {
          return line.point(0);
        }
        content = false;
      }
      const next = step > 0 ? line.last + 1 : line.first - 1;
      if (next < 0 || next >= this.lines.length) {
        return line.point(step > 0 ? line.cells.length - 1 : 0);
      }
      line = this.text.line(next);
    }
  }

  private percent(p: Point, count: number): Point {
    if (count > 100) {
      return p;
    }
    const starts: number[] = [];
    for (let row = 0; row < this.lines.length; row = this.lineRange(row)[1] + 1) {
      starts.push(row);
    }
    return firstNonblank(this.text.line(starts[Math.ceil((starts.length * count) / 100) - 1] ?? 0));
  }

  private matchPair(p: Point): Point {
    let line = this.text.line(p.row, "display");
    let i = line.index(p);
    while (line.cells[i] && !pairs.includes(line.cells[i]!.char)) {
      i++;
    }
    if (!line.cells[i]) {
      return p;
    }
    const char = line.cells[i]!.char;
    const pair = pairs.indexOf(char);
    const step = pair % 2 === 0 ? 1 : -1;
    const target = pairs[pair + step]!;
    let depth = 1;
    i += step;
    while (true) {
      for (; line.cells[i]; i += step) {
        const current = line.cells[i]!.char;
        if (current === char) {
          depth++;
        }
        if (current === target && --depth === 0) {
          return line.point(i);
        }
      }
      const next = step > 0 ? line.last + 1 : line.first - 1;
      if (next < 0 || next >= this.lines.length) {
        return p;
      }
      line = this.text.line(next, "display");
      i = step > 0 ? 0 : line.cells.length - 1;
    }
  }

  /** Both endpoints are inclusive. An inner word can also be a run of whitespace. */
  word(p: Point): (Range & { text: string }) | undefined {
    p = this.clamp(p);
    let line = this.text.line(p.row);
    const source = line.cells[line.index(p)]?.point;
    if (source?.row !== p.row || source.col !== p.col) {
      line = this.text.screen(p.row);
    }
    let first = line.index(p);
    if (first < 0) {
      return;
    }
    let last = first;
    while (!line.boundary(first)) {
      first--;
    }
    while (!line.boundary(last + 1)) {
      last++;
    }
    const end = line.cells[last]!;
    const text = line.text.slice(line.cells[first]!.offset, end.offset + end.char.length);
    return { start: line.point(first), end: end.point, text };
  }

  get searchReady() {
    return this.text.searchReady;
  }

  prepareSearch() {
    this.text.searchLines(512);
  }

  /** Literal matches in document order, with inclusive grapheme endpoints. */
  search(query: string, wholeWord = false): Range[] {
    if (!query) {
      return [];
    }
    if (this.lastSearch?.query === query && this.lastSearch.wholeWord === wholeWord) {
      return this.lastSearch.matches;
    }
    const sensitive = /\p{Lu}/u.test(query);
    const needle = sensitive ? query : query.toLowerCase();
    const matches: Range[] = [];
    for (const line of this.text.searchLines()) {
      const text = sensitive ? line.text : line.lowercase;
      let i = 0;
      for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
        const end = at + needle.length;
        if (!wholeWord) {
          const first = line.matchPoint(at, needle.length === 1 ? "both" : "start");
          const last = needle.length === 1 ? first : line.matchPoint(end - 1, "end");
          if (first && last) {
            matches.push({ start: first, end: last });
          }
          continue;
        }
        const { cells } = line;
        while (cells[i] && cells[i]!.offset < at) {
          i++;
        }
        if (cells[i]?.offset !== at) {
          continue;
        }
        const first = i;
        while (cells[i + 1] && cells[i + 1]!.offset < end) {
          i++;
        }
        if (cells[i]!.offset + cells[i]!.char.length !== end) {
          continue;
        }
        if (!line.boundary(first) || !line.boundary(i + 1)) {
          continue;
        }
        matches.push({ start: line.point(first), end: line.point(i) });
      }
    }
    this.lastSearch = { query, wholeWord, matches };
    return matches;
  }
}
