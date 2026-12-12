import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Editor } from "./rpc.js";

export interface NeovimTarget {
  instance_id: string;
  pairing_id: string;
}

export interface Pairing {
  target: NeovimTarget;
  editor: Editor;
}

export const REQUEST_NEOVIM_PAIRING = "dotfiles:neovim:request-pairing";

/** The synchronous reply keeps both channels tied to the same pairing. */
export function currentPairing(pi: ExtensionAPI): Pairing | undefined {
  let pairing: Pairing | undefined;
  pi.events.emit(REQUEST_NEOVIM_PAIRING, (value: Pairing) => {
    pairing = value;
  });
  return pairing;
}

export function currentNeovim(pi: ExtensionAPI): NeovimTarget | null {
  return currentPairing(pi)?.target ?? null;
}
