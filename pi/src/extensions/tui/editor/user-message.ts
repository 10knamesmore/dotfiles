import type { UserMessagePart, UserMessagePartParser } from "@dotfiles/pi-ui/prompt-editor";
import { historyPreview, parseDraft, type Annotation, type Draft } from "./annotations/draft.ts";

type Part = UserMessagePart & { notes?: Annotation[] };

function annotations(text: string): Part | undefined {
  const draft = parseDraft(text);
  if (!draft) {
    return;
  }
  const start = draft.text.length;
  return {
    start,
    notes: draft.notes,
    markdown: (width, fullscreen) => (fullscreen ? historyPreview(draft.notes, width) : text.slice(start).trimStart()),
  };
}

export class UserMessages {
  private readonly parsers: UserMessagePartParser[] = [annotations];

  register(parse: UserMessagePartParser) {
    this.parsers.push(parse);
  }

  parse(text: string) {
    const parts: Part[] = [];
    while (text) {
      const part = this.trailingPart(text);
      if (!part) {
        break;
      }
      parts.unshift(part);
      text = text.slice(0, part.start);
    }
    const draft: Draft = { text, notes: parts.flatMap((part) => part.notes ?? []) };
    return {
      draft,
      markdown(width: number, fullscreen: boolean) {
        return [text, ...parts.map((part) => part.markdown(width, fullscreen))].filter(Boolean).join("\n\n");
      },
    };
  }

  private trailingPart(text: string) {
    for (const parse of this.parsers) {
      const part = parse(text);
      if (part && part.start >= 0 && part.start < text.length) {
        return part;
      }
    }
    return undefined;
  }
}
