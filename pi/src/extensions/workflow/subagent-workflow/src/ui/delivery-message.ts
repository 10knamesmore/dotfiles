import type { ActionScope } from "@dotfiles/pi-ui/actions";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { divider, messageView, nameTint, preview } from "@dotfiles/pi-ui/tool-view";
import { getMarkdownTheme, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { Markdown, type Component } from "@earendil-works/pi-tui";
import { DELIVERY_MESSAGE_TYPE, type DeliveryMessageDetails, type DeliveryRunResult } from "../delivery-message.ts";
import { formatDuration, formatTokenUsage } from "./format.ts";
import { sanitizeTerminalText } from "./sanitize.ts";

export function registerDeliveryMessageRenderer(pi: ExtensionAPI): void {
  pi.registerMessageRenderer<DeliveryMessageDetails>(
    DELIVERY_MESSAGE_TYPE,
    messageView<DeliveryMessageDetails>(pi, (message, expanded, theme, scope) => {
      const { runs = [], catchUp } = message.details ?? {};
      const single = runs.length === 1 ? runs[0] : undefined;
      const shown = expanded ? runs : runs.slice(0, 3);
      return {
        name: "Result",
        expandable: runs.length > 0,
        nameStyle: nameTint(theme, "customMessageLabel"),
        subject: single ? sanitizeTerminalText(single.label) : `${runs.length} runs`,
        status: catchUp ? theme.fg("muted", "Recovered") : undefined,
        body: Stack({ children: shown.map((run) => runResult(run, expanded, theme, scope, !single)) }),
        copies: [
          ...(single?.body?.text
            ? [{ label: single.body.truncated ? "preview" : "text", text: single.body.text }]
            : []),
          ...(single?.runId ? [{ label: "id", text: single.runId }] : []),
        ],
      };
    }),
  );
}

function resultStatus(run: DeliveryRunResult, theme: Theme) {
  const status = {
    completed: theme.fg("success", "✓ Completed"),
    "completed-with-failures": theme.fg("warning", "! Completed with failures"),
    failed: theme.fg("error", "✗ Failed"),
    aborted: theme.fg("warning", "⊘ Aborted"),
  }[run.status];
  const stats = [status];
  if (run.children) {
    stats.push(`${run.children.completed}/${run.children.total} agents`);
  }
  if (run.durationMs !== undefined) {
    stats.push(formatDuration(run.durationMs));
  }
  if (run.usage) {
    stats.push(`${run.usage.turns} ${run.usage.turns === 1 ? "turn" : "turns"}`);
  }
  return divider(theme, stats.join(theme.fg("dim", " · ")));
}

function runResult(
  run: DeliveryRunResult,
  expanded: boolean,
  theme: Theme,
  scope: ActionScope | undefined,
  showLabel: boolean,
) {
  const rows: Component[] = [];
  if (showLabel) {
    rows.push(Text({ children: theme.bold(sanitizeTerminalText(run.label)) }));
  }
  rows.push(resultStatus(run, theme));
  const notices = (items: readonly string[] | undefined, title: string, color: "warning" | "error" | "accent") => {
    if (!items?.length) {
      return;
    }
    const text = items.join("\n");
    const content = Text({
      prefix: theme.fg(color, `${title}: `),
      children: theme.fg(color, sanitizeTerminalText(text, text.length, true)),
    });
    rows.push(expanded ? content : preview(content, 6));
  };
  if (run.status === "aborted") {
    notices(run.failures, "Stopped", "warning");
  } else {
    notices(run.failures, "Error", "error");
  }
  if (run.body?.text) {
    const text = sanitizeTerminalText(run.body.text, expanded ? run.body.text.length : 4096, true);
    const output =
      run.body.format === "json"
        ? Source({ text, theme, language: "json", sourceId: scope?.id })
        : new Markdown(text, 0, 0, getMarkdownTheme());
    rows.push(expanded ? output : preview(output, 6));
  }
  if (run.body?.truncated) {
    rows.push(Text({ children: theme.fg("warning", "This session contains only a preview of the result.") }));
  }
  notices(run.warnings, "Warning", "warning");
  if (expanded) {
    notices(run.recovery, "Recovery", "accent");
    rows.push(metadata(run, theme));
    for (const artifact of run.artifacts ?? []) {
      const path = sanitizeTerminalText(artifact.path);
      rows.push(
        Row({
          children: [
            Text({ children: theme.fg("muted", `${sanitizeTerminalText(artifact.label)}  `) }),
            FileLink({ scope, children: path, location: { cwd: run.cwd ?? process.cwd(), path } }),
          ],
        }),
      );
    }
  }
  return Stack({ children: rows });
}

function metadata(run: DeliveryRunResult, theme: Theme) {
  const lines = [];
  const model = [run.model, run.thinkingLevel].filter(Boolean).join(" · ");
  if (model) {
    lines.push(model);
  }
  if (run.usage) {
    lines.push(`${formatTokenUsage(run.usage)} · $${run.usage.cost.toFixed(4)}`);
  }
  if (run.activity) {
    const tools = Object.entries(run.activity.tools).map(([name, count]) => `${name} × ${count}`);
    let activity: string;
    if (tools.length > 0) {
      activity = `Tools: ${tools.join(" · ")}${run.activity.complete ? "" : " · incomplete"}`;
    } else if (run.activity.complete) {
      activity = "No tool calls";
    } else {
      activity = "Tool activity unavailable";
    }
    lines.push(activity);
  }
  const idLabel = { subagent: "Session", workflow: "Workflow", run: "Run" }[run.kind];
  if (run.runId) {
    lines.push(`${idLabel}  ${run.runId}`);
  }
  if (run.group) {
    lines.push(`Group  ${run.group}`);
  }
  if (run.cwd) {
    lines.push(`CWD  ${run.cwd}`);
  }
  return Stack({ children: lines.map((line) => Text({ children: theme.fg("dim", sanitizeTerminalText(line)) })) });
}
