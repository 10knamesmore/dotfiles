import { fileURLToPath } from "node:url";
import { CodeBlockPointer, PaddedCodeBlock } from "@dotfiles/pi-ui/code-block";
import type { ActionScope } from "@dotfiles/pi-ui/actions";
import { showImageViewer } from "@dotfiles/pi-ui/image-viewer";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import {
  PROMPT_EDITOR_CONFIGURE,
  REPLY_BLOCKS_CONFIGURE,
  type PromptEditorApi,
  type RegisterReplyBlock,
} from "@dotfiles/pi-ui/prompt-editor";
import { samples } from "../lang/samples.ts";
import { nvimLocationSource } from "../../../../session/neovim/api.ts";
import { installImageTransport } from "./shm-transport.ts";
import { syncWidths } from "./widths.ts";
import { parseTable } from "./table.ts";
import { confirmDelivery, hooks, VisualizeWidget, resetAll } from "./widget.ts";

const VISUALIZE_SKILL = fileURLToPath(new URL("../../skills/visualize/SKILL.md", import.meta.url));
const RENDER_HOST = "visualize-render";

interface GalleryDetails {
  id: string;
  source: string;
  mode: "live" | "echo";
}

export default function (pi: ExtensionAPI) {
  syncWidths(); // our grid must agree with this pi about which characters take two cells
  hooks.nvim = nvimLocationSource(pi);
  hooks.sendLive = (text) => pi.sendUserMessage(text, { deliverAs: "followUp" });
  hooks.sendEcho = (text) =>
    pi.sendMessage({ customType: "visualize-click", content: `[widget click → assistant] ${text}`, display: true });

  let rendersReplyBlocks = false;
  let cwd = process.cwd();
  pi.events.on(REPLY_BLOCKS_CONFIGURE, (data) => {
    const register = data as RegisterReplyBlock;
    for (const language of ["visualize", "csv", "tsv"] as const) {
      register(language, (source, id, host, scope) => {
        const table = language === "visualize" ? undefined : parseTable(language, source);
        if (table && "errors" in table) return table;
        const destination = scope ?? { mode: "live" as const, requestRender: host.requestRender };
        return { component: new VisualizeWidget(id, cwd, host, destination, { source, table }) };
      });
    }
    rendersReplyBlocks = true;
  });

  pi.on("resources_discover", () => (rendersReplyBlocks ? { skillPaths: [VISUALIZE_SKILL] } : undefined));

  pi.on("before_agent_start", ({ systemPromptOptions }, ctx) => {
    if (ctx.mode !== "tui" || !rendersReplyBlocks) return;
    const guidance = [
      "Pi renders top-level `csv` and `tsv` fenced blocks as sortable tables. Use the first record for column names and literal tabs for TSV.",
      "Pi renders top-level `visualize` fenced blocks as interactive terminal UI. Define function App({ width, cwd }) returning JSX; width is the available column count and cwd is the session working directory. React and terminal components are in scope.",
      'Use useFile(path) and useJson(path) for snapshots, useLiveFile, useLiveJson and useLog for updates, or useNvimLocation() for the paired editor. Data paths resolve from cwd. Run a trusted local App with a fence containing only useFile("report.jsx"); static relative imports resolve from the importing file.',
      'Use TextInput and TextArea for local edits, <Button onClick={...}> for local state, <Button copy={text}> to copy and <Button send="..."> for a conversation follow-up. Wrap a diagram or Scene in Viewport to pan and zoom.',
      "For custom graphics use Canvas with a height and a draw(c) callback. Use c.width for layout, c.dots for Braille and c.region for interaction.",
    ];
    const skill = systemPromptOptions.skills.find(({ name }) => name === "visualize");
    if (skill) guidance.push(`See \`${skill.filePath}\` for scenarios and links to individual component references.`);
    systemPromptOptions.sections.visualize = guidance.join(" ");
  });

  let renderGallery: (() => void) | undefined;
  const gallery = new Map<string, VisualizeWidget>();
  const retireRemovedWidgets = (document: Container) => {
    if (!gallery.size) return;
    const removed = new Set(gallery.values());
    const visit = (parent: Container) => {
      for (const child of parent.children) {
        if (!removed.size) break;
        if (child instanceof VisualizeWidget) removed.delete(child);
        else if (child instanceof Container) visit(child);
      }
    };
    visit(document);
    for (const [id, widget] of gallery) {
      if (!removed.has(widget)) continue;
      gallery.delete(id);
      widget.dispose();
    }
  };
  let galleryPointer = new CodeBlockPointer();
  let galleryActions: PromptEditorApi["actions"] | undefined;
  pi.events.on(PROMPT_EDITOR_CONFIGURE, (data) => {
    const api = data as PromptEditorApi;
    galleryPointer = api.blockPointer;
    galleryActions = api.actions;
  });
  const requestGalleryRender = () => renderGallery?.();
  pi.registerMessageRenderer<GalleryDetails>("visualize-widget", (message, options, theme) => {
    const details = message.details;
    if (!details) return undefined;
    let actions: ActionScope | undefined;
    const widget =
      gallery.get(details.id) ??
      new VisualizeWidget(
        details.id,
        cwd,
        {
          theme,
          // Pi can restore Gallery messages before the new editor attaches during /reload.
          get pointer() {
            return galleryPointer;
          },
          get actions() {
            return (actions ??= galleryActions?.createScope(details.id));
          },
        },
        {
          mode: details.mode === "live" ? "live" : "echo",
          requestRender: requestGalleryRender,
        },
        { source: details.source },
      );
    gallery.set(details.id, widget);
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
      "Render React TUI examples. Select by prefix (input, viewport, nvim, live, canvas, dag…). Follow-up buttons echo locally.",
    handler: async (args, ctx) => {
      const matches = samples.filter((s) => s.key.startsWith(args.trim()));
      if (!matches.length) ctx.ui.notify(`No gallery example matches "${args.trim()}".`, "warning");
      for (const s of matches) draw(s.source, s.title);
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
    ctx.ui.setWidget(
      RENDER_HOST,
      (tui) => {
        renderGallery = () => tui.requestRender();
        const disposeTransport = installImageTransport(tui);
        return {
          render: () => {
            // Pi can rebuild a custom message without disposing the previous renderer.
            const document = tui.children[0];
            if (document instanceof Container) retireRemovedWidgets(document);
            return [];
          },
          invalidate() {},
          dispose() {
            disposeTransport();
            for (const widget of gallery.values()) widget.dispose();
            gallery.clear();
            renderGallery = undefined;
          },
        };
      },
      { placement: "belowEditor" },
    );
    hooks.queued = () => {
      try {
        return !!ctx.hasPendingMessages();
      } catch {
        return false; // a context from a replaced session
      }
    };
    // the note editor is pi's own multi-line editor: Enter saves, Shift+Enter adds a line, Esc cancels
    hooks.prompt = (title: string, initial: string) => ctx.ui.editor(title, initial);
    hooks.zoom = (pictures, index, signal) => showImageViewer(ctx.ui, pictures, index, signal);
    hooks.toEditor = (text: string) => ctx.ui.pasteToEditor(text);
  });
  pi.on("session_shutdown", async (_event, ctx) => {
    rendersReplyBlocks = false;
    if (renderGallery) ctx.ui.setWidget(RENDER_HOST, undefined);
    galleryPointer = new CodeBlockPointer();
    galleryActions = undefined;
    resetAll(); // a pi process lives for days across /new and resume: each session's widgets must not pile up
  });
}
