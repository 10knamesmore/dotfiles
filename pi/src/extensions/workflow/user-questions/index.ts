import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { onPeerStart } from "../../session/sessions/role.js";
import { registerUserQuestionsTool } from "./tool.js";

/** Register the session-scoped tool that collects answers from the user. */
export function registerUserQuestions(pi: ExtensionAPI): void {
  onPeerStart(pi, (ctx) => {
    if (ctx.mode === "tui") {
      registerUserQuestionsTool(pi);
    }
  });
}

export default registerUserQuestions;

export type { AskUserQuestionsDetails, UserQuestionAnswer, UserQuestionInteractionResult } from "./tool.js";
export type { AskUserQuestionsParams, UserQuestion, UserQuestionOption } from "./schema.js";
