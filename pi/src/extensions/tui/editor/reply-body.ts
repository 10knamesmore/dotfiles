import {
  AssistantMessageComponent,
  CustomMessageComponent,
  ExtensionEditorComponent,
  getMarkdownTheme,
  ToolExecutionComponent,
  UserMessageComponent,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, truncateToWidth, visibleWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import { dispatchMouseEvent } from "@earendil-works/pi-tui/dist/tui.js";
import { ActionScope, messageScopeId, type ActionHost, type EditorActions } from "@dotfiles/pi-ui/actions";
import { PaddedCodeBlock } from "@dotfiles/pi-ui/code-block";
import { installImageRows } from "@dotfiles/pi-ui/image-placements";
import { messageSource } from "@dotfiles/pi-ui/prompt-editor";
import { collectRows, type Selectable, type SourceRow } from "@dotfiles/pi-ui/selection";
import type {
  ReplyBlock,
  ReplyBlockHost,
  ReplyBlockRegistration,
  ReplyBlockRenderer,
  ReplyBlockScope,
  ReplyBodyComponent,
  ReplyBodyOptions,
  StreamingBlockInput,
  StreamingReplyBlock,
} from "@dotfiles/pi-ui/prompt-editor";
import { ordinaryCode } from "#ordinary-code";
import { markdownLayout } from "#markdown-layout";
import { HeadingFold } from "./heading-fold.js";
import { REPLY_BLOCK_MARKER, type CodeHighlight, type ReplyCodeBlock, type ReplyMarkdown } from "./reply-markdown.js";
import type { Annotations } from "./annotations/draft.js";
import { AnnotationView } from "./annotations/view.js";
import { attachSelection } from "./selection/index.js";
import type { PromptEditor } from "./component.js";
import { installTranscript } from "./transcript/index.js";
import type { ToolStates } from "./transcript/tool-state.js";
import { UserBanner } from "./transcript/rows.js";
import type { UserMessages } from "./user-message.js";
import { attachWebLinks } from "./web-links.js";

let nextReplyBlockId = 0;
let nextProseId = 0;
type BlockIdentity = Pick<ReplyCodeBlock, "key" | "occurrence">;
type BlockResult =
  | ReturnType<ReplyBlockRenderer>
  | { component: StreamingReplyBlock; input: StreamingBlockInput | undefined }
  | ReturnType<typeof ordinaryCode>;
interface MountedBlock {
  actions: ActionScope;
  result: BlockResult;
}
interface PlacedBlock {
  identity: BlockIdentity;
  component: ReplyBlock;
  nested?: { width: number; lines: readonly string[] };
}

interface TranscriptText {
  text: string;
  isStreaming: boolean;
}

/** Markdown supplies the actual list or quote prefix for each row, including the first list marker. */
function nestedCode(
  block: ReplyBlock,
  nested: NonNullable<PlacedBlock["nested"]>,
  prefixes: string[],
  paint?: CodeHighlight["paint"],
): Selectable {
  const offsets = prefixes.map(visibleWidth);
  let initial: readonly string[] | undefined = nested.lines;
  let rows = new Map<number, readonly SourceRow[]>();
  return {
    render(width) {
      const lines = initial ?? block.render(nested.width);
      initial = undefined;
      const source = collectRows(block);
      rows = new Map();
      return lines.map((line, y) => {
        const prefix = prefixes[y] ?? "";
        const x = offsets[y] ?? 0;
        const composed = prefix + "\x1b[0m" + line;
        if (prefixes[y] === undefined || x + visibleWidth(line) > width) {
          return truncateToWidth(composed, width, "");
        }
        const runs = source.get(y);
        if (runs) {
          rows.set(
            y,
            runs.map((run) => ({ ...run, column: x + run.column })),
          );
        }
        return paint ? paint(composed) : composed;
      });
    },
    handleMouse(event) {
      const offset = offsets[event.y];
      if (offset === undefined || event.x < offset || event.x >= offset + nested.width || !rows.has(event.y)) {
        return;
      }
      return dispatchMouseEvent(block, { ...event, x: event.x - offset, width: nested.width });
    },
    selectionRows: () => rows,
    invalidate: () => block.invalidate(),
  };
}

class HeadingSection extends HeadingFold {
  constructor(
    readonly depth: number,
    lines: string[],
    rows: ReadonlyMap<number, readonly SourceRow[]>,
    closed: Set<number>,
    index: number,
  ) {
    const summary = lines.slice();
    summary[0] = lines[0]!.replace(/^ | +$/u, "▸");
    super({
      get closed() {
        return closed.has(index);
      },
      toggle() {
        if (!closed.delete(index)) {
          closed.add(index);
        }
      },
      render() {
        return this.closed ? summary : lines;
      },
      selectionRows: () => rows,
      invalidate() {},
    });
  }
}

export class ReplyBody extends Container {
  private sourceLines?: readonly string[];
  private readonly proseId = `reply:${++nextProseId}`;
  private prose: ReturnType<typeof markdownLayout>;
  private readonly closedHeadings = new Set<number>();
  private readonly blockCache = new Map<string, MountedBlock>();
  private inlineBlocks: PlacedBlock[] = [];
  private highlight?: CodeHighlight;
  private paint?: CodeHighlight["paint"];
  private transcript?: TranscriptText;
  private disposed = false;

  constructor(
    public markdown: Markdown,
    private readonly renderer: ReplyMarkdown,
    private readonly blockRenderers: ReadonlyMap<string, ReplyBlockRegistration>,
    private readonly cwd: string,
    private readonly host: ActionHost,
    private readonly scope?: ReplyBlockScope,
  ) {
    super();
    this.prose = markdownLayout(markdown, true, this.proseId);
  }

  bindTranscript(markdown: Markdown, transcript: TranscriptText): void {
    if (
      this.markdown !== markdown ||
      this.transcript?.text !== transcript.text ||
      this.transcript.isStreaming !== transcript.isStreaming
    ) {
      // Trimmed Markdown can stay identical while the fence gains a newline or the reply ends.
      markdown.setText(transcript.text.trim());
    }
    if (this.markdown !== markdown) {
      this.prose = markdownLayout(markdown, true, this.proseId);
    }
    this.markdown = markdown;
    this.transcript = transcript;
  }

  private unmount(key: string, { actions, result }: MountedBlock) {
    this.blockCache.delete(key);
    actions.dispose();
    if ("component" in result) {
      result.component.dispose?.();
    }
  }

  override render(width: number): readonly string[] {
    if (this.disposed) {
      return [];
    }
    // Markdown caches the empty fence even when the file or the excerpt's height changes.
    for (const [key, block] of this.blockCache) {
      if ("changed" in block.result && block.result.changed?.()) {
        this.unmount(key, block);
        this.markdown.invalidate();
      }
    }
    const nextBlocks: PlacedBlock[] = [];
    const usedKeys = new Set<string>();
    const mount = (
      key: string,
      metadata: ReplyBlockHost["metadata"],
      create: (host: ReplyBlockHost) => BlockResult,
    ) => {
      usedKeys.add(key);
      const previous = this.blockCache.get(key);
      if (previous) {
        return previous.result;
      }
      const actions = new ActionScope(`reply-block-${++nextReplyBlockId}`, this.host);
      const result = create({
        metadata,
        actions,
        pointer: this.host.pointer,
        theme: this.host.theme,
        requestRender: () => {
          if (!this.disposed && this.blockCache.get(key)?.actions === actions) {
            this.host.requestRender();
          }
        },
      });
      this.blockCache.set(key, { actions, result });
      return result;
    };
    const lines = this.renderer.renderBody(
      (block) => {
        const registration = this.blockRenderers.get(block.language);
        if (!registration) {
          return undefined;
        }
        const { phase, source } = block.fence;
        const closedOnly = typeof registration === "function";
        if (closedOnly && phase === "open") {
          return undefined;
        }
        if (!closedOnly && !block.isStreaming && phase === "open") {
          return { rawSource: source };
        }
        if (!closedOnly && phase === "open" && !source.trim()) {
          return undefined;
        }
        const key = JSON.stringify(
          closedOnly ? [block.key, block.occurrence] : [block.ordinal, block.language, block.metadata],
        );
        const result = mount(key, block.metadata, (host) =>
          closedOnly
            ? registration(block.text, host.actions.id, host, this.scope)
            : { component: registration.createStream(host), input: undefined },
        );
        if ("errors" in result) {
          return result;
        }
        if ("input" in result) {
          const previous = result.input;
          if (previous?.source !== source || previous.width !== block.width || previous.phase !== phase) {
            const input = { source, width: block.width, phase };
            result.component.update(input);
            result.input = input;
          }
        }
        const slot = nextBlocks.length;
        nextBlocks.push({ identity: block, component: result.component });
        return { slot };
      },
      (code, nestedWidth) => {
        const key = JSON.stringify(["code", code.key, code.occurrence, code.text, code.fence?.phase]);
        const result = mount(key, code.metadata, ({ actions }) =>
          ordinaryCode(code, actions, this.blockRenderers.has(code.language.toLowerCase()) ? undefined : this.cwd),
        );
        if ("errors" in result) {
          throw new Error("Invalid ordinary code block");
        }
        const component = result.component;
        const slot = nextBlocks.length;
        const nested =
          nestedWidth === undefined ? undefined : { width: nestedWidth, lines: component.render(nestedWidth) };
        nextBlocks.push({ identity: code, component, nested });
        return { slot, height: nested?.lines.length ?? 1 };
      },
      this.transcript?.text,
      () => this.prose.render(width),
    );
    if (lines !== this.sourceLines) {
      for (const [key, block] of this.blockCache) {
        if (!usedKeys.has(key)) {
          this.unmount(key, block);
        }
      }
      this.sourceLines = lines;
      this.inlineBlocks = nextBlocks;
      this.clear();
      const proseRows = this.prose.selectionRows();
      const { headings } = this.prose;
      const sections: HeadingSection[] = [];
      const parent = () => sections.at(-1)?.body ?? this;
      let headingIndex = 0;
      let start = 0;
      const rowsFor = (from: number, end: number) => {
        const rows = new Map<number, readonly SourceRow[]>();
        for (let y = from; y < end; y++) {
          const runs = proseRows.get(y);
          if (runs) {
            rows.set(y - from, runs);
          }
        }
        return rows;
      };
      const flush = (end: number) => {
        if (start >= end) {
          return;
        }
        const part = lines.slice(start, end);
        const rows = rowsFor(start, end);
        const prose: Selectable = { render: () => part, selectionRows: () => rows, invalidate() {} };
        parent().addChild(prose);
      };
      for (let row = 0; row < lines.length; row++) {
        const heading = headings[headingIndex];
        if (heading?.start === row) {
          flush(row);
          while (sections.length && sections.at(-1)!.depth >= heading.depth) {
            sections.pop();
          }
          const section = new HeadingSection(
            heading.depth,
            lines.slice(row, heading.end),
            rowsFor(row, heading.end),
            this.closedHeadings,
            headingIndex,
          );
          parent().addChild(section);
          sections.push(section);
          headingIndex++;
          start = heading.end;
          row = start - 1;
          continue;
        }
        const line = lines[row]!;
        const marker = REPLY_BLOCK_MARKER.exec(line);
        if (!marker) {
          continue;
        }
        flush(row);
        start = row + 1;
        const block = nextBlocks[Number(marker[1])];
        if (!block || marker[2] !== "0") {
          continue;
        }
        const { key, occurrence } = block.identity;
        const paint =
          this.highlight?.key === key && this.highlight.occurrence === occurrence ? this.highlight.paint : undefined;
        const prefix = line.slice(0, marker.index);
        if (!block.nested) {
          parent().addChild(new PaddedCodeBlock(block.component, visibleWidth(prefix), paint));
          continue;
        }
        const prefixes = [prefix];
        while (prefixes.length < block.nested.lines.length && start < lines.length) {
          const next = REPLY_BLOCK_MARKER.exec(lines[start]!);
          if (!next || next[1] !== marker[1] || Number(next[2]) !== prefixes.length) {
            break;
          }
          prefixes.push(lines[start]!.slice(0, next.index));
          start++;
        }
        row = start - 1;
        parent().addChild(nestedCode(block.component, block.nested, prefixes, paint));
      }
      flush(lines.length);
    }
    const rendered = super.render(width);
    return this.paint ? rendered.map(this.paint) : rendered;
  }

  setPaint(paint: CodeHighlight["paint"] | undefined): void {
    this.paint = paint;
  }

  copyRenderedBlock({ key, occurrence }: BlockIdentity): string | undefined {
    return this.inlineBlocks
      .find(({ identity }) => identity.key === key && identity.occurrence === occurrence)
      ?.component.copyRenderedText();
  }

  setHighlight(highlight: CodeHighlight | undefined): void {
    if (
      this.highlight?.key === highlight?.key &&
      this.highlight?.occurrence === highlight?.occurrence &&
      this.highlight?.paint === highlight?.paint
    ) {
      return;
    }
    this.highlight = highlight;
    this.markdown.invalidate();
  }

  override invalidate(): void {
    this.markdown.invalidate();
    super.invalidate();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const [key, block] of this.blockCache) {
      this.unmount(key, block);
    }
    this.inlineBlocks = [];
    this.clear();
  }
}

async function promptInOverlay(
  ui: ExtensionContext["ui"],
  title: string,
  initial: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (signal.aborted) {
    return undefined;
  }
  let cancel: (() => void) | undefined;
  const onAbort = () => cancel?.();
  try {
    return await ui.custom<string | undefined>(
      (tui, _theme, keys, done) => {
        cancel = () => done(undefined);
        return new ExtensionEditorComponent(tui, keys, title, initial, done, cancel);
      },
      {
        overlay: true,
        blocked: { kind: "question", message: title },
        onHandle: () => {
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
        },
      },
    );
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function createReplyBody(
  options: ReplyBodyOptions,
  ui: ExtensionContext["ui"],
  renderer: ReplyMarkdown,
  blockRenderers: ReadonlyMap<string, ReplyBlockRegistration>,
  cwd: string,
  host: ActionHost,
  outputPad: number,
): ReplyBodyComponent {
  let disposed = false;
  const scope: ReplyBlockScope = {
    requestRender: () => {
      if (!disposed) {
        options.requestRender();
      }
    },
    sendFollowUp: (text) => !disposed && options.sendFollowUp(text),
    pasteToEditor: (text) => {
      if (!disposed) {
        options.pasteToEditor(text);
      }
    },
    prompt: (title, initial, cancelled) =>
      options.prompt ? options.prompt(title, initial, cancelled) : promptInOverlay(ui, title, initial, cancelled),
  };
  let streaming = false;
  let text = "";
  const markdown = new Markdown("", outputPad, 0, getMarkdownTheme(), undefined, {
    transform: (source, availableWidth) =>
      renderer.transform(source, {
        messageType: "assistant",
        isStreaming: streaming,
        availableWidth,
      }),
  });
  const body = new ReplyBody(
    markdown,
    renderer,
    blockRenderers,
    cwd,
    {
      ...host,
      requestRender: scope.requestRender,
      insert(value) {
        if (disposed) {
          return false;
        }
        options.pasteToEditor(value);
        scope.requestRender();
        return true;
      },
    },
    scope,
  );
  return {
    setText(next, isStreaming = false) {
      if (disposed || (next === text && isStreaming === streaming)) {
        return;
      }
      text = next;
      streaming = isStreaming;
      markdown.setText(next);
      scope.requestRender();
    },
    render: (width) => (disposed ? [] : body.render(width)),
    handleMouse: (event) => (disposed ? undefined : body.handleMouse(event)),
    invalidate: () => body.invalidate(),
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      body.dispose();
    },
  };
}

/** The widget owns the wrappers for the current transcript. */
export function createReplyBodies(
  tui: TUI,
  ctx: ExtensionContext,
  renderer: ReplyMarkdown,
  blockRenderers: ReadonlyMap<string, ReplyBlockRegistration>,
  actions: EditorActions,
  draft: Annotations,
  messages: UserMessages,
  tools: ToolStates,
  editor: PromptEditor,
) {
  const { pointer } = actions.host;
  const annotations = new AnnotationView(tui, ctx.ui.theme, pointer, draft);
  function attachRenderer() {
    const detachPointer = pointer.attach(tui);
    const detachImages = installImageRows(tui);
    const selection = attachSelection(tui, ctx, pointer, annotations, editor);
    const detachWebLinks = attachWebLinks(tui, actions.host, ctx.cwd);
    return {
      view: tui.valueOf(),
      selection,
      dispose() {
        detachImages?.();
        detachWebLinks?.();
        selection.dispose();
        detachPointer();
      },
    };
  }
  let mounted = attachRenderer();
  const replies = new Map<AssistantMessageComponent, { children: Component[]; bodies: Map<number, ReplyBody> }>();
  const transcript = installTranscript(tui, ctx, pointer, replies, tools);
  const liveParts = new WeakMap<UserMessageComponent, string>();
  const users = new Map<UserMessageComponent, { original: Markdown; layout: Selectable }>();
  const detachUser = (user: UserMessageComponent) => {
    const entry = users.get(user);
    if (entry && user.children[0] === entry.layout) {
      entry.original.invalidate();
      user.children[0] = entry.original;
    }
    users.delete(user);
  };

  const attach = (reply: AssistantMessageComponent) => {
    const content = reply.children[0];
    if (!(content instanceof Container)) {
      return;
    }
    const previous = replies.get(reply);
    if (previous?.children === content.children) {
      return;
    }

    // Pi trims each text part and wraps its thinking Markdown separately.
    type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
    const { lastMessage: message, isStreaming } = reply as unknown as {
      readonly lastMessage?: Message;
      readonly isStreaming: boolean;
    };
    if (!message) {
      return;
    }
    const bodies = new Map<number, ReplyBody>();
    const parts = message.content.entries();
    content.children.forEach((child, row) => {
      const markdown = child instanceof ReplyBody ? child.markdown : child;
      if (!(markdown instanceof Markdown)) {
        return;
      }
      for (const [index, part] of parts) {
        if (part.type !== "text" || !part.text.trim()) {
          continue;
        }
        const body =
          previous?.bodies.get(index) ?? new ReplyBody(markdown, renderer, blockRenderers, ctx.cwd, actions.host);
        body.bindTranscript(markdown, { text: part.text, isStreaming });
        bodies.set(index, body);
        content.children[row] = body;
        return;
      }
    });
    if (previous) {
      for (const [index, body] of previous.bodies) {
        if (!bodies.has(index)) {
          body.dispose();
        }
      }
    }
    replies.set(reply, { children: content.children, bodies });
    transcript?.changed(reply);
  };

  const detach = (reply: AssistantMessageComponent, bodies: Map<number, ReplyBody>) => {
    const content = reply.children[0];
    if (content instanceof Container) {
      content.children.forEach((child, index) => {
        if (child instanceof ReplyBody) {
          content.children[index] = child.markdown;
          child.markdown.invalidate();
        }
      });
    }
    for (const body of bodies.values()) {
      body.dispose();
    }
    replies.delete(reply);
  };

  // Pi mounts the document first in both TUI modes. Observe it before its chat rows render:
  // updateContent rebuilds the assistant's children even when it reuses their Markdown.
  const document = tui.children[0];
  const reconcile: Component = {
    render(width): string[] {
      mounted.selection.invalidate();
      if (!(document instanceof Container)) {
        return [];
      }
      const removed = new Set(replies.keys());
      const removedUsers = new Set(users.keys());
      const tools = new Set<string>();
      const visit = (parent: Container) => {
        for (const child of parent.children) {
          if (child instanceof AssistantMessageComponent) {
            removed.delete(child);
            attach(child);
          } else if (child instanceof UserMessageComponent) {
            removedUsers.delete(child);
            const original = child.children[0];
            if (original instanceof Markdown) {
              const message = messages.parse(child["text"] + (liveParts.get(child) ?? ""));
              draft.bind(child, child["text"], !!child["messageId"], message.draft.notes);
              const layout = new UserBanner(original, ctx.ui.theme, (width) =>
                message.markdown(width, tui.mode === "fullscreen"),
              );
              users.set(child, { original, layout });
              child.children[0] = layout;
              transcript?.changed();
            }
          } else if (child instanceof ToolExecutionComponent) {
            tools.add(child["toolCallId"]);
          } else if (child instanceof CustomMessageComponent) {
            tools.add(messageScopeId(child["message"]));
          } else if (child instanceof Container) {
            visit(messageSource(child));
          }
        }
      };
      visit(document);
      actions.beginFrame(tools);
      for (const reply of removed) {
        detach(reply, replies.get(reply)!.bodies);
      }
      for (const user of removedUsers) {
        detachUser(user);
      }
      transcript?.beginFrame(width);
      return [];
    },
    invalidate() {
      transcript?.invalidate();
    },
  };
  if (document instanceof Container) {
    document.children.unshift(reconcile);
  }
  return {
    transcript,
    appendUserPart(suffix: string) {
      const user = transcript?.userForAttachment();
      if (!user) {
        return;
      }
      liveParts.set(user, (liveParts.get(user) ?? "") + suffix);
      detachUser(user);
      tui.requestRender();
    },
    get vim() {
      return mounted.selection.vim;
    },
    currentSelection: () => mounted.selection.current(),
    render: (width: number) => {
      if (tui.valueOf() !== mounted.view) {
        mounted.dispose();
        mounted = attachRenderer();
      }
      return annotations.panel.render(width);
    },
    invalidate() {},
    handleMouse: annotations.panel.handleMouse.bind(annotations.panel),
    dispose() {
      annotations.dispose();
      mounted.dispose();
      transcript?.dispose();
      if (document instanceof Container) {
        document.removeChild(reconcile);
      }
      for (const user of users.keys()) {
        detachUser(user);
      }
      for (const [reply, { bodies }] of replies) {
        detach(reply, bodies);
      }
    },
  };
}
