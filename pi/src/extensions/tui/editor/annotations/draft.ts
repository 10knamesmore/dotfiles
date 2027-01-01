import { truncateToWidth } from "@earendil-works/pi-tui";
import type { SelectionSnapshot } from "@dotfiles/pi-ui/selection";
import type { Anchor } from "./locations.ts";

export interface Quote {
  text: string;
  source: string;
  anchors: Anchor[];
}

export interface Annotation extends Quote {
  id: number;
  comment: string;
}

export interface Draft {
  text: string;
  notes: Annotation[];
}

export function describe(snapshot: SelectionSnapshot, roles: readonly string[]) {
  const spans: { title: string; start?: number; end?: number }[] = [];
  for (const [i, part] of snapshot.parts.entries()) {
    const { location, language } = part;
    const title = location?.path ?? (language ? `${roles[i]} · ${language}` : (roles[i] ?? "Transcript"));
    const prev = spans.at(-1);
    if (prev && prev.title === title) {
      if (prev.end === location?.line) {
        continue;
      }
      if (prev.end && location?.line === prev.end + 1) {
        prev.end++;
        continue;
      }
    }
    spans.push({ title, start: location?.line, end: location?.line });
  }
  return spans
    .map(
      ({ title, start, end }) =>
        title.replace(/[\r\n]/g, " ") + (start ? `#L${start}${end !== start ? `–L${end}` : ""}` : ""),
    )
    .join(" → ");
}

const heading = "## Annotations · cite by number, e.g. [#1]";

/** A single ordinary user message survives queuing, transcript reload and external editing. */
export function compose({ text, notes }: Draft): string {
  if (!notes.length) {
    return text;
  }
  const blocks = notes.map(({ id, source, text, comment }) => {
    let fence = "```";
    while (text.includes(fence)) {
      fence += "`";
    }
    const body = `### [#${id}] ${source}\n${fence}text\n${text}\n${fence}`;
    return comment
      ? `${body}\n${comment
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")}`
      : body;
  });
  return [text, heading, ...blocks].filter(Boolean).join("\n\n");
}

/** Only consume a complete annotation section. Unrecognized edits stay in the plain text. */
export function parseDraft(value: string): Draft | undefined {
  const pos = value.indexOf(heading + "\n\n");
  if (pos < 0 || (pos > 0 && !value.slice(0, pos).endsWith("\n\n"))) {
    return;
  }
  const lines = value
    .slice(pos + heading.length + 2)
    .trimEnd()
    .split("\n");
  const notes: Annotation[] = [];
  let i = 0;
  while (i < lines.length) {
    const label = /^### \[#([1-9]\d*)\] (.+)$/.exec(lines[i++]!);
    const fence = /^(`{3,})text$/.exec(lines[i++]!)?.[1];
    if (!label || !fence || notes.some((note) => note.id === Number(label[1]))) {
      return;
    }
    const end = lines.indexOf(fence, i);
    if (end < i) {
      return;
    }
    const text = lines.slice(i, end).join("\n");
    i = end + 1;
    const comments: string[] = [];
    while (lines[i]?.startsWith("> ")) {
      comments.push(lines[i++]!.slice(2));
    }
    notes.push({ id: Number(label[1]), source: label[2]!, text, anchors: [], comment: comments.join("\n") });
    while (lines[i] === "") {
      i++;
    }
  }
  return notes.length ? { text: value.slice(0, pos).trimEnd(), notes } : undefined;
}

export function historyPreview(notes: Annotation[], width: number) {
  const preview = notes.map((note) => {
    const label = `[#${note.id}] ${note.source} · ${note.comment || note.text}`
      .replace(/\s+/g, " ")
      .replaceAll("`", "ʼ");
    return "`" + truncateToWidth(label, Math.max(8, width - 2)) + "`";
  });
  return [`**Annotations · ${notes.length}**`, ...preview].join("\n\n");
}

export class Annotations {
  notes: Annotation[] = [];
  readonly stashed: Draft[] = [];
  private readonly pending: { message: string; draft: Draft }[] = [];
  private readonly history = new WeakMap<object, Annotation[]>();
  private next = 1;
  hover?: Annotation;
  collapsed = false;
  first = 0;

  add(quote: Quote, comment = "") {
    const note = { ...quote, comment, id: this.next++ };
    this.notes.push(note);
    this.first = Infinity;
    this.collapsed = false;
    return note;
  }

  remove(note: Annotation) {
    this.notes = this.notes.filter((item) => item !== note);
    this.hover = undefined;
    if (!this.notes.length) {
      this.next = 1;
    }
  }

  replace(notes: Annotation[]) {
    this.notes = notes;
    this.next = Math.max(0, ...notes.map((note) => note.id)) + 1;
    this.first = 0;
    this.collapsed = false;
    this.hover = undefined;
  }

  take(text: string): Draft {
    const notes = this.notes;
    this.replace([]);
    return { text, notes };
  }

  submit(text: string) {
    if (!this.notes.length || /^[!/]/.test(text.trimStart())) {
      return text;
    }
    const draft = this.take(text);
    const message = compose(draft);
    this.pending.push({ message, draft });
    return message;
  }

  /** Associate the snapshot with one rendered user message, even if the same prompt is sent twice. */
  bind(owner: object, text: string, historical: boolean, notes: Annotation[]) {
    if (this.history.has(owner)) {
      return;
    }
    const index = historical ? -1 : this.pending.findIndex((item) => item.message === text);
    this.history.set(owner, index < 0 ? notes : this.pending.splice(index, 1)[0]!.draft.notes);
  }

  thread(owner: object): Annotation[] {
    return this.history.get(owner) ?? [];
  }

  /** Pi joins steering, follow-up and the current draft with blank lines before calling setText.
   * Recover only complete, pending messages, before the native editor expands tabs. */
  restore(value: string, current: string) {
    if (!this.pending.length || !value) {
      return value;
    }
    const suffix = current.trim() ? `\n\n${current}` : "";
    if (!value.endsWith(suffix)) {
      return value;
    }
    const queued = value.slice(0, value.length - suffix.length);
    const notes: Annotation[] = [];
    const parts: string[] = [];
    let from = 0;
    while (from < queued.length) {
      let at = queued.length;
      let match: (typeof this.pending)[number] | undefined;
      for (const item of this.pending) {
        const start = queued.indexOf(item.message, from);
        const end = start + item.message.length;
        if (start < 0 || start > at || (match && start === at && item.message.length <= match.message.length)) {
          continue;
        }
        if (start !== from && queued.slice(start - 2, start) !== "\n\n") {
          continue;
        }
        if (end !== queued.length && !queued.startsWith("\n\n", end)) {
          continue;
        }
        at = start;
        match = item;
      }
      if (!match) {
        break;
      }
      if (at > from) {
        parts.push(queued.slice(from, at - 2));
      }
      if (match.draft.text) {
        parts.push(match.draft.text);
      }
      notes.push(...match.draft.notes);
      this.pending.splice(this.pending.indexOf(match), 1);
      from = at + match.message.length + 2;
    }
    if (!notes.length) {
      return value;
    }
    if (from < queued.length) {
      parts.push(queued.slice(from));
    }
    if (suffix) {
      parts.push(current);
    }
    const taken = new Set(this.notes.map((note) => note.id));
    let next = Math.max(0, ...taken, ...notes.map((note) => note.id)) + 1;
    const merged = notes.map((note) => {
      const id = taken.has(note.id) ? next++ : note.id;
      taken.add(id);
      return { ...note, id };
    });
    this.replace([...merged, ...this.notes]);
    return parts.join("\n\n");
  }
}
