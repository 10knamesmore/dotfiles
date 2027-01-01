import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EditorActions } from "@dotfiles/pi-ui/actions";
import { showImageViewer } from "@dotfiles/pi-ui/image-viewer";
import type { FastMode } from "@dotfiles/pi-config";
import { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { createTerminalLinks } from "@dotfiles/pi-ui/terminal-links";
import { transformTerminalOutput } from "@dotfiles/pi-ui/terminal-output";
import { IDLE_ACTIVITY, onSessionActivity } from "@dotfiles/pi-ui/session-activity";
import { contentText } from "@earendil-works/pi-ai";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TuiAltScreenOptions } from "@earendil-works/pi-tui";
import {
  NEOVIM_INSERT,
  NEOVIM_LOCATION_CHANGED,
  PROMPT_EDITOR_CONFIGURE,
  REQUEST_TOOL_ACTIONS,
  REPLY_BLOCKS_CONFIGURE,
  type EditorMetrics,
  type InputNavigation,
  type NeovimIndicator,
  type PromptEditorApi,
  type RegisterReplyBlock,
  type ReplyBlockRegistration,
} from "@dotfiles/pi-ui/prompt-editor";
import { installAnnotations, openDraft, saveDraft } from "./annotations/editor.ts";
import type { Annotations } from "./annotations/draft.ts";
import { UserMessages } from "./user-message.ts";
import { PromptEditor } from "./component.ts";
import { registerPrediction } from "./prediction.ts";
import { installCopyCommand } from "./copy.ts";
import { registerDraftStash } from "./draft-stash.ts";
import { chainInputNavigation } from "./navigation.ts";
import { createReplyMarkdown } from "./reply-markdown.ts";
import { createReplyBody, createReplyBodies } from "./reply-body.ts";
import { trackToolCalls, ToolStates } from "./transcript/tool-state.ts";
import { createFileLinkTransform } from "./file-links.ts";
import { pickReference } from "./references/picker.ts";
import { PreviewRenderer } from "../../session/neovim/renderer.ts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

/** Sole owner of the prompt Editor: other extensions contribute behavior, not replacements. */
export default function registerPromptEditor(pi: ExtensionAPI): void {
  let draft: Annotations | undefined;
  const installDraftStashShortcut = registerDraftStash(pi, () => draft);
  let currentContext: ExtensionContext | undefined;
  let neovimLocation: NeovimIndicator | undefined;
  let stopNeovimInsert: (() => void) | undefined;
  let requestRender: (() => void) | undefined;
  const prediction = registerPrediction(pi, () => !!draft?.notes.length, refreshActivity);
  let activity = IDLE_ACTIVITY;
  let animation: ReturnType<typeof setInterval> | undefined;
  let installedFactory: EditorFactory | undefined;
  let removeFileLinks: (() => void) | undefined;
  let terminalLinks: Awaited<ReturnType<typeof createTerminalLinks>>;
  let previewRenderer: PreviewRenderer | undefined;
  let sessionActions: EditorActions | undefined;
  let replies: ReturnType<typeof createReplyBodies> | undefined;
  const replyMarkdown = createReplyMarkdown();
  const pendingTools = trackToolCalls(pi);
  pi.on("message_start", ({ message }) => {
    if (message.role === "user") {
      if (!replies?.vim?.active) {
        replies?.vim?.follow();
      }
      replies?.transcript?.userStarted(message.timestamp);
    }
  });
  pi.on("message_end", ({ message }) => {
    if (message.role === "user") {
      replies?.transcript?.userEnded();
    }
  });
  pi.on("before_agent_start", ({ systemPromptOptions }, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    systemPromptOptions.sections.code_fences = [
      "To quote local file in a Pi reply, specify the language and leave the code block empty. Pi reads the current file and displays its path and line numbers.",
      '```ts file="src/my file.ts" lines=10-20,35,40-48',
      "```",
      "Use absolute paths or paths relative to the session cwd. Double-quote paths containing spaces. Line numbers start at 1 and ranges include both endpoints.",
    ].join("\n");
  });
  pi.registerMarkdownTransformer(replyMarkdown.transform, { messageTypes: ["assistant"] });

  function refreshActivity() {
    if (activity.work.kind === "ready" && !prediction.pending) {
      clearInterval(animation);
      animation = undefined;
    } else {
      animation ??= setInterval(() => requestRender?.(), 50);
    }
    requestRender?.();
  }

  onSessionActivity(pi, (next) => {
    if (currentContext?.mode !== "tui") {
      return;
    }
    activity = next;
    refreshActivity();
  });

  pi.events.on(NEOVIM_LOCATION_CHANGED, (location) => {
    neovimLocation = location as NeovimIndicator | undefined;
    requestRender?.();
  });

  pi.events.on(REQUEST_TOOL_ACTIONS, (request) => {
    if (sessionActions && typeof request === "function") {
      request(sessionActions);
    }
  });

  pi.on("session_start", async (event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    currentContext = ctx;
    const annotations = openDraft(ctx.sessionManager.getSessionId());
    const messages = new UserMessages();
    draft = annotations;
    ctx.ui.setWorkingVisible(false);
    const renderer = new PreviewRenderer();
    previewRenderer = renderer;
    let navigation: InputNavigation | undefined;
    const footerNavigation = new Map<string, InputNavigation>();
    let readMetrics: (() => EditorMetrics) | undefined;
    let readFastMode: (() => FastMode | undefined) | undefined;
    const blockRenderers = new Map<string, ReplyBlockRegistration>();
    const registerReplyBlock: RegisterReplyBlock = (language, registration) => {
      blockRenderers.set(language.toLowerCase(), registration);
    };
    pi.events.emit(REPLY_BLOCKS_CONFIGURE, registerReplyBlock);
    let editor!: PromptEditor;
    const pointer = new CodeBlockPointer();
    const actions = new EditorActions({
      pointer,
      theme: ctx.ui.theme,
      requestRender: () => requestRender?.(),
      file: ({ path, cwd, line }) => terminalLinks?.file(path, { cwd, line }),
      open: async (url) => {
        await promisify(execFile)("tlink", ["open", url]);
      },
      viewImages: (images, initial, signal) => showImageViewer(ctx.ui, images, initial, signal),
      async copy(text) {
        const tui = pointer.tui;
        if (tui?.mode === "fullscreen") {
          const view = tui.valueOf() as Pick<TuiAltScreenOptions, "copySelection">;
          return (await view.copySelection?.(text)) === true;
        }
        await copyToClipboard(text);
        return true;
      },
      insert(text) {
        if (
          !editor ||
          sessionActions !== actions ||
          !installedFactory ||
          ctx.ui.getEditorComponent() !== installedFactory
        ) {
          return false;
        }
        editor.insertTextAtCursor(text);
        requestRender?.();
        return true;
      },
      error: (message) => ctx.ui.notify(message, "error"),
    });
    sessionActions = actions;
    const api: PromptEditorApi = {
      blockPointer: pointer,
      actions,
      getSelection: () => replies?.currentSelection(),
      useAgentNavigation: (contribution) => {
        navigation = contribution;
      },
      useFooterNavigation: (key, contribution) => {
        footerNavigation.set(key, contribution);
      },
      useMetrics: (contribution) => {
        readMetrics = contribution;
      },
      useFastMode: (contribution) => {
        readFastMode = contribution;
      },
      registerUserMessagePart(parse) {
        messages.register(parse);
        return (suffix) => replies?.appendUserPart(suffix);
      },
      createReplyBody: (options) =>
        createReplyBody(
          options,
          ctx.ui,
          replyMarkdown,
          blockRenderers,
          ctx.cwd,
          actions.host,
          pi.getSettings().outputPad ?? 1,
        ),
    };
    pi.events.emit(PROMPT_EDITOR_CONFIGURE, api);
    const footerEntries = [...footerNavigation.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, entry]) => entry);
    const chainedNavigation = chainInputNavigation(() => navigation, footerEntries);
    installedFactory = (tui, theme, keybindings) => {
      requestRender = () => tui.requestRender();
      editor = new PromptEditor(
        tui,
        theme,
        keybindings,
        () => chainedNavigation,
        () => activity,
        () => readMetrics?.(),
        () => currentContext,
        () => readFastMode?.(),
        () => neovimLocation,
        prediction,
        (openingKeys) => pickReference(pi, currentContext ?? ctx, openingKeys, renderer),
      );
      return editor;
    };
    // Pasted and literal @ tokens can still trigger upstream completion on the next keystroke.
    ctx.ui.addAutocompleteProvider((base) => ({
      triggerCharacters: base.triggerCharacters,
      applyCompletion: base.applyCompletion.bind(base),
      shouldTriggerFileCompletion: base.shouldTriggerFileCompletion?.bind(base),
      getSuggestions(lines, line, col, options) {
        const prefix = lines[line]!.slice(0, col);
        if (/@(?:"[^"]*|[^\s，。！？；：、]*)$/u.test(prefix)) {
          return Promise.resolve(null);
        }
        return base.getSuggestions(lines, line, col, options);
      },
    }));
    ctx.ui.setEditorComponent(installedFactory);
    installDraftStashShortcut(editor, ctx.ui);
    installCopyCommand(editor, ctx, pointer);
    installAnnotations(editor, annotations, messages);
    // On reload and session switches Pi rebuilds the chat before installing this editor.
    if (event.reason !== "startup") {
      for (const entry of ctx.sessionManager.buildContextEntries()) {
        if (entry.type === "message" && entry.message.role === "user") {
          editor.addToHistory(contentText(entry.message.content, ""));
        }
      }
    }
    stopNeovimInsert = pi.events.on(NEOVIM_INSERT, (text) => {
      if (typeof text === "string" && text) {
        editor.pasteContext(text);
      }
    });
    const warn = (error: Error) => ctx.ui.notify(`Terminal links: ${error.message}`, "warning");
    const links = await createTerminalLinks(ctx.cwd, warn).catch(warn);
    terminalLinks = links || undefined;
    const transform = links && createFileLinkTransform(links.file, () => currentContext?.cwd ?? ctx.cwd);
    ctx.ui.setWidget("reply-bodies", (tui) => {
      if (links) {
        links.attach(tui);
      }
      removeFileLinks?.();
      removeFileLinks = transform ? transformTerminalOutput(tui.terminal, transform) : undefined;
      const tools = new ToolStates(ctx.ui.theme, tui, pendingTools);
      return (replies = createReplyBodies(
        tui,
        ctx,
        replyMarkdown,
        blockRenderers,
        actions,
        annotations,
        messages,
        tools,
        editor,
      ));
    });
  });

  pi.on("model_select", (_event, ctx) => {
    currentContext = ctx;
  });
  pi.on("thinking_level_select", (_event, ctx) => {
    currentContext = ctx;
  });
  pi.on("session_shutdown", async (event, ctx) => {
    if (draft && event.reason === "reload") {
      saveDraft(ctx.sessionManager.getSessionId(), draft);
    }
    draft = undefined;
    clearInterval(animation);
    animation = undefined;
    activity = IDLE_ACTIVITY;
    removeFileLinks?.();
    removeFileLinks = undefined;
    ctx.ui.setWidget("reply-bodies", undefined);
    replies = undefined;
    sessionActions?.dispose();
    sessionActions = undefined;
    if (installedFactory && ctx.ui.getEditorComponent() === installedFactory) {
      ctx.ui.setEditorComponent(undefined);
    }
    installedFactory = undefined;
    stopNeovimInsert?.();
    stopNeovimInsert = undefined;
    requestRender = undefined;
    neovimLocation = undefined;
    currentContext = undefined;
    const links = terminalLinks;
    terminalLinks = undefined;
    const renderer = previewRenderer;
    previewRenderer = undefined;
    await Promise.all([links?.close(), renderer?.close()]);
  });
}
