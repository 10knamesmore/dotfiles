import { stripVTControlCharacters } from "node:util";
import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { Source, Spacer, Stack, Text } from "@dotfiles/pi-ui/components";
import { collectRows, type Selectable, type SourceRow } from "@dotfiles/pi-ui/selection";
import { visibleCommand } from "./sudo-approval.js";
import type { BashResultDetails } from "./model.js";

interface Args {
  command?: string;
  timeout?: number;
  sudo?: boolean;
  cwd?: string;
  background?: boolean;
}

export function bashCall(params: Args, theme: Theme, id: string) {
  const root = params.sudo ? theme.fg("warning", "root ") : "";
  const directory = params.cwd ? theme.fg("dim", `${visibleCommand(params.cwd)} `) : "";
  const prefix = root + directory + theme.fg("accent", "❯") + " ";
  const background = params.background ? theme.fg("accent", " · background") : "";
  const timeout = params.timeout == null ? "" : theme.fg("muted", ` (timeout ${params.timeout}s)`);
  const command = params.command?.split("\t").map(visibleCommand).join("\t");
  return (
    <Text sourceId={`${id}:call`} prefix={prefix} suffix={background + timeout} selectable={!!command}>
      {command || theme.fg("dim", "…")}
    </Text>
  );
}

function Preview({ children, hint }: { children: Component; hint: (n: number) => string }): Selectable {
  let rows = new Map<number, readonly SourceRow[]>();
  let cache: { width: number; lines: readonly string[] } | undefined;
  return {
    render(width) {
      if (cache?.width === width) return cache.lines;
      const body = children.render(width);
      const hidden = Math.max(0, body.length - 5);
      const lines = hidden ? [truncateToWidth(hint(hidden), width, "..."), ...body.slice(hidden)] : body;
      rows = new Map();
      if (hidden) rows.set(0, []);
      for (const [row, runs] of collectRows(children, 0, hidden, body.length - 1)) {
        rows.set(row - hidden + Number(!!hidden), runs);
      }
      cache = { width, lines };
      return lines;
    },
    selectionRows: () => rows,
    invalidate() {
      cache = undefined;
      children.invalidate();
    },
  };
}

function Decoration({ children }: { children: Component }): Selectable {
  let rows = new Map<number, readonly SourceRow[]>();
  return {
    render(width) {
      const lines = children.render(width);
      if (rows.size !== lines.length) rows = new Map(lines.map((_, i) => [i, []]));
      return lines;
    },
    selectionRows: () => rows,
    invalidate: () => children.invalidate(),
  };
}

interface Context {
  toolCallId: string;
  args: Args;
  expanded: boolean;
  isPartial: boolean;
  isError: boolean;
  keyHint(key: "app.tools.expand", description: string): string;
}

export function bashResult(
  result: AgentToolResult<BashResultDetails | undefined>,
  theme: Theme,
  context: Context,
  footer?: Component,
) {
  const { toolCallId: id } = context;
  const started = result.details?.background;
  if (started)
    return (
      <Stack>
        <Spacer />
        <Text sourceId={id} prefix={theme.fg("toolOutput", "↗ started · PID ")}>
          {theme.fg("toolOutput", String(started.pid))}
        </Text>
        <Text sourceId={id} sourceLine={2} prefix={theme.fg("dim", "Log ")}>
          {theme.fg("dim", started.logPath)}
        </Text>
      </Stack>
    );
  let output = result.content
    .filter((c) => c.type === "text")
    .map((c) => stripVTControlCharacters(c.text ?? ""))
    .join("\n")
    .replace(/[\x00-\x08\x0b-\x1f\ufff9-\ufffb]/g, "");
  const exit = result.details?.exitCode;
  const status = exit === undefined ? "" : `Command exited with code ${exit}`;
  const hasStatus = !!status && output.endsWith(`\n\n${status}`);
  if (hasStatus) output = output.slice(0, -status.length - 2);
  const marker = result.details?.fullOutputPath ?? result.details?.fullOutputError;
  if (!context.isPartial && result.details?.truncation?.truncated && marker && output.endsWith("]")) {
    const start = output.lastIndexOf("\n\n[");
    if (start >= 0 && output.slice(start).includes(marker)) output = output.slice(0, start);
  }
  output = output.replace(/\n$/, "");
  const empty = result.details?.emptyOutput ?? (!context.isPartial && output === "(no output)");
  const lines: Component[] = [];
  if (output) {
    lines.push(<Spacer />);
    const body = empty ? (
      <Text selectable={false}>{theme.fg("toolOutput", output)}</Text>
    ) : (
      <Source text={output} theme={theme} sourceId={id} />
    );
    const hint = (n: number) =>
      theme.fg("muted", `... (${n} earlier lines,`) +
      ` ${context.keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
    lines.push(context.expanded ? body : <Preview hint={hint}>{body}</Preview>);
  }
  if (hasStatus) lines.push(<Spacer />, <Text selectable={false}>{theme.fg("toolOutput", status)}</Text>);
  if (context.args.sudo && !context.isPartial && !context.isError)
    lines.push(<Text selectable={false}>{theme.fg("toolOutput", "Exit code: 0")}</Text>);
  if (footer) lines.push(<Decoration>{footer}</Decoration>);
  return <Stack>{lines}</Stack>;
}
