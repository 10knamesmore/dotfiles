import { Stack, Text } from "@dotfiles/pi-ui/components";
import { nameTint, resultText, type ToolViewContext } from "@dotfiles/pi-ui/tool-view";
import type { Component } from "@earendil-works/pi-tui";
import { sanitizeQuestionDisplay as clean } from "./display.js";
import type { AskUserQuestionsParams } from "./schema.js";
import type { AskUserQuestionsDetails } from "./tool.js";

export function questionView(ctx: ToolViewContext<AskUserQuestionsParams, AskUserQuestionsDetails>) {
  const { args, result, expanded, toolCallId: id, theme } = ctx;
  const details = result?.details;
  const questions = details?.questions ?? (Array.isArray(args.questions) ? args.questions : []);
  const count = `${questions.length} question${questions.length === 1 ? "" : "s"}`;
  const reply = details && "answers" in details ? details : undefined;
  const answers = new Map(reply?.cancelled ? [] : reply?.answers.map((answer) => [answer.id, answer]));
  let status: string;
  if (reply?.cancelled) {
    status = theme.fg("warning", "Cancelled");
  } else if (reply) {
    status = theme.fg("success", `Submitted · ${answers.size}/${questions.length}`);
  } else if (details && "async" in details) {
    status = `Async · ${count}`;
  } else {
    status = count;
  }
  const lines: Component[] = [];
  const copy: string[] = [];
  for (const [index, q] of questions.entries()) {
    if (typeof q?.question !== "string") {
      continue;
    }
    const key = `${id}:${index}`;
    const answer = answers.get(q.id);
    const selected = answer?.label ?? answer?.value;
    copy.push(q.question);
    if (selected) {
      copy.push(selected);
    }
    if (answer?.note) {
      copy.push(answer.note);
    }
    if (!expanded && answers.size && !answer) {
      continue;
    }
    lines.push(Text({ children: clean(q.question), prefix: theme.fg("dim", `${index + 1}. `), sourceId: key }));
    if (expanded && Array.isArray(q.options)) {
      for (const option of q.options) {
        if (typeof option?.label !== "string") {
          continue;
        }
        const picked = answer?.source === "option" && answer.value === option.value;
        const text = option.label + (option.description ? ` — ${option.description}` : "");
        lines.push(
          Text({
            sourceId: `${key}:${option.value}`,
            children: clean(text),
            prefix: picked ? theme.fg("success", "   ● ") : theme.fg("dim", "   ○ "),
          }),
        );
      }
    }
    if (selected && (!expanded || answer?.source !== "option")) {
      lines.push(Text({ sourceId: `${key}:answer`, children: clean(selected), prefix: theme.fg("success", "   ↳ ") }));
    }
    if (answer?.note) {
      lines.push(Text({ sourceId: `${key}:note`, children: clean(answer.note), prefix: theme.fg("dim", "   Note: ") }));
    }
  }
  if (ctx.isError) {
    lines.push(Text({ sourceId: id, children: theme.fg("error", clean(resultText(result))) }));
  }
  return {
    name: "Ask",
    expandable: questions.some((q) => !!q?.options?.length) || (answers.size > 0 && answers.size < questions.length),
    nameStyle: nameTint(theme, "accent"),
    subject: status,
    status: ctx.isPartial && ctx.executionStarted ? theme.fg("muted", "Waiting for answers") : undefined,
    body: Stack({ children: lines }),
    copies: copy.length ? [{ label: "text", text: copy.join("\n") }] : [],
  };
}
