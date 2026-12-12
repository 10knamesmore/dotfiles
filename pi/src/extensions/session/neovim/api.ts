import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface NeovimTarget {
  instance_id: string;
  pairing_id: string;
}

export const REQUEST_NEOVIM_TARGET = "dotfiles:neovim:request-target";

/** Pi dispatches events synchronously. Without a paired UI session the target stays null. */
export function currentNeovim(pi: ExtensionAPI): NeovimTarget | null {
  let target: NeovimTarget | null = null;
  pi.events.emit(REQUEST_NEOVIM_TARGET, (value: NeovimTarget) => {
    target = value;
  });
  return target;
}
