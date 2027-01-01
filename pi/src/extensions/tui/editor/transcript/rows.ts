import { CustomMessageComponent, ToolExecutionComponent, type Theme } from "@earendil-works/pi-coding-agent";
import {
  hyperlink,
  Markdown,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { dispatchMouseEvent } from "@earendil-works/pi-tui/dist/tui.js";
import { getImageLineExtent, isImageLine } from "@earendil-works/pi-tui/dist/terminal-image.js";
import { cursorAction, type CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import { collectRows, visibleRuns, type Selectable, type SourceRow } from "@dotfiles/pi-ui/selection";
import { linkGaps, LinkScope } from "@dotfiles/pi-ui/terminal-links";
import type { ToolImages, ToolRecord } from "@dotfiles/pi-ui/tool-view";
import { markdownLayout } from "#markdown-layout";
import { fade, progressInk, workBar } from "./fade.js";
import type { ToolStates } from "./tool-state.js";

/** Registrations follow the chat, including TUI mode changes and branch replacement. */
export class Controls {
  private readonly links: LinkScope;
  private readonly ids = new WeakMap<object, number>();
  private readonly visible = new Set<string>();
  private serial = 0;

  constructor(
    readonly tui: TUI,
    readonly theme: Theme,
    readonly pointer: CodeBlockPointer,
    readonly tools: ToolStates,
  ) {
    this.links = new LinkScope(tui);
  }

  link(owner: object, name: string, activate: () => void): string | undefined {
    if (this.tui.mode !== "regular") {
      return;
    }
    let serial = this.ids.get(owner);
    if (!serial) {
      this.ids.set(owner, (serial = ++this.serial));
    }
    const id = `${serial}:${name}`;
    this.visible.add(id);
    return this.links.url(id, () => {
      activate();
      this.tui.requestRender();
    });
  }

  endFrame() {
    this.links.retain(this.visible);
    this.visible.clear();
  }

  dispose() {
    this.links.dispose();
  }
}

const decoration = new Map([[0, []]]);

function sectionInset(width: number) {
  if (width >= 100) {
    return 6;
  }
  if (width >= 80) {
    return 4;
  }
  return 2;
}

function workPrefix(theme: Theme, columns: number) {
  return columns ? workBar(theme) + " ".repeat(columns - 1) : "";
}

export class ButtonRow implements Selectable {
  private hovered = false;
  private inset = 0;
  private size = 0;
  private cached?: { width: number; colors: Theme["colors"]; label: string; hovered: boolean; lines: string[] };
  url?: string;

  constructor(
    private readonly controls: Controls,
    private readonly owner: object,
    private readonly name: string,
    private readonly indent: number | "section",
    private readonly label: (width: number) => string,
    private readonly expanded: () => boolean,
    private readonly activate: () => void,
    private readonly fullWidth = false,
  ) {}

  get isFoldFooter() {
    return this.name === "end-work" || this.name === "end-section";
  }

  render(width: number) {
    const { theme } = this.controls;
    this.inset = this.indent === "section" ? sectionInset(width) : this.indent;
    const room = Math.max(0, width - this.inset);
    const label = this.label(room);
    // Regular mode retains only links registered during this frame.
    const url = this.controls.link(this.owner, this.name, this.activate);
    const cached = this.cached;
    if (
      cached?.width === width &&
      cached.colors === theme.colors &&
      cached.label === label &&
      cached.hovered === this.hovered &&
      this.url === url
    ) {
      return cached.lines;
    }
    const prefix = this.indent === "section" ? workPrefix(theme, this.inset) : " ".repeat(this.inset);
    const text = truncateToWidth(label, room);
    this.size = this.fullWidth ? width : visibleWidth(text);
    this.url = url;
    let styled = text;
    if (url) {
      styled = hyperlink(text, url);
    } else if (this.hovered) {
      styled = theme.underline(theme.bold(text));
    }
    const lines = [this.inset > width ? truncateToWidth(prefix, width, "") : prefix + styled];
    this.cached = { width, colors: theme.colors, label, hovered: this.hovered, lines };
    return lines;
  }

  private readonly leave = () => {
    this.hovered = false;
    this.controls.tui.requestRender();
  };

  handleMouse(event: TuiMouseEvent) {
    if (!cursorAction(event) && (event.x < this.inset || event.x >= this.inset + this.size)) {
      return;
    }
    return this.handleAction(event);
  }

  handleAction(event: TuiMouseEvent) {
    const cursor = cursorAction(event);
    if (cursor) {
      return cursor({ expanded: this.expanded() }, this.activate);
    }
    if (event.type === "move") {
      this.controls.pointer.hover(this.leave, true);
      const render = !this.hovered;
      this.hovered = true;
      return { handled: true, render };
    }
    if (event.type === "click" && event.button === "left") {
      this.controls.pointer.leave(this.leave);
      this.activate();
      return { handled: true };
    }
    return;
  }

  selectionRows() {
    return decoration;
  }

  invalidate() {
    this.cached = undefined;
  }
}

export function gap(theme: Theme): Selectable {
  return { render: () => [workBar(theme)], selectionRows: () => decoration, invalidate() {} };
}

function clock(time: number) {
  return `[${new Date(time).toTimeString().slice(0, 8)}]`;
}

export class ReplyHeader implements Selectable {
  private cached?: { width: number; colors: Theme["colors"]; lines: string[] };

  constructor(
    private readonly theme: Theme,
    readonly kind: "progress" | "answer",
    readonly end: number | undefined,
    readonly pad: number,
    public closed = false,
  ) {}

  toggle() {
    this.closed = !this.closed;
    this.invalidate();
  }

  render(width: number) {
    const { theme, end } = this;
    if (this.cached?.width === width && this.cached.colors === theme.colors) {
      return this.cached.lines;
    }
    const time = end === undefined ? "" : clock(end);
    let line = "";
    if (this.kind === "progress") {
      const ink = progressInk(theme);
      const label = time && width >= time.length + 4 ? `├─ ${time} ` : "├";
      const length = Math.max(0, Math.min(66, Math.floor(width * 0.74) + 1) - label.length);
      line = theme.style(label, { fg: ink }) + fade(theme, ink, length, 1).rule();
    } else if ((time || this.closed) && width > this.pad) {
      const room = width - this.pad;
      const label = truncateToWidth(this.closed ? "▸ Answer " : "━━ Answer ", room, "");
      const stamp = time ? `· ${time} ` : "";
      const remaining = room - visibleWidth(label);
      const timestamp = remaining >= visibleWidth(stamp) ? theme.fg("muted", stamp) : "";
      line =
        " ".repeat(this.pad) +
        theme.style(label, { fg: "mdHeading", bold: true }) +
        timestamp +
        fade(theme, "mdHeading", remaining - visibleWidth(timestamp)).rule();
    }
    this.cached = { width, colors: theme.colors, lines: [line] };
    return this.cached.lines;
  }

  selectionRows() {
    return decoration;
  }

  invalidate() {
    this.cached = undefined;
  }
}

/** Keep Pi's user-specific Markdown transforms and the surrounding message's prompt zone. */
export class UserBanner implements Selectable {
  title = "You";
  sentAt?: number;
  private readonly body: Selectable;
  private source?: readonly string[];
  private banner?: { width: number; title: string; sentAt?: number; colors: Theme["colors"] };
  private lines: readonly string[] = [];
  private rows = new Map<number, readonly SourceRow[]>();

  constructor(
    original: Markdown,
    private readonly theme: Theme,
    markdown: (width: number) => string,
  ) {
    const options = original["options"];
    this.body = markdownLayout(
      new Markdown(original["text"], 0, 0, original["theme"], undefined, {
        ...options,
        transform: (_, width) => {
          const text = markdown(width);
          return options.transform?.(text, width) ?? text;
        },
      }),
      false,
    );
  }

  render(width: number) {
    const inset = width > 2 ? 2 : 0;
    const next = this.body.render(width - inset);
    const { colors } = this.theme;
    if (
      this.source !== next ||
      this.banner?.width !== width ||
      this.banner.title !== this.title ||
      this.banner.sentAt !== this.sentAt ||
      this.banner.colors !== colors
    ) {
      const label = truncateToWidth(`╭─ ${this.title} `, width, "");
      const room = width - visibleWidth(label);
      const stamp = this.sentAt === undefined ? "" : `· ${clock(this.sentAt)} `;
      const time = stamp && visibleWidth(stamp) <= room ? this.theme.fg("muted", stamp) : "";
      const rule = fade(this.theme, "accent", room - visibleWidth(time)).rule();
      this.banner = { width, title: this.title, sentAt: this.sentAt, colors };
      this.source = next;
      this.lines = [
        this.theme.style(label, { fg: "accent", bold: true }) + time + rule,
        ...next.map((line, i) => (inset ? this.theme.fg("accent", i === next.length - 1 ? "╰ " : "│ ") : "") + line),
      ];
      this.rows = new Map([[0, []]]);
      for (const [row, runs] of collectRows(this.body, inset)) {
        this.rows.set(row + 1, runs);
      }
    }
    return this.lines;
  }

  selectionRows() {
    return this.rows;
  }

  invalidate() {
    this.source = undefined;
    this.body.invalidate();
  }
}

// Pi can return fresh arrays for tools with image attachments.
export function sameLines(a: readonly string[], b: readonly string[]) {
  return a === b || (a.length === b.length && a.every((line, i) => line === b[i]));
}

function recordColor(child: Component) {
  let record: Partial<ToolRecord> | undefined;
  if (child instanceof ToolExecutionComponent) {
    record = child["callRendererComponent"];
  } else if (child instanceof CustomMessageComponent) {
    record = child["customComponent"];
  } else {
    record = child as Partial<ToolRecord>;
  }
  return record?.nameColor ?? "muted";
}

function renderTool(tool: ToolExecutionComponent, width: number, group?: readonly ToolImages[]) {
  const record: Partial<ToolRecord> | undefined = tool["callRendererComponent"];
  const images = record?.images;
  if (!images || !tool["imageComponents"].length) {
    return tool.render(width);
  }
  images.group = group;
  images.widthLimit = tool["imageWidthCells"];
  // Pi normally appends the attachments outside the self shell's mouse area.
  // Here the renderer includes them inside the shell, with its own click targets.
  const attachments = tool["imageComponents"];
  const empty: typeof attachments = [];
  tool["imageComponents"] = empty;
  try {
    return tool.render(width);
  } finally {
    // Applying pending arguments can replace the whole renderer during render().
    if (tool["imageComponents"] === empty) {
      tool["imageComponents"] = attachments;
    }
  }
}

/** The mark precedes the disclosure. Keep Pi's first spacer and shift the
 * whole remaining block, including mouse targets and selectable text. */
export class ToolGutter {
  inset = 0;
  source: readonly string[] = [];
  private lines: readonly string[] = [];
  private mark = "";

  constructor(
    private readonly tool: ToolExecutionComponent,
    private readonly tools: ToolStates,
  ) {}

  render(width: number, group?: readonly ToolImages[]) {
    this.inset = width >= 4 ? 2 : 0;
    const source = renderTool(this.tool, width - this.inset, group);
    if (!this.inset || source.length < 2) {
      this.mark = "";
      return (this.source = source);
    }
    const icon = this.tools.mark(this.tool);
    const mark = this.tool["outputPad"] ? ` ${icon}` : `${icon} `;
    if (this.mark === mark && sameLines(source, this.source)) {
      return this.lines;
    }
    this.source = source;
    this.mark = mark;
    // Native tool boxes can add vertical padding inside the leading spacer.
    const title =
      this.tool.children[1] === this.tool["selfRenderContainer"]
        ? 1
        : source.findIndex((line) => !!stripTerminalSequences(line).trim());
    return (this.lines = source.map((line, i) => (i === 0 ? line : (i === title ? mark : "  ") + line)));
  }

  handleMouse(event: TuiMouseEvent) {
    const x = event.x - this.inset;
    const result = this.tool.handleMouse({
      ...event,
      x: cursorAction(event) ? x : Math.max(0, x),
      width: event.width - this.inset,
    });
    if (result || !this.tool["result"] || event.y === 0) {
      return result;
    }
    const expanded = this.tool["expanded"];
    return cursorAction(event)?.({ expanded }, () => this.tool.setExpanded(!expanded));
  }
}

function withGuide(
  lines: readonly string[],
  inset: number,
  controls: Controls,
  ink: NonNullable<ToolRecord["nameColor"]>,
): string[] {
  const { theme, tui } = controls;
  // Pi tools, custom messages and Thinking each own one leading spacer. Keep only
  // the outer guide in that row so the inner rail belongs to a single record.
  const first = lines.length > 1 && lines[0] === "" ? 1 : 0;
  const height = lines.length - first;
  const rail = inset >= 4 ? fade(theme, ink, tui.mode === "regular" ? 7 : height) : undefined;
  const prefix = workPrefix(theme, rail ? inset - 2 : inset);
  const result = lines.map((line, y) => {
    if (!rail) {
      return prefix + line;
    }
    if (y < first) {
      return workBar(theme);
    }
    if (y === first) {
      return prefix + theme.style(height === 1 ? "╶─" : "╭─", { fg: rail.first }) + line;
    }
    if (y === lines.length - 1) {
      return prefix + theme.style("╵", { fg: rail.last }) + " " + line;
    }
    return prefix + rail.bar(y - first) + " " + line;
  });
  if (tui.mode !== "regular") {
    return result;
  }
  for (let y = 0; y < lines.length; y++) {
    const line = lines[y]!;
    if (!isImageLine(line)) {
      continue;
    }
    // Regular Pi recognizes a multi-row Kitty placement by its empty continuation lines.
    const extent = getImageLineExtent(line);
    if (!extent) {
      continue;
    }
    for (let i = Math.max(0, y + extent.firstRow); i <= y + extent.lastRow && i < lines.length; i++) {
      if (i !== y && /^[\s│]*$/u.test(stripTerminalSequences(lines[i]!))) {
        result[i] = "";
      }
    }
  }
  return result;
}

/** The same inset applies to rendering, pointer dispatch, and source-based selections. */
export class GuidedRow implements Selectable {
  private readonly gutter?: ToolGutter;
  private inset = 0;
  private width = 0;
  private source: readonly string[] = [];
  private colors?: Theme["colors"];
  private ink?: ToolRecord["nameColor"];
  private lines: readonly string[] = [];

  constructor(
    private readonly controls: Controls,
    readonly child: Component,
    readonly kind: "progress" | "activity" | "thinking",
    private readonly disclosure?: ButtonRow,
  ) {
    if (child instanceof ToolExecutionComponent) {
      this.gutter = new ToolGutter(child, controls.tools);
    }
  }

  render(width: number): readonly string[] {
    this.inset = Math.min(this.kind === "progress" ? 2 : sectionInset(width) + 2, Math.max(0, width - 1));
    const room = width - this.inset;
    const source = (this.gutter ?? this.child).render(room);
    const ink = this.kind === "thinking" ? "thinkingText" : recordColor(this.child);
    const { colors } = this.controls.theme;
    if (width === this.width && colors === this.colors && ink === this.ink && sameLines(source, this.source)) {
      return this.lines;
    }
    this.source = source;
    this.colors = colors;
    this.ink = ink;
    this.width = width;
    const lines = withGuide(source, this.inset, this.controls, ink);
    const url = this.disclosure?.url;
    if (url) {
      for (let y = 1; y < lines.length; y++) {
        const line = lines[y]!;
        lines[y] = linkGaps(line + " ".repeat(Math.max(0, width - visibleWidth(line))), url);
      }
    }
    return (this.lines = lines);
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.disclosure && event.y > 0) {
      return this.disclosure.handleAction(event);
    }
    if (event.x < this.inset && !cursorAction(event)) {
      return;
    }
    const local = {
      ...event,
      x: event.x - this.inset,
      width: event.width - this.inset,
    };
    return this.gutter ? this.gutter.handleMouse(local) : dispatchMouseEvent(this.child, local);
  }

  selectionRows(first = 0, last = this.source.length - 1) {
    const child = this.child;
    // Self-rendered tools bypass Container.render(): row 0 is Pi's spacer, then its inner
    // container, followed by image placements. The outer container has no childLines.
    const self =
      child instanceof ToolExecutionComponent && child.children[1] === child["selfRenderContainer"]
        ? child["selfRenderContainer"]
        : undefined;
    const offset = self ? 1 : 0;
    const inset = this.inset + (this.gutter?.inset ?? 0);
    const rows = collectRows(self ?? child, inset, Math.max(0, first - offset), last - offset);
    const source = this.gutter?.source ?? this.source;
    const result = new Map<number, readonly SourceRow[]>();
    for (let y = first; y <= last && y < source.length; y++) {
      const line = source[y]!;
      const runs = rows.get(y - offset);
      if (runs) {
        result.set(y, runs);
      } else if (!line || isImageLine(line)) {
        result.set(y, []);
      } else {
        result.set(
          y,
          visibleRuns(line).map((run) => ({ ...run, column: run.column + inset })),
        );
      }
    }
    return result;
  }

  invalidate() {
    this.child.invalidate();
  }
}
