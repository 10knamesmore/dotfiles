import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { todoView } from "#todo-view";
import { onPeerStart } from "../../session/sessions/role.js";
import { reportWork } from "../../session/sessions/work.js";
import { registerTodoCommand } from "./command.js";
import { TodoPresentation } from "./presentation.js";
import { TodoSessionStore } from "./session-store.js";
import { registerTodoTool } from "./tool.js";

export function registerSessionTodo(pi: ExtensionAPI): void {
  // /reload rebuilds historical tool calls before session_start determines the session role.
  const renderer = toolView(pi, todoView);
  pi.registerToolRenderer((name, next) => (name === "todo" ? renderer : next()));
  onPeerStart(pi, (ctx) => startTodo(pi, ctx));
}

function startTodo(pi: ExtensionAPI, context: ExtensionContext): void {
  const store = new TodoSessionStore(pi);
  reportWork(pi, () => ({ todo: store.snapshot() }));
  const presentation = new TodoPresentation();
  const restore = (ctx: ExtensionContext): void => {
    const restoreWarning = store.restore(ctx);
    const presentationWarning = presentation.refresh(ctx, store.snapshot());
    if (restoreWarning && presentationWarning) {
      ctx.ui.notify(`${restoreWarning} ${presentationWarning}`, "warning");
    } else {
      const warning = restoreWarning ?? presentationWarning;
      if (warning) {
        ctx.ui.notify(warning, "warning");
      }
    }
  };

  restore(context);
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("session_shutdown", (_event, ctx) => presentation.dispose(ctx));
  registerTodoTool(pi, store, presentation);
  if (context.mode === "tui") {
    registerTodoCommand(pi, presentation);
  }
}

export default registerSessionTodo;

export type { TodoItem, TodoPhase, TodoStatus } from "./model.js";
export type { TodoToolDetails } from "./tool.js";
