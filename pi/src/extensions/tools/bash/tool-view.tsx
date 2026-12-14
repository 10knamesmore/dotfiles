import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { formatSize } from "@earendil-works/pi-coding-agent";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import {
  divider,
  nameTint,
  preview,
  resultText,
  toolDuration,
  toolStatus,
  type ToolViewContext,
} from "@dotfiles/pi-ui/tool-view";
import { visibleCommand } from "./sudo-approval.js";
import type { BashResultDetails } from "./model.js";

interface Args {
  command?: string;
  timeout?: number;
  sudo?: boolean;
  cwd?: string;
  background?: boolean;
}

type BashContext = ToolViewContext<Args, BashResultDetails | undefined>;

export function bashName(theme: BashContext["theme"], { background, sudo }: Pick<Args, "background" | "sudo">) {
  const privilege = sudo ? theme.style("sudo", { fg: nameTint(theme, "warning").fg, inverse: true }) : "";
  const name = (background ? "Bash &" : "Bash") + (privilege ? ` ${privilege}` : "");
  return { name, nameStyle: nameTint(theme, "syntaxFunction") };
}

function bashStatus(ctx: BashContext) {
  const { theme, isPartial, isError, result } = ctx;
  const details = result?.details;
  const approval = details?.sudoApproval;
  if (approval === "denied") return theme.fg("warning", "Denied · Not run");
  if (isPartial) {
    if (approval === "pending") return theme.fg("warning", "Awaiting approval");
    if (approval === "approved") return theme.fg("muted", "Approved");
    if (ctx.args.sudo && !result?.content.length) return theme.fg("muted", "Preparing");
    return toolStatus(ctx);
  }
  const started = details?.background;
  const exit = details?.exitCode ?? (isError ? undefined : 0);
  if (!started && exit === undefined) return toolStatus(ctx);
  const label = started ? `Started · PID ${started.pid}` : `exit ${exit}`;
  return [theme.fg(isError ? "error" : "success", label), toolDuration(ctx.durationMs)].filter(Boolean).join(" · ");
}

/** Remove only the footers added by Pi. A program can print the same text as the empty-output placeholder. */
function shellOutput({ result, isPartial }: BashContext): string {
  const details = result?.details;
  let output = resultText(result);
  if (isPartial) return output;
  if (details?.emptyOutput) return "";
  if (details?.exitCode !== undefined) {
    const status = `Command exited with code ${details.exitCode}`;
    if (output === status) return "";
    if (output.endsWith(`\n\n${status}`)) output = output.slice(0, -status.length - 2);
  }
  const marker = details?.fullOutputPath ?? details?.fullOutputError;
  if (details?.truncation?.truncated && marker && output.endsWith("]")) {
    const start = output.lastIndexOf("\n\n[");
    if (start >= 0 && output.slice(start).includes(marker)) output = output.slice(0, start);
  }
  return details?.emptyOutput === undefined && output === "(no output)" ? "" : output;
}

export function bashView(ctx: BashContext) {
  const { args, result, theme, cwd, toolCallId: id, scope } = ctx;
  const command = typeof args.command === "string" ? args.command : "";
  const directory = typeof args.cwd === "string" && resolve(cwd, args.cwd) !== cwd ? visibleCommand(args.cwd) : "";
  const meta = [
    directory && theme.fg("muted", directory),
    typeof args.timeout === "number" && theme.fg("muted", `timeout ${args.timeout}s`),
  ].filter(Boolean);
  const subject = (
    <Source
      text={command.split("\t").map(visibleCommand).join("\t") || "…"}
      input="bash"
      prompt={theme.fg("accent", "❯ ")}
      sourceId={`${id}:call`}
      theme={theme}
    />
  );
  const details = result?.details;
  const started = details?.background;
  const raw = started || details?.sudoApproval === "denied" ? "" : shellOutput(ctx);
  const output = stripVTControlCharacters(raw).replace(/\r/g, "").replace(/\n$/, "");
  const source = output ? <Source text={output} theme={theme} sourceId={id} /> : undefined;
  const tail = source && preview(source, 5, "end");
  const truncation = details?.truncation;
  const path = started?.logPath ?? details?.fullOutputPath;
  const copies = command ? [{ label: "cmd", text: command }] : [];
  if (raw) copies.push({ label: "output", text: raw });
  return {
    ...bashName(theme, { background: args.background === true || !!started, sudo: args.sudo === true }),
    expandable: tail?.clipped,
    subject,
    status: "",
    copies,
    body: (
      <Stack>
        {meta.length > 0 && <Text selectable={false}>{meta.join(" · ")}</Text>}
        {(!ctx.isPartial || ctx.executionStarted) && divider(theme, bashStatus(ctx))}
        {ctx.expanded ? source : tail}
        {truncation?.truncated && (
          <Text selectable={false}>
            {theme.fg(
              "warning",
              truncation.truncatedBy === "lines"
                ? `Truncated · last ${truncation.outputLines} of ${truncation.totalLines} lines`
                : `Truncated · last ${formatSize(truncation.outputBytes)}`,
            )}
          </Text>
        )}
        {!!path && (
          <Row>
            <Text selectable={false}>{theme.fg("muted", started ? "Log  " : "Full output  ")}</Text>
            <FileLink scope={scope} location={{ cwd, path }}>
              {path}
            </FileLink>
          </Row>
        )}
        {!!details?.fullOutputError && (
          <Text selectable={false}>
            {theme.fg("warning", `Could not save full output: ${details.fullOutputError}`)}
          </Text>
        )}
      </Stack>
    ),
  };
}
