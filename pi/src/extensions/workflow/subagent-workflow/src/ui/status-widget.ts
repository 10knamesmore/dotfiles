import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { reportDiagnostic } from "../diagnostics.ts";
import type { SubagentRunner } from "../runner/runner.ts";
import { errorMessage } from "../util.ts";
import { countStatuses, formatContextUsage, formatFullModel, tokenUsageColumns } from "./format.ts";
import { sanitizeTerminalText } from "./sanitize.ts";
import { renderStatusRows, type StatusRow } from "./status-layout.ts";

const WIDGET_KEY = "subagent-workflow";
const CHILD_PREVIEW = 3;
const TOOL_LABEL_WIDTH = 24;
const TOOL_LABELS = new Map([
  ["apply_patch", "Patch"],
  ["python_repl", "Python"],
  ["webfetch", "Fetch"],
  ["websearch", "Search"],
]);

type LiveRun = ReturnType<SubagentRunner["liveStatuses"]>[number];
type LiveChild = LiveRun["children"][number];
type WidgetRow = StatusRow & { runId: string; childId?: string };

function activityCounts(children: LiveChild[], includeDone = false): string[] {
  const { running, pending, done } = countStatuses(children.map((child) => child.status));
  const parts = [];
  if (running) {
    parts.push(`${running} running`);
  }
  if (pending) {
    parts.push(`${pending} queued`);
  }
  if (includeDone && done) {
    parts.push(`${done} done`);
  }
  return parts;
}

function singleLine(value: string): string {
  return sanitizeTerminalText(value, undefined, true).replace(/[\t\n]/g, " ");
}

function childAction({ status, stopping, action }: LiveChild): string {
  if (stopping) {
    return "Stopping";
  }
  if (status === "pending") {
    return "Queued";
  }
  if (status === "completed") {
    return "Done";
  }
  if (status === "failed") {
    return "Failed";
  }
  if (status === "aborted") {
    return "Stopped";
  }
  if (!action) {
    return "Running";
  }
  const capitalize = (name: string) => name.replace(/^[a-z]/, (letter) => letter.toUpperCase());
  if (typeof action === "string") {
    return capitalize(action);
  }
  const name = TOOL_LABELS.get(action.toolName) ?? capitalize(singleLine(action.toolName).trim() || "Tool");
  const suffix = action.count > 1 ? ` +${action.count - 1}` : "";
  return truncateToWidth(name, TOOL_LABEL_WIDTH - suffix.length, "…") + suffix;
}

function agentRow(runId: string, child: LiveChild, prefix: string): WidgetRow {
  return {
    key: child.id,
    kind: prefix ? "child" : "agent",
    runId,
    childId: child.id,
    prefix,
    label: singleLine(child.label),
    status: child.status,
    action: childAction(child),
    startedAt: child.startedAt,
    durationMs: child.durationMs,
    model: formatFullModel(child.model && singleLine(child.model), child.thinking),
    context: child.context ? formatContextUsage(child.context) : "—",
    ...tokenUsageColumns(child.usage),
  };
}

function workflowRows(run: LiveRun, collapsed: boolean): WidgetRow[] {
  const phaseIndex = run.phases.findIndex(({ title }) => title === run.phase);
  const position = phaseIndex >= 0 && run.phases.length > 1 ? ` (${phaseIndex + 1}/${run.phases.length})` : "";
  const phase = run.phase && singleLine(run.phase) + position;
  const progress = run.total ? `${run.done}/${run.total} done` : "starting";
  const rows: WidgetRow[] = [
    {
      key: run.runId,
      kind: "workflow",
      runId: run.runId,
      prefix: collapsed ? "▸ " : "▾ ",
      label: singleLine(run.label),
      action: run.stopping ? "Stopping" : "Running",
      startedAt: run.startedAt,
      phaseProgress: [phase, progress].filter(Boolean).join(" · "),
      ...tokenUsageColumns(run.usage),
    },
  ];
  if (collapsed) {
    return rows;
  }

  const ordered = [
    ...run.children.filter((child) => child.status === "running"),
    ...run.children.filter((child) => child.status === "pending"),
    ...run.children.filter(({ status }) => status !== "running" && status !== "pending").reverse(),
  ];
  for (const [i, child] of ordered.slice(0, CHILD_PREVIEW).entries()) {
    rows.push(agentRow(run.runId, child, i === ordered.length - 1 ? "└─ " : "├─ "));
  }
  const hidden = ordered.slice(CHILD_PREVIEW);
  if (hidden.length) {
    rows.push({
      key: `${run.runId}:more`,
      kind: "more",
      runId: run.runId,
      prefix: "└─ ",
      label: `+${activityCounts(hidden, true).join(" · ")}`,
    });
  }
  return rows;
}

export class SubagentStatusWidget {
  private ctx?: ExtensionContext;
  private tui?: TUI;
  private clock?: ReturnType<typeof setInterval>;
  private unsubscribe?: () => void;
  private enabled = true;
  private collapsed = new Set<string>();
  private rows: WidgetRow[] = [];
  private selected?: WidgetRow;
  private summary = "";
  private signature = "";

  constructor(private readonly runner: SubagentRunner) {}

  attach(ctx: ExtensionContext): void {
    if (this.ctx) {
      this.dispose();
    }
    if (ctx.mode !== "tui") {
      return;
    }
    this.ctx = ctx;
    this.unsubscribe = this.runner.subscribeLiveStatus(() => this.refresh());
    this.refresh();
  }

  configure(enabled: boolean): void {
    this.enabled = enabled;
    this.refresh();
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.hide();
    this.ctx = undefined;
    this.collapsed.clear();
  }

  /** A downward step past the last row lets the editor move focus to its footer. */
  selectRun(delta: -1 | 1): boolean {
    let index: number;
    if (this.selected) {
      index = this.rows.indexOf(this.selected) + delta;
    } else if (delta > 0) {
      index = 0;
    } else {
      index = this.rows.length - 1;
    }
    if (index >= this.rows.length) {
      return false;
    }
    this.selected = this.rows[index];
    this.tui?.requestRender();
    return !!this.selected;
  }

  hasSelectedRun(): boolean {
    return !!this.selected;
  }

  takeSelectedRun(): { runId: string; childId?: string } | undefined {
    if (!this.selected) {
      return undefined;
    }
    const { runId, childId } = this.selected;
    this.clearSelectedRun();
    return { runId, childId };
  }

  clearSelectedRun(): void {
    if (!this.selected) {
      return;
    }
    this.selected = undefined;
    this.tui?.requestRender();
  }

  private selectedWorkflow(): WidgetRow | undefined {
    return this.rows.find((row) => row.kind === "workflow" && row.key === this.selected?.runId);
  }

  setExpanded(expanded: boolean): boolean {
    const workflow = this.selectedWorkflow();
    if (!workflow) {
      return false;
    }
    if (expanded) {
      this.collapsed.delete(workflow.runId);
    } else {
      this.collapsed.add(workflow.runId);
    }
    this.refresh();
    return true;
  }

  private unmount(): void {
    clearInterval(this.clock);
    this.clock = undefined;
    this.tui = undefined;
  }

  private hide(): void {
    this.rows = [];
    this.selected = undefined;
    this.unmount();
    if (!this.signature) {
      return;
    }
    this.signature = "";
    this.summary = "";
    this.ctx?.ui.setWidget(WIDGET_KEY, undefined);
    this.ctx?.ui.setStatus(WIDGET_KEY, undefined);
  }

  private refresh(): void {
    try {
      this.update();
    } catch (error) {
      reportDiagnostic(`[subagent-workflow] status widget failed: ${errorMessage(error)}`);
    }
  }

  private update(): void {
    if (!this.ctx) {
      return;
    }
    const runs = this.enabled ? this.runner.liveStatuses() : [];
    for (const id of this.collapsed) {
      if (!runs.some((run) => run.runId === id)) {
        this.collapsed.delete(id);
      }
    }
    if (!runs.length) {
      this.hide();
      return;
    }

    const workflows = runs.filter((run) => run.kind === "workflow");
    this.rows = [
      ...runs
        .filter((run) => run.kind === "subagent")
        .flatMap((run) => run.children.map((child) => agentRow(run.runId, child, ""))),
      ...workflows.flatMap((run) => workflowRows(run, this.collapsed.has(run.runId))),
    ];
    const previous = this.selected;
    if (previous) {
      this.selected =
        this.rows.find((row) => row.key === previous.key) ?? this.rows.find((row) => row.key === previous.runId);
    }
    const parts = activityCounts(runs.flatMap((run) => run.children));
    if (workflows.length) {
      parts.unshift(`${workflows.length} workflow${workflows.length > 1 ? "s" : ""}`);
    }
    const summary = parts.join(" · ");
    const signature = JSON.stringify([summary, this.rows]);
    if (this.signature === signature) {
      return;
    }
    const register = !this.signature;
    if (this.summary !== summary) {
      this.ctx.ui.setStatus(WIDGET_KEY, summary);
    }
    this.summary = summary;
    if (register) {
      this.ctx.ui.setWidget(
        WIDGET_KEY,
        (tui, theme) => {
          this.tui = tui;
          this.clock = setInterval(() => tui.requestRender(), 1_000).unref();
          return {
            render: (width) =>
              renderStatusRows(
                this.rows,
                this.selected?.key,
                theme,
                width,
                Math.max(1, Math.floor(tui.terminal.rows / 4)),
                Date.now(),
              ),
            invalidate() {},
            dispose: () => this.unmount(),
          };
        },
        { placement: "belowEditor" },
      );
    } else {
      this.tui?.requestRender();
    }
    this.signature = signature;
  }
}
