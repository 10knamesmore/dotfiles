import { resolve } from "node:path";
import { createLinks, type Callbacks } from "@dotfiles/tlink";
import { hyperlink, type TUI } from "@earendil-works/pi-tui";
import { HtmlPreview } from "./html-preview.ts";

// OSC 8 links do not nest. A row may already contain Markdown links or independent buttons.
export function linkGaps(line: string, url: string): string {
  if (!line.includes("\x1b]8;")) {
    return hyperlink(line, url);
  }
  return line
    .split(/(\x1b\]8;[^\x1b]*\x1b\\.*?\x1b\]8;;\x1b\\)/g)
    .map((part, i) => (!part || i % 2 ? part : hyperlink(part, url)))
    .join("");
}

// Each extension can load its own copy of this module. The terminal survives renderer switches.
const receiverKey = Symbol.for("dotfiles.pi.terminal-links");
type LinkedTerminal = TUI["terminal"] & { [receiverKey]?: Callbacks };

/** One listener follows the editor session, including switches between renderers. */
export async function createTerminalLinks(cwd: string, onError: (error: Error) => void) {
  if (process.env.TERM_PROGRAM !== "rex" && !process.env.KITTY_WINDOW_ID) {
    return;
  }
  const links = await createLinks({ cwd });
  const callbacks = await links.callbacks({ onError }).catch(onError);
  const preview = new HtmlPreview();
  const htmlLinks = new Map<string, string>();
  let attached: LinkedTerminal | undefined;
  return {
    file(path: string, options: { cwd: string; line?: number }) {
      if (!/\.html?$/i.test(path) || !callbacks || callbacks.closed) {
        return links.file(path, options);
      }
      const absolute = resolve(cwd, options.cwd, path);
      let url = htmlLinks.get(absolute);
      if (!url) {
        url = callbacks.register(preview.opener(absolute)).url;
        htmlLinks.set(absolute, url);
      }
      return url;
    },
    attach(tui: TUI) {
      if (!callbacks || callbacks.closed) {
        return;
      }
      if (attached) {
        delete attached[receiverKey];
      }
      attached = tui.terminal;
      attached[receiverKey] = callbacks;
    },
    async close() {
      if (attached && attached[receiverKey] === callbacks) {
        delete attached[receiverKey];
      }
      // The event consumer already reports an unexpected listener exit through onError.
      if (callbacks && !callbacks.closed) {
        await callbacks.close().catch(onError);
      }
      await preview.close().catch(onError);
    },
  };
}

type Binding = {
  receiver: Callbacks;
  activate: () => void;
  registration: ReturnType<Callbacks["register"]>;
};

/** Keys are local to the component. Repainting a button keeps its URL and replaces its action. */
export class LinkScope {
  private readonly bindings = new Map<string, Binding>();
  private disposed = false;

  constructor(private readonly tui: TUI) {}

  url(id: string, activate: () => void): string | undefined {
    const receiver = (this.tui.terminal as LinkedTerminal)[receiverKey];
    if (this.disposed || this.tui.mode !== "regular" || !receiver || receiver.closed) {
      return;
    }
    const previous = this.bindings.get(id);
    if (previous?.receiver === receiver) {
      previous.activate = activate;
      return previous.registration.url;
    }
    previous?.registration.dispose();
    const registration = receiver.register(() => {
      const binding = this.bindings.get(id);
      if (this.tui.mode === "regular" && binding?.registration === registration) {
        return binding.activate();
      }
    });
    this.bindings.set(id, { receiver, activate, registration });
    return registration.url;
  }

  retain(ids: ReadonlySet<string>): void {
    for (const [id, binding] of this.bindings) {
      if (ids.has(id)) {
        continue;
      }
      binding.registration.dispose();
      this.bindings.delete(id);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.retain(new Set());
  }
}
