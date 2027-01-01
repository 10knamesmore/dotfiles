import { basename } from "node:path";
import { copyToClipboard, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  CURSOR_MARKER,
  matchesKey,
  renderFakeCursor,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { getGraphemeCellRange } from "@earendil-works/pi-tui/dist/utils.js";
import { fillPanelRows, openBottomPanel } from "@dotfiles/pi-ui/bottom-panel";
import { inspectorAction } from "@dotfiles/pi-ui/inspector/controls";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { TerminalView, type TerminalFrame } from "@dotfiles/pi-ui/terminal-view";
import { registerPeerCommand } from "../../session/sessions/role.js";
import { TerminalReader } from "../../tui/editor/vim/terminal.js";
import { mouseInput, TerminalInput } from "./terminal-input.js";
import type { HeadlessTerminals, Terminal } from "./terminals.js";

function label(terminal: Terminal): string {
  const [executable, ...args] = terminal.argv;
  return sanitizeFooterText([basename(executable!), ...args].join(" "));
}

function status(terminal: Terminal, theme: Theme): string {
  const { status } = terminal;
  if (status.kind === "running") {
    return theme.fg("success", "●");
  }
  if (status.kind === "error") {
    return theme.fg("error", sanitizeFooterText(status.error));
  }
  if (status.signal !== null) {
    return theme.fg("warning", `signal ${status.signal}`);
  }
  return theme.fg(status.code === 0 ? "success" : "error", `exit ${status.code}`);
}

function liveRows(frame: TerminalFrame, cols: number, rows: number, focused: boolean) {
  // An agent's grid can be larger than the panel. Keep the cursor in view
  // without sending SIGWINCH to a program the user is only observing.
  const { cursor, lines } = frame;
  const top = Math.max(0, (cursor ? cursor.row + 1 : lines.length) - rows);
  const left = Math.max(0, (cursor?.col ?? 0) + 1 - cols);
  const content = lines.slice(top, top + rows);
  if (left) {
    for (const [i, line] of content.entries()) {
      const cell = getGraphemeCellRange(line, left);
      const pad = cell && cell.start < left ? cell.end - left : 0;
      content[i] = " ".repeat(pad) + sliceByColumn(line, left + pad, cols - pad, true) + "\x1b[0m";
    }
  }
  if (cursor && focused) {
    const y = cursor.row - top;
    const line = content[y] ?? "";
    const x = cursor.col - left;
    const { start, end } = getGraphemeCellRange(line, x) ?? { start: x, end: x + 1 };
    const text = stripTerminalSequences(sliceByColumn(line, start, end - start, true)) || " ";
    content[y] = compositeTuiLine(line, CURSOR_MARKER + renderFakeCursor(text), start, end - start, cols);
  }
  return content;
}

/** Reading uses a stable snapshot so new output cannot shift a selection.
 * `G` returns to live output, `i` also gives the PTY keyboard focus. */
class TerminalBuffer {
  reader?: TerminalReader;
  interactive = false;
  once = false;

  constructor(readonly terminal: Terminal) {}

  browse(height: number) {
    this.interactive = false;
    if (!this.reader) {
      const { lines, cursor } = this.terminal.native.buffer();
      this.reader = new TerminalReader(lines, cursor, height);
    }
    return this.reader;
  }

  live(interactive: boolean) {
    this.reader = undefined;
    this.once = false;
    this.interactive = interactive && this.terminal.status.kind === "running";
  }
}

export function registerTerminalPanel(pi: ExtensionAPI, terminals: HeadlessTerminals) {
  const buffers = new WeakMap<Terminal, TerminalBuffer>();

  registerPeerCommand(pi, "terminal", {
    description: "查看和接管当前会话中 Agent 启动的终端",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        return ctx.ui.notify("/terminal 需要交互式终端", "info");
      }
      const quote = await openBottomPanel<string | undefined>(ctx.ui, (tui, theme, _keys, done) => {
        let cols = 0;
        let rows = 0;
        let focused = false;
        let current: TerminalBuffer | undefined;
        let view: TerminalView | undefined;
        let input = new TerminalInput();
        let selected = 0;
        let armed: Terminal | undefined;
        let feedback = "";
        const render = () => tui.requestRender();
        const warn = (error: unknown) => {
          feedback = sanitizeFooterText(error instanceof Error ? error.message : String(error));
          render();
        };
        const detach = () => {
          view?.dispose();
          view = undefined;
          input = new TerminalInput();
        };
        const show = (terminal?: Terminal) => {
          detach();
          if (current?.once) {
            current.live(false);
          }
          armed = undefined;
          feedback = "";
          current = undefined;
          if (terminal) {
            current = buffers.get(terminal) ?? new TerminalBuffer(terminal);
            buffers.set(terminal, current);
            current.interactive = false;
          }
          render();
        };

        const unsubscribe = terminals.onChange(() => {
          if (current && !terminals.get(current.terminal.id)) {
            show();
          }
          if (current && current.terminal.status.kind !== "running") {
            feedback = "";
            current.interactive = false;
            current.once = false;
          }
          selected = Math.max(0, Math.min(selected, terminals.list().length - 1));
          render();
        });

        function listInput(data: string) {
          const entries = terminals.list();
          const terminal = entries[selected];
          const stop = matchesKey(data, "x");
          if (!stop) {
            armed = undefined;
          }
          const action = inspectorAction(data);
          if (action.type === "back" || action.type === "close" || matchesKey(data, "shift+w")) {
            return done(undefined);
          }
          if (!terminal) {
            return;
          }
          if (action.type === "move") {
            selected = Math.max(0, Math.min(entries.length - 1, selected + action.rows));
          } else if (action.type === "first") {
            selected = 0;
          } else if (action.type === "last") {
            selected = entries.length - 1;
          } else if (action.type === "open" || matchesKey(data, "tab")) {
            show(terminal);
          } else if (stop) {
            if (terminal.status.kind !== "running") {
              terminals.release(terminal);
            } else if (armed === terminal) {
              terminal.native.stop();
              armed = undefined;
            } else {
              armed = terminal;
            }
          }
        }

        function browseInput(buffer: TerminalBuffer, data: string) {
          // Hiding a live buffer must not leave it looking at an old snapshot.
          if (!buffer.reader) {
            if (matchesKey(data, "shift+w") || matchesKey(data, "q")) {
              return done(undefined);
            }
            if (matchesKey(data, "tab") || matchesKey(data, "left") || matchesKey(data, "escape")) {
              return show();
            }
            if ((["a", "i", "shift+a", "shift+i"] as const).some((key) => matchesKey(data, key))) {
              return buffer.live(true);
            }
          }
          const reader = buffer.browse(rows);
          const action = reader.handleInput(data);
          if (action === "hide") {
            return done(undefined);
          }
          if (action === "list") {
            return show();
          }
          if (action === "insert") {
            return buffer.live(true);
          }
          if (action === "follow") {
            return buffer.live(buffer.once);
          }
          if (action && "quote" in action) {
            return done(action.quote);
          }
          if (action && "copy" in action) {
            void copyToClipboard(action.copy).then(() => {
              feedback = "Copied";
              render();
            }, warn);
          }
          if (buffer.once && !reader.pending && reader.mode === "NORMAL") {
            buffer.live(true);
          }
        }

        function listRows(entries: Terminal[]) {
          const first = Math.max(0, selected - rows + 1);
          return entries.slice(first, first + rows).map((terminal, index) => {
            const marker = selected === first + index ? theme.fg("accent", "❯") : " ";
            const { cols, rows } = terminal.size;
            const meta = `pid ${terminal.native.pid} · ${cols}×${rows}`;
            return `${marker} ${status(terminal, theme)} ${theme.fg("dim", meta)}  ${label(terminal)}`;
          });
        }

        return {
          get focused() {
            return focused;
          },
          set focused(value: boolean) {
            focused = value;
            if (!value) {
              detach();
            }
          },
          render(width, height) {
            cols = Math.max(1, width - 4);
            rows = Math.max(1, height - 3);
            let title = "Terminals";
            let mode = "LIST";
            let hint = armed ? "x again to stop" : "j/k select · enter/l open · x stop/remove · esc/h hide";
            let content: readonly string[];
            if (!current) {
              const entries = terminals.list();
              content = entries.length ? listRows(entries) : [theme.fg("dim", "No agent terminals in this session")];
              if (!entries.length) {
                hint = "esc/h hide";
              }
            } else {
              const { terminal, reader, interactive } = current;
              if (reader) {
                if (view) {
                  detach();
                }
                content = reader.render(cols, rows, theme);
              } else {
                if (interactive) {
                  terminal.resize(cols, rows);
                }
                view ??= new TerminalView(terminal.native, render);
                content = liveRows(view.render(terminal.size.cols, terminal.size.rows), cols, rows, focused);
              }
              const size = `${terminal.size.cols}×${terminal.size.rows}`;
              const prefix = `Terminal · ${status(terminal, theme)} `;
              const details = ` · pid ${terminal.native.pid} · ${size}`;
              const name = truncateToWidth(
                label(terminal),
                Math.max(1, cols - visibleWidth(prefix + details) - 1),
                "…",
              );
              title = prefix + name + details;
              mode = interactive ? "TERMINAL" : (reader?.mode ?? "NORMAL");
              if (interactive) {
                hint = input.pending ? "ctrl+\\ …  ctrl+n normal · ctrl+o one command" : "ctrl+\\ ctrl+n normal";
              } else if (mode === "SEARCH") {
                hint = reader!.status;
              } else if (mode !== "NORMAL") {
                hint = `${reader!.status} · y copy · t quote · esc cancel`;
              } else {
                const insert = terminal.status.kind === "running" ? "i input · " : "";
                const position = reader ? `${reader.status} · G live` : "live";
                hint = `${current.once ? "once · " : ""}${position} · ${insert}v select · / search · esc/tab list · W hide`;
              }
            }
            const border = (line: string) => theme.fg("muted", line);
            const heading = truncateToWidth(` ${title} `, cols + 1, "…");
            const top = border("╭─") + heading + border("─".repeat(cols + 1 - visibleWidth(heading)) + "╮");
            const side = border("│");
            const wrap = (line: string) => `${side} ${truncateToWidth(line, cols, "", true)} ${side}`;
            const badge = theme.style(` ${mode} `, { fg: interactiveColor(mode), inverse: true, bold: true });
            const footer = wrap(`${badge} ${theme.fg("dim", feedback || hint)}`);
            return [top, ...fillPanelRows(content, rows).map(wrap), footer, border(`╰${"─".repeat(cols + 2)}╯`)];
          },
          handleInput(data) {
            feedback = "";
            try {
              if (!current) {
                listInput(data);
              } else if (!current.interactive) {
                browseInput(current, data);
              } else {
                const event = input.handle(data);
                if (event === "normal" || event === "once") {
                  current.live(false);
                  current.once = event === "once";
                } else if (event) {
                  current.terminal.native.input([event]);
                }
              }
            } catch (error) {
              warn(error);
            }
            render();
          },
          handleMouse(event) {
            if (!current) {
              return { handled: true };
            }
            const x = event.x - 2;
            const y = event.y - 1;
            if (x < 0 || y < 0 || x >= cols || y >= rows) {
              return { handled: true };
            }
            try {
              const mouse = current.interactive && mouseInput({ ...event, x, y });
              if (mouse && current.terminal.native.input([mouse])[0]) {
                return { handled: true };
              }
              if (event.type === "wheel" && event.wheelDelta) {
                current.browse(rows).scroll(event.wheelDelta);
                render();
              }
            } catch (error) {
              warn(error);
            }
            return { handled: true };
          },
          invalidate() {},
          dispose() {
            if (current?.once) {
              current.live(false);
            }
            detach();
            unsubscribe();
          },
        };
      });
      if (quote) {
        ctx.ui.pasteToEditor(`${quote.replace(/^/gm, "> ")}\n`);
      }
    },
  });
}

function interactiveColor(mode: string) {
  if (mode === "TERMINAL") {
    return "success";
  }
  if (mode === "SEARCH") {
    return "warning";
  }
  return "accent";
}
