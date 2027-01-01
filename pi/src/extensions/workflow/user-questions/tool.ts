import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { showQuestionForm } from "@dotfiles/pi-ui/session-activity";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { sanitizeQuestionDisplay } from "./display.js";
import { questionView } from "./view.js";
import { UserQuestionsComponent, type UserQuestionAnswer, type UserQuestionInteractionResult } from "./form.js";
import { AskUserQuestionsParameters, type AskUserQuestionsParams, type UserQuestion } from "./schema.js";

export type { UserQuestionAnswer, UserQuestionInteractionResult };

/** Details returned by the user questions tool and used by its renderer. */
export type AskUserQuestionsDetails = {
  questions: AskUserQuestionsParams["questions"];
} & (UserQuestionInteractionResult | { async: true });

function toolResult(text: string, details: AskUserQuestionsDetails): AgentToolResult<AskUserQuestionsDetails> {
  return {
    content: [{ type: "text", text }],
    details,
  };
}

function replyText(questions: UserQuestion[], { answers, cancelled }: UserQuestionInteractionResult): string {
  const status = cancelled ? "Cancelled · No answers submitted." : `Submitted · ${answers.length}/${questions.length}`;
  if (!answers.length) {
    return `${status}\nQuestions: ${questions.map((q) => sanitizeQuestionDisplay(q.id)).join(", ")}`;
  }

  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  const lines = [status];
  for (const [index, question] of questions.entries()) {
    const answer = byId.get(question.id);
    if (!answer) {
      continue;
    }
    const value = answer.source === "option" ? `${answer.label} (value: ${answer.value})` : answer.value;
    lines.push(
      `Q${index + 1}  ${sanitizeQuestionDisplay(question.question)} [${sanitizeQuestionDisplay(question.id)}]`,
      `  ↳ ${sanitizeQuestionDisplay(value)}`,
    );
    if (answer.note !== undefined) {
      lines.push(`    Note: ${sanitizeQuestionDisplay(answer.note)}`);
    }
  }
  return lines.join("\n");
}

/** Register the model-facing tool for questions whose input mode is configured independently. */
export function registerUserQuestionsTool(pi: ExtensionAPI): void {
  // Async questions can outlive the agent run that opened them.
  let pending = new AbortController();
  pi.on("session_shutdown", () => pending.abort());
  pi.on("session_tree", () => {
    pending.abort();
    pending = new AbortController();
  });

  pi.registerTool<typeof AskUserQuestionsParameters, AskUserQuestionsDetails>({
    name: "ask_user_questions",
    label: "Ask User Questions",
    description:
      "Ask one or more questions. Provide options for a selection question or omit them for free text. Users can choose Other to write a custom answer, attach notes to answers, and submit any number of answers, including zero. Cancelling discards all answers and notes.",
    promptSnippet: "Ask the user configured questions and collect structured answers",
    promptGuidelines: [
      "Use ask_user_questions for missing information, preferences, constraints, clarification, or approval that only the user can provide. Keep questions concise and self-contained.",
      "Set async: true on ask_user_questions when you can continue useful work while the user replies. Otherwise omit async to wait for the answer.",
      "After an async ask_user_questions call, continue independent work. Give the user time to clarify optional details before stating an assumption. Never proceed with a step that requires a missing answer or approval.",
      "Configure each ask_user_questions question independently instead of combining unrelated choices into one question.",
    ],
    parameters: AskUserQuestionsParameters,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const { questions } = params;
      if (!questions.length) {
        throw new Error("No questions provided.");
      }
      if (new Set(questions.map((q) => q.id)).size !== questions.length) {
        throw new Error("Each question needs a unique id.");
      }
      if (questions.some((q) => q.options?.some((option) => !option.value.trim()))) {
        throw new Error("Each option needs a non-empty value.");
      }
      signal?.throwIfAborted();

      const session = pending.signal;
      const lifetime = params.async || !signal ? session : AbortSignal.any([session, signal]);
      const reply = showQuestionForm<UserQuestionInteractionResult>(
        pi,
        ctx.ui,
        { count: questions.length, async: params.async === true },
        (tui, theme, keys, done) => new UserQuestionsComponent(tui, theme, keys, params, done, lifetime),
      );

      if (params.async) {
        void reply
          .then((interaction) => {
            if (!session.aborted) {
              pi.sendUserMessage(replyText(questions, interaction), { deliverAs: "steer" });
            }
          })
          .catch((error) => {
            if (!session.aborted) {
              ctx.ui.notify(`Failed to collect answers: ${error}`, "error");
            }
          });
        return toolResult("Questions sent. The reply will arrive as a user message. Continue independent work.", {
          questions,
          async: true,
        });
      }

      const interaction = await reply;
      return toolResult(replyText(questions, interaction), { questions, ...interaction });
    },

    ...toolView(pi, questionView, { waiting: (ctx) => ctx.executionStarted && !ctx.args.async }),
  });
}
