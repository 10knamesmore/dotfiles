import type { ThemeStyle } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { palette } from "./palette.ts";
import { sanitizeFooterText } from "./status-format.ts";

export const COPY_LABEL = "-[copy]-";
export const COPIED_LABEL = "-[✓ ok]-";
export const FEEDBACK_DURATION_MS = 1500;
export const ACTIVATION_DURATION_MS = 200;

export const ACTION_STYLES = {
  idle: { fg: "mdLink" },
  active: { fg: "accent", bold: true, underline: true },
  success: { fg: "success", bold: true },
  pending: { fg: "muted" },
  error: { fg: "error", bold: true },
} satisfies Record<string, ThemeStyle>;

export type ActionAppearance = keyof typeof ACTION_STYLES;

const format = {
  active: (label: string) => palette.sky(`▸ ${label}`),
  pending: (label: string) => palette.yellow(`… ${label}`),
  success: (label: string) => palette.green(`✓ ${label}`),
  error: (label: string) => palette.red(`✗ ${label}`),
};

export type ReportAction = (tone: keyof typeof format, label: string) => void;

// Extensions can load separate module instances. They share the terminal for this editor session.
const feedbackKey = Symbol.for("dotfiles.pi.action-feedback");
type Feedback = { label?: string; latest?: ReportAction; timer?: NodeJS.Timeout; previews: object[] };
type Terminal = TUI["terminal"] & { [feedbackKey]?: Feedback };

export function attachActionFeedback(tui: TUI): () => void {
  const terminal: Terminal = tui.terminal;
  const state: Feedback = { previews: [] };
  terminal[feedbackKey] = state;
  return () => {
    clearTimeout(state.timer);
    state.latest = undefined;
    if (terminal[feedbackKey] === state) {
      delete terminal[feedbackKey];
    }
  };
}

export function showFeedbackInPreview(tui: TUI, preview: object): void {
  (tui.terminal as Terminal)[feedbackKey]?.previews.push(preview);
}

export function closeFeedbackPreview(tui: TUI, preview: object): void {
  const state = (tui.terminal as Terminal)[feedbackKey];
  if (!state) {
    return;
  }
  if (state.previews.at(-1) === preview) {
    state.label = undefined;
  }
  state.previews = state.previews.filter((item) => item !== preview);
}

export function actionLabel(tui: TUI, preview?: object): string | undefined {
  const state = (tui.terminal as Terminal)[feedbackKey];
  if (tui.mode === "regular" && state?.previews.at(-1) === preview) {
    return state?.label;
  }
  return undefined;
}

/** Keep the returned reporter for async completions. A newer click supersedes it. */
export function beginAction(tui: TUI | undefined): ReportAction | undefined {
  if (tui?.mode !== "regular") {
    return;
  }
  const state = (tui.terminal as Terminal)[feedbackKey];
  if (!state) {
    return;
  }
  const report: ReportAction = (tone, label) => {
    if (state.latest !== report || tui.mode !== "regular") {
      return;
    }
    clearTimeout(state.timer);
    state.label = format[tone](sanitizeFooterText(label));
    const duration = tone === "error" || tone === "pending" ? 4000 : FEEDBACK_DURATION_MS;
    state.timer = setTimeout(() => {
      state.label = undefined;
      tui.requestRender();
    }, duration).unref();
    tui.requestRender();
  };
  state.latest = report;
  return report;
}

export async function copyWithFeedback(report: ReportAction, copy: () => Promise<void>): Promise<void> {
  report("pending", "Copying");
  try {
    await copy();
    report("success", "Copied");
  } catch {
    report("error", "Copy failed");
  }
}
