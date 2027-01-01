import { AssistantMessageComponent, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, parseColor, type TUI } from "@earendil-works/pi-tui";
import { messageSource } from "@dotfiles/pi-ui/prompt-editor";
import { ReplyBody } from "./reply-body.js";

const COPY_BACKGROUNDS = {
  dark: parseColor("#403454"),
  light: parseColor("#e8def8"),
};

export interface CopyTarget {
  chunk: number;
  key: string;
  occurrence: number;
}

/** undefined selects the entire reply; a target identifies one occurrence in one text chunk. */
export function highlightCopySource(
  tui: TUI,
  theme: Theme,
  messageTimestamp: number,
  selectedTarget: () => CopyTarget | undefined,
) {
  const reply = findAssistant(tui, messageTimestamp);
  const paint = (line: string) => theme.style(line, { bg: COPY_BACKGROUNDS[theme.appearance] });
  const bodies = reply ? replyBodies(reply) : [];
  function refresh() {
    if (tui.mode !== "fullscreen") {
      return;
    }
    const target = selectedTarget();
    for (const [index, body] of bodies.entries()) {
      body.setPaint(target ? undefined : paint);
      body.setHighlight(target?.chunk === index ? { ...target, paint } : undefined);
    }
    tui.requestRender();
  }
  refresh();

  return {
    copyRenderedBlock(target: CopyTarget): string | undefined {
      return bodies[target.chunk]?.copyRenderedBlock(target);
    },
    refresh,
    dispose() {
      for (const body of bodies) {
        body.setPaint(undefined);
        body.setHighlight(undefined);
      }
      tui.requestRender();
    },
  };
}

function replyBodies(parent: Container): ReplyBody[] {
  return parent.children.flatMap((child) => {
    if (child instanceof ReplyBody) {
      return [child];
    }
    if (child instanceof Container) {
      return replyBodies(child);
    }
    return [];
  });
}

function findAssistant(parent: Pick<Container, "children">, timestamp: number): AssistantMessageComponent | undefined {
  for (let index = parent.children.length - 1; index >= 0; index -= 1) {
    const child = parent.children[index]!;
    if (child instanceof AssistantMessageComponent) {
      // Pi has no public message-to-component lookup. This field is only read for identity.
      const message = (child as unknown as { readonly lastMessage?: { timestamp: number } }).lastMessage;
      if (message?.timestamp === timestamp) {
        return child;
      }
    } else if (child instanceof Container) {
      const found = findAssistant(messageSource(child), timestamp);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}
