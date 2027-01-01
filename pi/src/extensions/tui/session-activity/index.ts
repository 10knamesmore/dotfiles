import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  IDLE_ACTIVITY,
  QUESTIONS_CLOSED,
  QUESTIONS_OPENED,
  SESSION_ACTIVITY_CHANGED,
  type ActiveTool,
  type QuestionForm,
  type QuestionsOpened,
  type SessionActivity,
  type SessionWork,
} from "@dotfiles/pi-ui/session-activity";
import { ModelResponseTracker } from "./model.ts";
import { QuestionReporter } from "./program-status.ts";

export default function registerSessionActivity(pi: ExtensionAPI): void {
  const model = new ModelResponseTracker();
  const forms = new Set<QuestionForm>();
  const reporter = new QuestionReporter();
  let tools: (ActiveTool & { id: string })[] = [];
  let running = false;
  let treeSummaryTimer: ReturnType<typeof setInterval> | undefined;
  let current = IDLE_ACTIVITY;

  function work(): SessionWork {
    if (treeSummaryTimer || model.phase === "compacting") {
      return { kind: "compacting" };
    }
    if (tools.length > 0) {
      return { kind: "tool", tools };
    }
    if (model.phase !== "ready") {
      return { kind: model.phase };
    }
    return { kind: running ? "waiting" : "ready" };
  }

  function publish(questions = current.questions): void {
    const next = work();
    const latency = running && model.phase === "ready" ? undefined : model.latency;
    if (
      next.kind === current.work.kind &&
      (next.kind !== "tool" || (current.work.kind === "tool" && next.tools === current.work.tools)) &&
      current.requestActive === model.requestActive &&
      current.timeToFirstTokenMilliseconds === latency &&
      current.questions === questions
    ) {
      return;
    }
    current = { work: next, requestActive: model.requestActive, timeToFirstTokenMilliseconds: latency, questions };
    pi.events.emit(SESSION_ACTIVITY_CHANGED, current);
  }

  function formsChanged(): void {
    const questions = { total: 0, async: 0 };
    for (const form of forms) {
      questions.total += form.count;
      if (form.async) {
        questions.async += form.count;
      }
    }
    publish(questions);
    reporter.update(questions.async);
  }

  pi.events.on(QUESTIONS_OPENED, (data) => {
    const { form, terminal } = data as QuestionsOpened;
    if (form.async) {
      reporter.attach(terminal);
    }
    forms.add(form);
    formsChanged();
  });
  pi.events.on(QUESTIONS_CLOSED, (data) => {
    if (forms.delete(data as QuestionForm)) {
      formsChanged();
    }
  });

  pi.on("agent_start", () => {
    if (!running) {
      model.reset();
    }
    running = true;
    publish();
  });
  pi.on("before_provider_request", () => {
    if (treeSummaryTimer) {
      return;
    }
    model.startRequest();
    publish();
  });
  pi.on("message_update", (event) => {
    model.record(event.assistantMessageEvent);
    publish();
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") {
      return;
    }
    model.finishRequest();
    publish();
  });
  pi.on("tool_execution_start", ({ toolCallId, toolName, args }) => {
    const action = typeof args?.action === "string" ? args.action : undefined;
    tools = [...tools, { id: toolCallId, name: toolName, action }];
    publish();
  });
  pi.on("tool_execution_end", ({ toolCallId }) => {
    tools = tools.filter((tool) => tool.id !== toolCallId);
    publish();
  });

  // Retries and queued continuations can start another run before agent_settled.
  function endRun(): void {
    model.finishRequest();
    tools = [];
    publish();
  }
  pi.on("agent_end", endRun);
  pi.on("agent_settled", () => {
    running = false;
    endRun();
  });

  function resetTreeSummary(): void {
    clearInterval(treeSummaryTimer);
    treeSummaryTimer = undefined;
  }
  pi.on("session_before_tree", ({ preparation, signal }, ctx) => {
    resetTreeSummary();
    if (!preparation.userWantsSummary || !preparation.entriesToSummarize.length) {
      return;
    }
    model.finishRequest();
    // Pi only emits session_tree on success. Cancellation and errors also return the session to idle.
    treeSummaryTimer = setInterval(() => {
      if (!signal.aborted && !ctx.isIdle()) {
        return;
      }
      resetTreeSummary();
      publish();
    }, 100);
    publish();
  });
  pi.on("before_agent_start", resetTreeSummary);
  pi.on("session_tree", () => {
    resetTreeSummary();
    model.finishRequest();
    forms.clear();
    formsChanged();
  });
  pi.on("session_before_compact", () => {
    resetTreeSummary();
    model.startCompaction();
    publish();
  });
  function finishCompaction(): void {
    model.finishCompaction();
    publish();
  }
  pi.on("session_compact", finishCompaction);
  pi.on("session_compact_failed", finishCompaction);
  pi.on("session_shutdown", () => {
    resetTreeSummary();
    forms.clear();
    reporter.update(0);
  });
}
