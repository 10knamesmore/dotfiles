import { ToolCallArgumentsStream, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import type { Peer } from "../../../../../session/sessions/peers.ts";
import { request, type Registration } from "../../../../../session/sessions/transport.ts";
import { isRecord } from "../../util.ts";
import type { UsageSummary } from "../../types.ts";
import type { ChildAction, ChildSession, ChildSessionEvent } from "../child-session.ts";
import type { ChildRpc } from "./rpc-transport.ts";

interface Endpoint {
  target: Registration;
  sender: string;
}

/** One delegation, including all retries, compactions and steering before agent_settled. */
export class RpcChildSession implements ChildSession {
  readonly usage: UsageSummary = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
  currentAssistant: AssistantMessage | undefined;
  latestAssistant: AssistantMessage | undefined;
  contextUsage: ContextUsage | undefined;
  entryId?: string;
  private readonly arguments = new Map<number, ToolCallArgumentsStream>();
  private readonly tools = new Map<string, string>();
  private phase?: Extract<ChildAction, string>;
  private readonly listeners = new Set<(event: ChildSessionEvent) => void>();
  private settle!: () => void;
  private fail!: (error: Error) => void;
  private readonly completion = new Promise<void>((resolve, reject) => {
    this.settle = resolve;
    this.fail = reject;
  });
  private started = false;
  private submitted = false;
  private revision = 0;
  private disposal?: Promise<void>;

  constructor(
    private readonly rpc: ChildRpc,
    readonly sessionFile: string,
    private readonly endpoint: Endpoint,
  ) {
    // A transport failure can precede the initial message acknowledgement.
    void this.completion.catch(() => undefined);
    rpc.onExit(({ code, signal }) => {
      this.fail(new Error(`Subagent 在执行结束前退出 (${signal ?? code})：${rpc.stderrTail()}`));
    });
    rpc.onEvent((event) => this.observe(event));
  }

  subscribe(listener: (event: ChildSessionEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: ChildSessionEvent) {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  get action(): ChildAction | undefined {
    const toolName = this.tools.values().next().value;
    return toolName === undefined ? this.phase : { toolName, count: this.tools.size };
  }

  private setPhase(phase?: Extract<ChildAction, string>): void {
    if (this.phase === phase) {
      return;
    }
    this.phase = phase;
    this.emit({ type: "action_change" });
  }

  private endTurn(): void {
    if (!this.tools.size && !this.phase) {
      return;
    }
    this.tools.clear();
    this.phase = undefined;
    this.emit({ type: "action_change" });
  }

  async prompt(message: string, accepted: (peer: Peer) => void): Promise<void> {
    if (this.submitted) {
      throw new Error("Subagent 已启动");
    }
    this.submitted = true;
    const { target, sender } = this.endpoint;
    const peer = await request<Peer>(target, { op: "start", sender, message });
    accepted(peer);
    const timer = setTimeout(() => {
      if (!this.started) {
        this.fail(new Error("Subagent 已接收初始说明，但 Pi 未开始执行"));
      }
    }, 60_000);
    try {
      await this.completion;
      // RPC entry_appended omits ordinary assistant entries. Ask the same live instance for the final ID.
      if (this.latestAssistant) {
        this.entryId = await request<string | undefined>(target, { op: "lastReply" }).catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async steer(message: string): Promise<void> {
    const { target, sender } = this.endpoint;
    await request(target, { op: "send", sender, message });
  }

  async abort(): Promise<void> {
    if (this.disposal) {
      return this.disposal;
    }
    try {
      // Seal first: otherwise a new IPC message between clear_queue and abort can restart the agent.
      const { target, sender } = this.endpoint;
      await request(target, { op: "seal", sender });
      await this.rpc.request({ type: "clear_queue" }, { timeoutMs: 3000 });
      await this.rpc.request({ type: "abort" }, { timeoutMs: 3000 });
    } catch {
      await this.dispose();
    }
  }

  dispose(): Promise<void> {
    if (!this.disposal) {
      this.rpc.kill("SIGTERM");
      const timer = setTimeout(() => this.rpc.kill("SIGKILL"), 2000);
      this.disposal = this.rpc.exited.then(() => clearTimeout(timer));
    }
    return this.disposal;
  }

  private observe(event: Record<string, unknown>): void {
    if (this.disposal || !this.submitted) {
      return;
    }
    switch (event.type) {
      case "agent_start": {
        this.started = true;
        this.setPhase();
        this.emit({ type: "agent_start" });
        this.refreshUsage();
        break;
      }
      case "agent_end": {
        this.endTurn();
        break;
      }
      case "agent_settled": {
        if (!this.started) {
          return;
        }
        this.endTurn();
        this.currentAssistant = undefined;
        this.arguments.clear();
        if (event.aborted && this.latestAssistant) {
          this.latestAssistant = { ...this.latestAssistant, stopReason: "aborted" };
        }
        this.settle();
        this.emit({ type: "agent_settled" });
        break;
      }
      case "tool_execution_start": {
        if (typeof event.toolCallId === "string" && typeof event.toolName === "string") {
          this.tools.set(event.toolCallId, event.toolName);
          this.emit({ type: "action_change" });
          this.emit({ type: event.type, toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
        }
        break;
      }
      case "tool_execution_end": {
        if (typeof event.toolCallId === "string" && this.tools.delete(event.toolCallId)) {
          this.emit({ type: "action_change" });
        }
        break;
      }
      case "message_update": {
        if (isRecord(event.assistantMessageEvent)) {
          this.applyDelta(event.assistantMessageEvent);
        }
        this.emit({ type: "message_update" });
        break;
      }
      case "message_start":
      case "message_end":
      case "turn_end": {
        if (!isRecord(event.message) || event.message.role !== "assistant") {
          return;
        }
        const message = event.message as unknown as AssistantMessage;
        this.arguments.clear();
        this.currentAssistant = message;
        if (event.type === "turn_end") {
          this.endTurn();
        } else {
          this.setPhase();
        }
        if (event.type === "message_end") {
          this.latestAssistant = message;
          const { input, output, cacheRead, cacheWrite, cost } = message.usage;
          this.usage.input += input;
          this.usage.output += output;
          this.usage.cacheRead += cacheRead;
          this.usage.cacheWrite += cacheWrite;
          this.usage.cost += cost.total;
          this.usage.turns++;
        }
        if (event.type === "turn_end") {
          this.refreshUsage();
        }
        this.emit({ type: event.type, message });
        break;
      }
      case "compaction_start": {
        this.setPhase("compacting");
        ++this.revision;
        this.contextUsage = undefined;
        this.emit({ type: "context_usage", contextUsage: undefined });
        break;
      }
      case "compaction_end": {
        this.setPhase();
        this.refreshUsage();
        break;
      }
      case "auto_retry_start": {
        this.setPhase("retrying");
        break;
      }
      case "auto_retry_end": {
        if (this.phase === "retrying") {
          this.setPhase();
        }
        break;
      }
    }
  }

  private refreshUsage(): void {
    const revision = ++this.revision;
    void this.rpc
      .request({ type: "get_session_stats" }, { timeoutMs: 5000 })
      .catch(() => undefined)
      .then((stats) => {
        if (this.disposal || this.revision !== revision) {
          return;
        }
        const usage = isRecord(stats) ? stats.contextUsage : undefined;
        this.contextUsage =
          isRecord(usage) &&
          typeof usage.contextWindow === "number" &&
          (usage.tokens === null || typeof usage.tokens === "number") &&
          (usage.percent === null || typeof usage.percent === "number")
            ? { contextWindow: usage.contextWindow, tokens: usage.tokens, percent: usage.percent }
            : undefined;
        this.emit({ type: "context_usage", contextUsage: this.contextUsage });
      });
  }

  /** Keep the in-progress transcript for /agents; RPC sends only deltas until message_end. */
  private applyDelta(update: Record<string, unknown>): void {
    const current = this.currentAssistant;
    const index = update.contentIndex;
    if (
      !current ||
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > current.content.length
    ) {
      return;
    }
    const previous = current.content[index];
    let block: AssistantMessage["content"][number];
    switch (update.type) {
      case "text_start": {
        block = { type: "text", text: "" };
        break;
      }
      case "thinking_start": {
        block = { type: "thinking", thinking: "" };
        break;
      }
      case "text_delta": {
        if (previous?.type !== "text" || typeof update.delta !== "string") {
          return;
        }
        block = { type: "text", text: previous.text + update.delta };
        break;
      }
      case "thinking_delta": {
        if (previous?.type !== "thinking" || typeof update.delta !== "string") {
          return;
        }
        block = { type: "thinking", thinking: previous.thinking + update.delta };
        break;
      }
      case "text_end": {
        if (typeof update.content !== "string") {
          return;
        }
        block = { type: "text", text: update.content };
        break;
      }
      case "thinking_end": {
        if (typeof update.content !== "string") {
          return;
        }
        block = { type: "thinking", thinking: update.content };
        break;
      }
      case "toolcall_start": {
        if (typeof update.id !== "string" || typeof update.toolName !== "string") {
          return;
        }
        this.arguments.set(index, new ToolCallArgumentsStream());
        block = { type: "toolCall", id: update.id, name: update.toolName, arguments: {} };
        break;
      }
      case "toolcall_delta": {
        const args = this.arguments.get(index);
        if (!args || previous?.type !== "toolCall" || typeof update.delta !== "string") {
          return;
        }
        block = { ...previous, arguments: args.append(update.delta) };
        break;
      }
      case "toolcall_end": {
        if (!isRecord(update.toolCall)) {
          return;
        }
        this.arguments.delete(index);
        block = update.toolCall as unknown as ToolCall;
        break;
      }
      default: {
        return;
      }
    }
    const content = current.content.slice();
    content[index] = block;
    this.currentAssistant = { ...current, content };
    // Generating tool arguments is still model output. Execution has its own ID and lifetime.
    if (update.type.endsWith("_end")) {
      this.setPhase(undefined);
    } else {
      this.setPhase(block.type === "thinking" ? "thinking" : "writing");
    }
  }
}
