import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, fuzzyMatch, matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { openBottomPanel, fillPanelRows } from "@dotfiles/pi-ui/bottom-panel";
import { inspectorAction } from "@dotfiles/pi-ui/inspector/controls";
import { InspectorAppearance, InspectorReport, tableLayout } from "@dotfiles/pi-ui/inspector/presentation";
import { viewSourceInEditor } from "@dotfiles/pi-ui/inspector/source-editor";
import { SourceLayouts, type SourceDocument } from "@dotfiles/pi-ui/inspector/source-layout";
import { SourceContent } from "@dotfiles/pi-ui/inspector/source-view";
import type { Document, Menu } from "./catalog.ts";
import { singleLine } from "../mcp.ts";

interface ListPage {
  kind: "list";
  menu: Menu;
  query: string;
  cursor: number;
}
interface DetailPage {
  kind: "detail";
  document: Document;
  report?: InspectorReport;
  top: number;
  raw: boolean;
  source?: { data: SourceDocument; view: SourceContent };
}

export async function inspectMcp(ctx: ExtensionCommandContext, snapshot: () => Menu, externalEditor?: string) {
  await openBottomPanel(ctx.ui, (tui, theme, keys, done) => {
    const appearance = new InspectorAppearance(theme);
    const newLayouts = () =>
      new SourceLayouts(theme, (error) => {
        ctx.ui.notify(error.message, "error");
        done();
      });
    let layouts = newLayouts();
    const list = (menu: Menu): ListPage => ({ kind: "list", menu, query: "", cursor: 0 });
    const stack: (ListPage | DetailPage)[] = [list(snapshot())];
    const opened = new WeakMap<Menu["entries"][number], ListPage | DetailPage>();
    let documentId = 0;
    let height = 1;
    let reportHeight = 0;
    let editor: Input | undefined;
    let focused = false;
    let external = false;
    const entries = (page: ListPage) => {
      const query = editor?.getValue() ?? page.query;
      return query
        ? page.menu.entries.filter(
            (entry) =>
              fuzzyMatch(
                query,
                `${entry.label} ${typeof entry.detail === "string" ? entry.detail : entry.detail.markdown} ${entry.group}`,
              ).matches,
          )
        : page.menu.entries;
    };
    function push(document: Menu | Document) {
      stack.push(
        "entries" in document
          ? list(document)
          : {
              kind: "detail",
              document,
              raw: document.json !== undefined,
              top: 0,
            },
      );
    }
    function source(page: DetailPage) {
      if (!page.document.json) {
        return undefined;
      }
      if (!page.source) {
        const data: SourceDocument = { format: "json", body: JSON.stringify(page.document.json) };
        page.source = {
          data,
          view: new SourceContent(++documentId, data, layouts, appearance, () => tui.requestRender()),
        };
      }
      return page.source;
    }
    return {
      get focused() {
        return focused;
      },
      set focused(value: boolean) {
        focused = value;
        if (editor) {
          editor.focused = value;
        }
      },
      render(width, panelRows) {
        const page = stack.at(-1)!;
        const inner = Math.max(1, width - 4);
        const title =
          page.kind === "list" ? page.menu.title : `${page.document.title} · ${page.raw ? "原始 JSON" : "解析"}`;
        const heading = [appearance.fill(theme.bold(singleLine(title)), inner, appearance.selected)];
        if (page.kind === "list" && page.menu.summary) {
          heading.push(appearance.fill(singleLine(page.menu.summary), inner));
        }
        if (editor) {
          heading.push(...editor.render(inner));
        } else if (page.kind === "list" && page.query) {
          heading.push(appearance.fill(`/ ${page.query}`, inner));
        }
        height = Math.max(1, panelRows - heading.length - 3);
        let lines: readonly string[];
        let hint: string;
        if (page.kind === "list") {
          const filtered = entries(page);
          const cursor = editor ? 0 : Math.min(page.cursor, filtered.length - 1);
          const start = Math.max(0, Math.min(cursor - Math.floor(height / 2), filtered.length - height));
          const layout = tableLayout(inner, [{ weight: 1 }, { weight: 2 }, { weight: 4 }]);
          lines = filtered.slice(start, start + height).map((entry, i) => {
            const selected = start + i === cursor;
            return appearance.tableRow(
              layout,
              [
                entry.group,
                { text: singleLine(entry.label), bold: selected },
                typeof entry.detail === "string" ? singleLine(entry.detail) : entry.detail,
              ],
              inner,
              selected ? appearance.selected : appearance.surface,
            )[0]!;
          });
          if (!lines.length) {
            lines = wrapTextWithAnsi(page.menu.entries.length ? "没有匹配项" : page.menu.empty, inner);
          }
          hint = editor
            ? "Enter 应用筛选 · Esc 取消"
            : `j/k 选择 · Enter 查看 · / 筛选 · ${stack.length === 1 ? "r 更新状态" : "Esc 返回"} · q 关闭`;
        } else {
          if (page.raw) {
            lines = source(page)!.view.renderViewport(inner, height);
          } else {
            page.report ??= new InspectorReport(page.document.sections(), appearance);
            const report = page.report.render(inner);
            reportHeight = report.length;
            page.top = Math.max(0, Math.min(page.top, reportHeight - height));
            lines = report.slice(page.top, page.top + height);
          }
          hint = `${page.document.json ? `v ${page.raw ? "解析视图" : "原始 JSON"} · Ctrl+G 编辑器查看 · ` : ""}j/k 滚动 · Esc 返回`;
        }
        return appearance.panel(
          [...heading, ...fillPanelRows(lines, height), appearance.fill(theme.fg("muted", hint), inner)],
          width,
        );
      },
      handleInput(data) {
        if (external) {
          return;
        }
        const page = stack.at(-1)!;
        if (editor) {
          if (keys.matches(data, "tui.select.cancel")) {
            editor = undefined;
          } else {
            editor.handleInput(data);
          }
        } else if (page.kind === "detail" && keys.matches(data, "app.editor.external") && page.document.json) {
          external = true;
          void viewSourceInEditor(source(page)!.data, tui, externalEditor, "mcp")
            .catch((error: Error) => ctx.ui.notify(error.message, "error"))
            .finally(() => {
              external = false;
            });
        } else if (matchesKey(data, "v")) {
          if (page.kind === "detail" && page.document.json) {
            page.raw = !page.raw;
          }
        } else if (stack.length === 1 && page.kind === "list" && matchesKey(data, "r")) {
          const label = entries(page)[page.cursor]?.label;
          page.menu = snapshot();
          layouts.dispose();
          layouts = newLayouts();
          page.cursor = Math.max(
            0,
            entries(page).findIndex((entry) => entry.label === label),
          );
        } else {
          const action = inspectorAction(data);
          if (action.type === "close") {
            return done();
          }
          if (action.type === "back") {
            if (stack.length === 1) {
              return done();
            }
            stack.pop();
          } else if (action.type === "open" && page.kind === "list") {
            const selected = entries(page)[page.cursor];
            if (selected) {
              const previous = opened.get(selected);
              if (previous) {
                stack.push(previous);
              } else {
                push(selected.open());
                opened.set(selected, stack.at(-1)!);
              }
            }
          } else if (action.type === "filter" && page.kind === "list") {
            editor = new Input({ prompt: "/ " });
            editor.focused = focused;
            editor.setValue(page.query);
            editor.onSubmit = (query) => {
              page.query = query;
              page.cursor = 0;
              editor = undefined;
            };
          } else {
            let distance = 0;
            switch (action.type) {
              case "move": {
                distance = action.rows;
                break;
              }
              case "scroll": {
                distance = action.lines;
                break;
              }
              case "page": {
                distance = height * action.direction;
                break;
              }
              case "scrollPages": {
                distance = Math.sign(action.pages) * Math.max(1, Math.floor(height * Math.abs(action.pages)));
                break;
              }
              case "first": {
                distance = -Infinity;
                break;
              }
              case "last": {
                distance = Infinity;
                break;
              }
            }
            if (!distance) {
              return;
            }
            if (page.kind === "list") {
              page.cursor = Math.max(0, Math.min(entries(page).length - 1, page.cursor + distance));
            } else if (page.raw) {
              const scroll = source(page)!.view.scroll;
              if (action.type === "first") {
                scroll.scrollToStart();
              } else if (action.type === "last") {
                scroll.scrollToEnd();
              } else {
                scroll.scrollBy(distance);
              }
            } else {
              page.top = Math.max(0, Math.min(reportHeight - height, page.top + distance));
            }
          }
        }
        tui.requestRender();
      },
      invalidate() {
        appearance.refresh();
        editor?.invalidate();
        const changed = layouts.updateTheme(theme);
        for (const page of stack) {
          if (page.kind !== "detail") {
            continue;
          }
          page.report?.invalidate();
          if (changed) {
            page.source?.view.invalidate();
          } else {
            page.source?.view.invalidateAppearance();
          }
        }
      },
      dispose() {
        layouts.dispose();
      },
    };
  });
}
