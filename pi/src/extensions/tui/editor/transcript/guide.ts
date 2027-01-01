import type { AssistantMessageComponent, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  mixColors,
  Spacer,
  visibleWidth,
  type Component,
  type TuiAltScreen,
} from "@earendil-works/pi-tui";
import type { ChildLines } from "@earendil-works/pi-tui/dist/tui.js";
import { childHeight } from "@dotfiles/pi-ui/selection";
import { formatDuration } from "@dotfiles/pi-ui/status-format";
import { markdownLayout } from "#markdown-layout";
import { HeadingFold } from "../heading-fold.ts";
import { fade, guideEnd, progressInk, workBar } from "./fade.ts";
import { ButtonRow, Controls, gap, GuidedRow, ReplyHeader, sameLines } from "./rows.ts";
import { ToolList } from "./tool-list.ts";

export interface Span {
  start: number;
  end?: number;
  calls: ToolExecutionComponent[];
  live: boolean;
}

/** Fold state belongs to the first item, not its ordinal in a streaming transcript. */
export class Guide {
  readonly work = new WeakSet<Component>();
  readonly sections = new WeakSet<Component>();
  private readonly guided = new WeakMap<Component, GuidedRow>();
  private readonly headers = new WeakMap<Component, ReplyHeader>();
  private readonly toolLists = new WeakMap<ToolExecutionComponent, ToolList>();
  private readonly thoughts = new WeakMap<AssistantMessageComponent, Map<number, Thinking>>();
  private readonly painted = new WeakMap<
    Component,
    { source: readonly string[]; lines: string[]; colors: Controls["theme"]["colors"] }
  >();
  headroom = 0;
  generation = 0;

  readonly gap;

  constructor(readonly controls: Controls) {
    this.gap = gap(controls.theme);
  }

  header(body: Component, kind: ReplyHeader["kind"], end?: number, pad = 0) {
    let header = this.headers.get(body);
    if (!header || header.kind !== kind || header.end !== end || header.pad !== pad) {
      header = new ReplyHeader(this.controls.theme, kind, end, pad, header?.kind === kind && header.closed);
      this.headers.set(body, header);
    }
    return header;
  }

  // Only the completed layout tells us how far each rule is from the surrounding
  // rows after wrapping and folding. Overlapping fades use the nearer junction.
  private progressWeights(layout: ChildLines) {
    const weights = new Map<number, number>();
    let row = 0;
    for (const [i, child] of layout.children.entries()) {
      if (child instanceof ReplyHeader && child.kind === "progress") {
        for (let d = 1; d < 4; d++) {
          const weight = 1 - d / 4;
          for (const y of [row - d, row + d]) {
            weights.set(y, Math.max(weights.get(y) ?? 0, weight));
          }
        }
      }
      row += childHeight(layout, i);
    }
    return weights;
  }

  // A regrouping can replace the Fold. Its anchor owns both the fold state and painted rows.
  paintWork(anchor: Component, layout: ChildLines, source: readonly string[]) {
    if (source.length <= 1) {
      this.painted.delete(anchor);
      return source;
    }
    const { theme, tui } = this.controls;
    const previous = this.painted.get(anchor);
    if (previous?.colors === theme.colors && sameLines(source, previous.source)) {
      previous.source = source;
      return previous.lines;
    }
    // Regular scrollback cannot be recolored when new rows arrive.
    const rail = fade(theme, "mdLink", tui.mode === "regular" ? 28 : source.length - 1);
    const weights = this.progressWeights(layout);
    const bar = workBar(theme);
    const lines = source.slice();
    for (let i = 1; i < lines.length - 1; i++) {
      const weight = weights.get(i);
      const stroke = weight
        ? theme.style("│", { fg: mixColors(rail.color(i - 1), progressInk(theme), weight, "srgb") })
        : rail.bar(i - 1);
      lines[i] = source[i]!.replace(bar, stroke);
    }
    this.painted.set(anchor, { source, lines, colors: theme.colors });
    return lines;
  }

  row(child: Component, kind: "progress" | "activity") {
    let row = this.guided.get(child);
    if (!row) {
      row =
        child instanceof Thinking
          ? new GuidedRow(this.controls, child, "thinking", child.heading)
          : new GuidedRow(this.controls, child, kind);
      this.guided.set(child, row);
    }
    return row;
  }

  toolList(tools: readonly ToolExecutionComponent[]) {
    const first = tools[0]!;
    if (tools.length === 1) {
      return this.row(first, "activity");
    }
    let list = this.toolLists.get(first);
    if (!list) {
      this.toolLists.set(first, (list = new ToolList(this.controls, first)));
    }
    list.update(tools);
    return this.row(list, "activity");
  }

  thinking(reply: AssistantMessageComponent, index: number, text: string) {
    let parts = this.thoughts.get(reply);
    if (!parts) {
      this.thoughts.set(reply, (parts = new Map()));
    }
    const pad: number = reply["outputPad"];
    let thought = parts.get(index);
    if (!thought || thought.pad !== pad) {
      thought = new Thinking(this.controls, reply, pad);
      parts.set(index, thought);
    }
    thought.update(text, reply["hideThinkingBlock"], this.generation);
    return thought;
  }

  private scrollView() {
    const { tui } = this.controls;
    if (tui.mode !== "fullscreen") {
      return;
    }
    const view = tui.valueOf() as TuiAltScreen;
    return view["currentLayout"]?.primaryScrollView;
  }

  expandAtStart(addedRows: number) {
    const scroll = this.scrollView();
    if (!scroll?.isFollowingEnd || addedRows <= 0) {
      return;
    }
    // Pi measures the document before updating the viewport. Suppressing follow at
    // the old end would persist if the entire expansion still fit on screen.
    if (scroll["contentHeight"] + addedRows > scroll.viewportHeight) {
      scroll.scrollTo(scroll.scrollTop, { disableFollow: true });
    }
  }

  toggleAtStart(closed: WeakSet<Component>, anchor: Component) {
    if (closed.delete(anchor)) {
      return;
    }
    closed.add(anchor);
    const scroll = this.scrollView();
    if (this.headroom && scroll && !scroll.isFollowingEnd) {
      scroll.scrollTo(scroll.scrollTop - this.headroom, { disableFollow: true });
    }
    this.headroom = 0;
  }

  collapseAtEnd(height: number) {
    const scroll = this.scrollView();
    if (!scroll) {
      return;
    }
    const next = scroll.scrollTop - (height - 1);
    // The first turn may have fewer preceding rows than we need above the anchor.
    if (next < 0) {
      this.headroom -= next;
    }
    if (!scroll.isFollowingEnd) {
      scroll.scrollTo(Math.max(0, next), { disableFollow: true });
    }
  }
}

export class Fold extends Container {
  static toggleAll(document: Component, kind: "work" | "section") {
    const folds: Fold[] = [];
    const visible: { fold: Fold; start: number; height: number }[] = [];
    function visit(item: Component, start: number) {
      if (!(item instanceof Container)) {
        return;
      }
      if (item instanceof Fold && item.kind === kind) {
        folds.push(item);
        visible.push({ fold: item, start, height: item.height });
        return;
      }
      if (item instanceof Fold && !item.open) {
        // Sections inside a closed work change state without taking up any rows.
        for (const child of item.body) {
          if (child instanceof Fold) {
            folds.push(child);
          }
        }
        return;
      }
      const layout = item["childLines"];
      if (!layout) {
        return;
      }
      for (const [i, child] of layout.children.entries()) {
        visit(child, start);
        start += childHeight(layout, i);
      }
    }
    visit(document, 0);
    if (!folds.length) {
      return;
    }
    const close = folds.some((fold) => !fold.closed.has(fold.anchor));
    for (const fold of folds) {
      if (close) {
        fold.closed.add(fold.anchor);
      } else {
        fold.closed.delete(fold.anchor);
      }
    }

    // After the next render, move hidden rows to their header and shift later rows by the height change.
    return (row: number) => {
      let shift = 0;
      for (const { fold, start, height } of visible) {
        if (row < start) {
          break;
        }
        if (row < start + height) {
          return start + shift + Math.min(row - start, fold.height - 1);
        }
        shift += fold.height - height;
      }
      return row + shift;
    };
  }

  private readonly closed: WeakSet<Component>;
  private readonly header: ButtonRow;
  private readonly footer: ButtonRow;
  private height = 0;
  private open?: boolean;

  constructor(
    private readonly guide: Guide,
    private readonly anchor: Component,
    private readonly span: Span,
    private readonly body: Component[],
    private readonly kind: "work" | "section",
  ) {
    super();
    const { controls } = guide;
    const section = kind === "section";
    this.closed = section ? guide.sections : guide.work;
    const prefix = section ? "section" : 0;
    this.header = new ButtonRow(
      controls,
      anchor,
      kind,
      prefix,
      (width) => this.title(width),
      () => !this.closed.has(anchor),
      () => guide.toggleAtStart(this.closed, anchor),
    );
    this.footer = new ButtonRow(
      controls,
      anchor,
      `end-${kind}`,
      prefix,
      () =>
        controls.theme.style("╰─ ", { fg: section ? "dim" : guideEnd(controls.theme) }) +
        controls.theme.fg("muted", `↑ Collapse ${kind}`),
      () => !this.closed.has(anchor),
      () => {
        if (this.closed.has(anchor)) {
          return;
        }
        guide.collapseAtEnd(this.height);
        this.closed.add(anchor);
      },
    );
  }

  private title(width: number) {
    const { theme, tui, tools } = this.guide.controls;
    const { start, end, calls, live } = this.span;
    // Updating a header above the regular viewport makes Pi clear and replay all scrollback.
    const ticking = live && tui.mode === "fullscreen";
    let until: number | undefined;
    if (ticking) {
      until = Date.now();
    } else if (!live) {
      until = end;
    }
    let elapsed = "";
    if (until && until >= start) {
      const duration = until - start;
      elapsed = duration < 1000 ? "<1s" : formatDuration(duration);
    }
    const n = calls.length;
    const count = n && (!live || ticking) ? `${n} ${n === 1 ? "call" : "calls"}` : "";
    const arrow = this.open ? "▾" : "▸";
    const section = this.kind === "section";
    let title = "Work";
    if (live) {
      title = "Working";
    } else if (elapsed) {
      title = `Done with ${elapsed}`;
    }
    const lead = theme.fg("text", section ? arrow : `${arrow} ${title}`);
    const detail = (section ? [count, elapsed] : [live && elapsed, count]).filter(Boolean).join(" · ");
    const meta = detail ? theme.fg("muted", (section ? " " : " · ") + detail) : "";
    if (!n || (section && this.open) || (live && !ticking && this.open)) {
      return lead + meta;
    }
    const room = width - visibleWidth(lead);
    const compact = section || width < 68;
    const status = tools.summary(calls, room - visibleWidth(meta), compact);
    if (status && visibleWidth(status + meta) > room) {
      return lead + status;
    }
    return lead + meta + status;
  }

  override render(width: number) {
    const open = !this.closed.has(this.anchor);
    if (this.open !== open) {
      this.open = open;
      this.children = open ? [this.header, ...this.body, this.footer] : [this.header];
    }
    const lines = super.render(width);
    this.height = lines.length;
    return this.kind === "section" ? lines : this.guide.paintWork(this.anchor, this["childLines"]!, lines);
  }
}

/** One disclosure per uninterrupted run of visible thinking. */
class Thinking extends Container {
  readonly heading: ButtonRow;
  private readonly markdown: Markdown;
  private readonly body: Component;
  private global?: boolean;
  private closed = false;
  private text?: string;
  private generation?: number;

  constructor(
    controls: Controls,
    reply: AssistantMessageComponent,
    readonly pad: number,
  ) {
    super();
    const { theme } = controls;
    this.markdown = new Markdown("", pad + 2, 0, reply["markdownTheme"], {
      color: (text) => theme.fg("thinkingText", text),
      italic: true,
    });
    this.body = markdownLayout(this.markdown, true);
    this.heading = new ButtonRow(
      controls,
      this,
      "thinking",
      pad,
      () => theme.fg("dim", `${this.closed ? "▸" : "▾"} Thinking`),
      () => !this.closed,
      () => this.setClosed(!this.closed),
    );
    this.addChild(new Spacer(1));
    this.addChild(this.heading);
  }

  update(text: string, hide: boolean, generation: number) {
    if (generation !== this.generation) {
      this.markdown.invalidate();
      this.generation = generation;
    }
    if (this.text !== text) {
      this.markdown.setText(text);
      this.text = text;
    }
    if (this.global !== hide) {
      this.global = hide;
      this.setClosed(hide);
    }
  }

  private setClosed(closed: boolean) {
    this.closed = closed;
    this.children.length = 2;
    if (!closed) {
      this.addChild(this.body);
    }
  }
}

/** Let Pi mark the answer's OSC 133 prompt zone and own its mouse layout. Only the
 * trailing prose and any stop notice belong here; earlier parts are in the work. */
export class Answer extends Container {
  private readonly tail: Component[];

  constructor(
    private readonly reply: AssistantMessageComponent,
    first: Component,
    header?: ReplyHeader,
  ) {
    super();
    const children = reply["contentContainer"].children as Component[];
    const index = children.indexOf(first);
    this.tail = index < 0 ? [] : children.slice(index);
    if (header) {
      this.addChild(new Spacer(1));
      // Pi separates a stop notice from the answer with a spacer. Keep it visible.
      const notice = this.tail.findIndex((part) => part instanceof Spacer);
      const fold = new HeadingFold(header);
      fold.body.children = this.tail.splice(0, notice < 0 ? this.tail.length : notice);
      this.tail.unshift(fold);
    } else {
      this.tail.unshift(new Spacer(1));
    }
    this.addChild(reply);
  }

  override render(width: number) {
    const content: Container = this.reply["contentContainer"];
    const all = content.children;
    content.children = this.tail;
    try {
      return super.render(width);
    } finally {
      content.children = all;
    }
  }
}
