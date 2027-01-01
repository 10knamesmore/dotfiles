import { contentText } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerSideRequest } from "../context/side-request.ts";

export interface Exchange {
  question: string;
  answer: string;
  askedAt: number;
}

const SIDE_INSTRUCTIONS = [
  "Answer the current side question in Markdown. Use the main conversation above as context; previousSideExchanges belong to this separate thread.",
  "Tools are unavailable. If you need information that the conversation does not provide, say what is missing.",
  "When a visual helps, use a top-level `visualize` fence. Define function App({ width, cwd }) returning JSX; width is the available column count and cwd is the session working directory. React and terminal components are available. Button onClick updates local state; Button send and submitted Choices send follow-ups to the side conversation.",
  'In components, useFile(path) returns UTF-8 text and useJson(path) returns parsed JSON. To run a trusted local JSX file defining App, put only useFile("report.jsx") in the fence. Relative paths resolve from cwd.',
  `For example:
\`\`\`visualize
function App() {
  return <Dag nodes={[<DagNode id="in" label="Input" />, <DagNode id="out" label="Output" />]}
              edges={[["in", "out"]]} direction="LR" title="Data flow" />;
}
\`\`\``,
].join("\n\n");

export function registerBtwRequest(pi: ExtensionAPI) {
  const request = registerSideRequest(pi);
  return async (
    ctx: ExtensionContext,
    question: string,
    history: readonly Exchange[],
    signal: AbortSignal,
    onText: (text: string) => void,
  ) => {
    const canceled = () => new Error("Side question canceled.");
    if (signal.aborted) {
      throw canceled();
    }
    const previousSideExchanges = history.slice(-20).map(({ question, answer, askedAt }) => ({
      askedAt: new Date(askedAt).toISOString(),
      question,
      answer,
    }));
    const prompt = `${SIDE_INSTRUCTIONS}\n\n${JSON.stringify({ previousSideExchanges, question })}`;
    const requestAbort = new AbortController();
    try {
      const stream = request(ctx, prompt, AbortSignal.any([signal, requestAbort.signal]));
      let displayed = "";
      const publish = (text: string) => {
        if (text === displayed) {
          return;
        }
        displayed = text;
        onText(text);
      };
      const blocks: string[] = [];
      const toolUse = () => new Error("The side question model attempted to call a tool.");
      for await (const event of stream) {
        if (signal.aborted) {
          throw canceled();
        }
        switch (event.type) {
          case "toolcall_start":
          case "toolcall_delta":
          case "toolcall_end": {
            throw toolUse();
          }
          case "text_delta": {
            blocks[event.contentIndex] = (blocks[event.contentIndex] ?? "") + event.delta;
            publish(Object.values(blocks).join("\n"));
            break;
          }
          case "text_end": {
            blocks[event.contentIndex] = event.content;
            publish(Object.values(blocks).join("\n"));
            break;
          }
        }
      }

      const result = await stream.result();
      if (signal.aborted || result.stopReason === "aborted") {
        throw canceled();
      }
      if (result.stopReason === "toolUse" || result.content.some((block) => block.type === "toolCall")) {
        throw toolUse();
      }
      if (result.stopReason === "length") {
        throw new Error("The side answer reached the model’s output limit.");
      }
      if (result.stopReason !== "stop") {
        throw new Error(result.errorMessage || `The side answer did not complete (${result.stopReason}).`);
      }
      const answer = contentText(result.content);
      if (!answer.trim()) {
        throw new Error("The model returned no text for the side question.");
      }
      publish(answer);
      if (signal.aborted) {
        throw canceled();
      }
      return answer;
    } catch (error) {
      if (signal.aborted) {
        throw canceled();
      }
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      requestAbort.abort();
    }
  };
}
