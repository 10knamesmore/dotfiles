import type { FastMode } from "@dotfiles/pi-config";
import { actionLabel } from "@dotfiles/pi-ui/action-feedback";
import { CustomEditor, type ExtensionContext, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  decodePrintableKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type EditorTheme,
  type TUI,
} from "@earendil-works/pi-tui";
import { FAKE_CURSOR_END, FAKE_CURSOR_START } from "@earendil-works/pi-tui/dist/tui.js";
import {
  fitPath,
  formatDuration,
  formatTokens,
  formatTokensPerSecond,
  formatTokenLatency,
  sanitizeFooterText,
} from "@dotfiles/pi-ui/status-format";
import { palette, paletteColors, separator } from "@dotfiles/pi-ui/palette";
import type { EditorMetrics, InputNavigation, NeovimIndicator } from "@dotfiles/pi-ui/prompt-editor";
import type { SessionActivity } from "@dotfiles/pi-ui/session-activity";
import { createActivityLabel } from "./activity-label.js";
import type { Vim } from "./vim/index.js";
import { fitVimStatus, type VimStatus } from "./vim/status.js";

const FAST_MODE_ICONS: Record<FastMode, string> = {
  fast: palette.yellow(" \u{F0F85}"),
  ultrafast: palette.peach(" \u{F04C5}"),
};

/** Pi's input editor, with session information on its borders and optional agent navigation. */
export class PromptEditor extends CustomEditor {
  vim?: Vim;

  constructor(
    tui: TUI,
    theme: EditorTheme,
    keybindings: KeybindingsManager,
    private readonly navigation: () => InputNavigation | undefined,
    private readonly activity: () => SessionActivity,
    private readonly metrics: () => EditorMetrics | undefined,
    private readonly context: () => ExtensionContext | undefined,
    private readonly fastMode: () => FastMode | undefined,
    private readonly neovimLocation: () => NeovimIndicator | undefined,
    private readonly pickReference: (openingKeys: string[]) => Promise<string | undefined>,
  ) {
    super(tui, theme, keybindings);
    this.inputKeybindings = keybindings;
  }

  private readonly inputKeybindings: KeybindingsManager;
  private readonly activityLabel = createActivityLabel();
  private openingKeys?: string[];

  moveToDraftEdge(edge: "start" | "end") {
    this["state"].cursorLine = edge === "start" ? 0 : this.getLines().length - 1;
    if (edge === "start") this["moveToLineStart"]();
    else this["moveToLineEnd"]();
  }

  pasteContext(text: string): void {
    this.navigation()?.clearSelection();
    // Keep separators outside collapsed pastes so the next reference starts on its own line.
    if (this.getCursor().col) this.insertTextAtCursor("\n");
    this["handlePaste"](text);
    if (this.getCursor().col) this.insertTextAtCursor("\n");
    this.tui.requestRender();
  }

  override handleInput(data: string): void {
    // Pi mounts custom overlays on a microtask. The same terminal read can contain "@query" or "@ Enter".
    if (this.openingKeys) {
      this.openingKeys.push(data);
      return;
    }
    const navigation = this.navigation();
    if (this.vim && !navigation?.hasSelection() && this.vim.handleInput(data)) return;
    if ((data === "@" || decodePrintableKey(data) === "@") && !this["isInPaste"] && !this["jumpMode"]) {
      const { line, col } = this.getCursor();
      const prefix = this.getLines()[line]!.slice(0, col);
      if (!/[a-zA-Z0-9_+.@-]$/.test(prefix)) {
        navigation?.clearSelection();
        this["cancelAutocomplete"]();
        const openingKeys: string[] = [];
        this.openingKeys = openingKeys;
        void this.pickReference(openingKeys)
          .then((text) => {
            if (text) this.insertTextAtCursor(text);
            if (text === "@") for (const key of openingKeys) this.handleInput(key);
            this.tui.requestRender();
          })
          .catch((error: Error) => this.context()?.ui.notify(error.message, "error"));
        queueMicrotask(() => {
          this.openingKeys = undefined;
        });
        return;
      }
    }
    if (!navigation || this.isShowingAutocomplete()) {
      super.handleInput(data);
      return;
    }

    const selected = navigation.hasSelection();
    if (
      this.inputKeybindings.matches(data, "tui.editor.cursorDown") &&
      (selected || this.isAtDraftBottom()) &&
      navigation.selectNext()
    ) {
      return;
    }
    if (selected && this.inputKeybindings.matches(data, "tui.editor.cursorUp")) {
      navigation.selectPrevious();
      return;
    }
    if (selected) {
      if (this.inputKeybindings.matches(data, "tui.editor.cursorLeft") && navigation.setExpanded?.(false)) {
        return;
      }
      if (this.inputKeybindings.matches(data, "tui.editor.cursorRight") && navigation.setExpanded?.(true)) {
        return;
      }
      if (this.inputKeybindings.matches(data, "tui.input.submit") && navigation.openSelection()) return;
      if (this.inputKeybindings.matches(data, "app.interrupt")) {
        navigation.clearSelection();
        return;
      }
      navigation.clearSelection();
    }
    super.handleInput(data);
  }

  override render(width: number): string[] {
    const status = this.vim?.status();
    const lines = this.renderFrame(width, status);
    const selected = this.navigation()?.hasSelection();
    if (!status && !selected) return lines;
    return lines.map((line, index) => {
      const text = line.replaceAll(FAKE_CURSOR_START, "").replaceAll(FAKE_CURSOR_END, "");
      const keepMarker = status?.mode === "INSERT" || (status?.mode === "SEARCH" && index === 0 && this.focused);
      return keepMarker && !selected ? text : text.replaceAll(CURSOR_MARKER, "");
    });
  }

  private renderFrame(width: number, status?: VimStatus): string[] {
    if (width < 6) return super.render(width);
    // Reserve one column on each side before the base Editor lays out text,
    // its hardware cursor, scroll indicators, and autocomplete suggestions.
    const lines = super.render(width - 2);
    let bottom = -1;
    for (let index = lines.length - 1; index > 0; index -= 1) {
      if (!/^(?:─+|─+ ↓.*|─*\.{1,3})$/u.test(stripTerminalSequences(lines[index]!))) continue;
      bottom = index;
      break;
    }
    if (bottom < 0) return super.render(width);

    const activity = this.activity();
    const label = this.activityLabel(activity.work);
    const metrics = this.metrics();
    const timing = metrics ? this.borderColor(" ── ") + this.timingLabel(metrics, activity) : "";
    const ctx = this.context();
    const action =
      width >= 18
        ? truncateToWidth(actionLabel(this.tui) ?? "", Math.floor((width - 6) * 0.48), palette.overlay2("…"))
        : "";
    const hint = scrollHint(lines[0] ?? "");
    const top = status
      ? fitVimStatus(
          status,
          { activity: label, timing, hint, action, accent: ctx?.ui.theme.colors.accent ?? paletteColors.sky },
          width - 5,
        )
      : { label: ` ${label}${timing}`, rightLabel: action, hint };
    const model = ctx?.model;
    const fastMode = this.fastMode();
    const fastModeIcon = fastMode ? FAST_MODE_ICONS[fastMode] : "";
    const modelLabel = model
      ? `${palette.overlay2(`${sanitizeFooterText(model.provider)}/`)}${palette.sky(sanitizeFooterText(model.name || model.id))}${fastModeIcon}${model.reasoning ? `${palette.overlay2(" · ")}${palette.mauve(ctx.thinkingLevel ?? "off")}` : ""}`
      : palette.sky("no-model");
    const modelAndContext = ctx ? `${modelLabel}${separator}${this.contextLabel(ctx)}` : modelLabel;
    const sides = [...lines.slice(1, bottom), ...lines.slice(bottom + 1)].map(
      (line) => `${this.borderColor("│")}${line}${this.borderColor("│")}`,
    );
    return [
      this.frameBorder(top, width, "╭", "╮"),
      ...sides,
      this.frameBorder({ label: modelAndContext, hint: scrollHint(lines[bottom]!) }, width, "╰", "╯"),
    ];
  }

  private neovimLabel(available: number, maxWidth: number): string {
    const location = this.neovimLocation();
    if (!location) return "";
    const { file, position, mode, modified } = location;
    const prefix = mode ? `◆ ${mode} ` : "◆ ";
    const suffix = modified ? palette.peach(" [+]") : "";
    const fixed = visibleWidth(prefix) + visibleWidth(suffix) + visibleWidth(position) + 1;
    const width = Math.min(maxWidth, Math.max(available, fixed + 8));
    const path = fitPath(sanitizeFooterText(file), width - fixed);
    const label = path ? `${path}:${position}` : truncateToWidth(position, width - visibleWidth(prefix + suffix), "…");
    return palette.lavender(prefix + label) + suffix;
  }

  private contextLabel(ctx: ExtensionContext): string {
    const usage = ctx.getContextUsage();
    const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
    if (usage === undefined || usage.tokens === null || usage.percent === null) {
      return palette.overlay2(`ctx ?/${contextWindow > 0 ? formatTokens(contextWindow) : "?"}`);
    }
    const percent = Math.round(usage.percent);
    const body = `ctx ${formatTokens(usage.tokens)}/${formatTokens(contextWindow)} ${percent}%`;
    if (percent >= 70) return `🥵 ${palette.red(body)}`;
    if (percent >= 50 || usage.tokens >= 250_000) return `😢 ${palette.yellow(body)}`;
    return `😎 ${palette.green(body)}`;
  }

  private timingLabel(status: EditorMetrics, { work, timeToFirstTokenMilliseconds }: SessionActivity): string {
    const showLatency = work.kind !== "tool" && work.kind !== "compacting";
    const latency =
      timeToFirstTokenMilliseconds === undefined
        ? work.kind === "waiting"
          ? "…"
          : undefined
        : formatTokenLatency(timeToFirstTokenMilliseconds);
    const ttft =
      showLatency && latency !== undefined
        ? `${palette.overlay2("ttft")} ${palette.sky(latency)}${palette.overlay2(" · ")}`
        : "";
    const idle =
      status.idleMilliseconds === undefined
        ? ""
        : `${palette.overlay2("idle")} ${palette.lavender(formatDuration(status.idleMilliseconds))}${palette.overlay2(" · ")}`;
    const session = palette.lavender(formatDuration(status.sessionMilliseconds));
    const api = palette.sky(formatDuration(status.apiMilliseconds));
    const tps =
      status.tokensPerSecond === undefined
        ? ""
        : `${palette.overlay2(" · ")}${palette.sky(formatTokensPerSecond(status.tokensPerSecond))} ${palette.overlay2("t/s")}`;
    return `${ttft}${idle}${palette.overlay2("session")} ${session}${palette.overlay2(" · api ")}${api}${tps}`;
  }

  private frameBorder(
    { label: text, rightLabel = "", hint = "" }: { label: string; rightLabel?: string; hint?: string },
    width: number,
    left: "╭" | "╰",
    right: "╮" | "╯",
  ): string {
    const prefix = left === "╭" ? "╭─" : "╰─ ";
    if (left === "╰" && width >= 32) {
      const space = width - visibleWidth(prefix) - 6;
      rightLabel = this.neovimLabel(space - visibleWidth(text), space);
    }
    const rightWidth = visibleWidth(rightLabel);
    const budget = Math.max(0, width - visibleWidth(prefix) - (rightLabel ? rightWidth + 6 : 3));
    const textWidth = hint && visibleWidth(hint) + 1 < budget ? budget - visibleWidth(hint) - 1 : budget;
    const label = truncateToWidth(text, textWidth, palette.overlay2("…")) + (textWidth < budget ? ` ${hint}` : "");
    const remaining = width - visibleWidth(prefix) - visibleWidth(label) - 1;
    if (rightLabel) {
      const fill = "─".repeat(remaining - (label ? 1 : 0) - rightWidth - 3);
      return (
        this.borderColor(prefix) +
        label +
        this.borderColor(`${label ? " " : ""}${fill} `) +
        rightLabel +
        this.borderColor(` ─${right}`)
      );
    }
    return (
      this.borderColor(prefix) +
      label +
      this.borderColor(`${label ? " " : ""}${"─".repeat(remaining - (label ? 1 : 0))}${right}`)
    );
  }

  private isAtDraftBottom(): boolean {
    // pi-tui keeps both the history position and the wrapped-line layout private.
    return this["historyIndex"] === -1 && this["isOnLastVisualLine"]();
  }
}

function scrollHint(original: string): string {
  const scroll = /^─+ ([↑↓]) (\d+) more /u.exec(stripTerminalSequences(original));
  return scroll ? `${scroll[1]}${scroll[2]}` : "";
}
