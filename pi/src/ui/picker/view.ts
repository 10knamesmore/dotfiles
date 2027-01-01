import { truncateToWidth, visibleWidth, type Input } from "@earendil-works/pi-tui";
import { palette as c } from "../palette.js";
import { sanitizeFooterText as clean } from "../status-format.js";
import type { FilterMenu } from "./filter.js";
import { fit, table, tabBar, type PreviewPane } from "./presentation.js";
import type { ResultWindow } from "./results.js";
import type { Context, PickerOptions, Ref } from "./types.js";

interface ViewState<R extends Ref> {
  context: Context<R>;
  index: number;
  filter?: string;
  input: Input;
  menu?: FilterMenu;
  editing: boolean;
  busy: boolean;
  message?: string;
  selected: ReadonlyMap<string, R>;
  preview: PreviewPane;
}

export class PickerView<R extends Ref> {
  target?: (x: number) => number | "type" | undefined;
  previewHeight = 1;
  listWidth = 1;
  // Retain only painted lines. Input and actions always use the current query.
  private frame?: { width: number; height: number; count: number; cursor: number; body: string[]; preview: string[] };

  constructor(
    private readonly options: PickerOptions<R>,
    private readonly results: ResultWindow<R>,
  ) {}

  render(width: number, height: number, state: ViewState<R>): string[] {
    const { index, input, menu, editing, context, filter, preview, selected } = state;
    const { sources, inspector, summary } = this.options;
    const { source, targets } = context;
    const { page, pending, cursor } = this.results;
    const wide = width >= 112;
    if (this.frame && (this.frame.width !== width || this.frame.height !== height)) {
      this.frame = undefined;
    }
    const retained = pending && !context.current && !page.error ? this.frame : undefined;
    const total = retained?.count ?? page.count;
    const progress = pending ? "…" : " ";
    const lines: string[] = [];
    if (inspector) {
      const position = total ? (retained?.cursor ?? cursor) + 1 : 0;
      const title = `${c.lavender(`◆ ${inspector.title}`)}  ${c.sky(`^T ${filter || "All"}`)}`;
      lines.push(fit(`${title}  ${position}/${total}${progress}${page.notice ?? ""}`, width));
    } else {
      const count = `${String(total).padStart(3)} 项${progress}`;
      const tabs = tabBar(width, sources, index, filter, count, page.notice ?? "");
      this.target = tabs.target;
      lines.push(tabs.text);
    }
    if (inspector && !editing && !menu) {
      const query = clean(input.getValue());
      const search = query ? `/ ${query}` : "/ 搜索";
      lines.push(fit(`${c.green("NORMAL")}  ${search}  ${c.overlay2("j/k 移动 · J/K 跳 7 项 · g/G 首尾")}`, width));
    } else {
      lines.push(...(menu?.input ?? input).render(width));
    }
    if (menu) {
      return [...lines, ...menu.render(width, height - lines.length)].slice(0, height);
    }

    let hint: string;
    if (state.busy) {
      hint = "处理中…";
    } else if (editing) {
      hint = "Enter 确认搜索 · Esc 取消";
    } else {
      hint = this.options.hint(context);
    }
    const message = state.message ?? (context.current ? page.error : undefined);
    const footer = message ? c.peach(message) : c.overlay2(hint);
    const finish = () => [...lines, footer].slice(0, height).map((line) => truncateToWidth(line, width, "…"));
    if (retained) {
      lines.push(...retained.body);
      return finish();
    }
    const bodyStart = lines.length;
    const label = targets.length > 1 ? `将插入 (${targets.length}) ` : "将插入 ";
    const summaries = summary
      ? targets.slice(0, Math.max(1, Math.min(3, height - 9))).map((ref, i) => {
          const prefix = i === 0 ? c.green(label) : " ".repeat(visibleWidth(label));
          return prefix + clean(summary(ref));
        })
      : [];
    const remaining = Math.max(1, height - lines.length - Math.max(1, summaries.length) - 1);
    this.listWidth = wide ? Math.floor(width * 0.53) : width;
    this.results.resize(Math.max(1, (wide ? remaining : Math.floor(remaining / 2)) - 1));
    const list = table(this.listWidth, source, !!filter, !!input.getValue());
    const { first, rows } = this.results.visible();
    const left = [list.header, ...rows.map((row, i) => list.row(row, first + i === cursor, selected.has(row.ref.key)))];
    if (!rows.length && (!pending || page.error)) {
      left.push(page.error ?? "没有匹配项");
    }
    const rightWidth = wide ? width - this.listWidth - 3 : width;
    const rightHeight = wide ? remaining : Math.max(1, remaining - this.results.height - 1);
    this.previewHeight = Math.max(1, rightHeight - 1);
    const right = context.current ? (preview.render(rightWidth, rightHeight) ?? this.frame?.preview ?? []) : [];
    for (let i = 0; i < remaining; i++) {
      lines.push(
        wide
          ? fit(left[i] ?? "", this.listWidth) + c.overlay2(" │ ") + (right[i] ?? "")
          : ((i <= this.results.height ? left[i] : right[i - this.results.height - 1]) ?? ""),
      );
    }
    if (inspector) {
      lines.push(c.sky(clean(inspector.footer(context))));
    } else {
      lines.push(...(summaries.length ? summaries : [""]));
    }
    this.frame = context.current
      ? { width, height, count: page.count, cursor, body: lines.slice(bodyStart), preview: right }
      : undefined;
    return finish();
  }
}
