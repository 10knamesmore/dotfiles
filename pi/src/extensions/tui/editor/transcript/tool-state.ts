import type { ExtensionAPI, Theme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { parseColor, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import type { ToolRecord } from "@dotfiles/pi-ui/tool-view";

type Pending = "generating" | "queued" | "running";
type Phase = Pending | "waiting" | "started" | "done" | "failed" | "aborted" | "unknown";

/** Pi sets argsComplete for the whole message. A single call can already be
 * queued while the next call's arguments are still streaming. */
export function trackToolCalls(pi: ExtensionAPI) {
  const pending = new Map<string, Pending>();
  pi.on("message_update", ({ assistantMessageEvent: event }) => {
    if (event.type === "toolcall_end") {
      pending.set(event.toolCall.id, "queued");
    }
    if (event.type === "toolcall_start" || event.type === "toolcall_delta") {
      const call = event.partial.content[event.contentIndex];
      if (call?.type === "toolCall") {
        pending.set(call.id, "generating");
      }
    }
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") {
      return;
    }
    for (const call of message.content) {
      if (call.type !== "toolCall") {
        continue;
      }
      if (message.stopReason === "aborted" || message.stopReason === "error") {
        pending.delete(call.id);
      } else {
        pending.set(call.id, "queued");
      }
    }
  });
  pi.on("tool_execution_start", ({ toolCallId }) => {
    pending.set(toolCallId, "running");
  });
  pi.on("tool_execution_end", ({ toolCallId }) => {
    pending.delete(toolCallId);
  });
  const reset = () => pending.clear();
  pi.on("agent_settled", reset);
  pi.on("session_tree", reset);
  pi.on("session_shutdown", reset);
  return pending;
}

const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
function icon(symbol: string, dark: string, light: string) {
  return { symbol, dark: parseColor(dark), light: parseColor(light) };
}
const palette = {
  generating: icon("✎", "#c7a4ff", "#7844b7"),
  queued: icon("○", "#a3acc3", "#586580"),
  running: icon("⠹", "#ffcb69", "#995600"),
  waiting: icon("○", "#ffcb69", "#995600"),
  started: icon("↗", "#a3acc3", "#586580"),
  done: icon("✓", "#80a699", "#397460"),
  failed: icon("×", "#ff7f94", "#b32147"),
  aborted: icon("⊘", "#ffcb69", "#995600"),
  unknown: icon("?", "#a3acc3", "#586580"),
};
const order = ["generating", "running", "waiting", "queued", "failed", "aborted", "unknown"] as const;

export function toolOutcome(tool: ToolExecutionComponent): Phase | undefined {
  const record: Partial<ToolRecord> | undefined = tool["callRendererComponent"];
  const task = record?.background?.();
  if (task) {
    if (task.status === "pending") {
      return "queued";
    }
    if (task.status === "completed") {
      return "done";
    }
    return task.status;
  }
  if (tool["isPartial"]) {
    return undefined;
  }
  return tool["result"]?.isError || record?.listItem?.summary.failed ? "failed" : "done";
}

export class ToolStates {
  private frame = "";
  animating = false;

  constructor(
    private readonly theme: Theme,
    private readonly tui: TUI,
    private readonly pending: ReadonlyMap<string, Pending>,
  ) {}

  beginFrame() {
    this.animating = false;
    this.frame = spinner.charAt(Math.floor(performance.now() / 100) % spinner.length);
  }

  private phase(tool: ToolExecutionComponent): Phase {
    const outcome = toolOutcome(tool);
    if (outcome) {
      return outcome;
    }
    const record: Partial<ToolRecord> | undefined = tool["callRendererComponent"];
    // An interrupted session can contain a call without a saved result.
    const phase = this.pending.get(tool["toolCallId"]) ?? "unknown";
    return phase === "running" && record?.waiting?.() ? "waiting" : phase;
  }

  private paint(phase: Phase, suffix = "") {
    const style = palette[phase];
    const animate = phase === "running" && this.tui.mode === "fullscreen";
    if (animate) {
      this.animating = true;
    }
    return this.theme.style((animate ? this.frame : style.symbol) + suffix, { fg: style[this.theme.appearance] });
  }

  mark(tool: ToolExecutionComponent) {
    return this.paint(this.phase(tool));
  }

  /** Reserve space for every state before spelling out labels on wide screens. */
  summary(tools: readonly ToolExecutionComponent[], room: number, compact: boolean) {
    const counts = new Map<Phase, number>();
    for (const tool of tools) {
      const phase = this.phase(tool);
      if (phase !== "done" && phase !== "started") {
        counts.set(phase, (counts.get(phase) ?? 0) + 1);
      }
    }
    if (!counts.size) {
      return "";
    }
    const labels = (verbose: boolean) =>
      order
        .map((phase) => {
          const n = counts.get(phase);
          return n ? "  " + this.paint(phase, ` ${n}` + (verbose ? ` ${phase}` : "")) : "";
        })
        .join("");
    if (!compact) {
      const full = labels(true);
      if (visibleWidth(full) <= room) {
        return full;
      }
    }
    // Without labels both kinds of waiting have the same circle.
    const waiting = counts.get("waiting");
    const queued = counts.get("queued");
    if (waiting && queued) {
      counts.set("waiting", waiting + queued);
      counts.delete("queued");
    }
    return labels(false);
  }
}
