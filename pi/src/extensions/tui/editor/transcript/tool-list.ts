import { ToolExecutionComponent, type ThemeStyle } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { cursorAction, inScrollback } from "@dotfiles/pi-ui/code-block";
import { fileTree } from "@dotfiles/pi-ui/file-tree";
import { collectRows, type Selectable } from "@dotfiles/pi-ui/selection";
import type { ListSummary, ToolImages, ToolRecord } from "@dotfiles/pi-ui/tool-view";
import { ButtonRow, ToolGutter, type Controls } from "./rows.ts";

function entry(tool: ToolExecutionComponent) {
  const record: Partial<ToolRecord> | undefined = tool["callRendererComponent"];
  return record?.listItem;
}

export function isListTool(item: Component): item is ToolExecutionComponent {
  return item instanceof ToolExecutionComponent && !!entry(item);
}

/** Omit Pi's leading spacer so row zero matches the self-rendered selection. */
export class ToolItem implements Selectable {
  depth = 0;
  branch = "";
  continuation = "";
  subjectWidth = 0;
  group?: readonly ToolImages[];
  private readonly gutter: ToolGutter;
  private inset = 0;
  constructor(
    readonly tool: ToolExecutionComponent,
    private readonly controls: Controls,
  ) {
    this.gutter = new ToolGutter(tool, controls.tools);
  }

  render(width: number) {
    const offset = Math.min(this.branch.length, Math.max(0, this.branch.length + 12 - width));
    this.inset = this.branch.length - offset;
    const render = () => this.gutter.render(width - this.inset, this.group);
    const item = entry(this.tool);
    const lines = item ? item.render(this.depth, this.subjectWidth, render) : render();
    const { theme } = this.controls;
    const first = theme.fg("dim", this.branch.slice(offset));
    const rest = theme.fg("dim", this.continuation.slice(offset));
    const output: string[] = [];
    for (let i = 1; i < lines.length; i++) {
      output.push((i === 1 ? first : rest) + lines[i]);
    }
    return output;
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.x < this.inset && !cursorAction(event)) {
      return;
    }
    return this.gutter.handleMouse({
      ...event,
      x: event.x - this.inset,
      width: event.width - this.inset,
      y: event.y + 1,
      height: event.height + 1,
    });
  }

  selectionRows(first?: number, last?: number) {
    return collectRows(this.tool["selfRenderContainer"], this.inset + this.gutter.inset, first, last);
  }

  invalidate() {
    this.tool.invalidate();
  }
}

export class ToolList extends Container {
  private readonly heading: ButtonRow;
  private readonly spacer = new Spacer(1);
  private items: ToolItem[] = [];
  private readonly folded = new Set<string>();
  private layout?: { summaries: (ListSummary | undefined)[]; rows: Component[] };
  private closed = false;
  private global = false;
  private lastOpen = 0;
  private printedOpen = 0;
  nameColor?: ThemeStyle["fg"];

  constructor(
    private readonly controls: Controls,
    private readonly first: ToolExecutionComponent,
  ) {
    super();
    this.heading = new ButtonRow(
      controls,
      first,
      "tools",
      0,
      (width) => this.title(width),
      () => !this.closed,
      () => {
        this.closed = !this.closed;
      },
      true,
    );
  }

  update(tools: readonly ToolExecutionComponent[]) {
    if (tools.length === this.items.length && tools.every((tool, i) => this.items[i]!.tool === tool)) {
      return;
    }
    this.layout = undefined;
    this.items = tools.map((tool, i) =>
      this.items[i]?.tool === tool ? this.items[i] : new ToolItem(tool, this.controls),
    );
  }

  private treeRows() {
    const summaries = this.items.map(({ tool }) => entry(tool)?.summary);
    const previous = this.layout;
    if (previous && summaries.every((summary, i) => summary === previous.summaries[i])) {
      return previous.rows;
    }

    const rows: Component[] = [];
    const pictures: ToolImages[] = [];
    let subjectWidth = 0;
    const { theme } = this.controls;
    const pad = " ".repeat(this.first["outputPad"]);
    const tree = fileTree(this.items, ({ tool }) => entry(tool)?.summary.directories ?? [], this.folded, pad);
    for (const row of tree) {
      if (row.kind === "file") {
        const { item, depth } = row;
        item.depth = depth;
        item.branch = row.branch.slice(0, -1);
        item.continuation = row.continuation.slice(0, -1);
        const width = entry(item.tool)?.summary.subjectWidth(depth) ?? 0;
        subjectWidth = Math.max(subjectWidth, item.branch.length + width);
        const record: Partial<ToolRecord> | undefined = item.tool["callRendererComponent"];
        if (record?.images?.enabled) {
          pictures.push(record.images);
        }
        rows.push(item);
        continue;
      }
      const { key, label, closed, branch } = row;
      rows.push(
        new ButtonRow(
          this.controls,
          this.first,
          `dir:${key}`,
          0,
          () => theme.fg("dim", branch) + theme.fg("accent", closed ? "▸ " : "▾ ") + theme.bold(label),
          () => !this.folded.has(key),
          () => {
            if (!this.folded.delete(key)) {
              this.folded.add(key);
            }
            this.layout = undefined;
          },
          true,
        ),
      );
    }
    for (const row of rows) {
      if (!(row instanceof ToolItem)) {
        continue;
      }
      row.subjectWidth = subjectWidth - row.branch.length;
      row.group = pictures;
    }
    this.layout = { summaries, rows };
    return rows;
  }

  private title(width: number) {
    const { theme, tui, tools } = this.controls;
    const files = new Set<string>();
    let open = 0;
    for (const { tool } of this.items) {
      const item = entry(tool);
      if (item?.summary.file) {
        files.add(item.summary.file);
      }
      if (item?.open) {
        open++;
      }
    }
    const summary = entry(this.first)?.summary;
    // A historical row can open in a bottom preview. Changing its printed header
    // at the same time would make Pi erase and replay the terminal scrollback.
    if (!this.heading.url || (open !== this.lastOpen && !inScrollback(tui, this.heading.url, 0))) {
      this.printedOpen = open;
    }
    this.lastOpen = open;
    this.nameColor = summary?.nameStyle?.fg;
    const name = theme.style(summary?.name ?? this.first["toolName"], { ...summary?.nameStyle, bold: true });
    const heading =
      " ".repeat(this.first["outputPad"]) +
      theme.fg("accent", this.closed ? "▸ " : "▾ ") +
      name +
      ` ×${this.items.length}`;
    const count = files.size ? ` · ${files.size} ${files.size === 1 ? "file" : "files"}` : "";
    const expanded = this.printedOpen ? ` · ${this.printedOpen} open` : "";
    const available = width - visibleWidth(heading);
    const status = tools.summary(
      this.items.map((item) => item.tool),
      available - count.length - expanded.length,
      width < 44,
    );
    const room = available - visibleWidth(status);
    const detail = count.length > room ? "" : count + (count.length + expanded.length <= room ? expanded : "");
    return heading + theme.fg("muted", detail) + status;
  }

  override render(width: number) {
    const global = this.first["expanded"];
    if (global && !this.global) {
      this.closed = false;
      this.folded.clear();
      this.layout = undefined;
    }
    this.global = global;
    this.children = this.closed ? [this.spacer, this.heading] : [this.spacer, this.heading, ...this.treeRows()];
    return super.render(width);
  }
}
