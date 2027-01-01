import { performance } from "node:perf_hooks";
import type { AssistantMessageEvent } from "@earendil-works/pi-ai";

interface ModelRequest {
  startedAt: number;
  phase: "waiting" | "thinking" | "writing";
}

/** Tracks ordinary response streams separately from compaction requests. */
export class ModelResponseTracker {
  private request: ModelRequest | undefined;
  private compacting = false;
  private timeToFirstTokenMilliseconds?: number;

  public startRequest(): void {
    if (!this.compacting) {
      this.timeToFirstTokenMilliseconds = undefined;
    }
    this.request = { startedAt: performance.now(), phase: "waiting" };
  }

  /** Empty block-start events do not count as the first generated content. */
  public record(event: AssistantMessageEvent): void {
    if (this.compacting || !this.request) {
      return;
    }
    let phase: ModelRequest["phase"];
    switch (event.type) {
      case "thinking_delta":
      case "text_delta":
      case "toolcall_delta": {
        if (!event.delta) {
          return;
        }
        phase = event.type === "thinking_delta" ? "thinking" : "writing";
        break;
      }
      case "toolcall_start": {
        // Some providers emit the complete tool name before any argument delta.
        const content = event.partial.content[event.contentIndex];
        if (content?.type !== "toolCall" || !content.name) {
          return;
        }
        phase = "writing";
        break;
      }
      default: {
        return;
      }
    }
    this.timeToFirstTokenMilliseconds ??= Math.max(0, performance.now() - this.request.startedAt);
    this.request.phase = phase;
  }

  /** Keep the final request's TTFT available while the agent is ready. */
  public finishRequest(): void {
    this.request = undefined;
  }

  public startCompaction(): void {
    this.finishRequest();
    this.compacting = true;
  }

  public finishCompaction(): void {
    this.finishRequest();
    this.compacting = false;
  }

  public reset(): void {
    this.request = undefined;
    this.timeToFirstTokenMilliseconds = undefined;
    this.compacting = false;
  }

  public get phase(): ModelRequest["phase"] | "compacting" | "ready" {
    return this.compacting ? "compacting" : (this.request?.phase ?? "ready");
  }

  public get requestActive(): boolean {
    return this.request !== undefined;
  }

  public get latency(): number | undefined {
    return this.timeToFirstTokenMilliseconds;
  }
}
