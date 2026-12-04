import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PaddedCodeBlock, type CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  PROMPT_EDITOR_CONFIGURE,
  REPLY_BLOCKS_CONFIGURE,
  type PromptEditorApi,
  type RegisterReplyBlock,
} from "@dotfiles/pi-ui/prompt-editor";
import { samples } from "../lang/samples.ts";
import { syncWidths } from "./widths.ts";
import { confirmDelivery, hooks, ReactWidget, resetAll } from "./widget.ts";

const VISUALIZE_SKILL = fileURLToPath(new URL("../../skills/visualize/SKILL.md", import.meta.url));
const GALLERY_RENDER_HOST = "visualize-gallery-render";

interface GalleryDetails {
  id: string;
  source: string;
  mode: "live" | "echo";
}

export default function (pi: ExtensionAPI) {
  syncWidths(); // our grid must agree with this pi about which characters take two cells
  hooks.sendLive = (text) => pi.sendUserMessage(text, { deliverAs: "followUp" });
  hooks.sendEcho = (text) =>
    pi.sendMessage({ customType: "visualize-click", content: `[widget click → assistant] ${text}`, display: true });

  let rendersReplyBlocks = false;
  let cwd = process.cwd();
  pi.events.on(REPLY_BLOCKS_CONFIGURE, (data) => {
    const register = data as RegisterReplyBlock;
    register("visualize", (source, id, host, scope) => {
      const destination = scope ?? { mode: "live" as const, requestRender: host.requestRender };
      return { component: new ReactWidget(id, cwd, host, destination, source) };
    });
    rendersReplyBlocks = true;
  });

  pi.on("resources_discover", () => (rendersReplyBlocks ? { skillPaths: [VISUALIZE_SKILL] } : undefined));

  pi.on("before_agent_start", ({ systemPromptOptions }, ctx) => {
    if (ctx.mode !== "tui" || !rendersReplyBlocks) return;
    const guidance = [
      "Pi renders top-level `visualize` fenced blocks as interactive terminal UI. Define function App({ width }) returning JSX; React, terminal components and useJson(path) are in scope.",
      'Use <Button onClick={...}> for local state and <Button send="..."> for a conversation follow-up.',
    ];
    const skill = systemPromptOptions.skills.find(({ name }) => name === "visualize");
    if (skill) {
      const reference = join(dirname(skill.filePath), "references", "jsx.md");
      guidance.push(`Read \`${reference}\` only if you need syntax or component signatures.`);
    }
    systemPromptOptions.sections.visualize = guidance.join(" ");
  });

  let galleryUI: ExtensionContext["ui"] | undefined;
  let renderGallery: (() => void) | undefined;
  let galleryPointer: CodeBlockPointer = {};
  pi.events.on(PROMPT_EDITOR_CONFIGURE, (data) => {
    galleryPointer = (data as PromptEditorApi).blockPointer;
  });
  const requestGalleryRender = () => renderGallery?.();
  pi.registerMessageRenderer<GalleryDetails>("visualize-widget", (message, options, theme) => {
    const details = message.details;
    if (!details) return undefined;
    // Pi supplies the TUI to widget factories. Gallery message renderers receive only the theme.
    if (!renderGallery) {
      galleryUI?.setWidget(
        GALLERY_RENDER_HOST,
        (tui) => {
          renderGallery = () => tui.requestRender();
          return {
            render: () => [],
            invalidate() {},
            dispose() {
              renderGallery = undefined;
            },
          };
        },
        { placement: "belowEditor" },
      );
    }
    const widget = new ReactWidget(
      details.id,
      cwd,
      { theme, pointer: galleryPointer },
      {
        mode: details.mode === "live" ? "live" : "echo",
        requestRender: requestGalleryRender,
      },
      details.source,
    );
    return new PaddedCodeBlock(widget, options.outputPad);
  });

  const draw = (source: string, title: string) => {
    pi.sendMessage<GalleryDetails>({
      customType: "visualize-widget",
      content: `[widget: ${title}]`,
      display: true,
      details: { id: `w-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, source, mode: "echo" },
    });
  };

  pi.registerCommand("visualize-gallery", {
    description:
      "Render React TUI examples. Select by prefix (counter, table, dag, sequence, geo…). Follow-up buttons echo locally.",
    handler: async (args, ctx) => {
      const which = args.trim() || "all";
      const picked = samples.filter((s) => which === "all" || s.key.startsWith(which));
      if (!picked.length)
        return ctx.ui.notify(
          `unknown example "${which}". Try: all, ${samples.map((s) => s.key).join(", ")}`,
          "warning",
        );
      for (const s of picked) draw(s.source, s.title);
    },
  });

  // pi reports every user message it takes, whoever sent it: that is how a widget learns its answers were delivered
  pi.on("message_start", async (event: any) => {
    const m = event?.message;
    if (m?.role !== "user") return;
    const words =
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content
              .filter((p: any) => p?.type === "text")
              .map((p: any) => p.text)
              .join("")
          : "";
    confirmDelivery(words);
  });

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    cwd = ctx.sessionManager.getCwd() || ctx.cwd;
    galleryUI = ctx.ui;
    hooks.queued = () => {
      try {
        return !!ctx.hasPendingMessages();
      } catch {
        return false; // a context from a replaced session
      }
    };
    // the note editor is pi's own multi-line editor: Enter saves, Shift+Enter adds a line, Esc cancels
    hooks.prompt = (title: string, initial: string) => ctx.ui.editor(title, initial);
    hooks.toEditor = (text: string) => ctx.ui.pasteToEditor(text);
  });
  pi.on("session_shutdown", async () => {
    rendersReplyBlocks = false;
    if (renderGallery) galleryUI?.setWidget(GALLERY_RENDER_HOST, undefined);
    galleryUI = undefined;
    galleryPointer = {};
    resetAll(); // a pi process lives for days across /new and resume: each session's widgets must not pile up
  });
}
