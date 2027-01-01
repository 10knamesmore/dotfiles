/**
 * Transcript completion markers.
 *
 * Context-excluded lifecycle entries remain available to usage reconstruction.
 * Background completion is rendered by its delivery message instead.
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { SubagentStatus, UsageSummary } from "../types.ts";
import { reportDiagnostic } from "../diagnostics.ts";
import { errorMessage } from "../util.ts";
import { countStatuses, formatDuration, formatTokenUsage, statusGlyph, type ThemeLike } from "./format.ts";
import { linesComponent } from "./component.ts";
import { sanitizeTerminalText } from "./sanitize.ts";

interface RunCompletedData {
  runId: string;
  runDir: string;
  /** Keep the entry for usage reconstruction; its delivery message renders completion. */
  backgroundDelivery?: boolean;
  failedChildCount?: number;
  perChild?: { id: string; status: SubagentStatus; label: string }[];
  usageTotals?: UsageSummary;
  durationMs?: number;
  phases?: { title: string }[];
}

/** Lifecycle markers are auxiliary and must never strand a run or hide its result. */
export function appendEntrySafely(pi: ExtensionAPI, type: string, data: unknown): void {
  try {
    pi.appendEntry(type, data);
  } catch (error) {
    reportDiagnostic(
      `[subagent-workflow] parent transcript marker failed: ${sanitizeTerminalText(errorMessage(error))}`,
    );
  }
}

export function renderRunCompleted(data: RunCompletedData, theme: ThemeLike, width: number): string[] {
  const cap = Math.max(20, width);
  if (!Array.isArray(data.perChild) || !data.usageTotals) {
    const failedCount = data.failedChildCount ?? 0;
    const marker = theme.fg(failedCount > 0 ? "warning" : "success", "●");
    const status = failedCount > 0 ? `completed · ${failedCount} failed children` : "completed";
    const text = `${marker} ${theme.bold("workflow")} ${data.runId} ${theme.fg("dim", `· ${status}`)}`;
    return [truncateToWidth(text, cap)];
  }
  const counts = countStatuses(data.perChild.map((child) => child?.status));
  const usage = formatTokenUsage(data.usageTotals);
  let markerColor = "success";
  if (counts.failed > 0) {
    markerColor = "error";
  } else if (counts.aborted > 0) {
    markerColor = "warning";
  }
  const marker = theme.fg(markerColor, "●");
  const summary =
    `${marker} ${theme.bold("subagent")} ${data.runId} ${theme.fg("dim", "·")} ` +
    `${counts.completed}/${counts.total} done` +
    (counts.failed > 0 ? theme.fg("error", ` · ${counts.failed} failed`) : "") +
    (counts.aborted > 0 ? theme.fg("warning", ` · ${counts.aborted} aborted`) : "") +
    ` ${theme.fg("dim", "·")} ${theme.fg("dim", usage)} ${theme.fg("dim", "·")} ${theme.fg("dim", formatDuration(data.durationMs ?? 0))}`;

  const glyphs = data.perChild
    .map((child) => `${statusGlyph(child?.status, theme, 0, false)} ${sanitizeTerminalText(child?.label ?? "")}`)
    .join(theme.fg("dim", "   "));
  return [truncateToWidth(summary, cap), truncateToWidth(`  ${glyphs}`, cap)];
}

/** The workflow tool shows the launch receipt, and background deliveries show their own results. */
export function registerEntryMarkers(pi: ExtensionAPI): void {
  pi.registerEntryRenderer<RunCompletedData>("subagent-workflow:run-completed", (entry, _options, theme: Theme) => {
    if (!entry.data || entry.data.backgroundDelivery) {
      return undefined;
    }
    return linesComponent(
      (width) => renderRunCompleted(entry.data as RunCompletedData, theme, width),
      "run-completed marker",
    );
  });
}
