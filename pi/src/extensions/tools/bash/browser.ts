/** Read-only terminal and process picker for background bash commands. */
import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { matchesKey, parseKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { fillPanelRows, openBottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { formatDuration, sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { runningProcesses, subscribeToProcesses, type BackgroundProcess, type BackgroundSession } from "./model.ts";
import type { TerminalView } from "@dotfiles/pi-ui/terminal-view";

type BrowserContext = Pick<ExtensionContext, "mode" | "hasUI" | "ui">;

const PANEL_HEIGHT_PERCENT = 90;

function panelLayout(width: number, height: number) {
  const cols = Math.max(1, width - 4);
  const bodyRows = Math.max(1, height - 3);
  return { cols, bodyRows, rows: Math.max(1, bodyRows - 2) };
}

export function initialTerminalSize() {
  const { columns, rows } = process.stdout;
  if (!columns || !rows) {
    return { cols: 80, rows: 24 };
  }
  return panelLayout(columns, Math.floor((rows * PANEL_HEIGHT_PERCENT) / 100));
}

function processStatus({ exit }: BackgroundProcess): { glyph: string; text: string; color: ThemeColor } {
  if (!exit) {
    return { glyph: "●", text: "running", color: "success" };
  }
  if (exit.timedOut) {
    return { glyph: "■", text: "timed out", color: "warning" };
  }
  if (exit.error) {
    return { glyph: "✗", text: sanitizeFooterText(exit.error), color: "error" };
  }
  if (exit.signal !== null) {
    return { glyph: "■", text: exit.signal, color: "warning" };
  }
  if (exit.code === 0) {
    return { glyph: "✓", text: "exit 0", color: "success" };
  }
  return { glyph: "✗", text: `exit ${exit.code ?? "unknown"}`, color: "error" };
}

function elapsed(task: BackgroundProcess): string {
  return formatDuration((task.exit?.endedAt ?? Date.now()) - task.started.startedAt);
}

function keyId(data: string): string | undefined {
  if (matchesKey(data, "shift+g")) {
    return "shift+g";
  }
  if (matchesKey(data, "shift+j")) {
    return "shift+j";
  }
  if (matchesKey(data, "shift+k")) {
    return "shift+k";
  }
  return (parseKey(data) ?? "").toLowerCase() || undefined;
}

function panelLines(
  title: string,
  content: readonly string[],
  footer: string,
  inner: number,
  bodyRows: number,
  theme: Theme,
  terminalRows: readonly string[] = [],
): string[] {
  const border = (text: string) => theme.fg("muted", text);
  const side = border("│");
  const wrap = (line: string) => `${side} ${line} ${side}`;
  const pad = (line: string) => wrap(truncateToWidth(line, inner, "", true));
  const heading = truncateToWidth(` ${title} `, inner + 1, "…");
  const top = border(`╭─${heading}${"─".repeat(inner + 1 - visibleWidth(heading))}╮`);
  const rows = fillPanelRows(content, Math.max(0, bodyRows - terminalRows.length)).map(pad);
  rows.push(...terminalRows.map(wrap));
  rows.push(pad(footer));
  return [top, ...rows, border(`╰${"─".repeat(inner + 2)}╯`)];
}

export async function openBackgroundBrowser(ctx: BrowserContext, session: BackgroundSession): Promise<void> {
  const running = runningProcesses(session);
  const tasks = [...running, ...session.processes.filter((task) => task.exit)];
  if (tasks.length === 0) {
    if (ctx.hasUI) {
      ctx.ui.notify("No background bash commands in this session", "info");
    }
    return;
  }
  if (ctx.mode !== "tui") {
    return;
  }

  await openBottomPanel(
    ctx.ui,
    (tui, theme, _keybindings, done) => {
      const returnToPicker = running.length !== 1 || tasks.length > 1;
      let page: "picker" | "output" = running.length === 1 ? "output" : "picker";
      let selectedIndex = 0;
      let pickerScroll = 0;
      let stopArmed = false;
      let focused = false;
      let clock: NodeJS.Timeout | undefined;
      let view: TerminalView | undefined;
      let pageRows = 1;
      let cached: { width: number; panelRows: number; lines: string[] } | undefined;

      const currentTask = () => tasks[selectedIndex]!;
      const requestRender = () => {
        cached = undefined;
        tui.requestRender();
      };
      const closeView = () => {
        view?.dispose();
        view = undefined;
      };
      const refresh = () => {
        clearInterval(clock);
        if (!session.active || !focused || page === "picker") {
          closeView();
        }
        if (!session.active) {
          done();
          return;
        }
        if (!focused) {
          return;
        }
        const task = currentTask();
        if (page === "output") {
          view ??= task.terminal.attach(requestRender);
        }
        requestRender();
        if (page === "picker" ? tasks.some((task) => !task.exit) : !task.exit) {
          clock = setInterval(requestRender, 1_000);
        }
      };
      const unsubscribe = subscribeToProcesses(session, refresh);

      const renderPicker = (cols: number, bodyRows: number) => {
        pickerScroll = Math.max(
          0,
          selectedIndex - bodyRows + 1,
          Math.min(pickerScroll, selectedIndex, tasks.length - bodyRows),
        );
        const content = tasks.slice(pickerScroll, pickerScroll + bodyRows).map((task) => {
          const status = processStatus(task);
          const cursor = task === currentTask() ? theme.fg("accent", "❯") : " ";
          const command = truncateToWidth(sanitizeFooterText(task.started.command), Math.max(12, cols - 44), "…", true);
          return `${cursor} ${theme.fg(status.color, status.glyph)} ${command}  ${theme.fg(status.color, status.text)}  ${theme.fg("dim", `${elapsed(task)} · pid ${task.started.pid}`)}`;
        });
        const footer =
          stopArmed && !currentTask().exit
            ? "x again to STOP · esc close"
            : "↑↓/j/k select · enter terminal · x stop · esc/q close";
        return panelLines(
          `backgrounds · ${runningProcesses(session).length} running`,
          content,
          theme.fg("dim", footer),
          cols,
          bodyRows,
          theme,
        );
      };

      const renderOutput = (view: TerminalView, cols: number, rows: number, bodyRows: number) => {
        const task = currentTask();
        const frame = view.render(cols, rows);
        pageRows = rows;
        const status = processStatus(task);
        const title = `${sanitizeFooterText(task.started.command)} · ${status.text} · pid ${task.started.pid} · ${elapsed(task)}`;
        const content = [
          `${theme.fg(status.color, status.glyph)} ${theme.bold(title)}`,
          theme.fg("dim", "─".repeat(cols)),
        ];
        const back = returnToPicker ? "back" : "close";
        let position = "Reading history";
        if (frame.following) {
          position = task.exit ? "End of output" : "Following latest";
        }
        let stopHint = "";
        if (!task.exit) {
          stopHint = stopArmed ? " · x again to STOP" : " · x stop";
        }
        return panelLines(
          "background terminal · read-only",
          content,
          theme.fg("dim", `${position} · ↑↓/j/k line · PgUp/PgDn page · g/G ends · esc ${back}${stopHint} · q close`),
          cols,
          bodyRows,
          theme,
          frame.lines,
        );
      };

      return {
        get focused() {
          return focused;
        },
        set focused(value: boolean) {
          focused = value;
          refresh();
        },
        render(width, panelRows) {
          if (!focused || !session.active) {
            return cached?.lines ?? [];
          }
          if (cached?.width === width && cached.panelRows === panelRows) {
            return cached.lines;
          }
          const { cols, rows, bodyRows } = panelLayout(width, panelRows);
          const lines = view ? renderOutput(view, cols, rows, bodyRows) : renderPicker(cols, bodyRows);
          cached = { width, panelRows, lines };
          return lines;
        },
        handleInput(data: string) {
          const key = keyId(data);
          const task = currentTask();
          if (stopArmed && key !== "x") {
            stopArmed = false;
            requestRender();
          }
          if (key === "q") {
            return done();
          }
          if (key === "x") {
            if (task.exit) {
              return;
            }
            if (stopArmed) {
              task.terminal.stop();
            }
            stopArmed = !stopArmed;
          } else if (key === "escape" || key === "esc" || key === "h") {
            if (page === "picker" || !returnToPicker) {
              return done();
            }
            page = "picker";
            return refresh();
          } else if (page === "picker") {
            if (key === "down" || key === "j") {
              selectedIndex = Math.min(tasks.length - 1, selectedIndex + 1);
            } else if (key === "up" || key === "k") {
              selectedIndex = Math.max(0, selectedIndex - 1);
            } else if (key === "enter" || key === "return" || key === "l") {
              page = "output";
              return refresh();
            } else {
              return;
            }
          } else if (view) {
            if (key === "up" || key === "k" || key === "ctrl+u") {
              view.scrollBy(-1);
            } else if (key === "down" || key === "j" || key === "ctrl+d") {
              view.scrollBy(1);
            } else if (key === "pageup" || key === "ctrl+b") {
              view.scrollBy(-pageRows);
            } else if (key === "pagedown" || key === "ctrl+f") {
              view.scrollBy(pageRows);
            } else if (key === "g") {
              view.scrollToTop();
            } else if (key === "shift+g") {
              view.scrollToBottom();
            }
            return;
          }
          requestRender();
        },
        invalidate() {
          cached = undefined;
        },
        dispose() {
          clearInterval(clock);
          closeView();
          unsubscribe();
        },
      };
    },
    { heightPercent: PANEL_HEIGHT_PERCENT },
  );
}
