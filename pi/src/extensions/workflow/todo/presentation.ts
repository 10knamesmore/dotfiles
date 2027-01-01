import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { SettingsList, TuiAltScreen, type OverlayHandle, type TUI } from "@earendil-works/pi-tui";
import { sanitizeTodoDisplayLine } from "./display.ts";
import { PANEL_MAX_HEIGHT, TodoPanel } from "./panel.ts";
import { isClosedTodo, type TodoPhase } from "./model.ts";

const WIDGET_KEY = "todo";
const FLOAT_WIDTH = {
  collapsed: { ratio: 0.42, min: 36, max: 60 },
  expanded: { ratio: 0.6, min: 52, max: 96 },
} as const;

export class TodoPresentation {
  private phases: readonly TodoPhase[] = [];
  private collapsed = false;
  private tui?: TUI;

  public toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    this.tui?.requestRender();
  }

  public refresh(ctx: ExtensionContext, phases: readonly TodoPhase[]): string | undefined {
    this.phases = phases;
    if (ctx.mode !== "tui") {
      return;
    }
    try {
      if (!phases.some((phase) => phase.tasks.length > 0)) {
        if (this.tui) {
          ctx.ui.setWidget(WIDGET_KEY, undefined);
        }
      } else if (this.tui) {
        this.tui.requestRender();
      } else {
        ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => this.createWidget(ctx, tui, theme), { placement: "aboveEditor" });
      }
    } catch (error) {
      const message = sanitizeTodoDisplayLine(error instanceof Error ? error.message : String(error));
      return `Todo state is intact, but its UI could not refresh: ${message}`;
    }
    return undefined;
  }

  public dispose(ctx: ExtensionContext): void {
    if (this.tui) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
    }
    this.phases = [];
    this.collapsed = false;
  }

  private createWidget(ctx: ExtensionContext, tui: TUI, theme: Theme) {
    const panel = new TodoPanel(theme, {
      readPhases: () => this.phases,
      isCollapsed: () => this.collapsed,
      toggleCollapsed: () => this.toggleCollapsed(),
      tui,
    });
    const floatWidth = () => {
      const compact = this.collapsed || this.phases.every((phase) => phase.tasks.every(isClosedTodo));
      const { ratio, min, max } = FLOAT_WIDTH[compact ? "collapsed" : "expanded"];
      return Math.min(max, Math.max(min, Math.round(tui.terminal.columns * ratio)));
    };
    let overlay: OverlayHandle | undefined;
    const closeFloat = () => {
      overlay?.hide();
      overlay = undefined;
    };
    const settingsFocused = () => tui instanceof TuiAltScreen && tui.getFocusedComponent() instanceof SettingsList;
    // Settings can receive input before the next frame. Pi only switches mode with an empty overlay stack.
    const unsubscribe = ctx.ui.onTerminalInput(() => {
      if (overlay && settingsFocused()) {
        closeFloat();
      }
      return undefined;
    });
    this.tui = tui;
    return {
      render(width: number) {
        if (tui.mode === "regular") {
          return panel.render(width);
        }
        if (settingsFocused()) {
          closeFloat();
        } else {
          overlay ??= tui.showOverlay(panel, {
            anchor: "top-right",
            get width() {
              return floatWidth();
            },
            maxHeight: PANEL_MAX_HEIGHT,
            margin: 1,
            nonCapturing: true,
          });
        }
        return [];
      },
      invalidate: () => panel.invalidate(),
      dispose: () => {
        unsubscribe();
        closeFloat();
        panel.dispose();
        this.tui = undefined;
      },
    };
  }
}
