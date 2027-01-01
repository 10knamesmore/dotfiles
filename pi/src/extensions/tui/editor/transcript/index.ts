import {
  AssistantMessageComponent,
  BashExecutionComponent,
  BranchSummaryMessageComponent,
  CompactionSummaryMessageComponent,
  CustomMessageComponent,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, Spacer, Text, type Component, type TUI } from "@earendil-works/pi-tui";
import { cursorAction, type CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { Answer, Fold, Guide, type Span } from "./guide.js";
import { ButtonRow, Controls, GuidedRow, UserBanner } from "./rows.js";
import { isListTool } from "./tool-list.js";
import type { ToolStates } from "./tool-state.js";

type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
type Replies = ReadonlyMap<
  AssistantMessageComponent,
  { children: Component[]; bodies: ReadonlyMap<number, Component> }
>;

/** Measure work from prompt delivery (queued time doesn't count). Pi keeps the same
 * message object on the session entry and the rendered reply. Provider timestamps
 * alone do not identify replies, and live components have no session entry ID. */
class Times {
  private leaf: string | null = null;
  private prompt?: number;
  private readonly replies = new WeakMap<Message, { start: number; end: number }>();
  readonly liveUsers = new WeakMap<UserMessageComponent, number>();
  readonly tools = new Map<string, number>();

  constructor(private readonly manager: ExtensionContext["sessionManager"]) {}

  sentAt(user: UserMessageComponent) {
    const id = user["messageId"];
    if (!id) {
      return this.liveUsers.get(user);
    }
    const entry = this.manager.getEntry(id);
    return entry?.type === "message" ? entry.message.timestamp : undefined;
  }

  timing(message: Message) {
    return this.replies.get(message) ?? { start: this.prompt ?? message.timestamp, end: undefined };
  }

  sync() {
    const { manager } = this;
    const leaf = manager.getLeafId();
    if (this.leaf === leaf) {
      return false;
    }
    let id = leaf;
    const added = [];
    while (id && id !== this.leaf) {
      const entry = manager.getEntry(id);
      if (!entry) {
        break;
      }
      added.push(entry);
      id = entry.parentId;
    }
    if (id !== this.leaf) {
      this.prompt = undefined;
      this.tools.clear();
    }
    this.leaf = leaf;
    for (const entry of added.reverse()) {
      if (entry.type !== "message") {
        continue;
      }
      const { message } = entry;
      if (message.role === "user") {
        this.prompt = Date.parse(entry.timestamp);
      }
      if (message.role === "assistant") {
        this.replies.set(message, { start: this.prompt ?? message.timestamp, end: Date.parse(entry.timestamp) });
        this.prompt = undefined;
      }
      if (message.role === "toolResult") {
        this.tools.set(message.toolCallId, message.timestamp);
      }
    }
    return true;
  }
}

interface Activity {
  span: Span;
  body: Component[];
  list: ToolExecutionComponent[];
}

class Work {
  private readonly body: Component[] = [];
  private readonly span: Span;
  private activity?: Activity;
  private thoughts?: {
    reply: AssistantMessageComponent;
    index: number;
    paragraphs: string[];
    start: number;
    end?: number;
  };

  constructor(
    private readonly guide: Guide,
    private readonly anchor: Component,
    start: number,
  ) {
    this.span = { start, calls: [], live: false };
  }

  through(end?: number) {
    if (end && end >= this.span.start) {
      this.span.end = Math.max(this.span.end ?? 0, end);
    }
  }

  thinking(reply: AssistantMessageComponent, index: number, text: string, start: number, end?: number) {
    // The first visible part owns the fold even when a later stream update extends the run.
    this.thoughts ??= { reply, index, paragraphs: [], start };
    this.thoughts.paragraphs.push(text);
    this.thoughts.end = end;
  }

  private flushThinking() {
    if (!this.thoughts) {
      return;
    }
    const { reply, index, paragraphs, start, end } = this.thoughts;
    this.thoughts = undefined;
    this.append(this.guide.thinking(reply, index, paragraphs.join("\n\n")), start, end);
  }

  add(item: Component, start: number, end?: number) {
    this.flushThinking();
    this.append(item, start, end);
  }

  private flushList() {
    if (!this.activity?.list.length) {
      return;
    }
    this.activity.body.push(this.guide.toolList(this.activity.list));
    this.activity.list = [];
  }

  private append(item: Component, start: number, end?: number) {
    if (!this.activity) {
      const span: Span = { start, calls: [], live: false };
      this.activity = { body: [], span, list: [] };
      this.body.push(new Fold(this.guide, item, span, this.activity.body, "section"));
    }
    const { span, body } = this.activity;
    if (item instanceof ToolExecutionComponent) {
      this.span.calls.push(item);
      span.calls.push(item);
    }
    if (end && end >= start) {
      span.end = Math.max(span.end ?? 0, end);
    }
    this.through(end);
    if (isListTool(item)) {
      const first = this.activity.list[0];
      if (first && first["toolName"] !== item["toolName"]) {
        this.flushList();
      }
      this.activity.list.push(item);
      return;
    }
    this.flushList();
    body.push(this.guide.row(item, "activity"));
  }

  progress(item: Component, end?: number) {
    this.flushThinking();
    this.flushList();
    if (this.body.at(-1) === this.guide.gap) {
      this.body.pop();
    }
    this.activity = undefined;
    this.body.push(this.guide.header(item, "progress", end), this.guide.row(item, "progress"), this.guide.gap);
  }

  notice(item: Component) {
    this.flushThinking();
    this.flushList();
    const kind = this.activity && !(item instanceof UserMessageComponent) ? "activity" : "progress";
    (this.activity?.body ?? this.body).push(this.guide.row(item, kind));
  }

  finish(output: Component[], live: boolean) {
    this.flushThinking();
    this.flushList();
    if (!this.body.some((item) => item instanceof Fold)) {
      output.push(...this.body);
      return;
    }
    this.span.live = live;
    if (this.activity) {
      this.activity.span.live = live;
    }
    output.push(new Spacer(1), new Fold(this.guide, this.anchor, this.span, this.body, "work"));
  }
}

function isEntry(child: Component): child is Component & { entry: { timestamp: string } } {
  // Pi doesn't export CustomEntryComponent.
  return child instanceof Container && "entry" in child;
}

function asynchronousTime(child: Component): number | undefined {
  if (isEntry(child)) {
    return Date.parse(child.entry.timestamp);
  }
  if (!(child instanceof CustomMessageComponent)) {
    return;
  }
  const { customType, timestamp } = child["message"];
  if (
    customType === "pi-session-message" ||
    customType === "pi-session-error" ||
    customType === "subagent-workflow:delivery" ||
    customType === "bash-background:exit"
  ) {
    return timestamp;
  }
  return;
}

interface GroupBoundary {
  input: number;
  output: number;
  questions: number;
}

function project(
  chat: readonly Component[],
  replies: Replies,
  guide: Guide,
  times: Times,
  idle: boolean,
  output: Component[],
  boundary: GroupBoundary = { input: 0, output: 0, questions: 0 },
) {
  output.length = boundary.output;
  const pending: Component[] = [];
  let { questions } = boundary;
  let work: Work | undefined;
  function finish(live = false) {
    work?.finish(output, live);
    work = undefined;
    for (const item of pending) {
      output.push(item);
    }
    pending.length = 0;
  }
  function resume(anchor: Component, start: number) {
    work ??= new Work(guide, anchor, start);
    for (const item of pending) {
      work.notice(item);
    }
    pending.length = 0;
    return work;
  }
  function addTool(turn: Work, tool: ToolExecutionComponent, start: number) {
    if (tool["toolName"] === "ask_user_questions" && tool["args"]?.async) {
      questions++;
    }
    turn.add(tool, start, times.tools.get(tool["toolCallId"]));
  }
  for (let i = boundary.input; i < chat.length; i++) {
    // Only an async question can cross a completed group. Keep earlier Fold and
    // Answer instances (and their cached layouts) while the last reply streams.
    if (!work) {
      boundary = { input: i, output: output.length, questions };
    }
    const child = chat[i]!;
    if (child instanceof AssistantMessageComponent) {
      const message: Message | undefined = child["lastMessage"];
      const info = replies.get(child);
      if (!info || !message) {
        output.push(child);
        continue;
      }
      const { content, stopReason } = message;
      const { start, end } = times.timing(message);
      const turn = resume(child, start);
      turn.through(end);
      // Pi appends tools after the message. Interleave those same instances with
      // thinking and prose in provider order, including parallel calls.
      const tools = new Map<string, ToolExecutionComponent>();
      while (chat[i + 1] instanceof ToolExecutionComponent) {
        const tool = chat[++i] as ToolExecutionComponent;
        tools.set(tool["toolCallId"], tool);
      }
      const hasCalls = content.some((part) => part.type === "toolCall");
      let answerStart = content.length;
      if (!hasCalls) {
        while (answerStart) {
          const part = content[answerStart - 1]!;
          if (part.type === "thinking" && part.thinking.trim()) {
            break;
          }
          answerStart--;
        }
      }
      let answer: Component | undefined;
      for (const [index, part] of content.entries()) {
        if (part.type === "toolCall") {
          const tool = tools.get(part.id);
          if (tool) {
            addTool(turn, tool, end ?? start);
          }
          tools.delete(part.id);
        } else if (part.type === "thinking") {
          const text = part.thinking.trim();
          if (text) {
            turn.thinking(child, index, text, start, end);
          }
        } else if (part.type === "text") {
          const body = info.bodies.get(index);
          if (!body) {
            continue;
          }
          if (index < answerStart) {
            turn.progress(body, end);
          } else {
            answer ??= body;
          }
        }
      }
      for (const tool of tools.values()) {
        addTool(turn, tool, end ?? start);
      }
      const stopped = stopReason === "length" || stopReason === "aborted" || stopReason === "error";
      if (answer || stopped) {
        // Stream the trailing prose outside a manually folded work. If a tool follows,
        // the next projection moves that same body to the intermediate position.
        finish(child["isStreaming"] && !idle);
        const tail = answer ?? info.children.find((part) => part instanceof Text);
        if (tail) {
          const header = answer && guide.header(answer, "answer", end, child["outputPad"]);
          output.push(new Answer(child, tail, header));
        } else if (stopped) {
          // Pi normally leaves this notice to the tool, which can now be folded away.
          const reason = message.errorMessage || (stopReason === "aborted" ? "Operation aborted" : "Unknown error");
          output.push(new Spacer(1), new Text(guide.controls.theme.fg("error", reason), 1, 0));
        }
      }
      continue;
    }
    if (child instanceof UserMessageComponent) {
      const banner = child.children[0];
      if (banner instanceof UserBanner) {
        banner.sentAt ??= times.sentAt(child);
      }
    }
    const time = asynchronousTime(child);
    if (time !== undefined) {
      resume(child, time).add(child, time, time);
    } else if (child instanceof ToolExecutionComponent) {
      const end = times.tools.get(child["toolCallId"]);
      const start = end ?? Date.now();
      addTool(resume(child, start), child, start);
    } else if (
      child instanceof UserMessageComponent &&
      questions &&
      /^(?:Submitted · \d+\/\d+|Cancelled · No answers submitted\.)\n(?:Questions: |Q\d+  )/u.test(child["text"])
    ) {
      // Async forms send a user message, sometimes after the original work has ended.
      questions--;
      const banner = child.children[0];
      if (banner instanceof UserBanner) {
        banner.title = "You · Ask";
      }
      if (work) {
        for (const item of pending) {
          work.notice(item);
        }
        work.notice(child);
      } else {
        output.push(child);
      }
      pending.length = 0;
    } else if (
      child instanceof SkillInvocationMessageComponent ||
      child instanceof CompactionSummaryMessageComponent ||
      child instanceof BranchSummaryMessageComponent
    ) {
      finish();
      output.push(
        new MouseRegion(child, (event) => {
          const expanded: boolean = Reflect.get(child, "expanded");
          return cursorAction(event)?.({ expanded }, () => child.setExpanded(!expanded));
        }),
      );
    } else if (
      child instanceof UserMessageComponent ||
      child instanceof BashExecutionComponent ||
      child instanceof CustomMessageComponent
    ) {
      finish();
      output.push(child);
    } else if (work) {
      pending.push(child);
    } else {
      output.push(child);
    }
  }
  finish(!idle);
  return boundary;
}

export function installTranscript(
  tui: TUI,
  ctx: ExtensionContext,
  pointer: CodeBlockPointer,
  replies: Replies,
  tools: ToolStates,
) {
  const document = tui.children[0];
  if (!(document instanceof Container)) {
    return;
  }
  const chat = document.children.at(-1);
  if (!(chat instanceof Container)) {
    return;
  }
  // Pi updates the original chat directly. Leave render() inherited on both display
  // containers so Pi joins their lines only at the document (regular: TUI) root.
  const view = Object.assign(new Container(), { sourceChat: chat, invalidate: () => chat.invalidate() });
  const headroom = new Spacer(0);
  const rows = new Container();
  const controls = new Controls(tui, ctx.ui.theme, pointer, tools);
  const guide = new Guide(controls);
  const times = new Times(ctx.sessionManager);
  let userStart = 0;
  let userTimestamp: number;
  const liveUser = () => chat.children.slice(userStart).find((child) => child instanceof UserMessageComponent);
  let previous: Component[] = [];
  let boundary: GroupBoundary | undefined;
  let idle: boolean | undefined;
  let dirty = true;
  let width: number | undefined;
  let clock: NodeJS.Timeout | undefined;
  let interval = 0;
  let toggled = false;
  const handleMouse = rows.handleMouse;
  rows.handleMouse = (event) => {
    const result = handleMouse.call(rows, event);
    if (
      result &&
      event.type === "click" &&
      (event.button === "left" || (cursorAction(event) && result.render !== false))
    ) {
      // Pi and tool disclosures use MouseRegion. A Thinking row also accepts clicks
      // outside its button. Nested links and actions retain their own dispatch targets.
      const { component } = result.target;
      if (component instanceof MouseRegion || component instanceof ButtonRow || component instanceof GuidedRow) {
        toggled = true;
      }
    }
    return result;
  };

  // The rows have their new height here, before ScrollView updates its follow position.
  function endFrame(columns: number) {
    const before = view["childLines"];
    if (toggled && before?.width === columns) {
      guide.expandAtStart(guide.headroom + rows["childLines"]!.height - before.height);
    }
    toggled = false;
    controls.endFrame();
    // Delegated work can still be running after the parent becomes idle.
    let delay = 0;
    if (tools.animating) {
      delay = 100;
    } else if (!idle && tui.mode === "fullscreen") {
      delay = 1000;
    }
    if (delay === interval) {
      clock?.refresh();
    } else {
      clearTimeout(clock);
      interval = delay;
      clock = delay ? setTimeout(() => tui.requestRender(), delay).unref() : undefined;
    }
    return [];
  }
  view.children = [headroom, rows, { render: endFrame, invalidate() {} }];
  document.children[document.children.length - 1] = view;
  return {
    beginFrame(columns: number) {
      tools.beginFrame();
      const current = chat.children;
      const ready = ctx.isIdle();
      const changed = current.length !== previous.length || current.some((child, i) => child !== previous[i]);
      if (changed) {
        previous = current.slice();
        guide.headroom = 0;
      }
      if (times.sync() || changed || ready !== idle) {
        boundary = undefined;
      }
      idle = ready;
      if (!boundary || dirty) {
        boundary = project(current, replies, guide, times, idle, rows.children, boundary);
        dirty = false;
      }
      if (width !== columns || tui.mode !== "fullscreen") {
        guide.headroom = 0;
      }
      width = columns;
      headroom.setLines(guide.headroom);
    },
    // Pi inserts the live user component between these events, without an entry ID.
    userStarted(timestamp: number) {
      userStart = chat.children.length;
      userTimestamp = timestamp;
    },
    userEnded() {
      const user = liveUser();
      if (!user) {
        return;
      }
      times.liveUsers.set(user, userTimestamp);
      boundary = undefined;
      tui.requestRender();
    },
    userForAttachment() {
      const user = liveUser();
      if (user) {
        return user;
      }
      // Pi creates no text cell for an image-only prompt.
      const cell = new UserMessageComponent("");
      if (chat.children.length) {
        chat.addChild(new Spacer(1));
      }
      chat.addChild(cell);
      times.liveUsers.set(cell, userTimestamp);
      return cell;
    },
    changed(reply?: AssistantMessageComponent) {
      if (reply && boundary && previous.includes(reply, boundary.input)) {
        dirty = true;
      } else {
        boundary = undefined;
      }
    },
    invalidate() {
      guide.generation++;
      boundary = undefined;
    },
    dispose() {
      clearTimeout(clock);
      controls.dispose();
      document.children[document.children.indexOf(view)] = chat;
    },
  };
}
