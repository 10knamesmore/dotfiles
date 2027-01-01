import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hyperlink, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { bindTargets } from "@dotfiles/pi-ui/action-targets";
import type { Action, ActionScope, FileLocation, Reference } from "@dotfiles/pi-ui/actions";
import { CodeBlockFrame, type CodeBlockTarget } from "@dotfiles/pi-ui/code-block";
import { Button, FileLink, Row, Stack, Text } from "@dotfiles/pi-ui/components";
import {
  PROMPT_EDITOR_CONFIGURE,
  REPLY_BLOCKS_CONFIGURE,
  type PromptEditorApi,
  type RegisterReplyBlock,
} from "@dotfiles/pi-ui/prompt-editor";
import { sourceLine, sourceRow } from "@dotfiles/pi-ui/selection";

const symbol = "execute_item";
const snapshot = "fn execute_item(";

function example(cwd: string) {
  const location = { cwd, path: "cli/dots/crates/dots/src/exec.rs", line: 195 };
  const reference: Reference = { title: symbol, source: "demo", parts: [{ location, text: snapshot }] };
  return { location, reference };
}

function toolRow(scope: ActionScope | undefined, cwd: string): Component {
  const { location, reference } = example(cwd);
  return (
    <Row>
      <FileLink scope={scope} location={location}>
        exec.rs
      </FileLink>
      <Text selectable={false}> │ </Text>
      <FileLink scope={scope} location={location}>
        {symbol}
      </FileLink>
      <Text selectable={false}> </Text>
      <Button scope={scope} action={{ kind: "copy", text: snapshot }}>
        [copy]
      </Button>
      <Button scope={scope} action={{ kind: "attach", reference }}>
        [attach]
      </Button>
    </Row>
  );
}

function diagram(scope: ActionScope, location: FileLocation, reference: Reference) {
  const line = sourceLine(symbol, { sourceId: scope.id, location });
  return bindTargets(scope, (width) => {
    const x = Math.max(0, Math.min(12, width - 30));
    const cells = " ".repeat(x) + `${symbol} → [copy][attach]`;
    const visible = truncateToWidth(cells, width, "");
    const rect = (offset: number, length: number) => ({ x: x + offset, y: 0, w: length, h: 1 });
    return {
      version: width,
      lines: [visible],
      rows: new Map([[0, [sourceRow(line, 0, visible.slice(x, x + symbol.length), x)]]]),
      targets: [
        { id: "exec", rect: rect(0, 12), action: { kind: "open", location } },
        { id: "copy", rect: rect(15, 6), action: { kind: "copy", text: snapshot } },
        { id: "attach", rect: rect(21, 8), action: { kind: "attach", reference } },
      ],
    };
  });
}

function framedDiagram(scope: ActionScope, location: FileLocation, reference: Reference) {
  const { theme, pointer, requestRender } = scope.host;
  const actions = new Map<string, Action>([
    ["exec", { kind: "open", location }],
    ["copy", { kind: "copy", text: snapshot }],
    ["attach", { kind: "attach", reference }],
  ]);
  return new CodeBlockFrame<CodeBlockTarget & { label: string }>({
    title: "UI demo",
    theme,
    pointer,
    requestRender,
    source: () => snapshot,
    renderBody(width) {
      const targets = [
        { id: "exec", label: symbol, rect: { x: 0, y: 0, w: 12, h: 1 } },
        { id: "copy", label: "[copy]", rect: { x: 13, y: 0, w: 6, h: 1 } },
        { id: "attach", label: "[attach]", rect: { x: 20, y: 0, w: 8, h: 1 } },
      ].filter(({ rect }) => rect.x + rect.w <= width);
      return {
        targets,
        actions: { scope, version: width, resolve: (target) => actions.get(target.id) },
        copyText: snapshot,
        draw({ link, hovered, activated }) {
          let row = "";
          for (const target of targets) {
            const url = link?.(target);
            const label = target === hovered || target === activated ? theme.bold(target.label) : target.label;
            row += " ".repeat(target.rect.x - visibleWidth(row)) + (url ? hyperlink(label, url) : label);
          }
          return { lines: [row] };
        },
      };
    },
  });
}

/** Opt in with -e …/dist/ui-demo.js. The normal editor manifest loads only index.ts. */
export default function demo(pi: ExtensionAPI): void {
  let editor: PromptEditorApi | undefined;
  pi.events.on(PROMPT_EDITOR_CONFIGURE, (api) => {
    editor = api as PromptEditorApi;
  });
  pi.registerTool({
    name: "ui_demo",
    label: "UI demo",
    description: "Show the Pi UI action example for execute_item.",
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: "text", text: snapshot }], details: {} };
    },
    renderResult(_result, _options, _theme, context) {
      return toolRow(editor?.actions.forTool(context.toolCallId), context.cwd);
    },
  });
  pi.events.on(REPLY_BLOCKS_CONFIGURE, (register) => {
    (register as RegisterReplyBlock)("ui-demo", (text, _id, { actions }) => {
      const cwd = process.cwd();
      const { location, reference } = example(cwd);
      if (text === "frame") {
        return { component: framedDiagram(actions, location, reference) };
      }
      const canvas = diagram(actions, location, reference);
      const content = (
        <Stack>
          {toolRow(actions, cwd)}
          {canvas}
        </Stack>
      );
      return { component: Object.assign(content, { copyRenderedText: () => snapshot, dispose: canvas.dispose }) };
    });
  });
  pi.registerCommand("ui-demo", {
    description: "Preview TSX and drawing actions; use /ui-demo frame for CodeBlockFrame or /ui-demo off to hide",
    async handler(args, ctx) {
      if (args === "off") {
        return ctx.ui.setWidget("ui-demo", undefined);
      }
      const api = editor;
      if (!api) {
        return ctx.ui.notify("Enable the prompt editor extension first.", "warning");
      }
      ctx.ui.setWidget("ui-demo", (tui) => {
        const body = api.createReplyBody({
          requestRender: () => tui.requestRender(),
          pasteToEditor: (text) => ctx.ui.pasteToEditor(text),
          sendFollowUp: () => false,
        });
        body.setText(args === "frame" ? "```ui-demo\nframe\n```" : "```ui-demo\nexecute_item\n```");
        return body;
      });
    },
  });
}
