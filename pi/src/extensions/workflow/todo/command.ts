import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { TodoPresentation } from "./presentation.js";

export function registerTodoCommand(pi: ExtensionAPI, presentation: TodoPresentation): void {
  pi.registerCommand("todo", {
    description: "Expand or collapse the task list",
    handler: async () => presentation.toggleCollapsed(),
  });
}
