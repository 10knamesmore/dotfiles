import { NEOVIM_LOCATION_CHANGED } from "@dotfiles/pi-ui/prompt-editor";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Editor, NeovimLocation } from "./rpc.ts";

export interface Pairing {
  editor: Editor;
  location: NeovimLocation;
}

export const REQUEST_NEOVIM_PAIRING = "dotfiles:neovim:request-pairing";

export function currentPairing(pi: ExtensionAPI): Pairing | undefined {
  let pairing: Pairing | undefined;
  pi.events.emit(REQUEST_NEOVIM_PAIRING, (value: Pairing) => {
    pairing = value;
  });
  return pairing;
}

export function currentNeovimId(pi: ExtensionAPI): string | null {
  return currentPairing(pi)?.editor.instance.instance_id ?? null;
}

/** The status event only signals a change. Read the current pairing even when notifications were batched. */
export function nvimLocationSource(pi: ExtensionAPI) {
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  return {
    getSnapshot: () => currentPairing(pi)?.location ?? null,
    subscribe(changed: () => void) {
      listeners.add(changed);
      stop ??= pi.events.on(NEOVIM_LOCATION_CHANGED, () => {
        for (const notify of listeners) {
          notify();
        }
      });
      return () => {
        listeners.delete(changed);
        if (!listeners.size) {
          stop?.();
          stop = undefined;
        }
      };
    },
  };
}
