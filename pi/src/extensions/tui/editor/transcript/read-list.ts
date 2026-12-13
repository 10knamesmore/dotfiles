import { ToolExecutionComponent, type ThemeStyle } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { inScrollback } from "@dotfiles/pi-ui/code-block";
import { collectRows, type Selectable } from "@dotfiles/pi-ui/selection";
import type { ToolImages, ToolRecord } from "@dotfiles/pi-ui/tool-view";
import { ButtonRow, renderTool, type Controls } from "./rows.js";

function entry(tool: ToolExecutionComponent) {
  const record: Partial<ToolRecord> | undefined = tool["callRendererComponent"];
  return record?.listItem;
}

export function isRead(item: Component): item is ToolExecutionComponent {
  return item instanceof ToolExecutionComponent && item["toolName"] === "read" && !!entry(item);
}

/** Omit Pi's leading spacer so row zero matches the self-rendered selection. */
export class ReadItem implements Selectable {
  subjectWidth = 0;
  group?: readonly ToolImages[];
  constructor(readonly tool: ToolExecutionComponent) {}

  render(width: number) {
    const render = () => renderTool(this.tool, width, this.group);
    const item = entry(this.tool);
    return (item ? item.render(this.subjectWidth, render) : render()).slice(1);
  }

  handleMouse(event: TuiMouseEvent) {
    return this.tool.handleMouse({ ...event, y: event.y + 1, height: event.height + 1 });
  }

  selectionRows(first?: number, last?: number) {
    return collectRows(this.tool["selfRenderContainer"], 0, first, last);
  }

  invalidate() {
    this.tool.invalidate();
  }
}

export class ReadList extends Container {
  private readonly heading: ButtonRow;
  private readonly spacer = new Spacer(1);
  private items: ReadItem[] = [];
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
      "reads",
      "",
      (width) => this.title(width),
      () => {
        this.closed = !this.closed;
      },
      true,
    );
  }

  update(tools: readonly ToolExecutionComponent[]) {
    if (tools.length === this.items.length && tools.every((tool, i) => this.items[i]!.tool === tool)) return;
    this.items = tools.map((tool, i) => (this.items[i]?.tool === tool ? this.items[i] : new ReadItem(tool)));
  }

  private title(width: number) {
    const { theme, tui } = this.controls;
    const files = new Set<string>();
    let open = 0;
    let failed = 0;
    for (const { tool } of this.items) {
      const item = entry(tool);
      if (item?.summary.file) files.add(item.summary.file);
      if (item?.open) open++;
      if (item?.summary.failed) failed++;
    }
    const summary = entry(this.first)?.summary;
    // A historical row can open in a bottom preview. Changing its printed header
    // at the same time would make Pi erase and replay the terminal scrollback.
    if (!this.heading.url || (open !== this.lastOpen && !inScrollback(tui, this.heading.url, 0))) {
      this.printedOpen = open;
    }
    this.lastOpen = open;
    this.nameColor = summary?.nameStyle?.fg;
    const name = theme.style(summary?.name ?? "Read", { ...summary?.nameStyle, bold: true });
    const heading =
      " ".repeat(this.first["outputPad"]) +
      theme.fg(failed ? "error" : "accent", this.closed ? "▸ " : "▾ ") +
      name +
      ` ×${this.items.length}`;
    const error = failed ? ` · ${failed} failed` : "";
    const count = files.size ? ` · ${files.size} ${files.size === 1 ? "file" : "files"}` : "";
    const expanded = this.printedOpen ? ` · ${this.printedOpen} open` : "";
    const available = width - visibleWidth(heading);
    const room = available - error.length;
    const detail = count.length > room ? "" : count + (count.length + expanded.length <= room ? expanded : "");
    return heading + theme.fg("muted", detail) + (failed && available >= error.length ? theme.fg("error", error) : "");
  }

  override render(width: number) {
    const global = this.first["expanded"];
    if (global && !this.global) this.closed = false;
    this.global = global;
    if (!this.closed) {
      let subjectWidth = 0;
      const pictures = [];
      for (const { tool } of this.items) {
        const record: Partial<ToolRecord> | undefined = tool["callRendererComponent"];
        subjectWidth = Math.max(subjectWidth, record?.listItem?.summary.subjectWidth ?? 0);
        if (record?.images?.enabled) pictures.push(record.images);
      }
      for (const item of this.items) {
        item.subjectWidth = subjectWidth;
        item.group = pictures;
      }
    }
    this.children = this.closed ? [this.spacer, this.heading] : [this.spacer, this.heading, ...this.items];
    return super.render(width);
  }
}
