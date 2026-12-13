import { readFileSync } from "node:fs";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readPersonalConfig } from "@dotfiles/pi-config";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { Type, type Static } from "typebox";
import { patchView } from "#presentation";
import { runPatch, type PatchDetails } from "./run.ts";

const grammar = readFileSync(new URL("./apply_patch.lark", import.meta.url), "utf8");
const parameters = Type.Object({
  input: Type.String({ description: "The complete patch, including *** Begin Patch and *** End Patch." }),
});
type PatchArgs = Static<typeof parameters>;

export default function applyPatchExtension(pi: ExtensionAPI): void {
  const { replaceEditAndWrite } = readPersonalConfig()["apply-patch"];
  if (replaceEditAndWrite) {
    pi.on("session_start", () => {
      const activeTools = pi.getActiveTools();
      if (activeTools.includes("apply_patch")) {
        pi.setActiveTools(activeTools.filter((name) => name !== "edit" && name !== "write"));
      }
    });
  }

  pi.registerTool(
    defineTool<typeof parameters, PatchDetails>({
      name: "apply_patch",
      label: "Apply patch",
      description:
        "used to edit files. When exposed as a FREEFORM tool, send the patch directly without JSON; otherwise pass it in `input`.",
      promptSnippet: "Add, delete, update, or move files with a Codex patch",
      promptGuidelines: [
        "Use apply_patch to add, delete, update, or move files.",
        "apply_patch uses *** Begin Patch / *** End Patch around one or more file operations. Use *** Add File: <path> with + lines, *** Delete File: <path>, or *** Update File: <path> with optional *** Move to: <path>. Update chunks use @@ or @@ <context>, then space-prefixed context, - removals, and + additions; *** End of File anchors the final chunk. Paths are relative to the working directory or absolute. Do not use unified-diff line numbers.",
      ],
      parameters,
      constrainedSampling: { type: "grammar", variants: { openai_lark: grammar } },
      executionMode: "sequential",
      ...toolView<PatchArgs, PatchDetails>(pi, patchView),
      async execute(_id, { input }, signal, onUpdate, ctx) {
        onUpdate?.({
          content: [{ type: "text", text: "Applying patch…" }],
          details: { status: "applying", changes: [] },
        });
        const { text, details, isError } = await runPatch(pi, input, ctx.cwd, signal);
        return { content: [{ type: "text", text }], details, isError };
      },
    }),
  );
}
