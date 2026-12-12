import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";

export interface ActiveTool {
  name: string;
  action?: string;
}

export type SessionWork =
  | { kind: "ready" | "waiting" | "thinking" | "writing" | "compacting" }
  | { kind: "tool"; tools: readonly ActiveTool[] };

export interface SessionActivity {
  work: SessionWork;
  requestActive: boolean;
  timeToFirstTokenMilliseconds?: number;
  /** Questions stay pending until the whole form is submitted or dismissed. */
  questions: { total: number; async: number };
}

export const IDLE_ACTIVITY: SessionActivity = {
  work: { kind: "ready" },
  requestActive: false,
  questions: { total: 0, async: 0 },
};

export const SESSION_ACTIVITY_CHANGED = "dotfiles:session-activity:changed";
export const QUESTIONS_OPENED = "dotfiles:questions:opened";
export const QUESTIONS_CLOSED = "dotfiles:questions:closed";

export function onSessionActivity(pi: ExtensionAPI, receive: (activity: SessionActivity) => void): void {
  pi.events.on(SESSION_ACTIVITY_CHANGED, (data) => receive(data as SessionActivity));
}

export interface QuestionForm {
  count: number;
  async: boolean;
}

export interface QuestionsOpened {
  form: QuestionForm;
  terminal: Terminal;
}

/** The dialog can remain open after both the tool and the agent run have returned. */
export async function showQuestionForm<T>(
  pi: ExtensionAPI,
  ui: ExtensionContext["ui"],
  form: QuestionForm,
  create: Parameters<typeof ui.custom<T>>[0],
): Promise<T> {
  const blocked = {
    kind: "question" as const,
    message: form.count === 1 ? "Answer a question" : `Answer ${form.count} questions`,
  };
  try {
    return await ui.custom<T>(
      (tui, theme, keys, done) => {
        const component = create(tui, theme, keys, done);
        pi.events.emit(QUESTIONS_OPENED, { form, terminal: tui.terminal } satisfies QuestionsOpened);
        return component;
      },
      form.async ? undefined : { blocked },
    );
  } finally {
    pi.events.emit(QUESTIONS_CLOSED, form);
  }
}
