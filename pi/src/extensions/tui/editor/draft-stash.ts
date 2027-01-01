import type { CustomEditor, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { Annotations } from "./annotations/draft.ts";

export function registerDraftStash(pi: ExtensionAPI, current: () => Annotations | undefined) {
  function restoreDraft(ui: ExtensionContext["ui"]): void {
    const state = current();
    const draft = state?.stashed.at(-1);
    if (!state || !draft) {
      ui.notify("No stashed drafts", "info");
      return;
    }
    if (ui.getEditorText() !== "" || state.notes.length) {
      ui.notify("Empty the editor or stash the current draft with Ctrl+S first", "warning");
      return;
    }
    state.replace(draft.notes);
    ui.setEditorText(draft.text);
    state.stashed.pop();
    ui.notify(`Draft restored (${state.stashed.length} remaining)`, "info");
  }

  pi.registerCommand("stash", {
    description: "Restore the latest draft (Ctrl+S to stash)",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        return;
      }
      if (args !== "") {
        ctx.ui.notify("Usage: /stash", "warning");
        return;
      }
      restoreDraft(ctx.ui);
    },
  });

  return function installDraftStashShortcut(editor: CustomEditor, ui: ExtensionContext["ui"]): void {
    const onExtensionShortcut = editor.onExtensionShortcut;
    editor.onExtensionShortcut = (data) => {
      const state = current();
      if (!state || !matchesKey(data, "ctrl+s")) {
        return onExtensionShortcut?.(data) ?? false;
      }
      const draft = ui.getEditorText();
      if (draft === "" && !state.notes.length) {
        restoreDraft(ui);
      } else {
        state.stashed.push(state.take(draft));
        ui.setEditorText("");
        ui.notify(`Draft stashed (${state.stashed.length} saved)`, "info");
      }
      return true;
    };
  };
}
