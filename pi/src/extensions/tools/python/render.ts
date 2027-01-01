import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import {
  clickTarget,
  divider,
  nameTint,
  preview,
  resultText,
  toolDuration,
  toolStatus,
  type ToolViewContext,
} from "@dotfiles/pi-ui/tool-view";
import { stripVTControlCharacters } from "node:util";
import type { PythonExecutionResult, PythonOutcome, PythonToolDetails } from "./session.ts";

const OUTCOME_LABELS: Record<PythonOutcome, string> = {
  completed: "Completed",
  python_error: "Python error",
  interrupted: "Interrupted",
  timed_out: "Execution timed out",
  process_exited: "Python process exited",
  startup_error: "Python environment could not start",
  output_error: "Python output could not be read",
};

function executionHeader(details: PythonToolDetails): string {
  const lines = [OUTCOME_LABELS[details.outcome] + imageCountSuffix(details.imageCount)];
  if (details.environmentAvailable) {
    if (details.outcome !== "completed") {
      lines.push("The Python environment is still available. Changes made before the failure remain.");
    }
  } else {
    lines.push(
      "No live Python environment remains. The next call starts empty; initialize any required variables again.",
    );
  }
  if (details.inputCleanupFailed) {
    lines.push(
      "Desktop cleanup failed. Virtual keys or mouse buttons may remain pressed; stop desktop operations and close the affected Desktop objects before proceeding.",
    );
  }
  return lines.join("\n");
}

function executionFooter(details: PythonToolDetails): string {
  const lines: string[] = [];
  if (details.output.truncated) {
    lines.push(`\n[Output truncated to the last 2000 lines / 50 KiB. Full output: ${details.output.path}]`);
  }
  if (details.diagnosticsPath) {
    lines.push(`\nRuntime diagnostics: ${details.diagnosticsPath}`);
  }
  return lines.length ? "\n" + lines.join("\n") : "";
}

/** State availability and diagnostics are part of the model response, not the cell's stdout. */
export function executionText({ details, output }: PythonExecutionResult): string {
  let body = "";
  if (output) {
    body = `\n\n${output}`;
  } else if (details.outcome === "completed" && !details.imageCount) {
    body = "\nNo output. Use print() to display values.";
  }
  return executionHeader(details) + body + executionFooter(details);
}

function cellOutput(text: string, details: PythonToolDetails): string {
  const header = executionHeader(details);
  const footer = executionFooter(details);
  if (!text.startsWith(header) || !text.endsWith(footer)) {
    return text;
  }
  const body = text.slice(header.length, text.length - footer.length);
  return body.startsWith("\n\n") ? body.slice(2) : "";
}

type Args = { code?: string; timeout?: number };
const inputLines = 6;

export function pythonView(ctx: ToolViewContext<Args, PythonToolDetails | undefined>) {
  const { args, theme, scope, result, expanded, toolCallId: id, images } = ctx;
  const details = result?.details;
  const failed = details && details.outcome !== "completed";
  const raw = resultText(result);
  let output = raw;
  if (details) {
    output = cellOutput(raw, details);
  } else if (ctx.isPartial) {
    output = "";
  }
  const code = typeof args.code === "string" ? args.code : "";
  const errorLine = failed ? Number(/File "<python-\d+>", line (\d+)/.exec(output)?.[1]) || undefined : undefined;
  const text = clean(code).replace(/\n$/, "");
  const input = Source({
    text,
    input: "python",
    maxLines: expanded ? undefined : inputLines,
    firstLine: 1,
    theme,
    errorLine,
    sourceId: `${id}:call`,
  });
  let status: string;
  if (details) {
    const color = failed ? "error" : "muted";
    const statusText =
      [failed && OUTCOME_LABELS[details.outcome], errorLine && `line ${errorLine}`, toolDuration(details.durationMs)]
        .filter(Boolean)
        .join(" · ") + (images ? "" : imageCountSuffix(details.imageCount));
    status = theme.fg(color, statusText);
  } else if (ctx.isPartial && raw) {
    status = theme.fg("muted", clean(raw));
  } else {
    status = toolStatus(ctx);
  }
  const hasOutput = !!output || !!details?.imageCount || !!images;
  const imageCount = images?.pictures.length ?? 0;
  const open = images?.open;
  const toggle =
    images && scope
      ? clickTarget(
          scope,
          Text({
            children: theme.fg("accent", `${open ? "▾" : "▸"} ${imageCount} image${imageCount > 1 ? "s" : ""}`),
            selectable: false,
          }),
          () => {
            images.open = !open;
            ctx.invalidate();
          },
          { expanded: images.open },
        )
      : undefined;
  const source = output ? Source({ text: clean(output).replace(/\n$/, ""), theme, sourceId: id }) : undefined;
  const excerpt = source && preview(source, 8);
  const link = (label: string, path: string) =>
    Row({
      children: [
        Text({ children: theme.fg("warning", label), selectable: false }),
        FileLink({ scope, location: { cwd: ctx.cwd, path }, children: clean(path) }),
      ],
    });
  const copies = code ? [{ label: "code", text: code }] : [];
  if (output) {
    copies.push({ label: "output", text: output });
  }
  return {
    name: "Python",
    expandable: text.split("\n", inputLines + 1).length > inputLines || excerpt?.clipped,
    nameStyle: nameTint(theme, "syntaxType"),
    subject: typeof args.timeout === "number" ? `timeout ${args.timeout}s` : "",
    status: hasOutput ? "" : status,
    copies,
    body: Stack({
      children: [
        code ? input : undefined,
        hasOutput && divider(theme, toggle ? status : status + imageCountSuffix(imageCount), toggle),
        expanded ? source : excerpt,
        details &&
          (failed || !details.environmentAvailable) &&
          Text({
            children: theme.fg(
              details.environmentAvailable ? "muted" : "warning",
              details.environmentAvailable ? "Earlier changes retained." : "Next call starts empty.",
            ),
            selectable: false,
          }),
        details?.inputCleanupFailed &&
          Text({
            children: theme.fg("warning", "Desktop cleanup failed. Keys or buttons may still be pressed."),
            selectable: false,
          }),
        details?.output.truncated && details.output.path
          ? link("Truncated · Full output  ", details.output.path)
          : undefined,
        details?.diagnosticsPath ? link("Diagnostics  ", details.diagnosticsPath) : undefined,
        open && scope && images?.preview(scope),
      ],
    }),
  };
}

function imageCountSuffix(count: number): string {
  return count > 0 ? ` · ${count} image${count === 1 ? "" : "s"}` : "";
}

function clean(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}
