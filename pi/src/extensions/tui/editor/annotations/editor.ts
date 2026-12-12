import type { CustomEditor } from "@earendil-works/pi-coding-agent";
import { Annotations, compose, parseDraft, type Draft } from "./draft.js";

// Pi recreates the extension and editor on /reload. Keep drafts local to the same process and session.
const storeKey = Symbol.for("dotfiles.pi.annotation-drafts");
const owner = globalThis as typeof globalThis & { [storeKey]?: Map<string, { draft: Draft; stashed: Draft[] }> };

export function openDraft(sessionId: string) {
  const state = new Annotations();
  const saved = owner[storeKey]?.get(sessionId);
  if (saved) {
    state.replace(saved.draft.notes.map((note) => ({ ...note, anchors: [] })));
    state.stashed.push(
      ...saved.stashed.map((draft) => ({ ...draft, notes: draft.notes.map((note) => ({ ...note, anchors: [] })) })),
    );
    owner[storeKey]?.delete(sessionId);
  }
  return state;
}

export function saveDraft(sessionId: string, state: Annotations) {
  if (!state.notes.length && !state.stashed.length) return;
  const store = (owner[storeKey] ??= new Map());
  store.set(sessionId, { draft: state.take(""), stashed: state.stashed });
}

export function installAnnotations(editor: CustomEditor, state: Annotations) {
  const submit = editor.onSubmit;
  editor.onSubmit = (text) => submit?.(state.submit(text));

  // Follow-up while streaming bypasses onSubmit; the external editor takes the same synchronous
  // snapshot. Keep getEditorText() free of annotations for pickers, peer messages and other tools.
  let reading: "queue" | "external" | undefined;
  let external: Draft | undefined;
  let followUp: string | undefined;
  const getText = editor.getExpandedText.bind(editor);
  editor.getExpandedText = () => {
    const text = getText();
    if (!reading || !state.notes.length) return text;
    if (reading === "queue") {
      if (/^[!/]/.test(text.trimStart())) return text;
      followUp = text.trim();
      return compose({ text: followUp, notes: state.notes });
    }
    external = { text, notes: state.notes };
    return compose(external);
  };
  for (const [key, mode] of [
    ["app.message.followUp", "queue"],
    ["app.editor.external", "external"],
  ] as const) {
    const action = editor.actionHandlers.get(key);
    if (!action) continue;
    editor.onAction(key, () => {
      reading = mode;
      try {
        action();
      } finally {
        reading = undefined;
        followUp = undefined;
      }
    });
  }
  const input = editor.handleInput.bind(editor);
  editor.handleInput = (data) => {
    external = undefined;
    input(data);
  };
  const setText = editor.setText.bind(editor);
  editor.setText = (text) => {
    // The native follow-up action clears the editor once it accepts the message.
    if (followUp !== undefined && text === "") {
      state.submit(followUp);
      followUp = undefined;
    }
    const original = external;
    external = undefined;
    if (original) {
      const updated = parseDraft(text);
      state.replace(
        updated?.notes.map((note) => {
          const prior = original.notes.find(
            (prev) => prev.id === note.id && prev.text === note.text && prev.source === note.source,
          );
          return prior ? { ...note, anchors: prior.anchors } : note;
        }) ?? [],
      );
      return setText(updated?.text ?? text);
    }
    return setText(state.restore(text, getText()));
  };
}
